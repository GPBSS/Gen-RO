"use strict";

/*
 * Background worker. It is the only place that reads the Roblox login cookie, changes the saved
 * accounts, or binds a tab to an account, and it does all of that one job at a time.
 *
 * Isolated account tabs: a tab bound to an account gets that account's cookies swapped into every
 * roblox.com request (declarativeNetRequest session rule scoped to the tab), and Set-Cookie answers
 * are read (webRequest) and kept for the account instead of reaching the browser's own cookie jar.
 * So several accounts can be signed in side by side, and nothing is ever swapped or logged out.
 *
 * Session checks: once a day (and on demand) each saved cookie is sent to Roblox in one slow, single request
 * ("who is this?") to learn whether the login is still alive. Roblox's answer, and any new login cookie it
 * hands back, is kept for the account, so the saved copy never goes stale. A check never logs anything out.
 *
 * Storage (chrome.storage.local; "unlimitedStorage" lifts the size cap, so the list can grow freely):
 *   config    { birthday, usernameFormat, autoClick, blockLogout, autoCheck }
 *   accounts  [ { username, password, cookie, jar, source, loggedOut, checkedAt, checkNote, createdAt } ]
 *   pending   the signup in progress (or, with mode "login", the login with user:pass of an existing account)
 *   batch     { id, total, done, skipped, mode, queue: [ { username, password } ] }  several accounts in a row: the
 *             queue holds the ones still to make (or, with mode "login", still to log in); the next one starts only after
 *             the previous account was saved or skipped
 *   lastBatch { total, done, skipped, mode, why, at }   how the last batch ended (finished, stopped, timeout, signedin, tab)
 *   open      { username: number of tabs currently bound to it }
 *   lastSaved { username, at, n, of }   (n of of: the place in a batch)
 *   checkQueue    [ username ]   accounts waiting for a session check
 *   checkBackoff  { until, n }   pause after Roblox answered "too many requests"
 *   devPass   { username: new password }   the new passwords of a "Change password" run (devTask.kind "pw"); gone when it ends
 *   devTask   { id, kind: "dev" | "pw", total, queue: [ username ], cur: { username, tabId, stage, ... } | null, results: [ { username, ok, note } ], ... }
 *             a "Log out devices" run: the ticked accounts go one at a time, each in its own tab on Roblox's Security page, where
 *             the page's own "Log Out of All Other Sessions" button is pressed (see the end of this file's helpers below)
 *   lastDev   { total, ok, failed, left, why, at, results }   how the last run ended
 *   (an account also gets devicesOutAt = when its other devices were logged out, or devicesNote = why that failed)
 * Storage (chrome.storage.session, cleared when the browser closes, like the tab rules):
 *   bindings  { tabId: { username, slot } }     nextSlot  next free rule slot
 */

const ROBLOX_URL = "https://www.roblox.com/";
const SIGNUP_URL = ROBLOX_URL + "CreateAccount";
const HOME_SIGNUP_URL = ROBLOX_URL; // the home page shows the signup form too, to signed-out visitors
const LOGIN_URL = ROBLOX_URL + "login";
const COOKIE_NAME = ".ROBLOSECURITY";
const COOKIE_MARK = "_|WARNING:-DO-NOT-SHARE-THIS";
const PENDING_TTL_MS = 30 * 60 * 1000;
const PENDING_FIELDS = ["username", "password", "stage", "signupSeen", "birthdayDone"];
const MAX_BATCH = 50; // most accounts one "Create" run can make
const MAX_LOGIN_BATCH = 200; // most accounts one run of logins with user:pass can take
const NEXT_WAIT_MS = 5000; // after an account of a batch was saved, its tab waits this long, then goes to the signup page
const MAX_HOPS = 5; // times the tab of an "opening" signup is sent back to the signup page
const HOP_GAP_MS = 400; // least time between two of those trips (two reports about the same page count once)
const LOAD_STUCK_MS = 30000; // a tab still "loading" this long after its trip is sent there again
const WATCH_MS = 9000; // how long after a trip the worker looks at the tab again
const IDLE_MS = 25000; // an "opening" signup that did not move on for this long gets another trip (looked at every minute)
const STRAY_WINDOW_MS = 30000; // a login cookie that shows up this soon after an account was saved is that account's own
const MAX_OPEN = 30; // most account tabs one "Login" click opens
const OPEN_GAP_MS = 300; // pause between two of those tabs
const MAX_JAR = 40;
const ALL_TYPES = [
  "main_frame", "sub_frame", "stylesheet", "script", "image", "font", "object",
  "xmlhttprequest", "ping", "media", "websocket", "other"
];
// the site's Log out calls (they end the session on Roblox's side, which kills the saved cookie)
const LOGOUT_RE = "^https://[a-z]+\\.roblox\\.com/(v2/logout[^/?]*|authentication/logout)(\\?|$)";

// "Log out devices": Roblox's own "Log Out of All Other Sessions" button, pressed in the account's own tab. That button's
// call (below) ends the other sessions and hands this one a fresh login cookie, which the Set-Cookie capture keeps. The tab
// of such a run blocks every other Log out as usual: the same rule without that one call.
const DEV_PATH = "my/account#!/security";
const DEV_URL = "https://auth.roblox.com/v2/logoutfromallsessionsandreauthenticate";
const DEV_LOGOUT_RE = "^https://[a-z]+\\.roblox\\.com/(v2/logout(fromallsessions)?|authentication/logout)(\\?|$)";
const MAX_DEV = 50; // most accounts one run takes
const DEV_GAP_MS = 4000; // pause between two accounts
const DEV_TIMEOUT_MS = 120000; // an account that is not done by then is given up on (its tab stays open)
const DEV_ANSWER_MS = 45000; // longest wait for Roblox's answer once the pop-up was confirmed
const DEV_GRACE_MS = 9000; // a refusal counts only if no second try follows within this time (the site tries again after the token handshake)
const DEV_SETTLE_MS = 1500; // after a good answer the tab stays this long, so the page can finish what it does
const DEV_KEEP_TABS = 3; // tabs of failed accounts that stay open to look at
const DEV_STALE_MS = 10 * 60 * 1000; // a run nobody touched for this long (the browser was closed) is dropped
const PW_PATH = "my/account#!/info"; // "Change password" runs: the Account Info page of the settings
const PW_URL = "https://auth.roblox.com/v2/user/passwords/change";
const MAX_PW = 50;
const PW_MIN = 8;
const PW_MAX = 200;

// Session checks. One request per account, a few seconds apart, never faster than Roblox allows.
const CHECK_URL = "https://users.roblox.com/v1/users/authenticated";
const CHECK_HOST = "users.roblox.com";
const CHECK_RULE_ID = 1; // the tab rules use ids 2 and up
const CHECK_TICK = "n-check-tick";
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000; // an account is looked at again after a day...
const RETRY_MS = 60 * 60 * 1000; // ...or after an hour when Roblox gave no clear answer
const CHECK_PER_TICK = 10; // most accounts the daily round adds to the queue each minute
const CHECK_GAP_MS = [2500, 5500]; // pause between two requests (random in this range)
const OWN_ORIGIN = "chrome-extension://" + chrome.runtime.id;

let checking = null; // username whose check request is in the air
let checkHeaders = null; // set while it is: called once that request's headers have reached the listener below
let pumping = null; // the loop that works through the queue (one at a time)

let chain = Promise.resolve();
const locked = (fn) => {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
};

const store = {
  get: (keys) => chrome.storage.local.get(keys),
  set: (obj) => chrome.storage.local.set(obj),
  remove: (keys) => chrome.storage.local.remove(keys)
};

const findAcc = (accounts, username) =>
  accounts.find((a) => a.username.toLowerCase() === String(username).toLowerCase());

/* ---------- the browser's own cookie jar (incognito has a separate one) ---------- */

async function storeIdForTab(tabId) {
  if (tabId == null) return undefined;
  try {
    const stores = await chrome.cookies.getAllCookieStores();
    const match = stores.find((s) => s.tabIds.includes(tabId));
    return match ? match.id : undefined;
  } catch {
    return undefined;
  }
}

const jarDetails = (storeId) => {
  const d = { url: ROBLOX_URL, name: COOKIE_NAME };
  if (storeId) d.storeId = storeId;
  return d;
};

async function readCookie(storeId) {
  try {
    const c = await chrome.cookies.get(jarDetails(storeId));
    return c && c.value ? c.value : null;
  } catch {
    return null;
  }
}

// Takes the login cookies out of the browser's jar, every copy of them (Roblox can leave one per address), and gives
// back their values. `keep(value)` true leaves that one where it is. Nothing is logged out on Roblox's side.
async function clearLoginCookies(storeId, keep = () => false) {
  const gone = [];
  let list = [];
  try {
    list = await chrome.cookies.getAll({ domain: "roblox.com", name: COOKIE_NAME, ...(storeId ? { storeId } : {}) });
  } catch {
    return gone;
  }
  for (const c of list) {
    if (!c.value || keep(c.value)) continue;
    try {
      const host = String(c.domain).replace(/^\./, "");
      await chrome.cookies.remove({ url: `https://${host}${c.path || "/"}`, name: c.name, storeId: c.storeId });
      gone.push(c.value);
    } catch {}
  }
  return gone;
}

/* ---------- tab <-> account bindings ---------- */

const sess = {
  async get() {
    const s = await chrome.storage.session.get(["bindings", "nextSlot"]);
    return { bindings: s.bindings || {}, nextSlot: s.nextSlot || 1 };
  },
  set: (obj) => chrome.storage.session.set(obj)
};

// bytes allowed in a cookie value (no spaces, no ";"): anything else would make the header invalid
const validCookie = (c) => typeof c === "string" && /^[\x21-\x3A\x3C-\x7E]+$/.test(c);
const validName = (n) => /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(n);

