"use strict";

/*
 * Runs on roblox.com pages: the small N button + panel, and the signup form filler.
 * All cookie reading and account saving happens in background.js.
 */
(() => {
  if (window.top !== window) return; // not inside CAPTCHA / ad frames
  if (window.__nHelperLoaded) return;
  window.__nHelperLoaded = true;

  const SIGNUP_URL = "https://www.roblox.com/CreateAccount";
  const HOME_URL = "https://www.roblox.com/";
  // which page a signup starts on: "createaccount" (roblox.com/CreateAccount) or "home" (roblox.com, its form for signed-out visitors)
  const pageOf = (v) => (v === "home" ? "home" : "createaccount");
  const pageUrl = (page) => (page === "home" ? HOME_URL : SIGNUP_URL);
  const pageName = (page) => (page === "home" ? "roblox.com" : "roblox.com/CreateAccount");
  const onPage = (page) => (page === "home" ? location.pathname === "/" : /^\/createaccount\/?$/i.test(location.pathname));
  // pages where the filler may act: the home page, /CreateAccount, /signup, /register (and below them)
  const SIGNUP_PATH = /^\/(?:(?:createaccount|signup|register)(?:\/.*)?)?$/i;
  const onSignupPath = () => SIGNUP_PATH.test(location.pathname);
  const LOGIN_URL = "https://www.roblox.com/login";
  const LOGIN_PATH = /^\/(?:new)?login\/?$/i; // (the same rule as LOGIN_PATH in background.js)
  const onLoginPath = () => LOGIN_PATH.test(location.pathname);
  const LOGIN_NAME = "roblox.com/login";
  const COOKIE_MARK = "_|WARNING:-DO-NOT-SHARE-THIS"; // where the cookie starts in a user:pass:cookie line (the same as in background.js)
  const LOGIN_RE = /^log ?in$/i;
  const DEFAULT_CONFIG = { birthday: "", usernameFormat: "nispo_xxxx", usernameStyle: "dict", dictWords: "mixed", dictNums: "some", dictExtra: "", birthdayMode: "fixed", ageMin: 18, ageMax: 30, batchTag: "", count: 1, autoClick: true, blockLogout: true, autoCheck: true, signupPage: "createaccount" };
  const MAX_BATCH = 50; // most accounts one "Create" run can make (background.js has the same limit)
  const MAX_LOGIN_BATCH = 200; // most accounts one run of logins with user:pass can take (background.js has the same limit)
  const MAX_OPEN = 30; // most account tabs one "Login" click opens (background.js has the same limit)
  const MAX_DEV = 50; // most accounts one "Log out devices" run takes (background.js has the same limit)
  const MAX_PW = 50; // most accounts one "Change password" run takes (the same limit in background.js)
  const PW_MIN = 8; // the new password: 8 to 200 characters (the same limits in background.js)
  const PW_MAX = 200;
  const LIST_CAP = 300; // rows drawn at once; the search box reaches the rest
  const HISTORY_CAP = 40; // rows in the History section
  const TABS = ["home", "create", "accounts", "login", "history", "help"]; // the sections of the menu
  const SOURCE_NAME = { created: "Created", added: "Added", imported: "Imported" };
  const SETTLE_MS = 1200; // after the password was typed the page gets this long to register it before Sign Up is pressed
  const RESUBMIT_MS = 8000; // a Sign Up press that left the form standing (and no CAPTCHA) for this long did not register: tried again
  const BLANK_MS = 20000; // a signup/login page with no field at all for this long is reloaded (twice at most)
  const TYPE_DELAY_MS = 10; // pause after each character typed into a signup field (skipped in a background tab)
  const FIELD_DELAY_MS = 10; // pause between one signup field and the next (skipped in a background tab)

  const USERNAME_SELECTORS = ["#signup-username", "#login-username", 'input[name="username"]'];
  const PASSWORD_SELECTORS = ["#signup-password", 'input[name="password"]', 'input[type="password"]'];
  const BDAY_IDS = {
    month: ["#MonthDropdown", 'select[name="birthdayMonth"]'],
    day: ["#DayDropdown", 'select[name="birthdayDay"]'],
    year: ["#YearDropdown", 'select[name="birthdayYear"]']
  };
  const DROPDOWN_SEL = 'select, [role="combobox"], [aria-haspopup="listbox"]';
  const SUBMIT_RE = /^(sign up|create account|register|submit|add password)$/i;
  const CONTINUE_RE = /^(continue|next)$/i;

  const USERNAME_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
  const PASSWORD_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const MONTHS = [
    "january", "february", "march", "april", "may", "june",
    "july", "august", "september", "october", "november", "december"
  ];
  const MONTH_TEXTS = new Set([...MONTHS, ...MONTHS.map((m) => m.slice(0, 3))]);

  const loadedAt = Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // the fixed pause between two fields (a background tab's timers are slow: no waiting there)
  const fieldPause = () => (FIELD_DELAY_MS > 0 && !document.hidden ? sleep(FIELD_DELAY_MS) : null);
  const norm = (t) => String(t == null ? "" : t).trim().toLowerCase();
  const pad2 = (n) => String(n).padStart(2, "0");
  const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);
  const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  function ago(t) {
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return "just now";
    if (m < 60) return `${m} min ago`;
    if (m < 60 * 36) return `${Math.round(m / 60)} h ago`;
    return `${Math.round(m / 1440)} days ago`;
  }

  async function send(msg) {
    try {
      return (await chrome.runtime.sendMessage(msg)) || {};
    } catch (e) {
      return { error: String((e && e.message) || e) };
    }
  }

  /* ---------- random generators ---------- */

  function randInt(n) {
    const max = Math.floor(0x100000000 / n) * n;
    const a = new Uint32Array(1);
    do crypto.getRandomValues(a);
    while (a[0] >= max);
    return a[0] % n;
  }
  const randomText = (len, chars = USERNAME_CHARS) =>
    Array.from({ length: len }, () => chars[randInt(chars.length)]).join("");
  // every lowercase x in the format becomes one random letter/digit (capital X stays an x)
  const makeUsername = (format) => format.replace(/x/g, () => randomText(1));
  const makePassword = () => "Rbx@" + randomText(12, PASSWORD_CHARS) + "9";

  // Word-style names: Cort3xR3b3lSpar92962, Xx_EvelynInferno2021, SkaterPortalRee86548 (always 3-20 characters, at most one _)
  const NAME_WORDS = ["Cortex", "Rebel", "Spark", "Spar", "Skater", "Portal", "Inferno", "Shadow", "Phantom", "Viper", "Frost", "Blaze", "Storm", "Ghost", "Raven", "Titan", "Nova", "Pixel", "Turbo", "Rogue", "Cyber", "Ninja", "Dragon", "Wolf", "Falcon", "Cobra", "Hunter", "Glitch", "Neon", "Lunar", "Solar", "Comet", "Ember", "Onyx", "Vortex", "Zenith", "Echo", "Drift", "Rush", "Blitz", "Quest", "Atlas", "Orbit", "Matrix", "Knight", "Bandit", "Maverick", "Mystic", "Cosmic", "Thunder", "Sniper", "Racer", "Gamer", "Wizard", "Tiger", "Panda", "Rocket", "Turtle", "Cloud", "Flame"];
  const NAME_FIRST = ["Evelyn", "Jasper", "Luna", "Axel", "Mia", "Kai", "Zoe", "Finn", "Ruby", "Leo", "Nora", "Milo", "Ivy", "Ezra", "Aria", "Jax", "Cleo", "Theo", "Ella", "Owen", "Lily", "Ryder", "Nico", "Stella", "Blake"];
  const NAME_TAIL = ["Ree", "Pro", "Boy", "Kid", "Zone", "Plays", "YT", "TV", "Lord", "King", "Max", "Ace", "Bro", "Fan"];
  const pickOf = (list) => list[randInt(list.length)];
  const LEET = [["e", "3", 60], ["o", "0", 35], ["i", "1", 30], ["a", "4", 20]];
  const leet = (w) => w.replace(/[eoia]/g, (ch) => {
    const r = LEET.find((x) => x[0] === ch);
    return randInt(100) < r[2] ? r[1] : ch;
  });
  function nameDigits() {
    const k = randInt(10);
    if (k < 3) return String(1998 + randInt(27)); // a year
    if (k < 4) return ""; // no number
    return randomText(2 + randInt(4), "0123456789");
  }
  const validName = (s) => /^[A-Za-z0-9_]{3,20}$/.test(s) && (s.match(/_/g) || []).length <= 1 && !s.startsWith("_") && !s.endsWith("_");
  function wordName() {
    for (let t = 0; t < 80; t++) {
      const k = randInt(7);
      let parts;
      if (k === 0) parts = [pickOf(NAME_WORDS), pickOf(NAME_WORDS), pickOf(NAME_TAIL)];
      else if (k === 1) parts = ["Xx_", pickOf(NAME_FIRST), pickOf(NAME_WORDS)];
      else if (k === 2) parts = [pickOf(NAME_WORDS), pickOf(NAME_WORDS)];
      else if (k === 3) parts = [pickOf(NAME_FIRST), pickOf(NAME_WORDS), pickOf(NAME_TAIL)];
      else if (k === 4) parts = [pickOf(NAME_WORDS), "_", pickOf(NAME_FIRST)];
      else if (k === 5) parts = [pickOf(NAME_WORDS), pickOf(NAME_WORDS), pickOf(NAME_WORDS)];
      else parts = [pickOf(NAME_FIRST), pickOf(NAME_WORDS)];
      const hax = randInt(100) < 35;
      const body = parts.map((p) => (hax && /^[A-Z][a-z]/.test(p) && randInt(100) < 80 ? leet(p) : p)).join("");
      const name = body + nameDigits();
      if (validName(name)) return name;
    }
    return pickOf(NAME_WORDS) + randomText(4, "0123456789");
  }

  // Dictionary names: 2 or 3 words picked anywhere in a list of about 500 everyday words (names, animals, nature, gear,
  // adjectives, games, food) and joined, maybe with numbers after: CarterLevel, StormFalconPixel84
  const DICT = `
    carter jason mike luke ryan ethan logan mason liam noah owen jack finn kai leo max sam ben tom dan alex nick
    eric adam aaron blake cole drew dean evan gabe jake josh kyle lane miles neil paul reed seth troy wade zane
    felix hugo ivan jonah levi nolan oscar rhys silas theo victor wyatt xander dylan elijah henry isaac jesse luna
    mia zoe ivy ruby nora ella lily aria cleo stella emma chloe grace hazel iris jade lucy maya nina olive piper
    quinn rose tessa vera willow evelyn clara daisy elena faith hannah isla julia river ocean forest mountain
    valley canyon desert island meadow garden stone rock crystal diamond emerald amber coral pearl silver golden
    copper iron steel marble granite thunder lightning storm rain snow frost ice flame fire ember ash cloud wind
    breeze tide wave reef shore cliff cave glacier volcano comet star moon sun planet galaxy meteor aurora dawn
    dusk twilight midnight sunrise sunset horizon mist fog dew leaf branch bloom petal thorn wolf fox bear tiger
    lion eagle falcon hawk raven crow owl swan dove sparrow robin cobra viper python gecko lizard turtle shark
    whale dolphin orca octopus crab lobster seal otter beaver badger rabbit hare deer moose elk bison buffalo
    horse pony zebra panda koala monkey gorilla cheetah leopard jaguar panther lynx cougar puma coyote jackal
    rhino hippo camel llama penguin pelican parrot toucan flamingo phoenix dragon griffin unicorn mammoth bunny
    kitten puppy blade sword shield arrow bow spear hammer dagger lance armor helmet crown throne castle tower
    fort bridge gate key chest coin gem jewel treasure compass anchor ship pirate sailor captain rocket turbo
    engine motor wheel racer drift nitro boost pixel byte code cyber robot droid laser plasma neon matrix vector
    orbit quantum fusion lantern torch candle mirror shadow ghost spirit wizard mage monk ninja samurai viking
    spartan knight rogue ranger scout pilot driver hunter bandit swift quick rapid silent quiet brave bold mighty
    strong fierce wild noble royal lucky happy jolly sunny cosmic mystic secret hidden ancient modern frozen
    blazing electric atomic magic epic super ultra mega alpha omega prime elite grand great tiny giant little big
    dark light bright shiny wicked crazy funky groovy slick smooth sharp rusty dusty misty stormy rocky sandy
    snowy frosty fiery sparky glowing level quest rush blitz glitch combo bonus score boss arcade joystick gamer
    player builder maker runner jumper flyer rider glider diver climber seeker finder keeper hero legend champion
    master trick stunt flip spin twist zoom dash sprint bounce splash spark flash blaze burst pulse echo vibe
    groove rhythm beat bass tempo melody pizza taco burger cookie donut waffle pancake muffin cupcake candy sugar
    honey maple cherry berry mango lemon lime peach apple banana melon grape cocoa mocha latte pepper ginger
    cinnamon cortex rebel skater portal inferno phantom titan nova onyx vortex zenith atlas maverick lunar solar
    harbor lagoon prairie tundra jungle savanna orchard summit ridge brook creek pond lake spring autumn winter
    summer shine gleam sparkle dazzle bubble ripple feather whisper
  `.split(/\s+/).filter(Boolean);
  const wordsOf = (t) => String(t || "").split(/[\s,;]+/).filter(Boolean);
  const capWord = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  // a joined name must not spell one of these across a join (a word that holds one inside itself, like grape or titan, is fine)
  const BAD_BITS = ["rape", "penis", "anus", "fuck", "shit", "cunt", "dick", "cock", "slut", "whore", "nazi", "porn", "nigg", "fag", "bitch", "sex", "tit", "thot", "boob", "pimp"];
  const unsafeName = (name, parts) => {
    const n = name.toLowerCase();
    const ps = parts.map((p) => p.toLowerCase());
    return BAD_BITS.some((b) => n.includes(b) && !ps.some((p) => p.includes(b)));
  };
  function dictName(cfg) {
    const pool = [...new Set([...DICT, ...wordsOf(cfg.dictExtra).map((w) => w.toLowerCase())])];
    for (let t = 0; t < 120; t++) {
      const n = cfg.dictWords === "2" ? 2 : cfg.dictWords === "3" ? 3 : 2 + randInt(2);
      const picked = [];
      while (picked.length < n) {
        const w = pickOf(pool);
        if (!picked.includes(w)) picked.push(w);
      }
      let tail = "";
      if (cfg.dictNums === "always") while (!tail) tail = nameDigits();
      else if (cfg.dictNums !== "none") tail = nameDigits();
      const name = picked.map(capWord).join("") + tail;
      if (validName(name) && !unsafeName(name, picked)) return name;
    }
    throw new Error("Couldn't make a valid username from those words.");
  }
  function checkDict(cfg) {
    for (const w of wordsOf(cfg.dictExtra)) if (!/^[A-Za-z0-9]+$/.test(w)) return `"${w}": only letters and digits are allowed in your own words.`;
    return null;
  }
  const makeName = (cfg) => (cfg.usernameStyle === "dict" ? dictName(cfg) : cfg.usernameStyle === "format" ? makeUsername(cfg.usernameFormat) : wordName());

  // a birthday (yyyy-mm-dd) of someone whose age today is between ageMin and ageMax
  function randomBirthday(ageMin, ageMax) {
    const n = new Date();
    const DAY = 86400000;
    const latest = Date.UTC(n.getUTCFullYear() - ageMin, n.getUTCMonth(), n.getUTCDate());
    const earliest = Date.UTC(n.getUTCFullYear() - ageMax - 1, n.getUTCMonth(), n.getUTCDate()) + DAY;
    const d = new Date(earliest + randInt(Math.floor((latest - earliest) / DAY) + 1) * DAY);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  }

  /* ---------- config checks ---------- */

  function parseBirthday(value) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(value == null ? "" : value).trim());
    if (!m) return null;
    const [year, month, day] = m.slice(1).map(Number);
    const d = new Date(Date.UTC(year, month - 1, day));
    const real = d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
    if (!real || year < 1900 || d > new Date()) return null;
    return { year, month, day };
  }

  // returns an error message, or null when the format is fine
  function checkFormat(format) {
    if (typeof format !== "string" || !format.includes("x")) {
      return "Needs at least one x (each x becomes a random character).";
    }
    const sample = makeUsername(format);
    if (!/^[A-Za-z0-9_]{3,20}$/.test(sample)) {
      return "Usernames are 3-20 characters: letters, numbers, one underscore.";
    }
    if ((sample.match(/_/g) || []).length > 1 || sample.startsWith("_") || sample.endsWith("_")) {
      return "At most one underscore, not at the start or end.";
    }
    return null;
  }

  /* ---------- page helpers ---------- */

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none";
  }

  function firstVisible(selectors) {
    for (const s of selectors) {
      for (const el of document.querySelectorAll(s)) if (isVisible(el)) return el;
    }
    return null;
  }

  // Sets a value the way a user's typing would, so React-style pages notice it.
  function setNativeValue(el, value) {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Types into a text field one character at a time, TYPE_DELAY_MS apart, firing the key and input events a
  // keyboard would. False if the field vanished part-way (the filler then starts that field again).
  async function typeInto(el, text) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const set = Object.getOwnPropertyDescriptor(proto, "value").set;
    el.focus();
    if (el.value !== "") setNativeValue(el, ""); // start from empty
    for (const ch of text) {
      if (!el.isConnected) return false;
      const key = {
        key: ch,
        code: /[a-z]/i.test(ch) ? "Key" + ch.toUpperCase() : /\d/.test(ch) ? "Digit" + ch : "",
        bubbles: true,
        cancelable: true
      };
      el.dispatchEvent(new KeyboardEvent("keydown", key));
      set.call(el, el.value + ch); // every character goes in, so the saved username/password are what was meant
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
      el.dispatchEvent(new KeyboardEvent("keyup", key));
      if (TYPE_DELAY_MS > 0 && !document.hidden) await sleep(TYPE_DELAY_MS); // a background tab's timers are slow: don't wait there
    }
    if (!el.isConnected) return false;
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function realClick(el) {
    try {
      el.scrollIntoView({ block: "nearest" });
    } catch {}
    const r = el.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      el.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, init));
    }
    el.click();
  }

  const buttonText = (b) => (b.getAttribute("aria-label") || b.textContent || b.value || "").replace(/\s+/g, " ").trim();
  const isDisabled = (b) => b.disabled || b.getAttribute("aria-disabled") === "true";
  const NAV_SEL = 'header, nav, [role="navigation"], [role="banner"], #header-container, [class*="navbar" i], [class*="header-nav" i]';
  const inNav = (el) => !!(el && el.closest && el.closest(NAV_SEL));
  // the form the typing happens in: a button there is ours, a button in the page header is not
  const formScope = (anchor) => (anchor && anchor.closest ? anchor.closest('form, [role="dialog"], [data-testid*="signup" i], [data-testid*="login" i]') : null);
  const findButton = (re, anchor) => {
    const all = (root) => [...root.querySelectorAll('button, [role="button"], input[type="submit"]')].filter(isVisible).filter((b) => re.test(buttonText(b)));
    const scope = formScope(anchor);
    if (scope) {
      const hit = all(scope).find((b) => !inNav(b));
      if (hit) return hit;
    }
    return all(document).find((b) => !inNav(b)) || null;
  };

  function findSubmitButton(hasPassword) {
    const byId = document.querySelector("#signup-button");
    if (byId && isVisible(byId) && !inNav(byId)) return byId;
    const anchor = firstVisible(PASSWORD_SELECTORS);
    return findButton(SUBMIT_RE, anchor) || (hasPassword ? findButton(CONTINUE_RE, anchor) : null);
  }

  async function waitFor(fn, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(60);
    }
    return fn();
  }

  /* ---------- birthday dropdowns ---------- */

  const BDAY_PARTS = ["year", "month", "day"]; // set in this order: the list of days depends on the month and the year
  const BDAY_BUDGET_MS = 10000; // the longest one fillBirthday() run goes on
  const OPTION_SEL = '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], li';
  const CONTROL_SEL = 'select, [role="combobox"], [aria-haspopup]:not([aria-haspopup="false"]), button, [role="button"], [tabindex]:not([tabindex="-1"])';
  let bdayLog = []; // what the last run tried, for "Copy page diagnostics"
  let bdayT0 = 0;
  const bnote = (s) => {
    bdayLog.push(`+${((Date.now() - bdayT0) / 1000).toFixed(1)}s ${s}`);
    if (bdayLog.length > 60) bdayLog.shift();
  };

  function ownText(el) {
    return [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
  }

  function findBirthdayLabel() {
    for (const el of document.querySelectorAll("label, legend, div, span, p, h2, h3, h4, b, strong")) {
      if (/^birthday\b/i.test(ownText(el)) && isVisible(el)) return el;
    }
    return null;
  }

  // A <select> that is only there for form posts: UI kits (Radix, MUI, ...) keep one, hidden, next to their styled button.
  // Changing it moves nothing the page's own dropdown shows, so it never counts as the birthday control.
  function isTwin(el) {
    if (el.tagName !== "SELECT") return false;
    if (el.getAttribute("aria-hidden") === "true") return true;
    const r = el.getBoundingClientRect();
    return r.width < 8 || r.height < 8;
  }
  const usable = (el) => isVisible(el) && !isTwin(el);

  function classifySelects(selects) {
    const out = {};
    for (const sel of selects) {
      const texts = [...sel.options].map((o) => o.textContent.trim());
      if (texts.some((t) => MONTH_TEXTS.has(norm(t)))) out.month = out.month || sel;
      else if (texts.filter((t) => /^\d{4}$/.test(t)).length >= 20) out.year = out.year || sel;
      else if (texts.filter((t) => /^\d{1,2}$/.test(t)).length >= 28) out.day = out.day || sel;
    }
    return out;
  }

  // what a short piece of shown text stands for: "February"/"Month", "03"/"Day", "1984"/"Year"
  function textRole(t) {
    const s = norm(t).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim(); // icon glyphs like a chevron don't count
    if (!s || s.length > 14) return null;
    if (MONTH_TEXTS.has(s) || s === "month" || s === "mm") return "month";
    if (/^(19|20)\d\d$/.test(s) || s === "year" || s === "yyyy") return "year";
    if (/^(0?[1-9]|[12]\d|3[01])$/.test(s) || s === "day" || s === "dd") return "day";
    return null;
  }

  // What a styled control shows: its own text without the option list of the hidden twin <select> that UI kits keep inside
  // it (Radix does) and without icon glyphs, which are aria-hidden.
  function shownText(el) {
    if (!el.querySelector("select, [aria-hidden='true']")) return "";
    const copy = el.cloneNode(true);
    for (const x of copy.querySelectorAll("select, [aria-hidden='true']")) x.remove();
    return (copy.textContent || "").trim();
  }

  // The words a control shows. A <select> shows its chosen option; other controls show their own text, or, when they
  // are a bare input (react-select and the like keep the shown value in a neighbour), the text of the box around them.
  function displayText(control, others, climb = true) {
    if (control.tagName === "SELECT") {
      const o = control.options[control.selectedIndex];
      return o ? norm(o.textContent) : "";
    }
    const own = norm(control.value || shownText(control) || control.innerText || control.textContent || "");
    if (own || !climb) return own;
    let box = control.parentElement;
    for (let i = 0; i < 4 && box; i++, box = box.parentElement) {
      if (others.some((o) => o !== control && box.contains(o))) break; // never reach into another birthday control
      const t = norm(box.innerText || "");
      if (t) return t;
    }
    return "";
  }
  const textMatches = (text, wanted) => wanted.includes(text) || text.split(/\s+/).some((w) => wanted.includes(w));

  function isSet(control, wanted, others = []) {
    if (control.tagName === "SELECT") {
      const o = control.options[control.selectedIndex];
      return !!o && (wanted.includes(norm(o.textContent)) || wanted.includes(norm(o.value)));
    }
    return textMatches(displayText(control, others), wanted);
  }

  // does this control look like the month / day / year one? (its words, label, id or what it shows)
  function plausibleFor(part, c) {
    const hint = [c.getAttribute("aria-label"), c.getAttribute("placeholder"), c.getAttribute("title"), c.id, c.getAttribute("name"), c.getAttribute("data-testid")]
      .filter(Boolean)
      .join(" ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase();
    const shown = c.tagName === "SELECT" ? [] : displayText(c, [], false).replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
    if (part === "month") return /\bmonth\b|\bmm\b/.test(hint) || shown.some((w) => MONTH_TEXTS.has(w) || w === "month" || /^(0?[1-9]|1[0-2])$/.test(w));
    if (part === "year") return /\byear\b|\byyyy\b/.test(hint) || shown.some((w) => w === "year" || /^(19|20)\d\d$/.test(w));
    return /\bday\b|\bdd\b/.test(hint) || shown.some((w) => w === "day" || /^(0?[1-9]|[12]\d|3[01])$/.test(w));
  }
  const plausible = (t) => t.kind === "boxes" || ["month", "day", "year"].filter((p) => plausibleFor(p, t[p])).length >= 2; // boxes were found by what they show

  const strongControl = (el) => el.tagName === "SELECT" || el.matches('[role="combobox"], [aria-haspopup]:not([aria-haspopup="false"])');
  // of nested matches keep the real dropdown: inside a combobox its icon buttons go, around a bare button the wrapper goes
  const dedupeNested = (found) =>
    found.filter((el) => !found.some((o) => o !== el && (el.contains(o) ? !strongControl(el) : o.contains(el) && strongControl(o))));

  // the first three dropdown-like controls after the "Birthday" label
  function controlsAfterLabel(label) {
    let box = label.parentElement;
    for (let i = 0; i < 6 && box; i++, box = box.parentElement) {
      const found = dedupeNested(
        [...box.querySelectorAll(CONTROL_SEL)].filter((el) => {
          if (!(label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
          if (!isVisible(el) || isTwin(el) || el.getAttribute("aria-hidden") === "true") return false;
          const r = el.getBoundingClientRect();
          return r.width >= 36 && r.height >= 20; // not an icon button
        })
      );
      if (found.length >= 3) return { month: found[0], day: found[1], year: found[2], kind: "label" };
    }
    return null;
  }

  // Dropdowns that are plain boxes (no role, no tabindex): boxes after the label that show "February" / "03" / "1984" or
  // their placeholders "Month" / "Day" / "Year", in that order.
  function boxesAfterLabel(label) {
    let scope = label.parentElement;
    for (let i = 0; i < 6 && scope; i++, scope = scope.parentElement) {
      let found = [];
      for (const el of scope.querySelectorAll("div, span, button, a, p, li")) {
        if (!(label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        if (!isVisible(el) || el.getAttribute("aria-hidden") === "true") continue;
        const r = el.getBoundingClientRect();
        if (r.width < 40 || r.height < 22 || r.width > 480 || r.height > 110) continue;
        const role = textRole(el.innerText);
        if (role) found.push({ el, role, text: norm(el.innerText) });
      }
      // the box around the text, not a label inside it: of nested elements with the same text keep the innermost big one
      found = found.filter((c) => !found.some((o) => o !== c && c.el.contains(o.el) && o.text === c.text));
      for (let k = 0; k + 2 < found.length; k++) {
        const [a, b, c] = found.slice(k, k + 3);
        if (a.role !== "year" && b.role !== "year" && c.role === "year") return { month: a.el, day: b.el, year: c.el, kind: "boxes" };
      }
    }
    return null;
  }

  // The known ids can sit on a wrapper (<div id="MonthDropdown"><button role="combobox">...): then the dropdown inside it is
  // the control, never the wrapper (pressing a wrapper opens nothing, and its text holds the hidden twin's whole option list).
  function realControl(el) {
    if (!el || strongControl(el)) return el;
    const inner = [...el.querySelectorAll(CONTROL_SEL)].filter((c) => {
      if (!isVisible(c) || isTwin(c) || c.getAttribute("aria-hidden") === "true") return false;
      const r = c.getBoundingClientRect();
      return r.width >= 36 && r.height >= 20;
    });
    return inner.find(strongControl) || inner[0] || el;
  }

  function findBirthdayControls() {
    // 1. the known ids
    const byId = {
      month: realControl(firstVisible(BDAY_IDS.month)),
      day: realControl(firstVisible(BDAY_IDS.day)),
      year: realControl(firstVisible(BDAY_IDS.year))
    };
    if ([byId.month, byId.day, byId.year].every((el) => el && !isTwin(el))) return { ...byId, kind: "ids" };

    // 2. plain <select>s, told apart by what they contain (hidden twins of a styled dropdown don't count)
    const cls = classifySelects([...document.querySelectorAll("select")].filter(usable));
    if (cls.month && cls.day && cls.year) return { ...cls, kind: "selects" };

    // the looser guesses below only on signup pages, never on other roblox.com pages
    if (!onSignupPath()) return null;

    // A guess that doesn't look like month / day / year (a page in another language, say) is only used when all three are
    // real dropdowns and nothing better turns up: plain buttons could be anything (Gender, Continue) and are never pressed.
    let fallback = null;
    const pick = (t) => {
      if (!t) return null;
      if (plausible(t)) return t;
      if (!fallback && partsOf(t).every(strongControl)) fallback = t;
      return null;
    };
    const label = findBirthdayLabel();
    // 3. dropdown-like controls after the "Birthday" label, then plain boxes that show a month / day / year
    let hit = label ? pick(controlsAfterLabel(label)) || pick(boxesAfterLabel(label)) : null;
    // 4. the first three dropdowns on the page
    if (!hit) {
      const all = [...document.querySelectorAll(DROPDOWN_SEL)].filter(usable);
      if (all.length >= 3) hit = pick({ month: all[0], day: all[1], year: all[2], kind: "first-three" });
    }
    return hit || fallback;
  }

  // everything the page might show: "March", "Mar", "3", "03", "09", "2003"
  function birthdayTexts({ year, month, day }) {
    const name = MONTHS[month - 1];
    return {
      year: [String(year)],
      month: [name, name.slice(0, 3), String(month), pad2(month)],
      day: [String(day), pad2(day)]
    };
  }

  function setNative(sel, wanted) {
    const opts = [...sel.options];
    const target =
      opts.find((o) => wanted.includes(norm(o.textContent))) || opts.find((o) => wanted.includes(norm(o.value)));
    if (!target) return false;
    if (sel.value !== target.value) setNativeValue(sel, target.value);
    return sel.value === target.value;
  }

  /* -- pressing things the way a person does -- */

  // a mouse click as the browser sends it: hover, press, release, click, at the middle of the element, on whatever is
  // on top there ("legacy" is the plain version used before 1.8: no hover, no pointer type, a bare click())
  function press(el, how = "mouse") {
    if (how === "legacy") return realClick(el);
    try {
      el.scrollIntoView({ block: "nearest" });
    } catch {}
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    let target = el;
    try {
      const top = document.elementFromPoint(x, y);
      if (top && el.contains(top)) target = top;
    } catch {}
    const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y };
    const ptr = { pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1 };
    const fire = (type, init) =>
      target.dispatchEvent(
        type.startsWith("pointer") ? new PointerEvent(type, { ...base, ...ptr, ...init }) : new MouseEvent(type, { ...base, ...init })
      );
    fire("pointerover", { buttons: 0 });
    fire("mouseover", { buttons: 0 });
    fire("pointermove", { buttons: 0 });
    fire("mousemove", { buttons: 0 });
    fire("pointerdown", { button: 0, buttons: 1, pressure: 0.5 });
    const down = fire("mousedown", { button: 0, buttons: 1, detail: 1 });
    if (down) {
      const f = target.closest('button, input, select, textarea, a[href], [tabindex], [role="combobox"], [role="button"]');
      if (f && typeof f.focus === "function") f.focus({ preventScroll: true });
    }
    fire("pointerup", { button: 0, buttons: 0, pressure: 0 });
    fire("mouseup", { button: 0, buttons: 0, detail: 1 });
    fire("click", { button: 0, buttons: 0, detail: 1 });
  }

  // Some pickers swallow the first release of the mouse after they opened (so letting go over an option doesn't pick it):
  // a loose release on the page uses that up.
  function looseRelease() {
    try {
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, pointerType: "mouse", isPrimary: true }));
    } catch {}
  }

  const KEY_CODES = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, " ": 32 };
  function pressKey(el, key) {
    const code = KEY_CODES[key] || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    const init = {
      key,
      code: key.length === 1 ? (/[a-z]/i.test(key) ? "Key" + key.toUpperCase() : /\d/.test(key) ? "Digit" + key : "") : key === " " ? "Space" : key,
      keyCode: code,
      which: code,
      bubbles: true,
      cancelable: true,
      composed: true
    };
    el.dispatchEvent(new KeyboardEvent("keydown", init));
    if (key.length === 1 || key === "Enter") el.dispatchEvent(new KeyboardEvent("keypress", { ...init, charCode: key === "Enter" ? 13 : key.charCodeAt(0) }));
    el.dispatchEvent(new KeyboardEvent("keyup", init));
  }

  /* -- choosing from an opened list -- */

  const optionText = (el) => norm(el.textContent);

  // every visible element that shows one of the wanted words and could be a list entry (for the stale snapshot too)
  function optionCandidates(control, wanted, others) {
    const cr = control.getBoundingClientRect();
    const out = [];
    const take = (el, listy) => {
      if (el === control || control.contains(el) || el.contains(control)) return;
      if (others.some((o) => o === el || o.contains(el))) return; // never another birthday control
      if (!isVisible(el)) return;
      const r = el.getBoundingClientRect();
      // a plain div/span only counts when it sits near the dropdown, not elsewhere on the page
      if (!listy && (r.right < cr.left - 220 || r.left > cr.right + 220)) return;
      out.push(el);
    };
    for (const el of document.querySelectorAll(OPTION_SEL)) if (wanted.includes(optionText(el))) take(el, true);
    for (const el of document.querySelectorAll("div, span, button, a, p, td")) {
      if (el.children.length > 0 || !wanted.includes(optionText(el))) continue; // leaf text only
      take(el, el.closest('[role="listbox"], [role="menu"], [role="dialog"]') != null);
    }
    return out;
  }

  function findOption(control, wanted, others, stale) {
    const cr = control.getBoundingClientRect();
    const found = optionCandidates(control, wanted, others).filter((el) => !stale.has(el));
    const rank = (el) =>
      el.getAttribute("role") === "option" ? 0 : el.tagName === "LI" || /^menuitem|radio$/.test(el.getAttribute("role") || "") ? 1 : el.closest('[role="listbox"], [role="menu"]') ? 2 : 3;
    const gap = (el) => Math.abs(el.getBoundingClientRect().top - cr.bottom);
    found.sort((a, b) => rank(a) - rank(b) || gap(a) - gap(b));
    return found[0] || null;
  }

  // long lists may only render the rows in view: scroll the open list until the option shows up
  async function scrollToOption(control, wanted, others, stale) {
    const lists = [...document.querySelectorAll('[role="listbox"], [role="menu"], ul, div')].filter(
      (l) => isVisible(l) && l.scrollHeight > l.clientHeight + 4 && l.clientHeight > 40 && l.clientHeight < 700 && !l.contains(control) && /auto|scroll/.test(getComputedStyle(l).overflowY)
    );
    const cr = control.getBoundingClientRect();
    lists.sort((a, b) => Math.abs(a.getBoundingClientRect().top - cr.bottom) - Math.abs(b.getBoundingClientRect().top - cr.bottom));
    const list = lists[0];
    if (!list) return null;
    list.scrollTop = 0;
    for (let i = 0; i < 40; i++) {
      const o = findOption(control, wanted, others, stale);
      if (o) return o;
      const before = list.scrollTop;
      list.scrollTop += Math.max(60, list.clientHeight * 0.8);
      await sleep(60);
      if (list.scrollTop === before) break;
    }
    return findOption(control, wanted, others, stale);
  }

  // Which dropdown (year / month / day) an element was found as: a page that rebuilds a dropdown after a pick leaves the
  // old element behind, and the new one is looked up by this.
  const partOf = new WeakMap();
  function live(control, others) {
    if (control.isConnected) return [control, others];
    const part = partOf.get(control);
    const fresh = part ? findBirthdayControls() : null;
    if (!fresh || !fresh[part]) return [control, others];
    for (const p of BDAY_PARTS) partOf.set(fresh[p], p);
    return [fresh[part], partsOf(fresh)];
  }

  // Waits for the control to show the wanted words, then a moment more: a page that doesn't take the pick puts the old
  // value back by itself a little later.
  async function settled(control, wanted, others, ms = 700) {
    const now = () => {
      const [c, o] = live(control, others);
      return isSet(c, wanted, o);
    };
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (now()) {
        await sleep(160);
        if (now()) return true;
      }
      await sleep(50);
    }
    return now();
  }

  const listOpen = (control) =>
    control.getAttribute("aria-expanded") === "true" || [...document.querySelectorAll('[role="listbox"], [role="menu"]')].some(isVisible);

  // leaves no list open behind (a second click on its button would only close it again)
  async function closeList(control) {
    if (!listOpen(control)) return;
    for (const t of [control, document.activeElement, document.body]) {
      if (t && typeof t.dispatchEvent === "function") pressKey(t, "Escape");
      await sleep(120);
      if (!listOpen(control)) return;
    }
    press(document.body, "legacy"); // a click on the page itself closes most of them
    await sleep(150);
  }

  /* -- the ways of setting one dropdown, tried in turn until the page shows the value -- */

  async function viaClick(control, wanted, others, how) {
    const stale = new Set(optionCandidates(control, wanted, others)); // already on screen before the list opens
    press(control, how);
    let option = await waitFor(() => findOption(control, wanted, others, stale), 500);
    if (!option && how === "mouse") option = await scrollToOption(control, wanted, others, stale); // a long list shows only some rows
    if (!option) option = await waitFor(() => findOption(control, wanted, others, stale), 700);
    if (!option) return false;
    if (how === "mouse") looseRelease();
    press(option, how);
    return settled(control, wanted, others);
  }

  // typing the word while the button has focus: most pickers jump to (and pick) the entry that starts with it
  async function viaTyping(control, wanted, others, deadline) {
    const words = [];
    for (const w of [...wanted].sort((a, b) => b.length - a.length)) if (!words.some((x) => x.startsWith(w))) words.push(w); // "feb" is typed by "february"
    for (const [i, word] of words.slice(0, 2).entries()) {
      if (Date.now() > deadline) return false;
      if (i) await sleep(1100); // typed letters that are a second apart start a new search
      control.focus({ preventScroll: true });
      for (const ch of word) {
        pressKey(control, ch);
        await sleep(25);
      }
      if (await settled(control, wanted, others, 500)) return true;
    }
    return false;
  }

  // opening with the keyboard (arrow down / Enter / Space), then the entry is clicked or typed for and confirmed with Enter
  async function viaKeyboard(control, wanted, others, deadline) {
    const stale = new Set(optionCandidates(control, wanted, others));
    control.focus({ preventScroll: true });
    for (const key of ["ArrowDown", "Enter", " "]) {
      if (Date.now() > deadline) return false;
      pressKey(control, key);
      const open = await waitFor(() => listOpen(control) || findOption(control, wanted, others, stale), 700);
      if (open) break;
    }
    const option = findOption(control, wanted, others, stale);
    if (option) {
      press(option, "mouse");
      if (await settled(control, wanted, others, 500)) return true;
    }
    const word = [...wanted].sort((a, b) => b.length - a.length)[0];
    const at = () => (document.activeElement && document.activeElement !== document.body ? document.activeElement : control);
    for (const ch of word) {
      pressKey(at(), ch);
      await sleep(30);
    }
    await sleep(150);
    pressKey(at(), "Enter");
    return settled(control, wanted, others, 600);
  }

  // a hidden <select> beside the styled one that the page does listen to (some pickers are built on top of one)
  async function viaTwin(control, wanted, others) {
    let box = control.parentElement;
    for (let i = 0; i < 3 && box; i++, box = box.parentElement) {
      if (others.some((o) => o !== control && box.contains(o))) return false;
      const twins = [...box.querySelectorAll("select")].filter((s) => !s.contains(control));
      for (const t of twins) {
        if (setNative(t, wanted) && (await settled(control, wanted, others, 700))) return true;
      }
      if (twins.length) return false;
    }
    return false;
  }

  let bdayBest = null; // the way that worked last on this page: tried first for the next dropdowns

  async function setPart(control, part, wanted, others, deadline) {
    if (isSet(control, wanted, others)) return true;
    if (control.tagName === "SELECT") {
      setNative(control, wanted);
      if (isSet(control, wanted, others)) {
        bnote(`${part}: select set`);
        return true;
      }
      // a page that sets its select back at once (React): choose the way a person would, with the keyboard
      control.focus({ preventScroll: true });
      for (const ch of [...wanted].sort((a, b) => b.length - a.length)[0]) {
        pressKey(control, ch);
        await sleep(25);
      }
      bnote(`${part}: select typed ${isSet(control, wanted, others) ? "ok" : "no"}`);
      return isSet(control, wanted, others);
    }
    const steps = [
      ["click", () => viaClick(control, wanted, others, "mouse")],
      ["legacy click", () => viaClick(control, wanted, others, "legacy")],
      ["typing", () => viaTyping(control, wanted, others, deadline)],
      ["keyboard", () => viaKeyboard(control, wanted, others, deadline)],
      ["twin select", () => viaTwin(control, wanted, others)]
    ];
    steps.sort((a, b) => (b[0] === bdayBest) - (a[0] === bdayBest));
    for (const [name, run] of steps) {
      if (Date.now() > deadline) {
        bnote(`${part}: out of time`);
        break;
      }
      await closeList(control);
      let good = false;
      try {
        good = await run();
      } catch (e) {
        bnote(`${part}: ${name} error ${(e && e.message) || e}`);
      }
      bnote(`${part}: ${name} ${good ? "worked" : "did not"}`);
      if (good) {
        bdayBest = name;
        await closeList(live(control, others)[0]);
        return true;
      }
    }
    await closeList(control);
    return isSet(control, wanted, others);
  }

  const partsOf = (c) => [c.month, c.day, c.year];

  async function fillBirthday(b) {
    bdayT0 = Date.now();
    bdayLog = [];
    let controls = findBirthdayControls();
    if (!controls) {
      bnote("no birthday controls found");
      return "absent";
    }
    bnote(`controls: ${controls.kind}`);
    for (const p of BDAY_PARTS) partOf.set(controls[p], p);
    const wanted = birthdayTexts(b);
    const deadline = bdayT0 + BDAY_BUDGET_MS;
    for (const [i, part] of BDAY_PARTS.entries()) {
      if (i) await fieldPause();
      if (partsOf(controls).some((c) => !c.isConnected)) {
        controls = findBirthdayControls() || controls; // the page redrew
        for (const p of BDAY_PARTS) partOf.set(controls[p], p);
      }
      await setPart(controls[part], part, wanted[part], partsOf(controls), deadline);
    }
    await sleep(200);
    if (partsOf(controls).some((c) => !c.isConnected)) controls = findBirthdayControls();
    if (!controls) return "failed";
    const bad = BDAY_PARTS.filter((p) => !isSet(controls[p], wanted[p], partsOf(controls)));
    bnote(bad.length ? `not set: ${bad.join(", ")}` : "all three set");
    return bad.length ? "failed" : "done";
  }

  // Is the birthday still there? True too when its dropdowns are gone (the form moved on to its next part).
  function birthdayHolds(b) {
    const controls = findBirthdayControls();
    if (!controls) return true;
    const wanted = birthdayTexts(b);
    return BDAY_PARTS.every((p) => isSet(controls[p], wanted[p], partsOf(controls)));
  }

  /* ---------- state ---------- */

  const state = {
    config: { ...DEFAULT_CONFIG },
    accounts: [],
    pending: null,
    me: null, // the account this tab is signed in as: { username, loggedOut }
    openCounts: {},
    queue: [], // accounts waiting for a session check
    backoff: null, // { until } while Roblox has asked for a pause
    batch: null, // { id, total, done } while several accounts are being made in a row
    lastBatch: null, // { total, done, why } how the last batch ended
    devTask: null, // the "Log out devices" / "Change password" run in progress: { kind, total, queue, cur, results }
    pwList: null, // usernames the open "Change password" box is about
    lastDev: null, // { total, ok, failed, skipped, left, why, results } how the last run ended
    status: "",
    tab: "create",
    showHidden: false,
    copyFormat: "full", // what Copy and Export give: "userpass" or "full" (user:pass:cookie)
    open: false,
    reveal: new Set(),
    sel: new Set(), // usernames ticked in the account list
    query: "",
    tagFilter: "", // "" = every group, NO_TAG = accounts without a group, else that group's name
    dirty: false,
    pos: { right: 18, bottom: 84 }
  };

  /* ---------- UI ---------- */

  // The logo mark (flat, no blur): "__" in its ids becomes a different prefix for each copy on the page
  const MARK_T = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" aria-hidden="true" focusable="false"><defs><linearGradient id="__g" gradientUnits="userSpaceOnUse" x1="-760" y1="0" x2="760" y2="0"><stop offset="0" stop-color="#FF3B5C"/><stop offset="1" stop-color="#FF8A3D"/></linearGradient><linearGradient id="__n" gradientUnits="userSpaceOnUse" x1="212" y1="212" x2="812" y2="812"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#b9c3d8"/></linearGradient><clipPath id="__t"><rect width="1024" height="1024" rx="232"/></clipPath><clipPath id="__a"><path d="M-300 1324L1324-300L-300-300Z"/></clipPath><clipPath id="__b"><path d="M-300 1324L1324-300L1324 1324Z"/></clipPath><clipPath id="__c"><path d="M267,212L427,212L652,562.6L652,212L812,212L812,757L757,812L597,812L372,461.4L372,812L212,812L212,267Z"/></clipPath></defs><g clip-path="url(#__t)"><rect width="1024" height="1024" fill="#07080c"/><g transform="translate(12 -64.3)"><g clip-path="url(#__a)"><path d="M267,212L427,212L652,562.6L652,212L812,212L812,757L757,812L597,812L372,461.4L372,812L212,812L212,267Z" fill="url(#__n)"/></g><g clip-path="url(#__c)"><g clip-path="url(#__a)"><line x1="-200" y1="1224" x2="1224" y2="-200" stroke="#FF3B5C" stroke-width="14"/></g></g></g><g transform="translate(-12 64.3)"><g clip-path="url(#__b)"><path d="M267,212L427,212L652,562.6L652,212L812,212L812,757L757,812L597,812L372,461.4L372,812L212,812L212,267Z" fill="url(#__n)"/></g><g clip-path="url(#__c)"><g clip-path="url(#__b)"><line x1="-200" y1="1224" x2="1224" y2="-200" stroke="#FF3B5C" stroke-width="14"/></g></g></g><g transform="translate(512 512) rotate(-45)"><rect x="-760" y="-17" width="1520" height="34" fill="url(#__g)"/><rect x="-760" y="-6.1" width="1520" height="12.2" fill="#fff" opacity=".92"/></g></g><rect x="3" y="3" width="1018" height="1018" rx="229" fill="none" stroke="#fff" stroke-opacity=".14" stroke-width="6"/></svg>`;
  const mark = (id) => MARK_T.replace(/__/g, id + "-");
  const IC = {
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    chev: '<path d="m9 6 6 6-6 6"/>',
    home: '<path d="M4 11.5 12 5l8 6.5"/><path d="M6 10v9h12v-9"/>',
    plus: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
    users: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c0-3 2.5-5.3 5.5-5.3s5.5 2.3 5.5 5.3"/><path d="M15.5 5.6a3.2 3.2 0 0 1 0 5.8M17.5 14.6c1.9.7 3.2 2.5 3.2 4.9"/>',
    login: '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/><path d="M4 12h10M10.5 8.5 14 12l-3.5 3.5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.6 2.2c-.8.5-1.2 1-1.2 1.9"/><path d="M12 17h.01"/>',
    user: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>'
  };
  const ic = (name, cls) => `<svg class="ic${cls ? " " + cls : ""}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${IC[name]}</svg>`;

  const CSS = `
:host{all:initial}
*{box-sizing:border-box}
[hidden]{display:none!important}
.wrap{--bg:#0b0c10;--bg2:#0f1117;--card:#151822;--card2:#1c202d;--line:#272b39;--text:#f2f3f8;--mut:#9ca3b6;--acc:#ff3b5c;--accd:#d6173f;--acc2:#ff8196;--ok:#4ade80;--warn:#fbbf24;--bad:#ff6b6b;
  position:fixed;right:18px;bottom:84px;z-index:2147483647;display:flex;flex-direction:column;align-items:flex-end;gap:10px;
  font:13px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--text)}
.fab{position:relative;display:block;width:46px;height:46px;padding:0;border-radius:22.7%;border:0;cursor:pointer;background:#07080c;
  box-shadow:0 6px 20px rgba(255,59,92,.38),0 0 0 1px rgba(255,255,255,.1);transition:transform .12s,box-shadow .12s;touch-action:none}
.fab:hover{transform:translateY(-1px) scale(1.05);box-shadow:0 8px 24px rgba(255,59,92,.55),0 0 0 1px rgba(255,255,255,.16)}
.fab svg,.mark svg{display:block;width:100%;height:100%;border-radius:inherit}
.fab.bound::after{content:"";position:absolute;top:-3px;right:-3px;width:12px;height:12px;border-radius:50%;background:var(--ok);border:2px solid var(--bg)}
.fab.bound.dead::after{background:var(--bad)}
.bubble{max-width:300px;padding:8px 12px;border-radius:10px;background:var(--card);border:1px solid var(--line);box-shadow:0 8px 24px rgba(0,0,0,.45);font-weight:600}
.bubble.ok{border-color:var(--ok);color:var(--ok)}.bubble.warn{border-color:var(--warn);color:var(--warn)}
.panel{position:relative;display:flex;flex-direction:column;width:372px;height:640px;max-height:min(640px,calc(100vh - 150px));overflow:hidden;background:var(--bg);border:1px solid var(--line);
  border-radius:16px;box-shadow:0 18px 50px rgba(0,0,0,.65),0 0 0 1px rgba(255,59,92,.07)}
header{flex:none;display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--line);background:linear-gradient(180deg,#171923,var(--bg))}
.mark{flex:none;display:block;width:30px;height:30px;border-radius:22.7%}
.ttl{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.25}
.ttl b{font-size:13.5px;letter-spacing:.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ttl b i{font-style:normal;color:var(--acc2)}
.ttl small{color:var(--mut);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ic{flex:none;width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.icon{display:grid;place-items:center;flex:none;width:32px;height:32px;padding:0;background:none;border:0;color:var(--mut);cursor:pointer;border-radius:9px}
.icon:hover{color:var(--text);background:var(--card)}
.tabs{flex:none;display:flex;gap:4px;margin:10px 12px 0;padding:3px;border-radius:11px;background:var(--bg2);border:1px solid var(--line)}
.tabs button{flex:1;padding:7px 8px;border:0;border-radius:8px;background:none;color:var(--mut);font:600 13px system-ui,sans-serif;cursor:pointer}
.tabs button:hover{color:var(--text)}
.tabs button.on{background:var(--card2);color:var(--text);box-shadow:inset 0 -2px 0 var(--acc)}
.count{margin-left:4px;padding:1px 7px;border-radius:99px;background:var(--card);color:var(--acc2);font-size:11px}
.scroller{flex:1 1 auto;min-height:0;overflow:auto}
.panel>#pend{flex:none;margin:10px 12px 0}
.pane{padding:12px 14px 14px;display:flex;flex-direction:column;gap:10px}
label{display:flex;flex-direction:column;gap:5px;color:var(--mut);font-size:12px;font-weight:600}
input[type=text],input[type=date],input[type=number],textarea,.search{width:100%;padding:9px 10px;border-radius:9px;border:1px solid var(--line);background:var(--card);color:var(--text);font:13px ui-monospace,Menlo,Consolas,monospace;outline:none;color-scheme:dark}
select{width:100%;padding:9px 10px;border-radius:9px;border:1px solid var(--line);background:var(--card);color:var(--text);font:13px ui-monospace,Menlo,Consolas,monospace;outline:none;color-scheme:dark}
input:focus,textarea:focus,select:focus{border-color:var(--acc)}
textarea{min-height:70px;resize:vertical}
.check{flex-direction:row;align-items:center;gap:8px;color:var(--text);font-weight:500}
.hint{min-height:16px;font-size:12px;color:var(--mut);cursor:pointer}.hint.bad{color:var(--bad)}
.btns{display:flex;gap:8px;flex-wrap:wrap}
.btn{flex:1;min-width:80px;padding:9px 12px;border-radius:9px;border:1px solid var(--line);background:var(--card);color:var(--text);font:600 13px system-ui,sans-serif;cursor:pointer;text-align:center}
.btn:hover{border-color:var(--acc2)}
.btn.primary{background:var(--accd);border-color:var(--accd);color:#fff}.btn.primary:hover{filter:brightness(1.12)}
.btn.danger{color:var(--bad)}.btn.ghost{background:none}
.note{margin:0;color:var(--mut);font-size:12px}
.link{align-self:flex-start;background:none;border:0;color:var(--mut);font-size:12px;text-decoration:underline;cursor:pointer;padding:0}
.card{padding:10px 12px;border-radius:12px;background:var(--card);border:1px solid var(--line);display:flex;flex-direction:column;gap:8px}
.pend{border-color:var(--acc)}
.pend b{font:700 13px ui-monospace,Menlo,Consolas,monospace}.muted{color:var(--mut);font-size:12px}
.list{display:flex;flex-direction:column;gap:6px;max-height:300px;overflow:auto}
.list.long{max-height:none;overflow:visible}
.empty{padding:18px;text-align:center;color:var(--mut)}
.rrow{display:flex;align-items:center;gap:6px;padding:3px 0}
.rrow .muted{flex:none}
.rrow .dot{cursor:default}
.acc,.hrow{padding:9px 10px;border-radius:10px;background:var(--card);border:1px solid var(--line)}
.top{display:flex;align-items:center;gap:6px}
.uname{flex:1;min-width:0;white-space:nowrap;font:700 13px ui-monospace,Menlo,Consolas,monospace;overflow:hidden;text-overflow:ellipsis}
.acts{display:flex;gap:4px;flex-wrap:wrap}
.mini{padding:3px 7px;border-radius:7px;border:1px solid var(--line);background:none;color:var(--mut);font:600 11px system-ui,sans-serif;cursor:pointer}
.mini:hover{color:var(--text);border-color:var(--acc2)}.mini.del:hover{color:var(--bad);border-color:var(--bad)}
.mini.open{background:var(--accd);border-color:var(--accd);color:#fff}.mini.open:hover{filter:brightness(1.12);color:#fff}
.mini[disabled]{opacity:.4;cursor:default}
.btn[disabled]{opacity:.55;cursor:default}.btn[disabled]:hover{border-color:var(--line)}
.det{margin-top:6px;color:var(--mut);font:11px ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
details.imp{border:1px solid var(--line);border-radius:10px;padding:8px 10px}
details.imp summary{cursor:pointer;color:var(--mut);font-weight:600;font-size:12px}
details.imp[open] summary{margin-bottom:8px}
details.imp .btns{margin-top:8px}
.dot{flex:none;width:16px;height:16px;padding:3px;border:0;border-radius:50%;background:var(--mut);background-clip:content-box;cursor:pointer}
.dot.ok{background-color:var(--ok)}.dot.bad{background-color:var(--bad)}.dot.off{background-color:transparent;box-shadow:inset 0 0 0 1px var(--mut);cursor:default}
.stat{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;font-weight:600}
.chip::before{content:"";display:inline-block;width:8px;height:8px;margin-right:5px;border-radius:50%;background:currentColor}
.chip.ok{color:var(--ok)}.chip.bad{color:var(--bad)}.chip.unk{color:var(--mut)}
.count-row input{width:76px;flex:none;margin-left:auto}
.pend .batch{color:var(--acc2);font-weight:700;font-size:12px}
.fmt{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--mut)}
.fmt span{flex:none}
.fmt .seg{flex:1 1 0;min-width:0;padding:5px 6px;border-radius:8px;border:1px solid var(--line);background:none;color:var(--mut);font:600 11px ui-monospace,Menlo,Consolas,monospace;cursor:pointer}
.fmt .seg:hover{color:var(--text);border-color:var(--acc2)}
.fmt .seg.on{background:var(--accd);border-color:var(--accd);color:#fff}
.selbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.selbar .check{flex:1;min-width:110px;font-size:12px}
.pick{flex:none;width:15px;height:15px;margin:0;accent-color:var(--acc);cursor:pointer}
.acc.sel{border-color:var(--acc)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.tagbox{display:flex;gap:6px;align-items:center}
select.search{appearance:auto;font-family:system-ui,sans-serif}
.badge{flex:none;padding:1px 8px;border-radius:99px;background:var(--card2);color:var(--acc2);font-size:11px;font-weight:700}
.hero{padding:12px;border-radius:12px;background:var(--card);border:1px solid var(--line);display:flex;flex-direction:column;gap:3px}
.eyebrow{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--acc2);font-weight:700}
.hero b{font:700 15px ui-monospace,Menlo,Consolas,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.tile{padding:10px 4px;border-radius:11px;background:var(--card);border:1px solid var(--line);text-align:center;display:flex;flex-direction:column;gap:2px}
.tile b{font-size:20px;line-height:1.1}.tile span{font-size:11px;color:var(--mut);font-weight:600}
.tile.ok b{color:var(--ok)}.tile.bad b{color:var(--bad)}
.quick{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.scrim{position:absolute;inset:0;z-index:5;background:rgba(0,0,0,.62);opacity:0;visibility:hidden;transition:opacity .2s,visibility 0s linear .2s}
.scrim.on{opacity:1;visibility:visible;transition:opacity .2s}
.drawer{position:absolute;z-index:6;top:0;bottom:0;left:0;width:84%;max-width:316px;display:flex;flex-direction:column;overflow-y:auto;overscroll-behavior:contain;
  background:#0d0f15;border-right:1px solid var(--line);box-shadow:12px 0 40px rgba(0,0,0,.55);
  transform:translateX(-104%);visibility:hidden;transition:transform .22s ease,visibility 0s linear .22s}
.drawer.on{transform:none;visibility:visible;transition:transform .22s ease}
.dr-top{position:relative;flex:none;display:flex;flex-direction:column;align-items:center;gap:7px;padding:14px 16px 10px;border-bottom:1px solid var(--line)}
.dr-top .mark{width:52px;height:52px;box-shadow:0 8px 24px rgba(255,59,92,.3)}
.dr-name{text-align:center;line-height:1.15;text-transform:uppercase}
.dr-name b{display:block;font-size:16px;letter-spacing:.16em;padding-left:.16em}
.dr-name span{display:block;margin-top:3px;font-size:10px;letter-spacing:.32em;padding-left:.32em;color:var(--acc2);font-weight:600}
.dr-x{position:absolute;top:10px;right:10px;width:34px;height:34px;padding:0;border-radius:50%;border:0;background:var(--card2);color:var(--text);cursor:pointer;display:grid;place-items:center}
.dr-x:hover{background:var(--accd)}
.dr-body{display:flex;flex-direction:column;gap:8px;padding:10px 14px 2px}
.dr-user{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;padding:9px 12px;border:0;border-radius:11px;background:var(--accd);color:#fff;font:700 14px ui-monospace,Menlo,Consolas,monospace;cursor:pointer;overflow:hidden}
.dr-user span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dr-user:hover{filter:brightness(1.1)}
.dr-user.none{background:var(--card2);color:var(--mut);font-family:system-ui,sans-serif;font-weight:600;cursor:default}
.dr-user.none:hover{filter:none}
.dr-stat{text-align:center;color:var(--mut);font-size:13.5px}
.dr-stat>b{color:var(--text);font-size:18px;margin-left:6px}
.dr-stat .stat{justify-content:center;margin-top:3px;gap:10px}
.dr-field{display:flex;flex-direction:column;gap:4px}
.dr-field>small{color:var(--mut);font-size:11px;font-weight:600;letter-spacing:.04em}
.dr-sel{flex-direction:row;align-items:center;gap:10px;padding:0 12px;border:1px solid var(--line);border-radius:11px;background:var(--card);color:var(--acc2)}
.dr-sel:focus-within{border-color:var(--acc)}
.dr-sel select{flex:1;min-width:0;border:0;border-radius:0;background:transparent;padding:10px 0;font:600 13px system-ui,sans-serif;color:var(--text);-webkit-appearance:none;appearance:none;cursor:pointer}
.dr-sel::after{content:"";flex:none;width:7px;height:7px;margin-top:-4px;border-right:2px solid var(--mut);border-bottom:2px solid var(--mut);transform:rotate(45deg)}
.dr-menu{display:flex;flex-direction:column;gap:2px;margin-top:6px;padding:6px 8px;border-top:1px solid var(--line)}
.mi{display:flex;align-items:center;gap:12px;padding:9px 10px;border:0;border-radius:10px;background:none;color:var(--text);font:600 14.5px system-ui,sans-serif;cursor:pointer;text-align:left}
.mi .ic{width:20px;height:20px;color:var(--mut)}
.mi .chev{width:16px;height:16px;margin-left:auto}
.mi .count{margin-left:auto}.mi .count+.chev{margin-left:8px}
.mi:hover{background:var(--card)}
.mi.on{background:var(--card2);box-shadow:inset 3px 0 0 var(--acc)}
.mi.on .ic{color:var(--acc2)}
.dr-foot{margin-top:auto;padding:6px 16px 8px;color:var(--mut);font-size:11px;text-align:center}
@media (max-height:820px){
  .dr-top{flex-direction:row;justify-content:flex-start;gap:12px;padding:12px 56px 12px 14px}
  .dr-top .mark{width:40px;height:40px;box-shadow:0 6px 18px rgba(255,59,92,.28)}
  .dr-name{text-align:left}
  .dr-name b{font-size:14px;padding-left:0}
  .dr-name span{font-size:9px;padding-left:0}
  .dr-x{top:50%;transform:translateY(-50%)}
  .dr-menu{order:1;margin-top:0;border-top:0;border-bottom:1px solid var(--line)}
  .dr-body{order:2}
  .dr-foot{order:3}
}
`;

  const HTML = `
<div class="wrap" id="wrap">
  <div class="bubble" id="bubble" hidden></div>
  <section class="panel" id="panel" hidden>
    <header>
      <button class="icon" id="menu" title="Menu" aria-label="Menu" aria-expanded="false" aria-controls="drawer">${ic("menu")}</button>
      <span class="mark">${mark("mh")}</span>
      <div class="ttl"><b>Nishant <i>Roblox Generator</i></b><small id="sub"></small></div>
      <button class="icon" id="close" title="Close" aria-label="Close">${ic("x")}</button>
    </header>
    <nav class="tabs" aria-label="Sections">
      <button data-tab="create" class="on">Create</button>
      <button data-tab="accounts">Accounts <span class="count" id="count">0</span></button>
    </nav>
    <div class="card pend" id="pend" hidden>
      <div><div class="batch" id="pendBatch" hidden></div><b id="pendUser"></b><div class="muted" id="pendStatus"></div></div>
      <div class="btns">
        <button class="btn ghost" id="goSignup" hidden title="Go to the signup page in this tab and start this signup there">Open signup page</button>
        <button class="btn ghost" id="skip" hidden title="Give up on this account and start the next one of the batch">Skip</button>
        <button class="btn ghost" id="saveNow" title="Save this window's login cookie for this account">Save now</button>
        <button class="btn ghost" id="cancel">Cancel</button>
      </div>
    </div>
    <div class="card pend" id="devCard" hidden>
      <div><div class="batch" id="devBatch"></div><b id="devUser"></b><div class="muted" id="devStatus"></div></div>
      <div class="btns">
        <button class="btn ghost" id="devSkip" title="Give up on this account and go on with the next one">Skip</button>
        <button class="btn ghost" id="devStop" title="Stop here: no more accounts are done">Stop</button>
      </div>
    </div>
    <div class="scroller" id="scroller">
      <div class="pane" data-pane="home" hidden>
        <div class="hero">
          <span class="eyebrow">This tab</span>
          <b id="hMe">Not an account tab</b>
          <span class="muted" id="hMeSub"></span>
        </div>
        <div class="tiles">
          <div class="tile"><b id="hSaved">0</b><span>Saved</span></div>
          <div class="tile ok"><b id="hAlive">0</b><span>Alive</span></div>
          <div class="tile bad"><b id="hEnded">0</b><span>Ended</span></div>
          <div class="tile"><b id="hUnk">0</b><span>Unknown</span></div>
        </div>
        <div class="quick">
          <button class="btn primary" data-go="create">Create accounts</button>
          <button class="btn" data-go="login">Log in</button>
          <button class="btn" data-go="accounts">Accounts</button>
          <button class="btn" id="hCheck" title="Ask Roblox whether each saved login is still alive">Check all</button>
        </div>
        <div class="card" id="hRecentCard" hidden>
          <span class="eyebrow">Latest saved</span>
          <div id="hRecent"></div>
          <button class="link" data-go="history">See all</button>
        </div>
      </div>
      <div class="pane" data-pane="create">
        <label>Birthday<select id="bdayMode"><option value="fixed">The same birthday for every account</option><option value="random">A random birthday for each account</option></select></label>
        <label id="bdayFixed">Date<input type="date" id="bday" min="1900-01-01"></label>
        <div class="two" id="bdayRand" hidden>
          <label>Youngest age<input type="number" id="ageMin" min="13" max="80" step="1" inputmode="numeric"></label>
          <label>Oldest age<input type="number" id="ageMax" min="13" max="80" step="1" inputmode="numeric"></label>
        </div>
        <label>Username style<select id="nameStyle"><option value="dict">Dictionary words (CarterLevel)</option><option value="words">Names like Cort3xR3b3lSpar92962</option><option value="format">My own format (each x is random)</option></select></label>
        <div id="dictWrap" hidden>
          <div class="two">
            <label>Words per name<select id="dictWords"><option value="mixed">2 or 3</option><option value="2">2</option><option value="3">3</option></select></label>
            <label>Numbers at the end<select id="dictNums"><option value="some">Sometimes</option><option value="none">Never</option><option value="always">Always</option></select></label>
          </div>
          <label>Your own words <small class="muted">(optional, added to the dictionary)</small><input type="text" id="dictExtra" maxlength="200" spellcheck="false" autocomplete="off" placeholder="carter, level"></label>
        </div>
        <label id="fmtWrap">Username format<input type="text" id="fmt" spellcheck="false" autocomplete="off" placeholder="nispo_xxxx"></label>
        <div class="hint" id="fmtHint" title="Tap for another example"></div>
        <label>Group for new accounts <small class="muted">(optional)</small><input type="text" id="batchTag" maxlength="24" spellcheck="false" autocomplete="off" placeholder="e.g. batch 1"></label>
        <label class="check count-row">How many accounts<input type="number" id="howMany" min="1" max="50" step="1" inputmode="numeric"></label>
        <label class="check"><input type="checkbox" id="auto"> Click Continue / Sign Up for me</label>
        <label class="check"><input type="checkbox" id="blockout"> Block "Log out" in account tabs (keeps saved logins alive)</label>
        <label class="check"><input type="checkbox" id="autocheck"> Check saved logins once a day (shows which ones died)</label>
        <div class="btns">
          <button class="btn" id="saveCfg">Save config</button>
          <button class="btn primary" id="create">Create account</button>
        </div>
        <p class="note" id="batchNote" hidden></p>
        <p class="note">You solve the CAPTCHA. A new account is kept in this extension and its tab becomes that account's tab. With more than one, the same tab is used for each signup and the next one starts when the previous account is saved. Each saved account opens in its own tab, signed in side by side. The signup page (roblox.com/CreateAccount or roblox.com) is picked in the menu.</p>
      </div>
      <div class="pane" data-pane="accounts" hidden>
        <div class="btns">
          <button class="btn primary" id="export">Export all</button>
          <button class="btn" id="copyAll">Copy all</button>
          <button class="btn" id="checkAll" title="Ask Roblox whether each saved login is still alive">Check all</button>
        </div>
        <div class="stat" id="stat" hidden></div>
        <div class="fmt" role="group" aria-label="Format for Copy and Export"><span>Copy as</span><button class="seg" id="fmtUP" title="Copy and export username:password">user:pass</button><button class="seg" id="fmtFull" title="Copy and export username:password:cookie">user:pass:cookie</button><button class="seg" id="fmtCk" title="Copy and export only the cookie (accounts without one are left out)">cookie</button></div>
        <input class="search" id="search" type="text" placeholder="Search username" spellcheck="false" autocomplete="off">
        <select class="search" id="tagFilter" aria-label="Show one group" title="Show only one group" hidden></select>
        <div class="selbar" id="selbar" hidden>
          <label class="check"><input type="checkbox" class="pick" id="selAll"><span id="selCount">Select all</span></label>
          <div class="acts">
            <button class="mini open" id="selOpen" title="Open each ticked account in its own tab, signed in as that account">Login</button>
            <button class="mini" id="selCopy" title="Copy the ticked accounts">Copy</button>
            <button class="mini" id="selExport" title="Download the ticked accounts">Export</button>
            <button class="mini" id="selCheck" title="Ask Roblox whether the ticked logins are still alive">Check</button>
            <button class="mini" id="selDev" title="Log the ticked accounts out of all their OTHER devices (each opens on Roblox's Security page; the login saved here stays signed in)">Log out devices</button>
            <button class="mini" id="selPw" title="Change the password of the ticked accounts (each opens on Roblox's Account Info page; the new password is saved here)">Change password</button>
            <button class="mini" id="selTag" title="Put the ticked accounts in a group (or take them out of one)">Group</button>
            <button class="mini" id="selHide" title="Hide the ticked accounts from the list. They keep their cookie and are still checked every day">Hide</button>
            <button class="mini del" id="selDel" title="Delete the ticked accounts">Delete</button>
            <button class="mini" id="selClear" title="Untick everything">Clear</button>
          </div>
        </div>
        <div class="card" id="tagBox" hidden>
          <b>Group</b>
          <div class="muted" id="tagWho"></div>
          <input type="text" id="tagName" list="tagList" maxlength="24" placeholder="Group name, e.g. batch 1" spellcheck="false" autocomplete="off">
          <datalist id="tagList"></datalist>
          <div class="btns">
            <button class="btn primary" id="tagApply">Put in group</button>
            <button class="btn" id="tagRemove" title="Take the ticked accounts out of their group">Remove group</button>
            <button class="btn" id="tagCancel">Cancel</button>
          </div>
        </div>
        <div class="card" id="pwBox" hidden>
          <b>Change password</b>
          <div class="muted" id="pwWho"></div>
          <label class="check"><input type="radio" name="pwMode" id="pwSame" checked><span>One new password for all</span></label>
          <input type="text" id="pwNew" placeholder="New password (8 or more characters)" spellcheck="false" autocomplete="off">
          <label class="check"><input type="radio" name="pwMode" id="pwRand"><span>A random password for each account</span></label>
          <p class="note">One account at a time, in a tab of its own on Roblox's Account Info page: the saved password goes in as the current one, the new one twice, and Roblox's own Save button is pressed. The new password is saved here once Roblox accepts it.</p>
          <div class="btns">
            <button class="btn primary" id="pwGo">Change password</button>
            <button class="btn ghost" id="pwCancel">Cancel</button>
          </div>
        </div>
        <p class="note" id="devNote" style="white-space:pre-wrap" hidden></p>
        <button class="link" id="showHidden" hidden></button>
        <div class="list" id="list"></div>
        <details class="imp">
          <summary>Import / delete</summary>
          <textarea id="impText" placeholder="Paste user:pass:cookie or user:pass lines" spellcheck="false"></textarea>
          <div class="btns">
            <button class="btn" id="import">Import</button>
            <button class="btn" id="importLogin" title="Import, then log in the lines that have no cookie (user:pass only), one after another">Import &amp; log in</button>
            <label class="btn" style="cursor:pointer">File...<input type="file" id="impFile" accept=".txt,text/plain" hidden></label>
            <button class="btn danger" id="clear">Delete all</button>
          </div>
        </details>
      </div>
      <div class="pane" data-pane="login" hidden>
        <label>Log in an existing account<input type="text" id="liUser" placeholder="Username (or user:pass)" spellcheck="false" autocomplete="off"></label>
        <input type="text" id="liPass" placeholder="Password" spellcheck="false" autocomplete="off">
        <div class="btns"><button class="btn primary" id="liGo">Log in &amp; save</button></div>
        <p class="note">Opens roblox.com/login, types them in and clicks Log in. You solve the CAPTCHA; the account is then saved like a created one. Pasting user:pass into the first box fills both. Accounts saved without a cookie (Accounts tab) log in the same way with their user:pass.</p>
        <button class="link" id="goImport">Have a list? Import it and log in</button>
      </div>
      <div class="pane" data-pane="history" hidden>
        <p class="note" id="hisBatch" hidden></p>
        <div class="list long" id="hisList"></div>
      </div>
      <div class="pane" data-pane="help" hidden>
        <div class="card">
          <b>How it works</b>
          <p class="note"><b>Create</b>: set a birthday and a username format, then press Create. You solve the CAPTCHA; each new account is saved here as user:pass:cookie and opens in its own tab.</p>
          <p class="note"><b>Accounts</b>: tick accounts to log in, copy, export, check, hide or delete them, press "Log out devices" to log them out of all their other devices (the login saved here stays signed in), or "Change password" to give them a new password. Copy and Export follow the "Copy accounts as" setting in the menu.</p>
          <p class="note"><b>Log in</b>: type a username and password (or tick accounts with no cookie in Accounts); they are logged in one after another and you solve each CAPTCHA.</p>
        </div>
        <button class="btn" id="diag">Copy page diagnostics</button>
        <p class="note">If a form doesn't fill in on the real page, press this and paste the result to Claude.</p>
      </div>
    </div>
    <div class="scrim" id="scrim"></div>
    <nav class="drawer" id="drawer" aria-label="Menu">
      <div class="dr-top">
        <span class="mark">${mark("md")}</span>
        <div class="dr-name"><b>Nishant</b><span>Roblox Generator</span></div>
        <button class="dr-x" id="drClose" title="Close menu" aria-label="Close menu">${ic("x")}</button>
      </div>
      <div class="dr-body">
        <button class="dr-user none" id="drUser" type="button" disabled>${ic("user")}<span id="drUserName">No account in this tab</span></button>
        <div class="dr-stat">Saved accounts:<b id="drSaved">0</b><div class="stat" id="drChips"></div></div>
        <div class="dr-field"><small>Signup page</small>
          <label class="dr-sel">${ic("globe")}<select id="signupPage" aria-label="Signup page" title="Where each signup starts. If the birthday can't be set on one, the other page is tried once."><option value="createaccount">roblox.com/CreateAccount</option><option value="home">roblox.com (home page)</option></select></label>
        </div>
        <div class="dr-field"><small>Copy accounts as</small>
          <label class="dr-sel">${ic("copy")}<select id="drCopy" aria-label="Copy accounts as"><option value="full">user:pass:cookie</option><option value="userpass">user:pass</option><option value="cookie">cookie only</option></select></label>
        </div>
      </div>
      <div class="dr-menu">
        <button class="mi" data-go="home">${ic("home")}<span>Home</span>${ic("chev", "chev")}</button>
        <button class="mi on" data-go="create">${ic("plus")}<span>Create</span>${ic("chev", "chev")}</button>
        <button class="mi" data-go="accounts">${ic("users")}<span>Accounts</span><span class="count" id="drCount">0</span>${ic("chev", "chev")}</button>
        <button class="mi" data-go="login">${ic("login")}<span>Log in</span>${ic("chev", "chev")}</button>
        <button class="mi" data-go="history">${ic("clock")}<span>History</span>${ic("chev", "chev")}</button>
        <button class="mi" data-go="help">${ic("help")}<span>Help</span>${ic("chev", "chev")}</button>
      </div>
      <div class="dr-foot">Nishant Roblox Generator &middot; v<span id="ver"></span></div>
    </nav>
  </section>
  <button class="fab" id="fab" title="Nishant Roblox Generator" aria-label="Nishant Roblox Generator">${mark("mf")}</button>
</div>`;

  const host = document.createElement("div");
  host.id = "n-roblox-helper";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>${CSS}</style>${HTML}`;
  const $ = (sel) => root.querySelector(sel);
  const mk = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };

  let bubbleTimer = 0;
  function toast(text, kind) {
    const b = $("#bubble");
    b.textContent = text;
    b.className = "bubble" + (kind ? " " + kind : "");
    b.hidden = false;
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => (b.hidden = true), 4500);
  }

  function setStatus(text) {
    if (state.status === text) return;
    state.status = text;
    render();
  }

  // one line per account, in the format picked with the "Copy as" switch
  const accountLine = (a) => (state.copyFormat === "userpass" ? `${a.username}:${a.password}` : state.copyFormat === "cookie" ? a.cookie || "" : `${a.username}:${a.password}:${a.cookie || ""}`);
  const fmtName = () => (state.copyFormat === "userpass" ? "user:pass" : state.copyFormat === "cookie" ? "cookie only" : "user:pass:cookie");
  const linesOf = (list) => list.map(accountLine).filter(Boolean).join("\n");
  const COPY_FORMATS = ["full", "userpass", "cookie"];
  const asFormat = (v) => (COPY_FORMATS.includes(v) ? v : "full");

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const t = document.createElement("textarea");
      t.value = text;
      t.style.cssText = "position:fixed;opacity:0;top:0;left:0";
      document.body.appendChild(t);
      t.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {}
      t.remove();
      return ok;
    }
  }

  function stageText(p) {
    const login = p.mode === "login";
    const where = login ? LOGIN_NAME : pageName(pageOf(p.page || state.config.signupPage));
    if (p.stage === "opening") {
      if (p.gaveUp) {
        const button = login ? "Open login page" : "Open signup page";
        return p.signedIn
          ? `Couldn't open ${where}: this window is signed in to a Roblox login that isn't saved here. Press ${button} to sign this window out of it and try again.`
          : `Couldn't open ${where}. Press ${button} to try again.`;
      }
      if (p.goAt && !p.sentAt) {
        const s = Math.ceil((p.goAt - Date.now()) / 1000);
        if (s > 0) return `Saved. Waiting ${s} s, then going to ${where}...`;
      }
      return p.hops ? `Going to ${where} again (try ${p.hops + 1})...` : `Going to ${where}...`;
    }
    if (p.stage === "submitted") return "Submitted - waiting for the login cookie...";
    if (login) return "Typing the username and password...";
    return p.altTried ? `Filling the form (the birthday didn't work on the other page, so this is ${where})...` : "Filling the form...";
  }

  // how the last batch ended, for the Create tab
  function batchNoteText(b) {
    const login = b.mode === "login";
    const base = `Last ${login ? "login batch" : "batch"}: ${b.done} of ${b.total} saved${b.skipped ? `, ${b.skipped} skipped` : ""}`;
    const why = {
      finished: ".",
      stopped: " - you stopped it.",
      timeout: ` - a ${login ? "login" : "signup"} wasn't finished within 30 minutes, so the batch stopped.`,
      signedin: ` - this window got signed in to Roblox again (${login ? "logging in" : "signup"} only works signed out), so the batch stopped.`,
      tab: ` - the ${login ? "login" : "signup"} tab couldn't be opened, so the batch stopped.`
    };
    return base + (why[b.why] || ".");
  }

  // what the "Log out devices" card says about the account in progress
  function devStatusText(t) {
    const c = t.cur;
    const pw = t.kind === "pw";
    if (!c) return "Starting the next account...";
    if (c.verdict === "ok") return "Done. Closing its tab...";
    if (c.fail) return "Couldn't finish this one...";
    if (c.last != null && c.last !== 0 && c.last >= 300) return `Roblox answered HTTP ${c.last}. Waiting to see if the page tries again...`;
    if (pw) {
      if (c.stage === "confirmed") return "Pressed Save. Waiting for Roblox's answer...";
      if (c.stage === "clicked") return "Password boxes filled in. Looking for the Save button...";
      return "Opening Roblox's Account Info page and looking for the password boxes...";
    }
    if (c.stage === "confirmed") return "Confirmed. Waiting for Roblox's answer...";
    if (c.stage === "clicked") return 'Pressed "Log Out of All Other Sessions". Confirming in its pop-up...';
    return "Opening Roblox's Security page and looking for the button...";
  }

  // how the last "Log out devices" run ended, for the Accounts tab
  function devNoteText(d) {
    const pw = d.kind === "pw";
    const bits = [`${d.ok} of ${d.total} account${d.total === 1 ? "" : "s"} ${pw ? "got a new password" : "logged out of other devices"}`];
    if (d.failed) bits.push(`${d.failed} failed`);
    if (d.skipped) bits.push(`${d.skipped} skipped`);
    if (d.left) bits.push(`${d.left} not done`);
    let text = `Last "${pw ? "Change password" : "Log out devices"}" run: ${bits.join(", ")}${d.why === "stopped" ? " - you stopped it." : "."}`;
    const bad = (d.results || []).filter((r) => !r.ok && !r.skipped);
    if (bad.length) {
      text += "\n" + bad.slice(0, 4).map((r) => `${r.username}: ${r.note}`).join("\n");
      if (bad.length > 4) text += `\n...and ${bad.length - 4} more (each account's line below says why).`;
      text += "\nThe tabs of the first failures stay open. In one of them: menu > Help > Copy page diagnostics, then paste it to Claude.";
    }
    return text;
  }

  // What the last session check said about an account: { cls: ok | bad | unk | off, tip }
  function health(a) {
    if (!a.cookie) return { cls: "off", tip: "No cookie saved, so there is nothing to check" };
    const when = a.checkedAt ? ` (${ago(a.checkedAt)})` : "";
    if (a.loggedOut) return { cls: "bad", tip: `Session ended${when}. Click to check again.` };
    if (a.checkNote) return { cls: "unk", tip: `Couldn't check${when}: ${a.checkNote}. Click to try again.` };
    if (a.checkedAt) return { cls: "ok", tip: `Alive${when}. Click to check again.` };
    return { cls: "unk", tip: "Not checked yet. Click to check now." };
  }

  // how many saved logins the session checks found alive, ended, or couldn't tell
  function counts() {
    let ok = 0;
    let bad = 0;
    let unk = 0;
    for (const a of state.accounts) {
      const c = health(a).cls;
      if (c === "ok") ok++;
      else if (c === "bad") bad++;
      else if (c === "unk") unk++;
    }
    return { ok, bad, unk };
  }

  function fillChips(el, c) {
    el.textContent = "";
    el.append(mk("span", "chip ok", `${c.ok} alive`), mk("span", "chip bad", `${c.bad} ended`), mk("span", "chip unk", `${c.unk} unknown`));
  }

  function renderCheck() {
    const stat = $("#stat");
    stat.hidden = !state.accounts.length;
    fillChips(stat, counts());
    const left = state.queue.length;
    const paused = !!(state.backoff && state.backoff.until > Date.now());
    const btn = $("#checkAll");
    btn.disabled = !state.accounts.length || left > 0;
    btn.textContent = left && paused ? "Paused" : left ? `Checking... ${left}` : "Check all";
    btn.title = paused
      ? `Roblox asked for a pause; checking carries on about ${hhmm(state.backoff.until)}`
      : "Ask Roblox whether each saved login is still alive";
  }

  // the accounts that match the search box
  const NO_TAG = "\u0000none";
  const tagMatch = (a) => !state.tagFilter || (state.tagFilter === NO_TAG ? !a.tag : a.tag === state.tagFilter);
  const allTags = () => [...new Set(state.accounts.map((a) => a.tag).filter(Boolean))].sort((x, y) => x.localeCompare(y));
  function shown() {
    const q = norm(state.query);
    return state.accounts.filter((a) => (state.showHidden || !a.hidden) && tagMatch(a) && (!q || norm(a.username).includes(q)));
  }
  // the group menu above the list (only there when some account has a group)
  function renderTags() {
    const sel = $("#tagFilter");
    const tags = allTags();
    sel.hidden = !tags.length;
    if (state.tagFilter && state.tagFilter !== NO_TAG && !tags.includes(state.tagFilter)) state.tagFilter = "";
    if (!tags.length) state.tagFilter = "";
    const count = (f) => state.accounts.filter((a) => (f === NO_TAG ? !a.tag : a.tag === f)).length;
    sel.textContent = "";
    const add = (value, text) => {
      const o = document.createElement("option");
      o.value = value;
      o.textContent = text;
      sel.appendChild(o);
    };
    add("", `All groups (${state.accounts.length})`);
    for (const t of tags) add(t, `${t} (${count(t)})`);
    add(NO_TAG, `No group (${count(NO_TAG)})`);
    sel.value = state.tagFilter;
    $("#tagList").textContent = "";
    for (const t of tags) {
      const o = document.createElement("option");
      o.value = t;
      $("#tagList").appendChild(o);
    }
  }

  // forgets ticked accounts that no longer exist
  function pruneSel() {
    if (!state.sel.size) return;
    const have = new Set(state.accounts.map((a) => a.username));
    for (const u of state.sel) if (!have.has(u)) state.sel.delete(u);
  }

  // the bar above the list: tick-all box, how many are ticked, and what to do with them
  function renderSel() {
    $("#selbar").hidden = !state.accounts.length;
    const items = shown();
    const n = state.sel.size;
    const ticked = items.filter((a) => state.sel.has(a.username)).length;
    const all = $("#selAll");
    all.checked = items.length > 0 && ticked === items.length;
    all.indeterminate = ticked > 0 && ticked < items.length;
    all.disabled = !items.length;
    $("#selCount").textContent = n ? `${n} selected` : `Select all (${items.length})`;
    for (const id of ["#selOpen", "#selCopy", "#selExport", "#selCheck", "#selDev", "#selPw", "#selHide", "#selDel", "#selClear"]) $(id).disabled = !n;
    if (state.devTask) {
      $("#selDev").disabled = true; // one run at a time
      $("#selPw").disabled = true;
      $("#selDev").title = $("#selPw").title = "A log-out or password run is going. Stop it first (the card above)";
    } else {
      $("#selDev").title = "Log the ticked accounts out of all their OTHER devices (each opens on Roblox's Security page; the login saved here stays signed in)";
      $("#selPw").title = "Change the password of the ticked accounts (each opens on Roblox's Account Info page; the new password is saved here)";
    }
    const allHidden = n > 0 && state.accounts.filter((a) => state.sel.has(a.username)).every((a) => a.hidden);
    $("#selHide").textContent = allHidden ? "Unhide" : "Hide";
    const nh = state.accounts.filter((a) => a.hidden).length;
    const sh = $("#showHidden");
    sh.hidden = !nh;
    sh.textContent = state.showHidden ? `Hide the ${nh} hidden again` : `Show ${nh} hidden`;
  }

  function renderList() {
    const list = $("#list");
    const keep = list.scrollTop; // the list is redrawn after every check: stay where the person was
    const items = shown();
    list.textContent = "";
    if (!items.length) {
      list.appendChild(mk("div", "empty", state.accounts.length ? "No match." : "No accounts yet."));
      return;
    }
    for (const a of items.slice(0, LIST_CAP)) {
      const row = mk("div", "acc");
      row.dataset.user = a.username;
      const top = mk("div", "top");
      const pick = mk("input", "pick");
      pick.type = "checkbox";
      pick.dataset.act = "sel";
      pick.title = "Tick to log in, export, check or delete with the buttons above the list";
      pick.checked = state.sel.has(a.username);
      row.classList.toggle("sel", pick.checked);
      const h = health(a);
      const dot = mk("button", "dot " + h.cls);
      dot.dataset.act = "check";
      dot.title = h.tip;
      if (h.cls === "off") dot.disabled = true;
      top.append(pick, dot, mk("span", "uname", a.username + (a.hidden ? " (hidden)" : "")));
      if (a.tag) top.appendChild(mk("span", "badge", a.tag));
      const acts = mk("div", "acts");
      const openBtn = mk("button", "mini open", "Open");
      openBtn.dataset.act = "open";
      if (!a.cookie) {
        if (a.password) {
          // nothing to open it with, but its user:pass can log it in
          openBtn.textContent = "Log in";
          openBtn.dataset.act = "passlogin";
          openBtn.title = "No cookie saved: log in with its user:pass and save the cookie";
        } else {
          openBtn.disabled = true;
          openBtn.title = "No cookie saved for this account";
        }
      }
      const show = mk("button", "mini", state.reveal.has(a.username) ? "Hide" : "Show");
      show.dataset.act = "show";
      const copy = mk("button", "mini", "Copy");
      copy.dataset.act = "copy";
      const del = mk("button", "mini del", "✕");
      del.dataset.act = "del";
      acts.append(openBtn, show, copy, del);
      top.appendChild(acts);
      row.appendChild(top);

      const when = new Date(a.createdAt || Date.now()).toLocaleString([], {
        month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
      });
      let detail = `saved ${when}${a.birthday ? `  ·  born ${a.birthday}` : ""}`;
      if (state.reveal.has(a.username)) {
        const c = a.cookie || "";
        detail += `\npass: ${a.password}\ncookie: ${c ? c.slice(0, 40) + "..." + c.slice(-6) : "(none)"}`;
      } else {
        detail += a.cookie ? "  ·  cookie saved" : "  ·  no cookie";
      }
      const tabsOpen = state.openCounts[a.username] || 0;
      const here = state.me && norm(state.me.username) === norm(a.username);
      if (here) detail += "  ·  this tab";
      else if (tabsOpen) detail += `  ·  open in ${tabsOpen} tab${tabsOpen > 1 ? "s" : ""}`;
      if (a.loggedOut) detail += "  ·  session ended";
      if (a.devicesNote) detail += `\nlog out devices failed: ${a.devicesNote}`;
      else if (a.devicesOutAt) detail += `\nother devices logged out ${ago(a.devicesOutAt)}`;
      if (a.passNote) detail += `\nchange password failed: ${a.passNote}`;
      else if (a.passwordChangedAt) detail += `\npassword changed ${ago(a.passwordChangedAt)}`;
      if (a.nextPassword) detail += `\nnew password not confirmed (if the old one stops working, try this one): ${a.nextPassword}`;
      const det = mk("div", "det", detail);
      det.style.whiteSpace = "pre-wrap";
      row.appendChild(det);
      list.appendChild(row);
    }
    if (items.length > LIST_CAP) {
      list.appendChild(mk("div", "empty", `Showing ${LIST_CAP} of ${items.length} - type in the search box to find the rest.`));
    }
    list.scrollTop = keep;
  }

  // While the next signup of a batch waits its turn the card counts down, so it is redrawn every half second.
  let waitTimer = null;
  function watchWait() {
    const p = state.pending;
    const waiting = !!(p && p.stage === "opening" && p.goAt && !p.sentAt && p.goAt > Date.now() - 1500);
    if (waiting && !waitTimer) waitTimer = setInterval(render, 500);
    else if (!waiting && waitTimer) {
      clearInterval(waitTimer);
      waitTimer = null;
    }
  }

  function render() {
    watchWait();
    renderTags();
    for (const [id, f] of [["#fmtUP", "userpass"], ["#fmtFull", "full"], ["#fmtCk", "cookie"]]) {
      $(id).classList.toggle("on", state.copyFormat === f);
      $(id).setAttribute("aria-pressed", String(state.copyFormat === f));
    }
    $("#export").title = `Download all accounts as ${fmtName()}`;
    $("#copyAll").title = `Copy all accounts as ${fmtName()}`;
    $("#selExport").title = `Download the ticked accounts as ${fmtName()}`;
    $("#selCopy").title = `Copy the ticked accounts as ${fmtName()}`;
    const base = state.accounts.length ? `${state.accounts.length} saved` : "no accounts yet";
    $("#sub").textContent = state.me ? `${base} · this tab: ${state.me.username}` : base;
    const fab = $("#fab");
    fab.classList.toggle("bound", !!state.me);
    fab.classList.toggle("dead", !!(state.me && state.me.loggedOut));
    fab.title = state.me ? `This tab: ${state.me.username}` : "Nishant Roblox Generator";
    $("#count").textContent = String(state.accounts.length);
    const p = state.pending;
    $("#pend").hidden = !p;
    const b = p && state.batch && state.batch.id === p.batchId ? state.batch : null;
    if (p) {
      $("#pendBatch").hidden = !b;
      if (b) $("#pendBatch").textContent = `Account ${b.done + 1} of ${b.total}`;
      $("#goSignup").hidden = p.stage !== "opening";
      $("#goSignup").textContent = p.mode === "login" ? "Open login page" : "Open signup page";
      $("#goSignup").title = p.mode === "login" ? "Go to the login page in this tab and start this login there" : "Go to the signup page in this tab and start this signup there";
      $("#skip").hidden = !(b && b.queue && b.queue.length); // only while there is a next account to go on with
      $("#cancel").textContent = b ? "Stop batch" : "Cancel";
      $("#pendUser").textContent = p.username;
      $("#pendStatus").textContent = state.status || stageText(p);
    }
    const note = $("#batchNote");
    note.hidden = !(state.lastBatch && !p);
    if (!note.hidden) note.textContent = batchNoteText(state.lastBatch);
    const dt = state.devTask;
    $("#devCard").hidden = !dt;
    if (dt) {
      const done = (dt.results || []).length;
      $("#devBatch").textContent = `${dt.kind === "pw" ? "Changing passwords" : "Logging out other devices"} - account ${Math.min(done + 1, dt.total)} of ${dt.total}`;
      $("#devUser").textContent = dt.cur ? dt.cur.username : "...";
      $("#devStatus").textContent = devStatusText(dt);
      $("#devSkip").hidden = !dt.cur;
    }
    const dn = $("#devNote");
    dn.hidden = !(state.lastDev && !dt);
    if (!dn.hidden) dn.textContent = devNoteText(state.lastDev);
    renderCheck();
    renderSel();
    renderMenu();
    if (state.open) renderList(); // a closed panel isn't drawn (a long list is redrawn after every check)
    if (state.open && state.tab === "history") renderHistory();
  }

  // the menu drawer and the Home section: who this tab is, and the numbers
  function renderMenu() {
    const n = state.accounts.length;
    const c = counts();
    const me = state.me;
    $("#drSaved").textContent = String(n);
    $("#drCount").textContent = String(n);
    $("#drChips").hidden = !n;
    fillChips($("#drChips"), c);
    const u = $("#drUser");
    u.disabled = !me;
    u.classList.toggle("none", !me);
    u.title = me ? "Show this tab's account in the Accounts list" : "This tab isn't signed in as one of the saved accounts";
    $("#drUserName").textContent = me ? me.username : "No account in this tab";
    $("#drCopy").value = state.copyFormat;
    const acc = me ? state.accounts.find((a) => norm(a.username) === norm(me.username)) : null;
    const h = acc ? health(acc) : null;
    $("#hMe").textContent = me ? me.username : "Not an account tab";
    $("#hMeSub").textContent = !me
      ? "Open an account from the Accounts list: it gets its own tab, signed in."
      : !h ? "Not saved in this extension."
      : h.cls === "bad" ? "Session ended - log it in again."
      : h.cls === "ok" ? `Session alive (checked ${ago(acc.checkedAt)}).`
      : h.cls === "off" ? "No cookie saved for it."
      : "Not checked yet.";
    $("#hSaved").textContent = String(n);
    $("#hAlive").textContent = String(c.ok);
    $("#hEnded").textContent = String(c.bad);
    $("#hUnk").textContent = String(c.unk);
    const all = $("#checkAll");
    const hc = $("#hCheck");
    hc.disabled = all.disabled;
    hc.textContent = all.textContent;
    hc.title = all.title;
    const newest = state.accounts.slice().sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0)).slice(0, 3);
    $("#hRecentCard").hidden = !newest.length;
    const rec = $("#hRecent");
    rec.textContent = "";
    for (const a of newest) {
      const row = mk("div", "rrow");
      row.append(mk("span", "dot " + health(a).cls), mk("span", "uname", a.username), mk("span", "muted", a.createdAt ? ago(a.createdAt) : ""));
      rec.appendChild(row);
    }
  }

  // the History section: how the last batch ended, then the newest accounts first
  function renderHistory() {
    const note = $("#hisBatch");
    note.hidden = !state.lastBatch;
    if (state.lastBatch) note.textContent = batchNoteText(state.lastBatch);
    const list = $("#hisList");
    list.textContent = "";
    const items = state.accounts.slice().sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0)).slice(0, HISTORY_CAP);
    if (!items.length) {
      list.appendChild(mk("div", "empty", "Nothing saved yet."));
      return;
    }
    for (const a of items) {
      const row = mk("div", "hrow"); // not "acc": that class is only for the rows of the Accounts list
      const top = mk("div", "top");
      top.append(mk("span", "uname", a.username), mk("span", "badge", SOURCE_NAME[a.source] || "Saved"));
      const when = new Date(a.createdAt || Date.now()).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
      row.append(top, mk("div", "det", `${when}${a.createdAt ? `  ·  ${ago(a.createdAt)}` : ""}`));
      list.appendChild(row);
    }
  }

  function fillForm() {
    $("#bday").value = parseBirthday(state.config.birthday) ? state.config.birthday : "";
    $("#fmt").value = state.config.usernameFormat || "";
    $("#bdayMode").value = state.config.birthdayMode === "random" ? "random" : "fixed";
    $("#ageMin").value = String(state.config.ageMin);
    $("#ageMax").value = String(state.config.ageMax);
    $("#nameStyle").value = ["dict", "format"].includes(state.config.usernameStyle) ? state.config.usernameStyle : "words";
    $("#dictWords").value = ["2", "3"].includes(String(state.config.dictWords)) ? String(state.config.dictWords) : "mixed";
    $("#dictNums").value = ["none", "always"].includes(state.config.dictNums) ? state.config.dictNums : "some";
    $("#dictExtra").value = state.config.dictExtra || "";
    $("#batchTag").value = state.config.batchTag || "";
    $("#signupPage").value = pageOf(state.config.signupPage);
    $("#howMany").value = String(Number.isInteger(state.config.count) ? state.config.count : 1);
    $("#auto").checked = !!state.config.autoClick;
    $("#blockout").checked = state.config.blockLogout !== false;
    $("#autocheck").checked = state.config.autoCheck !== false;
    checkForm();
  }

  function readForm() {
    return {
      birthday: $("#bday").value.trim(),
      usernameFormat: $("#fmt").value.trim(),
      birthdayMode: $("#bdayMode").value === "random" ? "random" : "fixed",
      ageMin: $("#ageMin").value.trim(),
      ageMax: $("#ageMax").value.trim(),
      usernameStyle: ["dict", "format"].includes($("#nameStyle").value) ? $("#nameStyle").value : "words",
      dictWords: ["2", "3"].includes($("#dictWords").value) ? $("#dictWords").value : "mixed",
      dictNums: ["none", "always"].includes($("#dictNums").value) ? $("#dictNums").value : "some",
      dictExtra: $("#dictExtra").value.trim().slice(0, 200),
      batchTag: $("#batchTag").value.trim().slice(0, 24),
      signupPage: pageOf($("#signupPage").value),
      count: $("#howMany").value.trim(),
      autoClick: $("#auto").checked,
      blockLogout: $("#blockout").checked,
      autoCheck: $("#autocheck").checked
    };
  }

  // a whole number from 1 to MAX_BATCH, or null
  const parseCount = (v) => {
    const n = /^\d{1,3}$/.test(String(v).trim()) ? Number(v) : NaN;
    return n >= 1 && n <= MAX_BATCH ? n : null;
  };

  function checkForm() {
    const cfg = readForm();
    const hint = $("#fmtHint");
    $("#fmtWrap").hidden = cfg.usernameStyle !== "format";
    $("#dictWrap").hidden = cfg.usernameStyle !== "dict";
    $("#bdayFixed").hidden = cfg.birthdayMode === "random";
    $("#bdayRand").hidden = cfg.birthdayMode !== "random";
    const problem = cfg.usernameStyle === "format" ? checkFormat(cfg.usernameFormat) : cfg.usernameStyle === "dict" ? checkDict(cfg) : null;
    hint.className = "hint" + (problem ? " bad" : "");
    let example = "";
    if (!problem) {
      try {
        example = makeName(cfg);
      } catch {}
    }
    hint.textContent = problem || (example ? `Example: ${example}   (tap for another)` : "Couldn't make an example name.");
    const n = parseCount(cfg.count);
    $("#create").textContent = n && n > 1 ? `Create ${n} accounts` : "Create account";
    return problem;
  }

  function validForm() {
    const cfg = readForm();
    let ages = {};
    if (cfg.birthdayMode === "random") {
      const lo = /^\d{1,2}$/.test(cfg.ageMin) ? Number(cfg.ageMin) : NaN;
      const hi = /^\d{1,2}$/.test(cfg.ageMax) ? Number(cfg.ageMax) : NaN;
      if (!(lo >= 13 && hi <= 80 && lo <= hi)) return { error: "Ages: whole numbers from 13 to 80, youngest not above oldest." };
      ages = { ageMin: lo, ageMax: hi };
    } else if (!parseBirthday(cfg.birthday)) return { error: "Pick a valid birthday first." };
    const problem = cfg.usernameStyle === "format" ? checkFormat(cfg.usernameFormat) : cfg.usernameStyle === "dict" ? checkDict(cfg) : null;
    if (problem) return { error: problem };
    const count = parseCount(cfg.count);
    if (!count) return { error: `How many accounts: a whole number from 1 to ${MAX_BATCH}.` };
    return { value: { ...cfg, ...ages, count } };
  }

  async function saveConfig(cfg) {
    state.config = { ...DEFAULT_CONFIG, ...cfg };
    state.dirty = false;
    await chrome.storage.local.set({ config: state.config });
  }

  function setOpen(open) {
    state.open = open;
    $("#panel").hidden = !open;
    if (!open) setDrawer(false, false);
    if (open) render();
  }

  function setTab(tab) {
    if (!TABS.includes(tab)) tab = "create";
    state.tab = tab;
    for (const b of root.querySelectorAll(".tabs button")) b.classList.toggle("on", b.dataset.tab === tab);
    for (const m of root.querySelectorAll(".mi")) m.classList.toggle("on", m.dataset.go === tab);
    for (const p of root.querySelectorAll(".pane")) p.hidden = p.dataset.pane !== tab;
    if (tab === "history") renderHistory();
  }

  const drawerOpen = () => $("#drawer").classList.contains("on");

  // The menu slides over the panel. While it is open the rest of the panel is inert, so Tab and clicks stay inside it.
  function setDrawer(open, refocus = true) {
    const was = drawerOpen();
    $("#drawer").classList.toggle("on", open);
    $("#scrim").classList.toggle("on", open);
    $("#menu").setAttribute("aria-expanded", String(open));
    for (const sel of ["header", ".tabs", "#pend", "#devCard", "#scroller"]) $(sel).inert = open;
    if (open && !was) $("#drClose").focus({ preventScroll: true });
    else if (!open && was && refocus) $("#menu").focus({ preventScroll: true });
  }

  // a menu entry (or a button that says "go to ..."): show that section and close the menu
  function go(section) {
    setTab(section);
    setDrawer(false);
    $("#scroller").scrollTop = 0;
  }

  function applyPos() {
    const wrap = $("#wrap");
    wrap.style.right = state.pos.right + "px";
    wrap.style.bottom = state.pos.bottom + "px";
    $("#panel").style.maxHeight = Math.max(260, Math.min(640, window.innerHeight - state.pos.bottom - 80)) + "px";
  }

  /* ---------- actions ---------- */

  // `count` different credentials in the chosen format (names already saved here are left out)
  function makeCredentials(cfg, count) {
    const taken = new Set(state.accounts.map((a) => norm(a.username)));
    const out = [];
    for (let tries = 0; out.length < count && tries < count * 40 + 40; tries++) {
      let username;
      try {
        username = makeName(cfg);
      } catch {
        break;
      }
      if (taken.has(norm(username))) continue;
      taken.add(norm(username));
      out.push({ username, password: makePassword(), ...(cfg.birthdayMode === "random" ? { birthday: randomBirthday(cfg.ageMin, cfg.ageMax) } : {}) });
    }
    return out;
  }

  // Logs existing accounts in with their user:pass: one after another in this tab (a new tab when this one is an account's
  // own), the same way a batch of signups runs. Each one is saved with the cookie Roblox gives it; you solve the CAPTCHA.
  async function beginLogins(creds) {
    const seen = new Set();
    const list = [];
    for (const c of creds) {
      const key = norm(c.username);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ username: c.username, password: c.password });
    }
    const bad = list.find((c) => !/^[A-Za-z0-9_]{3,20}$/.test(c.username) || !c.password || c.password.length > 200);
    if (bad) return toast(`${bad.username || "A line"}: not a valid username and password.`, "warn");
    if (!list.length) return toast("Nothing to log in.", "warn");
    if (list.length > MAX_LOGIN_BATCH) return toast(`Log in at most ${MAX_LOGIN_BATCH} accounts at a time (${list.length} picked).`, "warn");
    const [first, ...rest] = list;
    const body = { type: "begin", mode: "login", username: first.username, password: first.password, count: list.length, queue: rest };
    let res = await send({ ...body, force: false });
    if (res.needsConfirm) {
      if (!confirm("This window is already signed in to Roblox. Logging in another account here only works signed out, and the cookie could end up saved for the wrong account. Use an incognito window (allow the extension there) or sign out first.\n\nStart anyway?")) return;
      res = await send({ ...body, force: true });
    }
    if (!res.ok) return toast(res.error || "Couldn't start.", "warn");
    F = newFiller(null);
    state.status = "Starting...";
    $("#liPass").value = "";
    toast(list.length > 1 ? `Logging in ${list.length} accounts, one after another` : `Logging in ${first.username}`, "ok");
    if (state.me) {
      const r = await send({ type: "newSignupTab" });
      if (r.error) toast(r.error, "warn");
      return;
    }
    if (!onLoginPath()) location.href = LOGIN_URL;
  }

  // "Log in an existing account": the two boxes, or user:pass pasted into the first one
  async function startLogin() {
    let username = $("#liUser").value.trim();
    let password = $("#liPass").value;
    const colon = username.indexOf(":");
    if (colon > 0 && !password) {
      password = username.slice(colon + 1);
      username = username.slice(0, colon).trim();
      const m = password.indexOf(COOKIE_MARK); // user:pass:cookie pasted: the cookie is not needed to log in
      if (m >= 0) password = password.slice(0, m).replace(/:$/, "");
    }
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username) || !password) return toast("Type the username and the password.", "warn");
    await beginLogins([{ username, password }]);
  }

  // an account with no cookie, or one whose session ended, but with a password: it can only be logged in with user:pass
  const passOnly = (a) => !!a.password && (!a.cookie || a.loggedOut === true);

  async function startCreate() {
    const form = validForm();
    if (form.error) return toast(form.error, "warn");
    await saveConfig(form.value);
    const count = form.value.count;
    const creds = makeCredentials(form.value, count);
    if (creds.length < count) {
      return toast(
        creds.length
          ? `That style only makes ${creds.length} different names - add more x's or lower the number.`
          : "Couldn't make a new name from that format - add more x's.",
        "warn"
      );
    }
    const [{ username, password, birthday }, ...rest] = creds;
    const tag = form.value.batchTag;

    let res = await send({ type: "begin", username, password, birthday, tag, count, queue: rest, force: false });
    if (res.needsConfirm) {
      const go = confirm(
        "This window is already signed in to Roblox.\n\n" +
          "Signup only works signed out, and the cookie could end up saved for the wrong account. " +
          "Use an incognito window (allow the extension there) or sign out first.\n\nStart anyway?"
      );
      if (!go) return;
      res = await send({ type: "begin", username, password, birthday, tag, count, queue: rest, force: true });
    }
    if (!res.ok) return toast(res.error || "Couldn't start.", "warn");

    F = newFiller(null);
    state.status = "Starting...";
    setTab("create");
    const what = count > 1 ? `${count} accounts, one after another` : username;
    if (state.me) {
      // this tab belongs to an account: sign up in a clean tab so that account stays signed in here
      const r = await send({ type: "newSignupTab" });
      if (r.error) toast(r.error, "warn");
      else toast(`Creating ${what} in a new tab`, "ok");
      return;
    }
    const page = pageOf(form.value.signupPage);
    if (onPage(page)) toast(`Creating ${what}`, "ok");
    else location.href = pageUrl(page);
  }

  // downloads accounts as lines in the picked format (username:password:cookie unless "Copy as" says user:pass)
  function download(list, label) {
    const text = linesOf(list) + "\n";
    if (!text.trim()) return toast("None of those accounts has a cookie to export.", "warn");
    const d = new Date();
    const name = `roblox-accounts${label ? "-" + label : ""}${state.copyFormat === "userpass" ? "-user-pass" : state.copyFormat === "cookie" ? "-cookies" : ""}-${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}.txt`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast(`Exported ${list.length} account${list.length === 1 ? "" : "s"} (${fmtName()})`, "ok");
  }

  // Export all / Copy all: everything, or only the group picked in the filter
  const scope = () => state.accounts.filter(tagMatch);
  function exportAll() {
    const list = scope();
    if (!list.length) return toast("Nothing to export yet.", "warn");
    download(list, state.tagFilter && state.tagFilter !== NO_TAG ? state.tagFilter.replace(/[^\w-]+/g, "_") : "");
  }

  const ticked = () => state.accounts.filter((a) => state.sel.has(a.username));

  // `thenLogin`: the lines that came without a cookie (user:pass only) are then logged in, one after another
  async function doImport(text, thenLogin) {
    if (!text.trim()) return toast("Paste some user:pass:cookie or user:pass lines first.", "warn");
    const r = await send({ type: "importLines", text });
    if (r.error) return toast(r.error, "warn");
    $("#impText").value = "";
    const said = `Imported ${r.added} new, ${r.updated} updated${r.skipped ? `, ${r.skipped} skipped` : ""}`;
    if (!thenLogin) return toast(said, "ok");
    const need = Array.isArray(r.needLogin) ? r.needLogin : [];
    if (!need.length) return toast(`${said} - none of them is without a cookie, so nothing to log in`, "ok");
    await beginLogins(need.slice(0, MAX_LOGIN_BATCH));
    if (need.length > MAX_LOGIN_BATCH) toast(`${said}. Logging in the first ${MAX_LOGIN_BATCH}; tick the rest and press Login for them`, "ok");
  }

  // a short description of one control, for the diagnostics
  function describe(c) {
    if (!c) return "none";
    const r = c.getBoundingClientRect();
    const attrs = ["id", "role", "aria-label", "aria-haspopup", "aria-expanded", "tabindex", "type", "name"]
      .filter((a) => c.getAttribute(a) != null)
      .map((a) => `${a}="${String(c.getAttribute(a)).slice(0, 40)}"`)
      .join(" ");
    return `<${c.tagName.toLowerCase()} ${attrs}> ${Math.round(r.width)}x${Math.round(r.height)} shows "${displayText(c, [c]).slice(0, 30)}"`;
  }

  function diagnostics() {
    const found = findBirthdayControls();
    const label = findBirthdayLabel();
    let box = label;
    for (let i = 0; i < 4 && box && box.parentElement; i++) box = box.parentElement;
    const html = (box || document.body).outerHTML.replace(/\svalue="[^"]*"/gi, ' value=""').slice(0, 9000);
    return [
      `version: ${chrome.runtime.getManifest().version}`,
      `path: ${location.pathname}`,
      `birthday controls: ${found ? found.kind : "none found"}`,
      ...(found ? ["month", "day", "year"].map((p) => `  ${p}: ${describe(found[p])}`) : []),
      `hidden twin selects: ${[...document.querySelectorAll("select")].filter(isTwin).length}`,
      `username field: ${!!firstVisible(USERNAME_SELECTORS)}, password field: ${!!firstVisible(PASSWORD_SELECTORS)}`,
      `log-out-devices button on this page: ${(() => { const b = findDevButton(); return b ? `found "${clickText(b)}" (<${b.tagName.toLowerCase()}>)` : "not found"; })()}`,
      `clickable here: ${clickList()}`,
      `last log-out-devices run in this tab:`,
      ...(devLog.length ? devLog.map((l) => "  " + l) : ["  (none yet)"]),
      `last birthday run:`,
      ...(bdayLog.length ? bdayLog.map((l) => "  " + l) : ["  (none yet)"]),
      "",
      html
    ].join("\n");
  }

  /* ---------- wiring ---------- */

  let suppressClick = false;
  function wire() {
    const fab = $("#fab");
    let drag = null;
    fab.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX, y: e.clientY, r: state.pos.right, b: state.pos.bottom, moved: false };
      try {
        fab.setPointerCapture(e.pointerId);
      } catch {}
    });
    fab.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
      if (drag.moved) {
        state.pos.right = clamp(drag.r - dx, 6, window.innerWidth - 56);
        state.pos.bottom = clamp(drag.b - dy, 6, window.innerHeight - 56);
        applyPos();
      }
    });
    fab.addEventListener("pointerup", () => {
      if (drag && drag.moved) {
        suppressClick = true;
        chrome.storage.local.set({ ui: { pos: state.pos } }).catch(() => {});
      }
      drag = null;
    });
    fab.addEventListener("click", () => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      setOpen(!state.open);
    });

    $("#close").addEventListener("click", () => setOpen(false));
    for (const b of root.querySelectorAll(".tabs button")) b.addEventListener("click", () => setTab(b.dataset.tab));

    // the menu: open and close it, and go to a section
    $("#menu").addEventListener("click", () => setDrawer(!drawerOpen()));
    $("#drClose").addEventListener("click", () => setDrawer(false));
    $("#scrim").addEventListener("click", () => setDrawer(false));
    root.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !drawerOpen()) return;
      e.stopPropagation();
      setDrawer(false);
    });
    for (const b of root.querySelectorAll("[data-go]")) b.addEventListener("click", () => go(b.dataset.go));
    $("#drUser").addEventListener("click", () => {
      if (!state.me) return;
      go("accounts");
      const row = [...root.querySelectorAll("#list .acc")].find((r) => norm(r.dataset.user) === norm(state.me.username));
      if (row) row.scrollIntoView({ block: "nearest" });
      else toast(`${state.me.username} isn't in the list right now (hidden, or the search box leaves it out)`, "warn");
    });
    $("#goImport").addEventListener("click", () => {
      go("accounts");
      root.querySelector("details.imp").open = true;
      $("#impText").focus({ preventScroll: true });
    });
    // the signup page is saved the moment it is picked (the other form fields wait for "Save config" or Create)
    $("#signupPage").addEventListener("change", async () => {
      state.config = { ...state.config, signupPage: pageOf($("#signupPage").value) };
      try {
        await chrome.storage.local.set({ config: state.config });
      } catch {}
      toast(`Signup page: ${pageName(pageOf(state.config.signupPage))}`, "ok");
    });

    for (const id of ["#bday", "#fmt", "#howMany", "#auto", "#blockout", "#autocheck", "#bdayMode", "#ageMin", "#ageMax", "#nameStyle", "#dictWords", "#dictNums", "#dictExtra", "#batchTag"]) {
      $(id).addEventListener("input", () => {
        state.dirty = true;
        checkForm();
      });
    }
    $("#fmtHint").addEventListener("click", checkForm);
    $("#saveCfg").addEventListener("click", async () => {
      const form = validForm();
      if (form.error) return toast(form.error, "warn");
      await saveConfig(form.value);
      toast("Config saved", "ok");
    });
    $("#create").addEventListener("click", startCreate);
    $("#liGo").addEventListener("click", startLogin);
    $("#cancel").addEventListener("click", () => send({ type: "cancel" }));
    $("#skip").addEventListener("click", async () => {
      const p = state.pending;
      if (!p) return;
      const r = await send({ type: "skip", id: p.id });
      if (r && r.error) toast(r.error, "warn");
    });
    $("#goSignup").addEventListener("click", async () => {
      const p = state.pending;
      if (!p) return;
      // a login in this window that isn't one of the saved accounts is somebody's own: it only goes if you say so
      const force = !!p.signedIn;
      if (force && !confirm("This window is signed in to a Roblox login that isn't saved in this extension, and signup only works signed out.\n\nOpen the signup page anyway? This window forgets that login (nothing is logged out on Roblox's side).")) return;
      const r = await send({ type: "goSignup", id: p.id, force });
      if (r && r.error) toast(r.error, "warn");
    });
    $("#saveNow").addEventListener("click", async () => {
      const login = state.pending && state.pending.mode === "login";
      if (!confirm(`Save the login cookie of THIS window for the account being ${login ? "logged in" : "created"}?`)) return;
      const r = await send({ type: "forceSave" });
      if (r.error) toast(r.error, "warn");
    });
    $("#diag").addEventListener("click", async () => {
      toast((await copyText(diagnostics())) ? "Diagnostics copied - paste them to Claude" : "Couldn't copy", "ok");
    });

    $("#export").addEventListener("click", exportAll);
    $("#copyAll").addEventListener("click", async () => {
      const list = scope();
      if (!list.length) return toast("Nothing to copy yet.", "warn");
      toast((await copyText(linesOf(list))) ? `Copied ${state.tagFilter ? "the group's" : "all"} ${list.length} account${list.length === 1 ? "" : "s"} (${fmtName()})` : "Couldn't copy", "ok");
    });
    const pausedNote = (r) => `Roblox asked for a pause - checking carries on about ${hhmm(r.pausedUntil)}`;
    const checkAllNow = async () => {
      const r = await send({ type: "checkAll" });
      if (r.error) return toast(r.error, "warn");
      if (r.pausedUntil) return toast(pausedNote(r), "warn");
      toast(r.queued ? `Checking ${r.queued} account${r.queued === 1 ? "" : "s"}, a few seconds apart` : "No saved cookies to check.", "ok");
    };
    $("#checkAll").addEventListener("click", checkAllNow);
    $("#hCheck").addEventListener("click", checkAllNow);
    $("#tagFilter").addEventListener("change", (e) => {
      state.tagFilter = e.target.value;
      renderList();
      renderSel();
    });
    $("#selTag").addEventListener("click", () => {
      const list = ticked();
      if (!list.length) return;
      $("#tagWho").textContent = `${list.length} ticked account${list.length === 1 ? "" : "s"}`;
      $("#tagName").value = "";
      $("#tagBox").hidden = false;
      $("#tagName").focus();
    });
    $("#tagCancel").addEventListener("click", () => ($("#tagBox").hidden = true));
    const applyTag = async (tag) => {
      const names = ticked().map((a) => a.username);
      if (!names.length) return;
      const r = await send({ type: "tagMany", usernames: names, tag });
      if (r.error) return toast(r.error, "warn");
      $("#tagBox").hidden = true;
      toast(tag ? `${r.changed} account${r.changed === 1 ? "" : "s"} put in "${tag}"` : `${r.changed} account${r.changed === 1 ? "" : "s"} taken out of their group`, "ok");
    };
    $("#tagApply").addEventListener("click", () => {
      const t = $("#tagName").value.trim().slice(0, 24);
      if (!t) return toast("Type a group name first.", "warn");
      applyTag(t);
    });
    $("#tagRemove").addEventListener("click", () => applyTag(""));
    $("#search").addEventListener("input", (e) => {
      state.query = e.target.value;
      renderList();
      renderSel();
    });

    // ticking accounts: one row, or everything the search box shows
    $("#selAll").addEventListener("change", (e) => {
      for (const a of shown()) {
        if (e.target.checked) state.sel.add(a.username);
        else state.sel.delete(a.username);
      }
      renderList();
      renderSel();
    });
    $("#list").addEventListener("change", (e) => {
      const box = e.target.closest ? e.target.closest('input[data-act="sel"]') : null;
      if (!box) return;
      const row = box.closest(".acc");
      if (box.checked) state.sel.add(row.dataset.user);
      else state.sel.delete(row.dataset.user);
      row.classList.toggle("sel", box.checked);
      renderSel();
    });
    $("#selClear").addEventListener("click", () => {
      state.sel.clear();
      renderList();
      renderSel();
    });
    $("#selOpen").addEventListener("click", async () => {
      const list = ticked();
      if (!list.length) return;
      // Accounts with a working cookie open in their own tabs. When none of the ticked ones has one, the ones that have a
      // password are logged in with their user:pass instead (one after another, you solve the CAPTCHAs).
      const viaPass = list.filter(passOnly);
      if (viaPass.length && !list.some((a) => a.cookie && a.loggedOut !== true)) {
        if (viaPass.length > 1 && !confirm(`Log in ${viaPass.length} accounts with their saved user:pass, one after another in this tab?\n\nYou solve each CAPTCHA. Each new login replaces the cookie saved for that account.`)) return;
        return beginLogins(viaPass);
      }
      if (list.length > MAX_OPEN) return toast(`Tick at most ${MAX_OPEN} accounts to log in at once.`, "warn");
      if (list.length > 10 && !confirm(`Open ${list.length} tabs, one for each ticked account?`)) return;
      const r = await send({ type: "openMany", usernames: list.map((a) => a.username) });
      if (r.error) return toast(r.error, "warn");
      if (!r.opening) return toast("None of the ticked accounts has a cookie to log in with.", "warn");
      const notes = [];
      if (r.noCookie) notes.push(`${r.noCookie} without a cookie left out - tick just those and press Login to use their user:pass`);
      const ended = list.filter((a) => a.cookie && a.loggedOut === true).length;
      if (ended) notes.push(`${ended} marked ended may open signed out`);
      toast(`Opening ${r.opening} account${r.opening === 1 ? "" : "s"}, each in its own tab${notes.length ? ` (${notes.join("; ")})` : ""}`, "ok");
    });
    const setCopyFormat = async (fmt) => {
      state.copyFormat = asFormat(fmt);
      render();
      try {
        await chrome.storage.local.set({ copyFormat: state.copyFormat });
      } catch {}
    };
    for (const [id, fmt] of [["#fmtUP", "userpass"], ["#fmtFull", "full"], ["#fmtCk", "cookie"]]) $(id).addEventListener("click", () => setCopyFormat(fmt));
    $("#drCopy").addEventListener("change", (e) => setCopyFormat(e.target.value));
    $("#selCopy").addEventListener("click", async () => {
      const list = ticked();
      if (!list.length) return;
      toast((await copyText(linesOf(list))) ? `Copied ${list.length} ticked account${list.length === 1 ? "" : "s"} (${fmtName()})` : "Couldn't copy", "ok");
    });
    $("#selExport").addEventListener("click", () => {
      const list = ticked();
      if (list.length) download(list, "selected");
    });
    $("#selCheck").addEventListener("click", async () => {
      const names = ticked().map((a) => a.username);
      if (!names.length) return;
      const r = await send({ type: "checkMany", usernames: names });
      if (r.error) return toast(r.error, "warn");
      if (r.pausedUntil) return toast(pausedNote(r), "warn");
      if (!r.queued) return toast("None of the ticked accounts has a cookie to check.", "warn");
      const skipped = r.noCookie ? ` (${r.noCookie} without a cookie left out)` : "";
      toast(`Checking ${r.queued} account${r.queued === 1 ? "" : "s"}, a few seconds apart${skipped}`, "ok");
    });
    $("#selDev").addEventListener("click", async () => {
      const list = ticked();
      if (!list.length) return;
      if (state.devTask) return toast("A log-out run is already going. Stop it first (the card above).", "warn");
      const withCookie = list.filter((a) => a.cookie);
      const usable = withCookie.filter((a) => a.loggedOut !== true);
      if (!usable.length) return toast(withCookie.length ? "Their sessions ended. Log them in again first." : "None of the ticked accounts has a cookie.", "warn");
      if (usable.length > MAX_DEV) return toast(`Tick at most ${MAX_DEV} accounts for this (${usable.length} picked).`, "warn");
      const left = [];
      if (list.length - withCookie.length) left.push(`${list.length - withCookie.length} without a cookie`);
      if (withCookie.length - usable.length) left.push(`${withCookie.length - usable.length} with an ended session`);
      if (
        !confirm(
          `Log ${usable.length} account${usable.length === 1 ? "" : "s"} out of all their OTHER devices?\n\n` +
            `One after another, each account opens in its own tab on Roblox's Security page and the extension presses Roblox's own "Log Out of All Other Sessions" button for you. ` +
            `The login saved here stays signed in; every other device or browser has to log in again.` +
            (left.length ? `\n\nLeft out: ${left.join(", ")}.` : "")
        )
      ) {
        return;
      }
      const r = await send({ type: "devStart", usernames: usable.map((a) => a.username) });
      if (r.error) return toast(r.error, "warn");
      toast(`Logging out other devices for ${r.started} account${r.started === 1 ? "" : "s"}, one after another`, "ok");
    });
    // "Change password": a box asks for the new password (one for all, or a random one for each), then the run starts
    $("#selPw").addEventListener("click", () => {
      const list = ticked();
      if (!list.length) return;
      if (state.devTask) return toast("A run is already going. Stop it first (the card above).", "warn");
      const alive = list.filter((a) => a.cookie && a.loggedOut !== true);
      const usable = alive.filter((a) => a.password);
      if (!usable.length) return toast(alive.length ? "None of them has a password saved, and Roblox asks for the current one." : "Their sessions ended or have no cookie. Log them in again first.", "warn");
      if (usable.length > MAX_PW) return toast(`Tick at most ${MAX_PW} accounts for this (${usable.length} picked).`, "warn");
      state.pwList = usable.map((a) => a.username);
      const left = list.length - usable.length;
      $("#pwWho").textContent = `${usable.length} account${usable.length === 1 ? "" : "s"}${left ? ` (${left} left out: no cookie, ended session or no saved password)` : ""}`;
      $("#pwBox").hidden = false;
      $("#pwNew").focus();
    });
    $("#pwCancel").addEventListener("click", () => {
      $("#pwBox").hidden = true;
      $("#pwNew").value = "";
      state.pwList = null;
    });
    $("#pwNew").addEventListener("input", () => {
      $("#pwSame").checked = true;
    });
    $("#pwGo").addEventListener("click", async () => {
      const names = state.pwList;
      if (!names || !names.length) return;
      if (state.devTask) return toast("A run is already going. Stop it first (the card above).", "warn");
      const random = $("#pwRand").checked;
      const pass = $("#pwNew").value;
      if (!random) {
        if (pass.length < PW_MIN || pass.length > PW_MAX || pass !== pass.trim()) return toast(`The new password must be ${PW_MIN} to ${PW_MAX} characters, with no spaces at the ends.`, "warn");
        if (names.some((n) => norm(n) === norm(pass))) return toast("The new password can't be the username.", "warn");
      }
      if (
        !confirm(
          `Change the password of ${names.length} account${names.length === 1 ? "" : "s"} on Roblox?\n\n` +
            (random ? "Each gets its own random password." : "They all get the password you typed.") +
            ` One after another, each account opens in its own tab on Roblox's Account Info page and the extension fills in the saved password as the current one, the new one, and presses Roblox's Save button. ` +
            `The new password is saved here once Roblox accepts it (the old one is kept as a note).`
        )
      ) {
        return;
      }
      const r = await send({ type: "devStart", kind: "pw", usernames: names, passMode: random ? "random" : "same", password: random ? "" : pass });
      if (r.error) return toast(r.error, "warn");
      $("#pwBox").hidden = true;
      $("#pwNew").value = "";
      state.pwList = null;
      toast(`Changing the password of ${r.started} account${r.started === 1 ? "" : "s"}, one after another`, "ok");
    });
    $("#devSkip").addEventListener("click", async () => {
      const r = await send({ type: "devSkip" });
      if (r.error) toast(r.error, "warn");
    });
    $("#devStop").addEventListener("click", async () => {
      const r = await send({ type: "devStop" });
      if (r.error) toast(r.error, "warn");
    });
    $("#showHidden").addEventListener("click", () => {
      state.showHidden = !state.showHidden;
      render();
    });
    $("#selHide").addEventListener("click", async () => {
      const picked = ticked();
      if (!picked.length) return;
      const hidden = !picked.every((a) => a.hidden);
      const r = await send({ type: "hideMany", usernames: picked.map((a) => a.username), hidden });
      if (r.error) return toast(r.error, "warn");
      if (hidden) for (const a of picked) state.sel.delete(a.username);
      toast(hidden ? `Hid ${r.changed}. They are kept and checked as usual - "Show hidden" brings them back` : `Unhid ${r.changed}`, "ok");
    });
    $("#selDel").addEventListener("click", async () => {
      const names = ticked().map((a) => a.username);
      if (!names.length) return;
      if (!confirm(`Delete ${names.length} ticked account${names.length === 1 ? "" : "s"}? Export first if you need them.`)) return;
      const r = await send({ type: "removeMany", usernames: names });
      if (r.error) return toast(r.error, "warn");
      toast(`Deleted ${r.removed} account${r.removed === 1 ? "" : "s"}`, "ok");
    });
    $("#import").addEventListener("click", () => doImport($("#impText").value));
    $("#importLogin").addEventListener("click", () => doImport($("#impText").value, true));
    $("#impFile").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) await doImport(await file.text());
      e.target.value = "";
    });
    $("#clear").addEventListener("click", async () => {
      if (!state.accounts.length) return;
      if (!confirm(`Delete all ${state.accounts.length} saved accounts? Export first if you need them.`)) return;
      await send({ type: "clear" });
      toast("All accounts deleted", "ok");
    });
    $("#list").addEventListener("click", async (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      const user = btn.closest(".acc").dataset.user;
      const acc = state.accounts.find((a) => a.username === user);
      if (!acc) return;
      if (btn.dataset.act === "check") {
        const r = await send({ type: "checkOne", username: user });
        if (r.error) toast(r.error, "warn");
        else if (r.pausedUntil) toast(pausedNote(r), "warn");
        else toast(`Checking ${user}`, "ok");
        return;
      }
      if (btn.dataset.act === "open") {
        const r = await send({ type: "openAccount", username: user });
        if (r.error) toast(r.error, "warn");
        return;
      }
      if (btn.dataset.act === "passlogin") {
        await beginLogins([{ username: user, password: acc.password }]);
        return;
      }
      if (btn.dataset.act === "show") {
        state.reveal.has(user) ? state.reveal.delete(user) : state.reveal.add(user);
        renderList();
      } else if (btn.dataset.act === "copy") {
        toast((await copyText(accountLine(acc))) ? `Copied ${user} (${fmtName()})` : "Couldn't copy", "ok");
      } else if (btn.dataset.act === "del") {
        if (confirm(`Delete ${user}?`)) await send({ type: "remove", username: user });
      }
    });
  }

  /* ---------- the signup form filler ---------- */

  const newFiller = (id) => ({
    id, startedAt: Date.now(), busy: false, birthdayDone: false, gaveUp: false, failures: 0,
    els: {}, filled: {}, fillTries: {}, continueTries: 0, lastContinueAt: 0, waitSubmit: 0, seenSent: false, refills: 0, typedAt: 0, clickedAt: 0, resubmits: 0
  });
  let F = newFiller(null);
  let hopAsked = null; // the signup this page already asked to be sent back to the signup page for

  // what a person does after typing: leave the box, so the page validates what is in it
  function leaveField(el) {
    try {
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      el.dispatchEvent(new FocusEvent("blur"));
      el.blur();
    } catch {}
  }

  // a CAPTCHA or any pop-up is up: nothing is pressed again then
  function challengeUp() {
    return [...document.querySelectorAll('iframe, [role="dialog"], [class*="modal"], [id*="captcha" i], [class*="captcha" i], [id*="arkose" i], [class*="arkose" i], [id*="funcaptcha" i]')].some((el) => {
      if (!isVisible(el)) return false;
      if (el.tagName !== "IFRAME") return true;
      return /arkose|funcaptcha|captcha|challenge/i.test(`${el.src} ${el.title} ${el.id}`);
    });
  }

  async function handleField(el, key, p) {
    if (!el) return false;
    if (F.els[key] !== el) {
      F.els[key] = el;
      F.filled[key] = undefined;
      F.fillTries[key] = 0;
    }
    const fill = async () => {
      F.fillTries[key]++;
      await fieldPause(); // a short breather after the field before this one
      if (await typeInto(el, p[key])) {
        F.filled[key] = p[key];
        F.typedAt = Date.now();
        leaveField(el);
      }
    };
    if (F.filled[key] === undefined) {
      await fill();
      if (!p.signupSeen && !F.seenSent) {
        F.seenSent = true;
        send({ type: "update", id: p.id, patch: { signupSeen: true } });
      }
    } else if (el.value === "" && F.fillTries[key] < 3) {
      await fill(); // the page wiped it
    } else if (el.value && el.value !== F.filled[key]) {
      // you edited the field: keep what was really typed
      F.filled[key] = el.value;
      send({ type: "update", id: p.id, patch: { [key]: el.value } });
    }
    return true;
  }

  // The birthday would not go in on this page: send the tab to the other signup page (roblox.com/CreateAccount <-> roblox.com)
  // once, and try there. False when that was already done, or isn't possible.
  async function tryOtherPage(p) {
    if (p.altTried || p.mode === "login") return false;
    const r = await send({ type: "otherPage", id: p.id });
    if (!r.ok) return false;
    setStatus(`Couldn't set the birthday here - trying ${pageName(r.page)}...`);
    return true;
  }

  async function step(p) {
    const cfg = state.config;
    const bday = parseBirthday(p.birthday || cfg.birthday);
    // a signup that already had its birthday set only skips it while the dropdowns still show it (a reloaded page starts empty)
    if (p.birthdayDone && !F.birthdayDone && (!bday || birthdayHolds(bday))) F.birthdayDone = true;

    if (!F.birthdayDone && !F.gaveUp && bday) {
      let r = "failed";
      try {
        r = await fillBirthday(bday);
      } catch (e) {
        bnote("error: " + ((e && e.message) || e));
      }
      if (r === "done") {
        F.birthdayDone = true;
        send({ type: "update", id: p.id, patch: { birthdayDone: true, signupSeen: true } });
      } else if (r === "failed") {
        F.failures++;
      }
      if (!F.birthdayDone && (F.failures >= 2 || Date.now() - F.startedAt > 25000)) {
        F.gaveUp = true;
        if (await tryOtherPage(p)) return;
        setStatus("Couldn't set the birthday - pick it yourself (the rest still fills).");
      }
    }

    const userEl = firstVisible(USERNAME_SELECTORS);
    const passEl = firstVisible(PASSWORD_SELECTORS);
    await handleField(userEl, "username", p);
    await handleField(passEl, "password", p);

    if (!cfg.autoClick || F.gaveUp) {
      if (!F.gaveUp && (userEl || passEl)) setStatus("Filled. Click Continue / Sign Up yourself.");
      return;
    }
    if (!F.birthdayDone) return setStatus("Setting the birthday...");
    // the page may have wiped the birthday since (a redraw): look again before pressing anything
    if (bday && F.refills < 3 && !birthdayHolds(bday)) {
      F.refills++;
      F.birthdayDone = false;
      return setStatus("Setting the birthday again...");
    }

    if (passEl && F.filled.password !== undefined) {
      // the page must have taken the password (still in the box, left a moment ago) before Sign Up is pressed
      if (passEl.value !== F.filled.password || (userEl && F.filled.username !== undefined && userEl.value !== F.filled.username)) return setStatus("Letting the page take the typing...");
      if (Date.now() - F.typedAt < SETTLE_MS) return setStatus("Letting the page register the password...");
      const btn = findSubmitButton(true);
      if (btn && !isDisabled(btn)) {
        try {
          btn.focus();
        } catch {}
        realClick(btn);
        F.clickedAt = Date.now();
        await send({ type: "update", id: p.id, patch: { stage: "submitted", signupSeen: true } });
        return setStatus("Submitted. Solve the CAPTCHA if one shows up.");
      }
      F.waitSubmit++;
      return setStatus(F.waitSubmit > 40 ? "Couldn't click Sign Up - click it yourself." : "Waiting for the Sign Up button...");
    }

    if (userEl && F.filled.username !== undefined) {
      if (F.continueTries >= 12) return setStatus("Couldn't click Continue - click it yourself.");
      if (Date.now() - F.lastContinueAt < 1500) return;
      const btn = findButton(CONTINUE_RE, userEl);
      if (btn && !isDisabled(btn)) {
        F.continueTries++;
        F.lastContinueAt = Date.now();
        realClick(btn);
        setStatus("Clicked Continue.");
      } else {
        setStatus("Waiting for Continue...");
      }
    }
  }

  // Logging in an account that already exists: type its username and password into the login page, click Log in.
  async function stepLogin(p) {
    const userEl = firstVisible(USERNAME_SELECTORS);
    const passEl = firstVisible(PASSWORD_SELECTORS);
    await handleField(userEl, "username", p);
    await handleField(passEl, "password", p);
    if (!state.config.autoClick) return setStatus("Filled. Click Log in yourself.");
    if (userEl && passEl && F.filled.username !== undefined && F.filled.password !== undefined) {
      if (passEl.value !== F.filled.password || userEl.value !== F.filled.username) return setStatus("Letting the page take the typing...");
      if (Date.now() - F.typedAt < SETTLE_MS) return setStatus("Letting the page register the password...");
      const btn = document.querySelector("#login-button") || findButton(LOGIN_RE, passEl);
      if (btn && !isDisabled(btn)) {
        try {
          btn.focus();
        } catch {}
        realClick(btn);
        F.clickedAt = Date.now();
        await send({ type: "update", id: p.id, patch: { stage: "submitted", signupSeen: true } });
        return setStatus("Submitted. Solve the CAPTCHA if one shows up.");
      }
      setStatus("Waiting for the Log in button...");
    }
  }

  async function tick() {
    const p = state.pending;
    if (!p) return;
    if (p.stage === "opening") {
      // The next signup of a batch was queued and this tab sent to the signup page. Only a page that started loading
      // after that takes it over, never the page that was open when it was queued.
      if (state.me) return;
      // the next signup of a batch waits a few seconds first (NEXT_WAIT_MS in background.js); nothing takes it over then
      if (p.goAt && !p.sentAt) return;
      if (loadedAt < Math.max(p.startedAt, p.sentAt || 0, p.hopAt || 0)) return;
      if (p.mode === "login" ? onLoginPath() : onSignupPath()) {
        send({ type: "update", id: p.id, patch: { stage: "filling" } });
      } else if (hopAsked !== p.id) {
        // the page that was open went on to another page by itself and won: ask to be sent back (once per page; the
        // worker sees the same thing on its own, so this is the second pair of eyes)
        hopAsked = p.id;
        send({ type: "hopAgain", id: p.id, loadedAt });
      }
      return;
    }
    if (p.stage === "submitted" && F.id === p.id && F.clickedAt && !state.me && !F.busy && (p.mode === "login" ? onLoginPath() : onSignupPath())) {
      // pressed, but the form is still standing and nothing (CAPTCHA, pop-up) came up: the press did not register, go again
      if (Date.now() - F.clickedAt > RESUBMIT_MS && F.resubmits < 2 && firstVisible(PASSWORD_SELECTORS) && !challengeUp()) {
        F.resubmits++;
        F.clickedAt = 0;
        F.filled = {};
        F.els = {};
        F.fillTries = {};
        F.waitSubmit = 0;
        F.typedAt = 0;
        send({ type: "update", id: p.id, patch: { stage: "filling" } });
      }
      return;
    }
    if (p.stage === "filling" && !state.me && (p.mode === "login" ? onLoginPath() : onSignupPath()) && Date.now() - loadedAt > BLANK_MS && !document.querySelector("input, select") && !challengeUp()) {
      // the page never drew its form (it hung while loading): reload it, twice at most for this signup
      const key = "n-blank-" + p.id;
      let n = 0;
      try {
        n = Number(sessionStorage.getItem(key) || 0);
      } catch {}
      if (n < 2) {
        try {
          sessionStorage.setItem(key, String(n + 1));
        } catch {}
        location.reload();
      }
      return;
    }
    if (p.stage !== "filling") return;
    if (state.me) return; // an account's own tab never fills the signup form
    if (p.mode === "login" ? !onLoginPath() : !onSignupPath()) return;
    if (F.id !== p.id) F = newFiller(p.id);
    if (F.busy) return;
    F.busy = true;
    try {
      await (p.mode === "login" ? stepLogin(p) : step(p));
    } catch {
      // the page was changing under us; the next tick tries again
    } finally {
      F.busy = false;
    }
  }

  // If you press Sign Up / Create Account yourself, that counts as submitted too.
  function markSubmitted() {
    const p = state.pending;
    if (p && p.stage === "filling") send({ type: "update", id: p.id, patch: { stage: "submitted", signupSeen: true } });
  }
  document.addEventListener(
    "click",
    (e) => {
      if (!state.pending || state.pending.stage !== "filling") return;
      const b = e.target && e.target.closest ? e.target.closest('button, [role="button"], input[type="submit"]') : null;
      if (!b || inNav(b)) return;
      const text = buttonText(b);
      if (b.id === "signup-button" || b.id === "login-button" || LOGIN_RE.test(text) || SUBMIT_RE.test(text) || (CONTINUE_RE.test(text) && firstVisible(PASSWORD_SELECTORS))) {
        markSubmitted();
      }
    },
    true
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter" && state.pending && e.target && e.target.matches && e.target.matches("input") && firstVisible(PASSWORD_SELECTORS)) {
        markSubmitted();
      }
    },
    true
  );

  /* ---------- "Log out devices": Roblox's own button, pressed in the account's own tab ---------- */

  /*
   * Only the tab the background worker opened for the account in progress does anything here (it asks, see devClaim in
   * background.js). On the Security page it presses the page's "Log Out of All Other Sessions" button, then the confirm
   * button of the pop-up that opens, and tells the worker each step; whether it worked is read from the answer to the
   * button's call, not from this page. The match is strict on purpose ("all other sessions"): the top bar's plain
   * "Log Out" never matches, and the pop-up's button must be one that only showed up after the first press.
   */
  const onSettingsPath = () => /^\/my\//i.test(location.pathname);
  const DEV_BUTTON_RE = /\b(?:log|sign)\s?out\b.*\b(?:all|every)\b.*\b(?:other|sessions?|devices?)\b|\b(?:all|every)\s+other\s+(?:sessions?|devices?)\b/i;
  const DEV_CONFIRM_RE = /^(?:yes[,.!]?\s*)?(?:log|sign)\s?out(?:\s+of)?(?:\s+all)?(?:\s+other)?(?:\s+sessions?|\s+devices?)?[.!]?$|^confirm[.!]?$|^yes[.!]?$/i;
  const DEV_FIND_MS = 25000; // how long the page gets to show its button
  const DEV_POPUP_MS = 12000; // how long its pop-up gets to show the confirm button
  const DEV_TAB_MS = 6000; // after this long without the button, the page's "Security" tab is clicked once
  const CLICKABLE = 'button, a, [role="button"], input[type="button"], input[type="submit"], [class*="btn"]';
  const clickText = (el) => (el.innerText || el.textContent || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
  const visibleClickables = () => [...document.querySelectorAll(CLICKABLE)].filter(isVisible);

  let devLog = []; // what the last run did in this tab, for "Copy page diagnostics"
  const dnote = (s) => {
    devLog.push(`+${((Date.now() - loadedAt) / 1000).toFixed(1)}s ${s}`);
    if (devLog.length > 40) devLog.shift();
  };
  const dev = { busy: false, before: null, pressedAt: 0, tabTried: false, said: false, away: false };

  // a short list of what can be clicked here, for the notes and the diagnostics
  function clickList(max = 25) {
    const seen = new Set();
    for (const el of visibleClickables()) {
      const t = clickText(el);
      if (t && t.length <= 60) seen.add(t);
      if (seen.size >= max) break;
    }
    return [...seen].join(" | ") || "(nothing)";
  }

  // switches and checkboxes are never pressed (a setting that mentions signing out is not the button)
  const isToggle = (el) => el.matches('[role="switch"], [role="checkbox"], [aria-checked], [aria-pressed], [class*="toggle"], [class*="switch"], label');

  // the visible button that says "log out of all other sessions"; a real <button> first
  function findDevButton() {
    const found = visibleClickables().filter((el) => {
      const t = clickText(el);
      return t.length <= 80 && DEV_BUTTON_RE.test(t) && !isDisabled(el) && !isToggle(el);
    });
    return found.find((el) => el.tagName === "BUTTON") || found.find((el) => !found.some((o) => o !== el && el.contains(o))) || found[0] || null;
  }

  // the pop-up's confirm button: one that was not visible before the first press (or, after a reload, one inside a dialog)
  function findDevConfirm() {
    const fresh = visibleClickables().filter((el) => {
      if (dev.before ? dev.before.has(el) : !el.closest('[role="dialog"], [class*="modal"], [class*="popup"]')) return false;
      const t = clickText(el);
      return t.length <= 60 && DEV_CONFIRM_RE.test(t) && !isDisabled(el) && !isToggle(el);
    });
    return fresh.find((el) => el.tagName === "BUTTON") || fresh[0] || null;
  }

  const findSecurityTab = () =>
    [...document.querySelectorAll(`${CLICKABLE}, [role="tab"]`)].filter(isVisible).find((el) => norm(clickText(el)) === "security") || null;

  /* ---------- "Change password": the same run, on the Account Info page ---------- */

  const PW_TRIGGER_RE = /^(?:change|update|edit|reset)\s+(?:my\s+)?password$|^password$/i;
  const PW_SAVE_RE = /^(?:save|save password|update|update password|change password|change|confirm|submit|done)$/i;
  const pw = { filled: false, filledAt: 0, triggerAt: 0, infoTried: false, fillTries: 0 };
  const pwFields = () => [...document.querySelectorAll('input[type="password"]')].filter(isVisible);
  const pwLabel = (el) => norm([el.placeholder, el.getAttribute("aria-label"), el.name, el.id, ...[...(el.labels || [])].map((l) => l.textContent)].join(" "));

  // which box is which: by what the page says about it, otherwise by position (current, new, confirm)
  function pwRoles(fields) {
    const roles = fields.map((el) => {
      const ac = norm(el.getAttribute("autocomplete"));
      const label = pwLabel(el);
      if (/confirm|repeat|re-?type|verify|again/.test(label)) return "confirm";
      if (ac === "current-password" || /current|old\b|existing/.test(label)) return "current";
      if (ac === "new-password" || /\bnew\b/.test(label)) return "new";
      return "";
    });
    const ok = roles.every(Boolean) && new Set(roles).size === roles.length && roles.includes("current") && roles.includes("new");
    if (ok) return roles;
    return fields.map((_, i) => ["current", "new", "confirm"][i] || "");
  }

  function findPwTrigger() {
    return (
      visibleClickables().find((el) => {
        const t = clickText(el);
        return t.length <= 40 && PW_TRIGGER_RE.test(t) && !isToggle(el) && !isDisabled(el);
      }) || null
    );
  }

  // the Save button next to the boxes (inside their form or pop-up when there is one)
  function findPwSave(box) {
    const scope = (box && box.closest('form, [role="dialog"], [class*="modal"], [class*="popup"]')) || document;
    const found = [...scope.querySelectorAll(CLICKABLE)].filter((el) => {
      if (!isVisible(el)) return false;
      const t = clickText(el);
      return t.length <= 40 && PW_SAVE_RE.test(t) && !isDisabled(el) && !isToggle(el);
    });
    return found.find((el) => el.tagName === "BUTTON") || found[0] || null;
  }

  async function pwTick(c) {
    if (c.stage === "confirmed" || !c.curPass || !c.newPass) return;
    const fields = pwFields();
    if (fields.length < 2) {
      pw.filled = false;
      const waited = Date.now() - loadedAt;
      const trig = findPwTrigger();
      if (trig && Date.now() - pw.triggerAt > 2500) {
        pw.triggerAt = Date.now();
        dnote(`no password boxes yet: clicked "${clickText(trig)}"`);
        realClick(trig);
        return;
      }
      if (!trig && waited > DEV_TAB_MS && !pw.infoTried) {
        pw.infoTried = true;
        const tab = [...document.querySelectorAll(`${CLICKABLE}, [role="tab"]`)].filter(isVisible).find((el) => /^account info(?:rmation)?$/.test(norm(clickText(el))));
        if (tab) {
          dnote(`no password boxes yet: clicked the "${clickText(tab)}" tab`);
          realClick(tab);
        }
      }
      if (waited > DEV_FIND_MS && !dev.said) {
        dev.said = true;
        dnote(`no password boxes found. Clickable here: ${clickList()}`);
        await send({ type: "devReport", stage: "nobutton", note: `${location.pathname}; clickable there: ${clickList(12)}`.slice(0, 380) });
      }
      return;
    }
    if (!pw.filled) {
      const roles = pwRoles(fields);
      const values = { current: c.curPass, new: c.newPass, confirm: c.newPass };
      for (const [i, el] of fields.entries()) {
        if (!roles[i]) continue;
        if (!(await typeInto(el, values[roles[i]]))) return; // the page changed under us: the next tick starts over
      }
      const good = fields.every((el, i) => !roles[i] || el.value === values[roles[i]]);
      if (!good) {
        if (++pw.fillTries >= 4 && !dev.said) {
          dev.said = true;
          dnote("the password boxes would not take the typing");
          await send({ type: "devReport", stage: "nobutton", note: "the password boxes would not take the typing" });
        }
        return;
      }
      pw.filled = true;
      pw.filledAt = Date.now();
      dnote(`filled ${fields.length} password boxes (${roles.join(", ")})`);
      await send({ type: "devReport", stage: "clicked" });
      return;
    }
    const save = findPwSave(fields[0]);
    if (save) {
      dnote(`pressing "${clickText(save)}" (<${save.tagName.toLowerCase()}>)`);
      realClick(save);
      await send({ type: "devReport", stage: "confirmed" });
      return;
    }
    if (Date.now() - pw.filledAt > DEV_POPUP_MS && !dev.said) {
      dev.said = true;
      dnote(`no Save button found. Clickable here: ${clickList()}`);
      await send({ type: "devReport", stage: "noconfirm", note: `clickable now: ${clickList(12)}`.slice(0, 380) });
    }
  }

  async function devTick() {
    const t = state.devTask;
    if (dev.busy || !t || !t.cur || !state.me || norm(t.cur.username) !== norm(state.me.username)) return;
    dev.busy = true;
    try {
      const c = await send({ type: "devClaim" });
      if (!c || !c.mine) return;
      if (!onSettingsPath()) {
        // sent away from the settings (a login page: the saved login has ended)
        if (!dev.away) {
          dev.away = true;
          dnote(`this tab is on ${location.pathname}, not the settings`);
          await send({ type: "devReport", stage: "away", note: location.pathname });
        }
        return;
      }
      dev.away = false;
      if (c.kind === "pw") return await pwTick(c);
      if (c.stage === "opening") {
        const btn = findDevButton();
        if (!btn) {
          const waited = Date.now() - loadedAt;
          if (waited > DEV_TAB_MS && !dev.tabTried) {
            dev.tabTried = true;
            const tab = findSecurityTab();
            if (tab) {
              dnote(`no button yet: clicked the "${clickText(tab)}" tab`);
              realClick(tab);
            }
          }
          if (waited > DEV_FIND_MS && !dev.said) {
            dev.said = true;
            dnote(`no button found. Clickable here: ${clickList()}`);
            await send({ type: "devReport", stage: "nobutton", note: `${location.pathname}; clickable there: ${clickList(12)}`.slice(0, 380) });
          }
          return;
        }
        dev.before = new Set(visibleClickables());
        dev.pressedAt = Date.now();
        dnote(`pressing "${clickText(btn)}" (<${btn.tagName.toLowerCase()}>)`);
        realClick(btn);
        await send({ type: "devReport", stage: "clicked" });
        return;
      }
      if (c.stage === "clicked") {
        if (!dev.pressedAt) dev.pressedAt = Date.now(); // the page was reloaded after the press: wait afresh
        const yes = findDevConfirm();
        if (yes) {
          dnote(`confirming with "${clickText(yes)}" (<${yes.tagName.toLowerCase()}>)`);
          realClick(yes);
          await send({ type: "devReport", stage: "confirmed" });
          return;
        }
        if (Date.now() - dev.pressedAt > DEV_POPUP_MS && !dev.said) {
          dev.said = true;
          dnote(`no pop-up button found. Clickable here: ${clickList()}`);
          await send({ type: "devReport", stage: "noconfirm", note: `clickable now: ${clickList(12)}`.slice(0, 380) });
        }
      }
    } catch {
      // the page was changing under us; the next tick looks again
    } finally {
      dev.busy = false;
    }
  }

  /* ---------- which account is this tab? ---------- */

  const ID_KEY = "n-helper-account";

  // Asks the background worker. `forget` drops the remembered name when the tab no longer has an account.
  async function refreshIdentity(forget) {
    const r = await send({ type: "whoami" });
    state.me = r.username ? { username: r.username, loggedOut: !!r.loggedOut } : null;
    try {
      if (state.me) sessionStorage.setItem(ID_KEY, state.me.username);
      else if (forget) sessionStorage.removeItem(ID_KEY);
    } catch {}
    render();
    return state.me;
  }

  // On page load. After a browser restart a restored tab lost its binding but still remembers its account
  // in its own sessionStorage: bind it again and reload, since it loaded without the account's cookies.
  async function syncIdentity() {
    if (await refreshIdentity(false)) return;
    let remembered = null;
    try {
      remembered = sessionStorage.getItem(ID_KEY);
    } catch {}
    if (!remembered) return;
    const r = await send({ type: "rebind", username: remembered });
    if (r.ok && !r.already) {
      location.reload();
      return;
    }
    if (r.ok) await refreshIdentity(false);
    else {
      try {
        sessionStorage.removeItem(ID_KEY);
      } catch {}
    }
  }

  /* ---------- start ---------- */

  async function init() {
    const s = await chrome.storage.local.get(["config", "accounts", "pending", "batch", "lastBatch", "ui", "open", "checkQueue", "checkBackoff", "copyFormat", "devTask", "lastDev"]);
    state.devTask = s.devTask || null;
    state.lastDev = s.lastDev || null;
    state.copyFormat = asFormat(s.copyFormat);
    state.config = { ...DEFAULT_CONFIG, ...(s.config || {}) };
    state.accounts = Array.isArray(s.accounts) ? s.accounts : [];
    state.pending = s.pending || null;
    state.batch = s.batch || null;
    state.lastBatch = s.lastBatch || null;
    state.openCounts = s.open || {};
    state.queue = Array.isArray(s.checkQueue) ? s.checkQueue : [];
    state.backoff = s.checkBackoff || null;
    if (s.ui && s.ui.pos) state.pos = { right: Number(s.ui.pos.right) || 18, bottom: Number(s.ui.pos.bottom) || 84 };

    document.documentElement.appendChild(host);
    $("#ver").textContent = chrome.runtime.getManifest().version;
    wire();
    applyPos();
    fillForm();
    render();
    await syncIdentity();

    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== "local") return;
      if (ch.config) {
        state.config = { ...DEFAULT_CONFIG, ...(ch.config.newValue || {}) };
        if (!state.dirty) fillForm();
      }
      if (ch.accounts) {
        state.accounts = ch.accounts.newValue || [];
        pruneSel();
      }
      if (ch.copyFormat) state.copyFormat = asFormat(ch.copyFormat.newValue);
      if (ch.batch) state.batch = ch.batch.newValue || null;
      if (ch.lastBatch) state.lastBatch = ch.lastBatch.newValue || null;
      if (ch.devTask) state.devTask = ch.devTask.newValue || null;
      if (ch.lastDev) state.lastDev = ch.lastDev.newValue || null;
      if (ch.open) state.openCounts = ch.open.newValue || {};
      if (ch.checkQueue) state.queue = ch.checkQueue.newValue || [];
      if (ch.checkBackoff) state.backoff = ch.checkBackoff.newValue || null;
      if (ch.accounts || ch.open) refreshIdentity(true);
      if (ch.pending) {
        const old = state.pending;
        state.pending = ch.pending.newValue || null;
        if (!state.pending || (old && state.pending && old.id !== state.pending.id)) state.status = "";
      }
      if (ch.lastSaved && ch.lastSaved.newValue && ch.lastSaved.newValue.at >= loadedAt) {
        const v = ch.lastSaved.newValue;
        toast(`Saved ${v.username}${v.of ? ` (${v.n} of ${v.of})` : ""}`, "ok");
        state.status = "";
      }
      render();
    });

    // anything that changed while this page was starting up, before the listener above existed
    const late = await chrome.storage.local.get(["pending", "batch", "lastBatch", "devTask", "lastDev"]);
    state.pending = late.pending || null;
    state.batch = late.batch || null;
    state.lastBatch = late.lastBatch || null;
    state.devTask = late.devTask || null;
    state.lastDev = late.lastDev || null;
    render();
    // an open signup keeps the panel on the Create tab so its status is visible
    if (state.pending && (onSignupPath() || (state.pending.mode === "login" && onLoginPath()))) setOpen(true);

    chrome.runtime.onMessage.addListener((m) => {
      if (m && m.type === "toggle") setOpen(!state.open);
    });

    setInterval(tick, 700);
    setInterval(devTick, 1000);
    setInterval(() => {
      if (state.pending && state.pending.stage === "submitted") send({ type: "check" });
    }, 1500);
    setInterval(() => {
      if (!host.isConnected) document.documentElement.appendChild(host);
    }, 3000);
    window.addEventListener("resize", applyPos);
  }

  init();
})();