function cookieHeader(acc) {
  const pairs = { ...(acc.jar || {}), [COOKIE_NAME]: acc.cookie };
  return Object.entries(pairs)
    .filter(([k, v]) => validName(k) && validCookie(v))
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

// Rule ids must be small positive integers (tab ids can be huge), so each binding gets a slot.
async function installRules(slot, tabId, acc, config, dev) {
  const tid = tabId | 0;
  const rules = [
    {
      id: slot * 2,
      priority: 1,
      condition: { tabIds: [tid], requestDomains: ["roblox.com"], resourceTypes: ALL_TYPES },
      action: {
        type: "modifyHeaders",
        requestHeaders: [{ header: "cookie", operation: "set", value: cookieHeader(acc) }],
        responseHeaders: [{ header: "set-cookie", operation: "remove" }]
      }
    }
  ];
  if (config.blockLogout !== false) {
    rules.push({
      id: slot * 2 + 1,
      priority: 2,
      condition: { tabIds: [tid], regexFilter: dev ? DEV_LOGOUT_RE : LOGOUT_RE, resourceTypes: ["xmlhttprequest", "main_frame", "sub_frame", "other", "ping"] },
      action: { type: "block" }
    });
  }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [slot * 2, slot * 2 + 1], addRules: rules });
}

const removeRules = (slot) => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [slot * 2, slot * 2 + 1] });

async function syncOpen(bindings) {
  const open = {};
  for (const b of Object.values(bindings)) open[b.username] = (open[b.username] || 0) + 1;
  await store.set({ open });
}

// `dev` marks the tab of a "Log out devices" run (its Log out blocking leaves that one button's call alone)
async function bind(tabId, username, dev = false) {
  const { accounts = [], config = {} } = await store.get(["accounts", "config"]);
  const acc = findAcc(accounts, username);
  if (!acc || !validCookie(acc.cookie)) return false;
  const s = await sess.get();
  const existing = s.bindings[tabId];
  const slot = existing ? existing.slot : s.nextSlot;
  const bindings = { ...s.bindings, [tabId]: { username: acc.username, slot, ...(dev ? { dev: true } : {}) } };
  await sess.set({ bindings, nextSlot: existing ? s.nextSlot : s.nextSlot + 1 });
  await installRules(slot, tabId, acc, config, dev);
  await syncOpen(bindings);
  return true;
}

async function unbind(tabId) {
  const s = await sess.get();
  const b = s.bindings[tabId];
  if (!b) return false;
  const bindings = { ...s.bindings };
  delete bindings[tabId];
  await sess.set({ bindings });
  try {
    await removeRules(b.slot);
  } catch {}
  await syncOpen(bindings);
  return true;
}

async function unbindUser(username) {
  const { bindings } = await sess.get();
  for (const [tabId, b] of Object.entries(bindings)) {
    if (b.username.toLowerCase() === String(username).toLowerCase()) await unbind(Number(tabId));
  }
}

async function refreshTabs(onlyUser) {
  const { accounts = [], config = {} } = await store.get(["accounts", "config"]);
  const { bindings } = await sess.get();
  for (const [tabId, b] of Object.entries(bindings)) {
    if (onlyUser && b.username.toLowerCase() !== onlyUser.toLowerCase()) continue;
    const acc = findAcc(accounts, b.username);
    if (acc && validCookie(acc.cookie)) {
      try {
        await installRules(b.slot, Number(tabId), acc, config, !!b.dev);
      } catch {}
    }
  }
}

/* ---------- cookies the site sends to a bound tab ---------- */

function parseSetCookie(line) {
  const [nameValue, ...attrs] = String(line).split(";");
  const i = nameValue.indexOf("=");
  if (i <= 0) return null;
  const name = nameValue.slice(0, i).trim();
  const value = nameValue.slice(i + 1).trim();
  let dead = value === "";
  for (const a of attrs) {
    const j = a.indexOf("=");
    const key = (j < 0 ? a : a.slice(0, j)).trim().toLowerCase();
    const val = j < 0 ? "" : a.slice(j + 1).trim();
    if (key === "max-age" && Number(val) <= 0) dead = true;
    if (key === "expires") {
      const t = Date.parse(val);
      if (!Number.isNaN(t) && t <= Date.now()) dead = true;
    }
  }
  return { name, value, dead };
}

// Keeps what the site sent (Set-Cookie lines) for the account, instead of the browser's own cookie jar.
async function absorbAcc(username, lines) {
  const { accounts = [] } = await store.get("accounts");
  const acc = findAcc(accounts, username);
  if (!acc) return;
  let changed = false;
  for (const line of lines) {
    const c = parseSetCookie(line);
    if (!c) continue;
    if (c.name === COOKIE_NAME) {
      if (c.dead) {
        if (!acc.loggedOut) {
          acc.loggedOut = true; // the session was ended (a Log out, or Roblox expired it)
          changed = true;
        }
      } else if (c.value !== acc.cookie || acc.loggedOut) {
        acc.cookie = c.value;
        acc.loggedOut = false;
        changed = true;
      }
    } else {
      acc.jar = acc.jar || {};
      if (c.dead) {
        if (c.name in acc.jar) {
          delete acc.jar[c.name];
          changed = true;
        }
      } else if (acc.jar[c.name] !== c.value && (c.name in acc.jar || Object.keys(acc.jar).length < MAX_JAR)) {
        acc.jar[c.name] = c.value;
        changed = true;
      }
    }
  }
  if (!changed) return;
  await store.set({ accounts });
  await refreshTabs(acc.username);
}

async function absorb(tabId, lines) {
  const { bindings } = await sess.get();
  const b = bindings[tabId];
  if (b) await absorbAcc(b.username, lines);
  else await takeReissue(tabId, lines); // the tab of a batch's next signup (not bound to an account)
}

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    if (!d.responseHeaders) return;
    const lines = d.responseHeaders.filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
    if (d.tabId < 0 && checking && d.url === CHECK_URL && (!d.initiator || d.initiator === OWN_ORIGIN)) {
      // this worker's own session check: a new login cookie in the answer belongs to the account being checked
      const who = checking;
      if (lines.length) locked(() => absorbAcc(who, lines)).catch(() => {});
      if (checkHeaders) checkHeaders(); // ask() waits for this: the headers and the answer itself reach the worker separately
      return;
    }
    if (!lines.length) return;
    if (d.tabId >= 0) locked(() => absorb(d.tabId, lines)).catch(() => {});
  },
  { urls: ["https://*.roblox.com/*"] },
  ["responseHeaders", "extraHeaders"]
);

/* ---------- is the saved login still alive? ---------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lower = (s) => String(s).toLowerCase();

// Adds the account's cookies to this worker's own request (and keeps the answer's Set-Cookie out of the
// browser's jar). It matches nothing but that one request: not a tab, not another address.
const checkRule = (header) => ({
  id: CHECK_RULE_ID,
  priority: 1,
  condition: {
    tabIds: [-1],
    initiatorDomains: [chrome.runtime.id],
    requestDomains: [CHECK_HOST],
    urlFilter: "|" + CHECK_URL + "|",
    resourceTypes: ["xmlhttprequest"]
  },
  action: {
    type: "modifyHeaders",
    requestHeaders: [{ header: "cookie", operation: "set", value: header }],
    responseHeaders: [{ header: "set-cookie", operation: "remove" }]
  }
});

// One request for one account: { status, cookie } (status 0 = no answer), or null when the account is gone.
// One request at a time goes out with a borrowed cookie (the session check, the "who is this" look at a new login): they
// share one rule, so they take turns. (Never taken inside locked(): the gate comes first, then the lock.)
let gate = Promise.resolve();
function gated(fn) {
  const run = gate.then(fn);
  gate = run.then(
    () => {},
    () => {}
  );
  return run;
}

async function ask(username) {
  return gated(() => askInner(username));
}

async function askInner(username) {
  const cookie = await locked(async () => {
    const { accounts = [] } = await store.get("accounts");
    const acc = findAcc(accounts, username);
    if (!acc || !validCookie(acc.cookie)) return null;
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [CHECK_RULE_ID],
      addRules: [checkRule(cookieHeader(acc))]
    });
    checking = acc.username;
    return acc.cookie;
  });
  if (!cookie) return null;
  let status = 0;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  const headersSeen = new Promise((resolve) => (checkHeaders = resolve));
  try {
    status = (await fetch(CHECK_URL, { credentials: "omit", cache: "no-store", signal: ctl.signal })).status;
    // The answer can reach this worker before the listener has seen its headers (a new login cookie is in them): wait for
    // them, or the account's new cookie would be dropped.
    await Promise.race([headersSeen, sleep(2000)]);
  } catch {
    status = 0; // offline, timed out...
  } finally {
    clearTimeout(timer);
    checking = null;
    checkHeaders = null;
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [CHECK_RULE_ID] }).catch(() => {});
  }
  return { status, cookie };
}

// Writes down what Roblox answered: 200 = alive, 401 = the login ended, 429 = slow down, anything else = unclear.
// Runs inside the lock.
async function applyResult(username, r) {
  const { accounts = [], checkQueue = [], checkBackoff } = await store.get(["accounts", "checkQueue", "checkBackoff"]);
  const acc = findAcc(accounts, username);
  const now = Date.now();
  const patch = { checkQueue: checkQueue.filter((u) => lower(u) !== lower(username)) };
  let outcome = "unclear";
  if (r.status === 429) {
    const n = (checkBackoff && checkBackoff.n) || 0;
    patch.checkQueue = checkQueue; // it stays queued and goes again after the pause
    patch.checkBackoff = { until: now + Math.min(15 * 60 * 1000 * 2 ** n, 4 * 60 * 60 * 1000), n: n + 1 };
    outcome = "limited";
  } else if (acc && (r.status === 200 || r.status === 401)) {
    patch.checkBackoff = null;
    if (r.status === 200) {
      acc.loggedOut = false;
      acc.checkedAt = now;
      delete acc.checkNote;
      patch.accounts = accounts;
      outcome = "alive";
    } else if (acc.cookie === r.cookie) {
      acc.loggedOut = true;
      acc.checkedAt = now;
      delete acc.checkNote;
      patch.accounts = accounts;
      outcome = "ended";
    } else {
      outcome = "changed"; // a newer cookie arrived while the request was out: the next round looks again
    }
  } else if (acc) {
    acc.checkedAt = now;
    acc.checkNote = r.status ? `HTTP ${r.status}` : "no answer";
    patch.accounts = accounts;
  }
  await store.set(patch);
  return outcome;
}

async function checkAccount(username) {
  let r;
  try {
    r = await ask(username);
    if (r && r.status === 401) {
      await sleep(3000); // a second look before calling a login dead
      r = (await ask(username)) || r;
    }
  } catch {
    r = { status: 0, cookie: null };
  }
  if (!r) {
    await locked(async () => {
      const { checkQueue = [] } = await store.get("checkQueue");
      await store.set({ checkQueue: checkQueue.filter((u) => lower(u) !== lower(username)) });
    });
    return "skip";
  }
  return locked(() => applyResult(username, r));
}

// Inside the lock. `front` puts the names first in line (a single account the person asked about).
async function enqueue(names, front) {
  const { checkQueue = [] } = await store.get("checkQueue");
  const want = new Set(names.map(lower));
  const have = new Set(checkQueue.map(lower));
  const rest = checkQueue.filter((u) => !want.has(lower(u)));
  const next = front ? [...names, ...rest] : [...checkQueue, ...names.filter((n) => !have.has(lower(n)))];
  await store.set({ checkQueue: next });
  return next.length;
}

// Inside the lock. The daily round: the accounts that are due, oldest first, a few at a time.
async function enqueueDue() {
  const { config = {}, accounts = [], checkQueue = [] } = await store.get(["config", "accounts", "checkQueue"]);
  if (config.autoCheck === false) return checkQueue.length;
  const now = Date.now();
  const queued = new Set(checkQueue.map(lower));
  const due = accounts
    .filter(
      (a) =>
        validCookie(a.cookie) &&
        !queued.has(lower(a.username)) &&
        now - (a.checkedAt || 0) >= (a.checkNote ? RETRY_MS : CHECK_EVERY_MS)
    )
    .sort((a, b) => (a.checkedAt || 0) - (b.checkedAt || 0))
    .slice(0, Math.max(0, CHECK_PER_TICK - checkQueue.length))
    .map((a) => a.username);
  if (due.length) await store.set({ checkQueue: [...checkQueue, ...due] });
  return checkQueue.length + due.length;
}

const nextInQueue = () =>
  locked(async () => {
    const { checkQueue = [], checkBackoff } = await store.get(["checkQueue", "checkBackoff"]);
    return checkBackoff && checkBackoff.until > Date.now() ? null : checkQueue[0] || null;
  });

async function pauseInfo() {
  const { checkBackoff } = await store.get("checkBackoff");
  return checkBackoff && checkBackoff.until > Date.now() ? { pausedUntil: checkBackoff.until } : {};
}

async function runPump(budgetMs) {
  const t0 = Date.now();
  let wait = false; // pause before the next request, unless the last one never left
  while (Date.now() - t0 < budgetMs) {
    const next = await nextInQueue();
    if (!next) return;
    if (wait) await sleep(CHECK_GAP_MS[0] + Math.random() * (CHECK_GAP_MS[1] - CHECK_GAP_MS[0]));
    const outcome = await checkAccount(next);
    if (outcome === "limited") return;
    wait = outcome !== "skip";
  }
}

function pump(budgetMs = Infinity) {
  if (!pumping) {
    pumping = runPump(budgetMs).finally(() => {
      pumping = null;
    });
  }
  return pumping;
}

// Every minute: add what is due to the queue, then work through it. (The browser may stop this worker at any
// time; the queue is saved, so the next tick simply carries on.)
async function tick() {
  await locked(endStaleBatch).catch(() => {}); // also while a round of checks is running
  devResume().catch(() => {}); // a "Log out devices" run left behind by a stopped worker
  if (pumping) return;
  const waiting = await locked(enqueueDue);
  if (waiting) await pump(4 * 60 * 1000);
}

// a worker that was stopped in the middle of a check can leave its temporary rule behind
chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [CHECK_RULE_ID] }).catch(() => {});
chrome.alarms.get(CHECK_TICK).then((a) => {
  if (!a) chrome.alarms.create(CHECK_TICK, { delayInMinutes: 1, periodInMinutes: 1 });
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === CHECK_TICK) tick().catch(() => {});
});

/* ---------- several accounts in a row ---------- */

const validCred = (c) =>
  !!c &&
  typeof c.username === "string" && /^[A-Za-z0-9_]{3,20}$/.test(c.username) &&
  typeof c.password === "string" && c.password.length >= 1 && c.password.length <= 200 &&
  (c.birthday == null || /^\d{4}-\d{2}-\d{2}$/.test(c.birthday));

// Inside the lock. Ends the batch and keeps a short note of how it went (the Create tab shows it).
async function endBatch(batch, why) {
  await store.remove("batch");
  await store.set({
    lastBatch: {
      total: batch.total,
      done: batch.done,
      why,
      at: Date.now(),
      ...(batch.skipped ? { skipped: batch.skipped } : {}),
      ...(batch.mode === "login" ? { mode: "login" } : {})
    }
  });
}

// A batch goes on only while the signup in front of the person moves along: with no signup open, or one left unfinished
// for too long, it ends. (The signup itself is dropped after the same time, see trySave.) A signup that is still
// "opening" after a while is sent to the signup page once more, in case nothing else did.
// Inside the lock.
async function endStaleBatch() {
  const { batch, pending } = await store.get(["batch", "pending"]);
  if (!batch) return;
  if (!pending || pending.batchId !== batch.id) return endBatch(batch, "stopped");
  if (Date.now() - pending.startedAt > PENDING_TTL_MS) {
    await store.remove("pending");
    await endBatch(batch, "timeout");
    return;
  }
  if (pending.stage === "opening" && pending.goAt && !pending.sentAt) {
    if (Date.now() >= pending.goAt) await firstTrip(pending.id); // its timer was lost with a stopped worker
    return;
  }
  if (pending.stage === "opening" && Date.now() - Math.max(pending.hopAt || 0, pending.startedAt) > IDLE_MS) {
    await sendBack(pending.id);
  }
}

/* ---------- the signup page, for each account of a batch ---------- */

// The pages that count as "the signup page" (the same rule as SIGNUP_PATH in content.js).
const SIGNUP_PATH = /^\/(?:(?:createaccount|signup|register)(?:\/.*)?)?$/i;
function onSignupUrl(url) {
  try {
    return SIGNUP_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

// Inside the lock. Takes the logins this extension already holds (every saved account's) out of the window the next
// signup runs in: signup only works signed out, and a signed-in window sends /CreateAccount on to the home page.
// Nothing is logged out on Roblox's side, and any other login in the window is somebody's own and stays.
async function clearSavedLogins(storeId) {
  const { accounts = [] } = await store.get("accounts");
  const mine = new Set(accounts.map((a) => a.cookie).filter(Boolean));
  return (await clearLoginCookies(storeId, (v) => !mine.has(v))).length;
}

// The pages that count as "the login page" (the same rule as LOGIN_PATH in content.js).
const LOGIN_PATH = /^\/(?:new)?login\/?$/i;
function onLoginUrl(url) {
  try {
    return LOGIN_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

// Which page a signup starts on: the one the "Signup page" setting names (roblox.com/CreateAccount unless changed), or the
// other one once the birthday could not be set on the first (pending.page, see otherPage below). A login with user:pass
// (pending.mode "login") always starts on the login page.
async function signupUrl(pending) {
  if (pending && pending.mode === "login") return LOGIN_URL;
  let page = pending && pending.page;
  if (!page) {
    const { config } = await store.get("config");
    page = config && config.signupPage;
  }
  return page === "home" ? HOME_SIGNUP_URL : SIGNUP_URL;
}

// Inside the lock. Points the signup's tab at the signup page (a new tab if that one is gone). False if neither works.
async function gotoSignup(pending) {
  const url = await signupUrl(pending);
  if (pending.tabId != null) {
    try {
      await chrome.tabs.update(pending.tabId, { url });
      return true;
    } catch {} // the tab was closed meanwhile
  }
  try {
    pending.tabId = (await chrome.tabs.create({ url, active: true })).id;
    await store.set({ pending });
    return true;
  } catch {
    return false;
  }
}

// Inside the lock. Sends the tab of an "opening" signup to the signup page (again): after it moved on to some other page
// by itself (the site goes to its home page after a signup), or when nothing happened for a while. `pageLoadedAt` is
// given when a page reports about itself: a trip that left after that page loaded already took care of it. Gives back
// "sent", "soon" (a trip just left), "gaveUp" (MAX_HOPS trips and still not there) or "none".
async function sendBack(id, pageLoadedAt) {
  const { pending, batch } = await store.get(["pending", "batch"]);
  if (!pending || pending.id !== id || pending.stage !== "opening") return "none";
  if (pending.goAt && !pending.sentAt) return "soon"; // still in the few seconds' wait: its first trip is coming anyway
  const now = Date.now();
  if (now - (pending.hopAt || 0) < HOP_GAP_MS) return "soon";
  if (Number.isFinite(pageLoadedAt) && (pending.hopAt || 0) >= pageLoadedAt) return "soon";
  if ((pending.hops || 0) >= MAX_HOPS) {
    if (!pending.gaveUp) {
      pending.gaveUp = true;
      pending.signedIn = !!(await readCookie(pending.storeId)); // what the panel says depends on whether a login is in the way
      await store.set({ pending });
    }
    return "gaveUp";
  }
  await clearSavedLogins(pending.storeId);
  pending.hops = (pending.hops || 0) + 1;
  pending.hopAt = now;
  await store.set({ pending });
  if (!(await gotoSignup(pending))) {
    await store.remove("pending");
    if (batch) await endBatch(batch, "tab");
    return "none";
  }
  watch(pending.id, pending.hops);
  return "sent";
}

// The first trip of a signup that waited its turn (NEXT_WAIT_MS after the account before it was saved): the tab goes to
// the signup page. The wait lets the page that was open settle first (a signup page that goes on to the home page by
// itself would otherwise take the tab off the trip). Inside the lock.
async function firstTrip(id) {
  const { pending, batch } = await store.get(["pending", "batch"]);
  if (!pending || pending.id !== id || pending.stage !== "opening" || !pending.goAt || pending.sentAt) return;
  if (Date.now() < pending.goAt - 100) return;
  await clearSavedLogins(pending.storeId); // a login handed out again during the wait would bounce the signup page
  pending.sentAt = Date.now(); // pages that loaded before this are not the signup page (see tick() in content.js)
  await store.set({ pending });
  if (!(await gotoSignup(pending))) {
    await store.remove("pending");
    if (batch) await endBatch(batch, "tab");
    return;
  }
  watch(pending.id, 0);
}

// If this worker is stopped before the timer fires, the one-minute tick does the same, see endStaleBatch.
function tripLater(id, ms) {
  setTimeout(() => {
    locked(() => firstTrip(id)).catch(() => {});
  }, ms + 50);
}

// A little later: still "opening" and nothing moved? Then the tab gets another trip (unless its page is still loading).
// If this worker is stopped before the timer fires, the one-minute tick does the same, see endStaleBatch.
function watch(id, hops) {
  setTimeout(() => {
    locked(async () => {
      const { pending } = await store.get("pending");
      if (!pending || pending.id !== id || pending.stage !== "opening" || (pending.hops || 0) !== hops) return;
      let tab = null;
      try {
        tab = await chrome.tabs.get(pending.tabId);
      } catch {}
      if (tab && tab.status === "loading" && Date.now() - (pending.hopAt || pending.sentAt || pending.startedAt) < LOAD_STUCK_MS) return watch(id, hops); // a slow page: give it time (but not forever)
      await sendBack(id);
    }).catch(() => {});
  }, WATCH_MS);
}

// Inside the lock. The site sent a login cookie to the tab of the next signup while that signup is still "opening", so
// before anything was typed: it is the login of the account that was just saved, handed out again. The new value is
// kept for that account (a cookie only counts as this when the answer went to this very tab, right after the signup),
// and it leaves the browser's jar like the first copy did.
async function takeReissue(tabId, lines) {
  const { pending } = await store.get("pending");
  if (!pending || pending.stage !== "opening" || pending.tabId !== tabId || !pending.prevUser) return;
  if (Date.now() - pending.startedAt > STRAY_WINDOW_MS) return;
  const logins = lines.filter((l) => {
    const c = parseSetCookie(l);
    return c && c.name === COOKIE_NAME && !c.dead;
  });
  if (logins.length) await absorbAcc(pending.prevUser, logins);
  await clearSavedLogins(pending.storeId);
}

// Inside the lock. A login cookie landed in the jar while the next signup is still "opening": if it is one of the saved
// logins (say, the one just re-issued, see takeReissue) it goes again; any other is somebody's own and stays.
async function dropStray(cookie) {
  const { pending } = await store.get("pending");
  if (!pending || pending.stage !== "opening" || !pending.prevUser) return;
  if (pending.storeId && cookie.storeId && pending.storeId !== cookie.storeId) return;
  await clearSavedLogins(pending.storeId);
}

// Inside the lock. An account of a batch was saved (or, with `skipped`, given up on by the person): count it, then either
// finish the batch or, NEXT_WAIT_MS later, send the same tab on to the signup page (roblox.com/CreateAccount; the login
// page for a batch of logins) for the next one. True when the next one was opened. Nothing here goes ahead of the person:
// the next account only starts after this one was saved or skipped, and every signup / login still needs its own CAPTCHA
// solved.
async function nextInBatch(batch, prev, prevCookie, storeId, skipped = false) {
  if (skipped) batch.skipped = (batch.skipped || 0) + 1;
  else batch.done += 1;
  if (!batch.queue.length) {
    await endBatch(batch, "finished");
    return false;
  }
  const [creds, ...rest] = batch.queue;
  const pending = {
    id: crypto.randomUUID(),
    username: creds.username,
    password: creds.password,
    ...(creds.birthday ? { birthday: creds.birthday } : {}),
    ...(batch.tag ? { tag: batch.tag } : {}),
    cookieBefore: prevCookie, // the login just saved can never count as the next one
    storeId,
    tabId: prev.tabId,
    batchId: batch.id,
    ...(batch.mode === "login" ? { mode: "login" } : {}),
    stage: "opening", // the page that loads after this takes it over (see tick() in content.js)
    startedAt: Date.now(),
    signupSeen: false,
    birthdayDone: false,
    hops: 0,
    goAt: Date.now() + NEXT_WAIT_MS // the tab goes to the signup page then (firstTrip)
  };
  if (!skipped) pending.prevUser = prev.username; // whose login a new login cookie in this tab is, until this signup is filled in
  // signup only works signed out: the saved account lives in this extension, so its login leaves the browser. If one is
  // still there after that, stop rather than guess.
  await clearSavedLogins(storeId);
  if (await readCookie(storeId)) {
    await endBatch(batch, "signedin");
    return false;
  }
  batch.queue = rest;
  await store.set({ batch, pending }); // stored before the page loads, so the new page finds it
  tripLater(pending.id, NEXT_WAIT_MS);
  return true;
}

/* ---------- saving a new account ---------- */

async function commit(pending, cookie, storeId = pending.storeId) {
  const { accounts = [] } = await store.get("accounts");
  const { batch: saved } = pending.batchId ? await store.get("batch") : {};
  const batch = saved && saved.id === pending.batchId ? saved : null; // the batch this signup belongs to
  const account = {
    username: pending.username,
    password: pending.password,
    cookie,
    jar: {},
    source: pending.mode === "login" ? "added" : "created",
    createdAt: Date.now(),
    ...(pending.birthday ? { birthday: pending.birthday } : {}),
    ...(pending.tag ? { tag: pending.tag } : {})
  };
  const key = account.username.toLowerCase();
  if (!account.tag) {
    const old = accounts.find((a) => a.username.toLowerCase() === key && a.tag);
    if (old) account.tag = old.tag; // a renewed login keeps its group
  }
  if (accounts.some((a) => a.username.toLowerCase() === key && a.hidden)) account.hidden = true; // stays hidden when its login is renewed
  const next = [account, ...accounts.filter((a) => a.username.toLowerCase() !== key)];
  await store.set({
    accounts: next,
    lastSaved: { username: account.username, at: Date.now(), ...(batch ? { n: batch.done + 1, of: batch.total } : {}) }
  });
  await store.remove("pending");

  // The login now lives in this extension, not in the browser's own cookie jar. Removing the local
  // cookie does not log anything out on Roblox's side; the tab that signed up becomes the account's tab.
  try {
    const cur = await chrome.cookies.get(jarDetails(storeId));
    if (cur && cur.value === cookie) await chrome.cookies.remove(jarDetails(storeId));
  } catch {}
  // in a batch the tab goes on to the next signup instead (the last account's tab is kept as usual)
  if (batch && (await nextInBatch(batch, pending, cookie, storeId))) return account;
  if (pending.tabId != null && (await bind(pending.tabId, account.username))) {
    try {
      // The login left the browser's cookie jar a moment ago, so a page that loaded in between may have been shown signed out
      // (Roblox then sends it to its landing page, roblox.com/?nu=true). The tab goes to the home page signed in as the
      // account: a reload when it is on the home page already, an explicit trip to it otherwise.
      const tab = await chrome.tabs.get(pending.tabId);
      if (/^https:\/\/www\.roblox\.com\/home(?:[/?#]|$)/.test(tab.url || tab.pendingUrl || "")) await chrome.tabs.reload(pending.tabId);
      else await chrome.tabs.update(pending.tabId, { url: ROBLOX_URL + "home" });
    } catch {}
  }
  return account;
}

// Asks Roblox who a login cookie belongs to: { status, name }. 200 with a name = that account; 401/403 = not a login (yet).
async function whoIs(cookie) {
  return gated(async () => {
    await locked(() => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [CHECK_RULE_ID], addRules: [checkRule(cookieHeader({ cookie }))] }));
    let status = 0;
    let name = "";
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const res = await fetch(CHECK_URL, { credentials: "omit", cache: "no-store", signal: ctl.signal });
      status = res.status;
      if (status === 200) {
        try {
          const j = await res.json();
          name = String((j && (j.name || j.displayName)) || "");
        } catch {}
      }
    } catch {
      status = 0; // offline, timed out...
    } finally {
      clearTimeout(timer);
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [CHECK_RULE_ID] }).catch(() => {});
    }
    return { status, name };
  });
}

// A login with user:pass is saved only after Roblox itself says the new cookie is that account's: a cookie that is not a
// login (yet), or one that belongs to another account (the one before it, handed out again), is not taken for it.
const VERIFY_RETRY_MS = 4000;
const verifyMemo = new Map(); // cookie -> { at, state: "run" | "wait" | "other" | "ok" }
function startVerify(id, cookie) {
  const m = verifyMemo.get(cookie);
  const now = Date.now();
  if (m && (m.state === "run" || m.state === "other" || m.state === "ok" || now - m.at < VERIFY_RETRY_MS)) return;
  verifyMemo.set(cookie, { at: now, state: "run" });
  if (verifyMemo.size > 30) verifyMemo.delete(verifyMemo.keys().next().value);
  (async () => {
    const r = await whoIs(cookie);
    let state = "wait";
    await locked(async () => {
      const { pending } = await store.get("pending");
      if (!pending || pending.id !== id || pending.stage !== "submitted") return;
      const known = r.status === 200 && r.name;
      if (known && lower(r.name) !== lower(pending.username)) {
        state = "other";
        return;
      }
      const notYet = r.status === 401 || r.status === 403;
      if (notYet) return;
      state = "ok"; // this account's login, or Roblox could not be asked (offline, slowed down): the old rule applies
      pending.vfy = cookie;
      await store.set({ pending });
      await trySave(cookie, pending.storeId);
    });
    verifyMemo.set(cookie, { at: Date.now(), state });
  })().catch(() => verifyMemo.delete(cookie));
}

// Saves only when the signup was submitted AND the login cookie is new (different from the one
// there when the signup started) AND it comes from the same cookie store.
async function trySave(cookie, storeId) {
  const { pending } = await store.get("pending");
  if (!pending) return null;
  if (Date.now() - pending.startedAt > PENDING_TTL_MS) {
    await store.remove("pending");
    return null;
  }
  // a new login cookie while the form was being filled also means it went through (the page may have been sent by Enter
  // or by the person's own click, which the panel did not see); login mode is still checked by the identity check below
  if (pending.stage !== "submitted" && pending.stage !== "filling") return null;
  if (!cookie || cookie === pending.cookieBefore) return null;
  if (pending.storeId && storeId && pending.storeId !== storeId) return null;
  if (pending.mode === "login" && pending.vfy !== cookie) {
    startVerify(pending.id, cookie);
    return null;
  }
  return commit(pending, cookie, storeId || pending.storeId);
}

/* ---------- import / export parsing ---------- */

// "user:pass:cookie". The cookie itself contains colons, and so might a password, so when the
// cookie marker is present the line is split around it instead of on a fixed colon count.
function parseLines(text) {
  const accounts = [];
  let skipped = 0;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let head = line;
    let cookie = "";
    const m = line.indexOf(COOKIE_MARK);
    if (m >= 0) {
      head = line.slice(0, m).replace(/:$/, "");
      cookie = line.slice(m).trim();
    }
    const i = head.indexOf(":");
    if (i <= 0) {
      skipped++;
      continue;
    }
    const username = head.slice(0, i).trim();
    let password = head.slice(i + 1);
    if (m < 0) {
      const j = password.indexOf(":");
      if (j >= 0) {
        cookie = password.slice(j + 1).trim();
        password = password.slice(0, j);
      }
    }
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username) || !password) {
      skipped++;
      continue;
    }
    accounts.push({ username, password, cookie, jar: {}, source: "imported", createdAt: Date.now() });
  }
  return { accounts, skipped };
}

/* ---------- message handlers ---------- */

const handlers = {
  // `count` accounts in a row: `queue` holds the credentials of the ones after the first (made by the page).
  async begin(msg, tabId) {
    const total = msg.count == null ? 1 : msg.count;
    const most = msg.mode === "login" ? MAX_LOGIN_BATCH : MAX_BATCH;
    if (!Number.isInteger(total) || total < 1 || total > most) return { error: `Pick from 1 to ${most} accounts.` };
    const queue = Array.isArray(msg.queue) ? msg.queue : [];
    if (queue.length !== total - 1 || !queue.every(validCred)) return { error: "Couldn't set up the batch." };
    if (msg.birthday != null && !/^\d{4}-\d{2}-\d{2}$/.test(msg.birthday)) return { error: "Couldn't set up the batch." };
    const tag = typeof msg.tag === "string" ? msg.tag.trim().slice(0, 24) : "";
    const storeId = await storeIdForTab(tabId);
    const cookieBefore = await readCookie(storeId);
    if (cookieBefore && !msg.force) return { needsConfirm: true };
    const batch =
      total > 1
        ? {
            id: crypto.randomUUID(),
            total,
            done: 0,
            ...(msg.mode === "login" ? { mode: "login" } : {}), // a batch of logins with user:pass: every account goes through the login page
            ...(tag ? { tag } : {}),
            queue: queue.map((c) => ({ username: c.username, password: c.password, ...(c.birthday ? { birthday: c.birthday } : {}) }))
          }
        : null;
    await store.set({
      pending: {
        id: crypto.randomUUID(),
        username: String(msg.username),
        password: String(msg.password),
        ...(msg.birthday ? { birthday: msg.birthday } : {}),
        ...(tag ? { tag } : {}),
        cookieBefore,
        storeId,
        tabId,
        ...(batch ? { batchId: batch.id } : {}),
        ...(msg.mode === "login" ? { mode: "login" } : {}),
        stage: "filling",
        startedAt: Date.now(),
        signupSeen: false,
        birthdayDone: false
      },
      ...(batch ? { batch } : {})
    });
    await store.remove(batch ? ["lastBatch"] : ["batch", "lastBatch"]);
    return { ok: true };
  },

  async update(msg) {
    const { pending } = await store.get("pending");
    if (!pending || pending.id !== msg.id) return { ok: false };
    for (const key of PENDING_FIELDS) if (msg.patch && key in msg.patch) pending[key] = msg.patch[key];
    await store.set({ pending });
    return { ok: true };
  },

  // The next signup of a batch was sent to the signup page, but the page the tab had open moved on by itself afterwards
  // (the site goes to its home page after a signup) and won. That page asks to be sent back. Only the signup's own
  // tab can ask, only while the signup is still "opening", and only a few times. (The worker also notices this by
  // itself, see the tabs.onUpdated listener; whichever comes first does it, the other one finds it done.)
  async hopAgain(msg, tabId) {
    const { pending } = await store.get("pending");
    if (!pending || pending.id !== msg.id || pending.stage !== "opening" || tabId == null || pending.tabId !== tabId) return { ok: false };
    const r = await sendBack(pending.id, msg.loadedAt);
    return { ok: r === "sent", gaveUp: r === "gaveUp" };
  },

  // The birthday would not go in on the signup page this signup is on: its tab goes to the other one (roblox.com/CreateAccount
  // <-> roblox.com) and the form is filled in there. Once per signup, only for the signup's own tab, and only while filling.
  async otherPage(msg, tabId) {
    const { pending } = await store.get("pending");
    if (!pending || pending.id !== msg.id || pending.stage !== "filling" || pending.mode === "login" || pending.altTried) return { ok: false };
    if (tabId == null || pending.tabId !== tabId) return { ok: false };
    const next = (await signupUrl(pending)) === HOME_SIGNUP_URL ? "createaccount" : "home";
    pending.page = next;
    pending.altTried = true;
    await store.set({ pending });
    try {
      await chrome.tabs.update(tabId, { url: next === "home" ? HOME_SIGNUP_URL : SIGNUP_URL });
    } catch {
      return { ok: false };
    }
    return { ok: true, page: next };
  },

  // "Open signup page" on the panel: another go from the start, from whichever tab the button was pressed in.
  async goSignup(msg, tabId) {
    const { pending } = await store.get("pending");
    if (!pending || pending.id !== msg.id || pending.stage !== "opening") return { ok: false };
    if (tabId != null) {
      pending.tabId = tabId;
      pending.storeId = (await storeIdForTab(tabId)) || pending.storeId;
    }
    pending.hops = 0;
    pending.hopAt = 0;
    delete pending.goAt; // the button does not wait
    delete pending.gaveUp;
    delete pending.signedIn;
    await store.set({ pending });
    // After a "this window is signed in" stop, the person said to go on: every login cookie leaves this window (the
    // saved accounts keep theirs, and nothing is logged out on Roblox's side).
    if (msg.force) await clearLoginCookies(pending.storeId);
    return { ok: (await sendBack(pending.id)) === "sent" };
  },

  async cancel() {
    const { batch } = await store.get("batch");
    await store.remove("pending");
    if (batch) await endBatch(batch, "stopped"); // "Stop" ends the whole batch, not just this signup
    return { ok: true };
  },

  // "Skip" on the card of a batch: this account is given up on (a wrong password, a CAPTCHA that won't go...) and the next
  // one of the batch starts. Only while there is a next one; the last account has Stop.
  async skip(msg) {
    const { pending, batch } = await store.get(["pending", "batch"]);
    if (!pending || pending.id !== msg.id || !batch || pending.batchId !== batch.id || !batch.queue.length) return { ok: false };
    await store.remove("pending");
    return { ok: await nextInBatch(batch, pending, await readCookie(pending.storeId), pending.storeId, true) };
  },

  async check(msg, tabId) {
    const storeId = await storeIdForTab(tabId);
    return { saved: await trySave(await readCookie(storeId), storeId) };
  },

  // "Save now": take the cookie of this window as it is, for the signup in progress.
  async forceSave(msg, tabId) {
    const { pending } = await store.get("pending");
    if (!pending) return { error: "Nothing is waiting to be saved." };
    const storeId = await storeIdForTab(tabId);
    const cookie = await readCookie(storeId);
    if (!cookie) return { error: "No Roblox login cookie found in this window yet." };
    return { saved: await commit({ ...pending, tabId }, cookie, storeId) };
  },

  async newSignupTab() {
    const { pending } = await store.get("pending");
    const tab = await chrome.tabs.create({ url: await signupUrl(pending), active: true });
    if (pending) {
      pending.tabId = tab.id;
      pending.storeId = (await storeIdForTab(tab.id)) || pending.storeId;
      await store.set({ pending });
    }
    return { ok: true };
  },

  async importLines(msg) {
    const { accounts: incoming, skipped } = parseLines(msg.text);
    const { accounts = [] } = await store.get("accounts");
    const old = new Map(accounts.map((a) => [a.username.toLowerCase(), a]));
    let added = 0;
    let updated = 0;
    const merged = [];
    const needLogin = []; // the imported accounts that have no cookie (user:pass only): the ones "Import & log in" logs in
    for (const a of incoming) {
      const prev = old.get(a.username.toLowerCase());
      if (prev) {
        updated++;
        old.delete(a.username.toLowerCase());
        const next = { ...prev, password: a.password, cookie: a.cookie || prev.cookie };
        if (a.cookie && a.cookie !== prev.cookie) {
          // a different login: forget what was known about the old one, and look at this one soon
          next.loggedOut = false;
          delete next.checkedAt;
          delete next.checkNote;
        }
        merged.push(next);
        if (!next.cookie && !needLogin.some((c) => lower(c.username) === lower(next.username))) needLogin.push({ username: next.username, password: next.password });
      } else {
        added++;
        merged.push(a);
        if (!a.cookie && !needLogin.some((c) => lower(c.username) === lower(a.username))) needLogin.push({ username: a.username, password: a.password });
      }
    }
    await store.set({ accounts: [...merged.reverse(), ...old.values()] });
    await refreshTabs();
    return { added, updated, skipped, needLogin };
  },

  // "Check all": every saved login gets looked at, one request at a time, a few seconds apart.
  async checkAll() {
    const { accounts = [] } = await store.get("accounts");
    const queued = await enqueue(accounts.filter((a) => validCookie(a.cookie)).map((a) => a.username));
    pump().catch(() => {});
    return { queued, ...(await pauseInfo()) };
  },

  async checkOne(msg) {
    const { accounts = [] } = await store.get("accounts");
    const acc = findAcc(accounts, msg.username);
    if (!acc || !validCookie(acc.cookie)) return { error: "No cookie saved for that account." };
    await enqueue([acc.username], true);
    pump().catch(() => {});
    return { ok: true, ...(await pauseInfo()) };
  },

  // "Check" on a selection: the chosen logins go to the front of the queue, one request at a time as always.
  async checkMany(msg) {
    const want = new Set((Array.isArray(msg.usernames) ? msg.usernames : []).map(lower));
    const { accounts = [] } = await store.get("accounts");
    const chosen = accounts.filter((a) => want.has(lower(a.username)));
    const usable = chosen.filter((a) => validCookie(a.cookie));
    if (usable.length) await enqueue(usable.map((a) => a.username), true);
    pump().catch(() => {});
    return { queued: usable.length, noCookie: chosen.length - usable.length, ...(await pauseInfo()) };
  },

  async remove(msg) {
    const { accounts = [] } = await store.get("accounts");
    await unbindUser(msg.username);
    const key = String(msg.username).toLowerCase();
    await store.set({ accounts: accounts.filter((a) => a.username.toLowerCase() !== key) });
    return { ok: true };
  },

  // "Delete" on a selection: one write for all of them.
  async removeMany(msg) {
    const drop = new Set((Array.isArray(msg.usernames) ? msg.usernames : []).map(lower));
    const { accounts = [], checkQueue = [] } = await store.get(["accounts", "checkQueue"]);
    const { bindings } = await sess.get();
    for (const [tabId, b] of Object.entries(bindings)) {
      if (drop.has(lower(b.username))) await unbind(Number(tabId));
    }
    const kept = accounts.filter((a) => !drop.has(lower(a.username)));
    await store.set({ accounts: kept, checkQueue: checkQueue.filter((u) => !drop.has(lower(u))) });
    return { ok: true, removed: accounts.length - kept.length };
  },

  // "Hide" / "Unhide" on a selection. A hidden account only leaves the list: it keeps its cookie, stays in exports,
  // and is still checked every day like the rest, so its session is looked after the same.
  async hideMany(msg) {
    const set = new Set((Array.isArray(msg.usernames) ? msg.usernames : []).map(lower));
    const hidden = !!msg.hidden;
    const { accounts = [] } = await store.get("accounts");
    let n = 0;
    for (const a of accounts) {
      if (set.has(lower(a.username)) && !!a.hidden !== hidden) {
        if (hidden) a.hidden = true;
        else delete a.hidden;
        n++;
      }
    }
    await store.set({ accounts });
    return { ok: true, changed: n };
  },

  // "Group" on a selection: a name puts the accounts in that group, an empty name takes them out of theirs
  async tagMany(msg) {
    const set = new Set((Array.isArray(msg.usernames) ? msg.usernames : []).map(lower));
    const tag = typeof msg.tag === "string" ? msg.tag.trim().slice(0, 24) : "";
    const { accounts = [] } = await store.get("accounts");
    let n = 0;
    for (const a of accounts) {
      if (!set.has(lower(a.username))) continue;
      if (tag) {
        if (a.tag !== tag) {
          a.tag = tag;
          n++;
        }
      } else if (a.tag) {
        delete a.tag;
        n++;
      }
    }
    await store.set({ accounts });
    return { ok: true, changed: n };
  },

  async clear() {
    const { bindings } = await sess.get();
    for (const tabId of Object.keys(bindings)) await unbind(Number(tabId));
    await store.set({ accounts: [], checkQueue: [] });
    return { ok: true };
  },

  async whoami(msg, tabId) {
    const { bindings } = await sess.get();
    const b = bindings[tabId];
    if (!b) return { username: null };
    const { accounts = [] } = await store.get("accounts");
    const acc = findAcc(accounts, b.username);
    return { username: b.username, loggedOut: !!(acc && acc.loggedOut) };
  },

  // A new tab for the account, signed in as it, next to the tabs of other accounts.
  async openAccount(msg) {
    return openTabFor(msg.username, true);
  },

  // "Login" on a selection: every chosen account gets its own tab, signed in as that account (the first in front, the
  // others behind it). The tabs open one after another after this call has answered, so nothing else waits for them.
  async openMany(msg) {
    const want = new Set((Array.isArray(msg.usernames) ? msg.usernames : []).map(lower));
    if (want.size > MAX_OPEN) return { error: `Tick at most ${MAX_OPEN} accounts to log in at once.` };
    const { accounts = [] } = await store.get("accounts");
    const chosen = accounts.filter((a) => want.has(lower(a.username)));
    const usable = chosen.filter((a) => validCookie(a.cookie));
    openInOrder(usable.map((a) => a.username)).catch(() => {});
    return { opening: usable.length, noCookie: chosen.length - usable.length };
  },

  // After a browser restart a restored tab remembers (in its own sessionStorage) who it was.
  async rebind(msg, tabId) {
    const { bindings } = await sess.get();
    if (bindings[tabId]) return { ok: true, already: true };
    return { ok: await bind(tabId, msg.username) };
  },

  // "Log out devices" on a selection: the ticked accounts, one after another, each in a tab of its own on Roblox's Security
  // page, where the page's own "Log Out of All Other Sessions" button is pressed. Only the OTHER sessions end; the saved
  // login stays signed in. Accounts with no cookie, or whose session already ended, are left out.
  async devStart(msg, tabId) {
    const kind = msg.kind === "pw" ? "pw" : "dev";
    const { devTask: old } = await store.get("devTask");
    if (old && Date.now() - (old.touchedAt || old.startedAt) <= DEV_STALE_MS) return { error: "A log-out or password run is already going. Stop it first." };
    const want = new Set((Array.isArray(msg.usernames) ? msg.usernames : []).map(lower));
    if (!want.size) return { error: "Tick some accounts first." };
    if (want.size > (kind === "pw" ? MAX_PW : MAX_DEV)) return { error: `Tick at most ${kind === "pw" ? MAX_PW : MAX_DEV} accounts for this.` };
    const { accounts = [] } = await store.get("accounts");
    const chosen = accounts.filter((a) => want.has(lower(a.username)));
    const withCookie = chosen.filter((a) => validCookie(a.cookie));
    const alive = withCookie.filter((a) => a.loggedOut !== true);
    const usable = kind === "pw" ? alive.filter((a) => a.password) : alive;
    if (!usable.length) {
      if (kind === "pw" && alive.length) return { error: "None of them has a password saved, and Roblox asks for the current one." };
      return { error: withCookie.length ? "Their sessions ended. Log them in again first." : "None of the ticked accounts has a cookie." };
    }
    let passes = null;
    if (kind === "pw") {
      passes = {};
      if (msg.passMode === "random") {
        for (const a of usable) passes[a.username] = randomPassword();
      } else {
        for (const a of usable) {
          if (!validNewPass(msg.password, a.username)) return { error: `The new password must be ${PW_MIN} to ${PW_MAX} characters, without spaces at the ends, and not the username.` };
          passes[a.username] = msg.password;
        }
      }
    }
    let windowId;
    if (tabId != null) {
      try {
        windowId = (await chrome.tabs.get(tabId)).windowId;
      } catch {}
    }
    await store.remove("lastDev");
    if (passes) await store.set({ devPass: passes });
    await store.set({
      devTask: {
        id: crypto.randomUUID(),
        kind,
        total: usable.length,
        queue: usable.map((a) => a.username),
        results: [],
        cur: null,
        originTabId: tabId == null ? null : tabId,
        windowId,
        startedAt: Date.now(),
        touchedAt: Date.now()
      }
    });
    runDev().catch(() => {});
    return { started: usable.length, noCookie: chosen.length - withCookie.length, ended: withCookie.length - alive.length, noPassword: kind === "pw" ? alive.length - usable.length : 0 };
  },

  // "Skip" on the card of a run: the account in progress is given up on (its tab stays as it is) and the next one starts.
  async devSkip() {
    const { devTask: t } = await store.get("devTask");
    if (!t || !t.cur) return { ok: false };
    await devEndAccount(t, false, "Skipped", true);
    runDev().catch(() => {});
    return { ok: true };
  },

  // "Stop" on the card of a run: no further accounts. The tab in progress stays as it is.
  async devStop() {
    const { devTask: t } = await store.get("devTask");
    if (!t) return { ok: false };
    await devFinish(t, "stopped");
    return { ok: true };
  },

  // The tab of the account in progress asks whether it is that tab and how far the run got. (It asks every second while
  // it is, which also keeps the run going if the worker was restarted.)
  async devClaim(msg, tabId) {
    const { devTask: t } = await store.get("devTask");
    if (!t || !t.cur || tabId == null || t.cur.tabId !== tabId) return { mine: false };
    if (!devRunning) runDev().catch(() => {});
    const out = { mine: true, username: t.cur.username, stage: t.cur.stage || "opening", kind: t.kind || "dev" };
    if (out.kind === "pw") {
      const { accounts = [] } = await store.get("accounts");
      const acc = findAcc(accounts, t.cur.username);
      const { devPass = {} } = await store.get("devPass");
      if (!acc || !acc.password || !devPass[acc.username]) return { mine: false };
      out.curPass = acc.password;
      out.newPass = devPass[acc.username];
    }
    return out;
  },

  // What that tab did or found: pressed the button ("clicked"), pressed the pop-up's confirm ("confirmed"), or could not go
  // on ("nobutton", "noconfirm", "away" with a short note). The steps only move forward.
  async devReport(msg, tabId) {
    const { devTask: t } = await store.get("devTask");
    if (!t || !t.cur || tabId == null || t.cur.tabId !== tabId) return { ok: false };
    const cur = t.cur;
    const rank = { opening: 0, clicked: 1, confirmed: 2 };
    const st = String(msg.stage);
    if (Object.prototype.hasOwnProperty.call(rank, st)) {
      if (rank[st] <= rank[cur.stage || "opening"]) return { ok: true };
      cur.stage = st;
      cur[st + "At"] = Date.now();
      if (st === "confirmed" && t.kind === "pw") {
        // Save was pressed: from here on Roblox may take the new password at any moment, so it is written down on the account
        const { devPass = {} } = await store.get("devPass");
        const { accounts = [] } = await store.get("accounts");
        const acc = findAcc(accounts, cur.username);
        if (acc && devPass[acc.username]) {
          acc.nextPassword = devPass[acc.username];
          await store.set({ accounts });
        }
      }
    } else if (st === "nobutton" || st === "noconfirm" || st === "away") {
      cur.fail = st;
      cur.failNote = String(msg.note || "").slice(0, 400);
    } else {
      return { ok: false };
    }
    t.touchedAt = Date.now();
    await store.set({ devTask: t });
    return { ok: true };
  }
};

// `opts`: path (a page of roblox.com, "home" by default), dev (the tab of a "Log out devices" run), windowId (open it in that window)
async function openTabFor(username, active, opts = {}) {
  const { accounts = [] } = await store.get("accounts");
  const acc = findAcc(accounts, username);
  if (!acc || !validCookie(acc.cookie)) return { error: "No usable cookie saved for that account." };
  // blank first, so the rule is in place before the first request leaves
  let tab;
  try {
    tab = await chrome.tabs.create({ url: "about:blank", active, ...(opts.windowId != null ? { windowId: opts.windowId } : {}) });
  } catch {
    tab = await chrome.tabs.create({ url: "about:blank", active }); // that window is gone
  }
  if (!(await bind(tab.id, acc.username, !!opts.dev))) return { error: "Couldn't open that account." };
  await chrome.tabs.update(tab.id, { url: ROBLOX_URL + (opts.path || "home") });
  return { ok: true, tabId: tab.id };
}

// The tabs of a "Login" on several accounts, one at a time and a moment apart. Each one is made inside the lock, like
// a single "Open", so the other jobs of this worker get their turn in between.
async function openInOrder(names) {
  for (const [i, name] of names.entries()) {
    if (i) await sleep(OPEN_GAP_MS);
    await locked(() => openTabFor(name, i === 0)).catch(() => {});
  }
}

/* ---------- log out of other devices, change password ---------- */

// A random password: letters in both cases and digits, 16 long (every kind is in it, as sites ask for).
function randomPassword() {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789"];
  const all = sets.join("");
  const pick = (chars) => {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return chars[buf[0] % chars.length];
  };
  const out = sets.map(pick);
  while (out.length < 16) out.push(pick(all));
  for (let i = out.length - 1; i > 0; i--) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join("");
}
const validNewPass = (p, user) => typeof p === "string" && p.length >= PW_MIN && p.length <= PW_MAX && p === p.trim() && lower(p) !== lower(user || "");

/*
 * Roblox ties "log out of all other sessions" to a key that only the browser which logged in holds, so a plain request with
 * the saved cookie cannot do it, and nothing here tries to fake that. Instead each ticked account gets a tab of its own
 * (signed in as it, like "Open"), on Roblox's Security page, where the content script presses the page's own
 * "Log Out of All Other Sessions" button and its pop-up's "Log Out". The answer to that button's call is watched from
 * here (webRequest): 2xx = done. The call hands the tab a fresh login cookie; the Set-Cookie capture keeps it for the
 * account, and a session check afterwards confirms the saved login is still alive. The run is saved in storage and
 * every step is looked at again from there, so a stopped worker simply carries on at the next message or minute tick.
 */

let devRunning = null; // the loop that works through the accounts of a run (one at a time)

const tabAlive = async (tabId) => {
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
};

// Inside the lock. Starts the next account: a tab of its own, signed in as it, on Roblox's Security page.
async function devBegin(t) {
  while (t.queue.length) {
    const username = t.queue.shift();
    const { accounts = [] } = await store.get("accounts");
    const acc = findAcc(accounts, username);
    if (!acc || !validCookie(acc.cookie)) {
      t.results.push({ username, ok: false, note: acc ? "No cookie saved" : "Deleted meanwhile" });
      continue;
    }
    if (t.kind === "pw" && !acc.password) {
      t.results.push({ username: acc.username, ok: false, note: "No password saved" });
      continue;
    }
    let r;
    try {
      r = await openTabFor(acc.username, true, { path: t.kind === "pw" ? PW_PATH : DEV_PATH, dev: true, windowId: t.windowId });
    } catch (e) {
      r = { error: String((e && e.message) || e) };
    }
    if (r.error) {
      t.results.push({ username: acc.username, ok: false, note: r.error });
      continue;
    }
    t.cur = { username: acc.username, tabId: r.tabId, startedAt: Date.now(), stage: "opening" };
    break;
  }
  t.touchedAt = Date.now();
  await store.set({ devTask: t });
}

// What became of the account in progress: null while it goes on, then { ok, note }.
async function devVerdict(cur, kind) {
  const pw = kind === "pw";
  const now = Date.now();
  if (cur.verdict === "ok") return now - cur.verdictAt >= DEV_SETTLE_MS ? { ok: true, note: "" } : null;
  const { accounts = [] } = await store.get("accounts");
  if (!findAcc(accounts, cur.username)) return { ok: false, note: "Deleted meanwhile" };
  if (!(await tabAlive(cur.tabId))) return { ok: false, note: "Its tab was closed" };
  const step = cur.stage || "opening";
  const more = cur.failNote ? ` (${cur.failNote})` : "";
  if (cur.fail === "nobutton") {
    return { ok: false, note: pw ? `Couldn't find the password boxes on the Account Info page${more}` : `Couldn't find the "Log Out of All Other Sessions" button on the Security page${more}` };
  }
  if (cur.fail === "noconfirm") {
    return { ok: false, note: pw ? `Filled in the password boxes, but couldn't find the Save button${more}` : `Pressed the button, but no confirm pop-up showed up${more}` };
  }
  if (cur.fail === "away" && step === "opening") return { ok: false, note: `Roblox sent the tab to ${cur.failNote || "another page"} - the saved login may have ended` };
  const inflight = (cur.sent || 0) > (cur.done || 0); // a call is out and not answered yet (the second try after the token one, say)
  if (cur.last != null && !inflight && now - cur.lastAt > DEV_GRACE_MS) {
    const hint = pw && cur.last === 400 ? " - the saved password may be wrong, or Roblox doesn't accept the new one" : "";
    return { ok: false, note: cur.last === 0 ? `The request failed (${cur.err || "no answer"})` : `Roblox refused it (HTTP ${cur.last})${hint}` };
  }
  if (inflight && now - (cur.sentAt || now) > DEV_ANSWER_MS) return { ok: false, note: "Roblox never answered the request" };
  if (cur.last == null && !inflight && step === "confirmed" && now - (cur.confirmedAt || now) > DEV_ANSWER_MS) return { ok: false, note: pw ? "Roblox never answered after Save was pressed" : "Roblox never answered after the confirm" };
  if (now - cur.startedAt > DEV_TIMEOUT_MS) return { ok: false, note: pw ? "Timed out - Roblox may be asking for an email code or a check in that tab" : "Timed out - Roblox may be asking for a password or a check in that tab" };
  return null;
}

// Inside the lock. Writes down how the account in progress ended, closes its tab (a failed one stays open for a look, the
// first few times; a skipped one always stays) and puts the account in line for a session check: a good run must leave
// the saved login alive, and the check shows it if it did not.
async function devEndAccount(t, ok, note, skip) {
  const cur = t.cur;
  t.cur = null;
  t.results.push({ username: cur.username, ok, note: note || "", ...(skip ? { skipped: true } : {}) });
  const { accounts = [] } = await store.get("accounts");
  const acc = findAcc(accounts, cur.username);
  if (acc && !skip) {
    if (t.kind === "pw") {
      if (ok) {
        acc.passwordChangedAt = acc.passwordChangedAt || Date.now();
        delete acc.passNote;
      } else {
        acc.passNote = note || "Failed";
        const refused = cur.last != null && cur.last >= 300 && (cur.sent || 0) <= (cur.done || 0);
        if (refused || !cur.confirmedAt) delete acc.nextPassword; // Roblox said no (or Save was never pressed): nothing is pending
        else acc.passNote += " (Roblox may still have taken the new password: see this row's details)";
      }
    } else if (ok) {
      acc.devicesOutAt = Date.now();
      delete acc.devicesNote;
    } else {
      acc.devicesNote = note || "Failed";
    }
    await store.set({ accounts });
  }
  const alive = await tabAlive(cur.tabId);
  const keep = alive && (skip || (!ok && (t.kept || 0) < DEV_KEEP_TABS));
  if (keep && !skip) t.kept = (t.kept || 0) + 1;
  t.touchedAt = Date.now();
  await store.set({ devTask: t });
  if (alive && !keep) {
    try {
      await chrome.tabs.remove(cur.tabId);
    } catch {}
  }
  if (acc && validCookie(acc.cookie)) await enqueue([acc.username], true);
}

// Inside the lock. Ends the run and keeps a short note of how it went (the Accounts tab shows it).
async function devFinish(t, why) {
  const ok = t.results.filter((r) => r.ok).length;
  const skipped = t.results.filter((r) => r.skipped).length;
  await store.remove(["devTask", "devPass"]);
  await store.set({
    lastDev: {
      kind: t.kind || "dev",
      total: t.total,
      ok,
      failed: t.results.length - ok - skipped,
      skipped,
      left: t.queue.length + (t.cur ? 1 : 0),
      why,
      at: Date.now(),
      results: t.results.slice(0, 100)
    }
  });
  if (t.originTabId != null) chrome.tabs.update(t.originTabId, { active: true }).catch(() => {}); // back to the tab with the panel
}

// Inside the lock. One move of the run: start the next account, look at the one in progress, or end the run.
// Answers "end" (the run is over), "gap" (an account just ended: a pause before the next one) or "wait".
async function devStep() {
  const { devTask: t } = await store.get("devTask");
  if (!t) return "end";
  if (Date.now() - (t.touchedAt || t.startedAt) > DEV_STALE_MS) {
    await devFinish(t, "stopped"); // left behind (the browser was closed): not carried on
    return "end";
  }
  if (!t.cur) {
    if (!t.queue.length) {
      await devFinish(t, "finished");
      return "end";
    }
    await devBegin(t);
    return "wait";
  }
  const v = await devVerdict(t.cur, t.kind);
  if (!v) return "wait";
  await devEndAccount(t, v.ok, v.note);
  return t.queue.length ? "gap" : "wait";
}

async function devLoop() {
  for (;;) {
    const r = await locked(devStep);
    if (r === "end") {
      pump().catch(() => {}); // the session checks of the accounts that were just done
      return;
    }
    if (r === "gap") {
      pump().catch(() => {});
      await sleep(DEV_GAP_MS);
    } else {
      await sleep(500);
    }
  }
}

function runDev() {
  if (!devRunning) {
    devRunning = devLoop().finally(() => {
      devRunning = null;
    });
  }
  return devRunning;
}

// A run left behind when this worker was stopped carries on (at start-up, at the minute tick, and when its tab speaks up).
async function devResume() {
  if (devRunning) return;
  const { devTask } = await store.get("devTask");
  if (devTask) runDev().catch(() => {});
}

// Inside the lock. The button's call has left the tab (seen from outside the page).
async function devSent(tabId) {
  const { devTask: t } = await store.get("devTask");
  if (!t || !t.cur || t.cur.tabId !== tabId) return;
  t.cur.sent = (t.cur.sent || 0) + 1;
  t.cur.sentAt = Date.now();
  t.touchedAt = Date.now();
  await store.set({ devTask: t });
}

// Inside the lock. Roblox said yes to a password change made in this tab: the new password (noted on the account when Save
// was pressed) is the account's from now on and the old one is kept as a note. It goes by the tab's own binding, not by
// the run, so an answer that comes after "Stop" or "Skip" is not lost.
async function promotePassword(tabId) {
  const { bindings } = await sess.get();
  const b = bindings[tabId];
  if (!b || !b.dev) return;
  const { accounts = [] } = await store.get("accounts");
  const acc = findAcc(accounts, b.username);
  if (!acc) return;
  let next = acc.nextPassword;
  if (!next) {
    const { devTask: t } = await store.get("devTask");
    const { devPass = {} } = await store.get("devPass");
    if (t && t.kind === "pw" && t.cur && t.cur.tabId === tabId) next = devPass[acc.username];
  }
  if (!next) return;
  acc.prevPassword = acc.password;
  acc.password = next;
  acc.passwordChangedAt = Date.now();
  delete acc.nextPassword;
  delete acc.passNote;
  await store.set({ accounts });
}

// Inside the lock. The answer to the button's call, seen from outside the page. The site asks twice (the first try only
// fetches a token and is refused), so a refusal counts only when no further try is out or follows (see DEV_GRACE_MS).
async function devSaw(tabId, status, err, url) {
  if (status >= 200 && status < 300 && url && url.startsWith(PW_URL)) await promotePassword(tabId);
  const { devTask: t } = await store.get("devTask");
  if (!t || !t.cur || t.cur.tabId !== tabId) return;
  const cur = t.cur;
  cur.done = (cur.done || 0) + 1;
  cur.last = status;
  cur.lastAt = Date.now();
  if (err) cur.err = String(err).slice(0, 80);
  else delete cur.err;
  if (status >= 200 && status < 300 && !cur.verdict) {
    cur.verdict = "ok";
    cur.verdictAt = Date.now();
  }
  t.touchedAt = Date.now();
  await store.set({ devTask: t });
}

chrome.webRequest.onBeforeRequest.addListener(
  (d) => {
    if (d.tabId >= 0 && d.method === "POST") locked(() => devSent(d.tabId)).catch(() => {});
  },
  { urls: [DEV_URL + "*", PW_URL + "*"] }
);
chrome.webRequest.onCompleted.addListener(
  (d) => {
    if (d.tabId >= 0 && d.method === "POST") locked(() => devSaw(d.tabId, d.statusCode, undefined, d.url)).catch(() => {});
  },
  { urls: [DEV_URL + "*", PW_URL + "*"] }
);
chrome.webRequest.onErrorOccurred.addListener(
  (d) => {
    if (d.tabId >= 0 && d.method === "POST") locked(() => devSaw(d.tabId, 0, d.error, d.url)).catch(() => {});
  },
  { urls: [DEV_URL + "*", PW_URL + "*"] }
);

devResume().catch(() => {});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = msg && handlers[msg.type];
  if (!handler) return false;
  const tabId = sender && sender.tab ? sender.tab.id : undefined;
  locked(() => handler(msg, tabId))
    .then(sendResponse)
    .catch((e) => sendResponse({ error: String((e && e.message) || e) }));
  return true; // answer asynchronously
});

/* ---------- browser events ---------- */

// the new login cookie shows up in the browser's jar during a signup: save it, even if the tab moved on
// (and one that shows up right after an account was saved is that account's own login again, see dropStray)
chrome.cookies.onChanged.addListener((info) => {
  const cookie = info.cookie;
  if (info.removed || !cookie || cookie.name !== COOKIE_NAME || !cookie.value) return;
  if (!String(cookie.domain).endsWith("roblox.com")) return;
  locked(async () => {
    if (await trySave(cookie.value, cookie.storeId)) return;
    await dropStray(cookie);
  }).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  locked(() => unbind(tabId)).catch(() => {});
});

// links and popups opened from an account's tab stay in that account
const isRoblox = (url) => /^https:\/\/([a-z0-9-]+\.)*roblox\.com\//i.test(url || "");

// The tab of the next signup of a batch finished loading some other roblox.com page (the site's own redirect to its home
// page after the signup, or to a login page): send it to the signup page again.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== "complete" || !tab || !isRoblox(tab.url) || onSignupUrl(tab.url)) return;
  locked(async () => {
    const { pending } = await store.get("pending");
    if (!pending || pending.stage !== "opening" || pending.tabId !== tabId) return;
    if (pending.mode === "login" && onLoginUrl(tab.url)) return; // a login waits on the login page, not the signup page
    await sendBack(pending.id);
  }).catch(() => {});
});

// A new tab may start loading before its rule exists, and its address is not known yet. Wait until it shows a
// roblox.com page that has finished loading, then reload it once so it loads signed in as the account.
async function reloadWhenSettled(tabId) {
  for (let i = 0; i < 50; i++) {
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      return; // closed meanwhile
    }
    if (tab.status === "complete" && isRoblox(tab.url)) {
      try {
        await chrome.tabs.reload(tabId);
      } catch {}
      return;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

chrome.tabs.onCreated.addListener((tab) => {
  if (tab.openerTabId == null) return;
  locked(async () => {
    const { bindings } = await sess.get();
    const parent = bindings[tab.openerTabId];
    return !!parent && (await bind(tab.id, parent.username));
  })
    .then((bound) => {
      if (bound) reloadWhenSettled(tab.id);
    })
    .catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.config) locked(() => refreshTabs()).catch(() => {});
});

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "toggle" });
  } catch {
    chrome.tabs.create({ url: ROBLOX_URL });
  }
});
