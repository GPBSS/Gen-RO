"use strict";
/* Nishant Roblox Generator (Android) - the app's brain.
   Runs inside the app's own screen. It drives a separate Roblox browser through window.Native (see MainActivity.java):
   rbOpen / rbGoto / rbJs / rbTap / rbCookie / rbStatus / rbClose. Nothing here talks to Roblox except through that browser
   (and one plain request for the alive check), so it behaves like a person using the site. */
(function () {
  const COOKIE_MARK = "_|WARNING:-DO-NOT-SHARE-THIS";
  const SIGNUP_URL = "https://www.roblox.com/CreateAccount";
  const HOME_URL = "https://www.roblox.com/home";
  const INFO_URL = "https://www.roblox.com/my/account#!/info";
  const SECURITY_URL = "https://www.roblox.com/my/account#!/security";
  const AUTH_URL = "https://users.roblox.com/v1/users/authenticated";
  const PW_API = "https://auth.roblox.com/v2/user/passwords/change";
  const SUBMIT_RE = "^\\s*(sign up|create account|register|submit|add password)\\s*$";
  const CONTINUE_RE = "^\\s*(continue|next)\\s*$";
  const DEV_BUTTON_RE = "\\b(?:log|sign)\\s?out\\b.*\\b(?:all|every)\\b.*\\b(?:other|sessions?|devices?)\\b|\\b(?:all|every)\\s+other\\s+(?:sessions?|devices?)\\b";
  const DEV_CONFIRM_RE = "^(?:yes[,.!]?\\s*)?(?:log|sign)\\s?out(?:\\s+of)?(?:\\s+all)?(?:\\s+other)?(?:\\s+sessions?|\\s+devices?)?[.!]?$|^confirm[.!]?$|^yes[.!]?$";
  const TAKEN_RE = /already (in use|taken)|not available|not appropriate|can'?t be used|isn'?t allowed/i;
  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pad2 = (n) => String(n).padStart(2, "0");
  const lc = (s) => String(s || "").toLowerCase();

  /* ---------- random names, passwords, birthdays ---------- */
  const randInt = (n) => {
    const a = new Uint32Array(1);
    const lim = Math.floor(4294967296 / n) * n;
    do crypto.getRandomValues(a);
    while (a[0] >= lim);
    return a[0] % n;
  };
  const randomText = (n, chars) => Array.from({ length: n }, () => chars[randInt(chars.length)]).join("");
  const CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
  const PASS_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const makePassword = () => "Rbx@" + randomText(12, PASS_CHARS) + "9";
  const makeUsername = (fmt) => fmt.replace(/x/g, () => randomText(1, CHARS));

  // about 500 everyday words (names, animals, nature, gear, adjectives, games, food) that get scattered and joined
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
  const NAME_WORDS = DICT.map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  const NAME_FIRST = ["Evelyn", "Jasper", "Luna", "Axel", "Mia", "Kai", "Zoe", "Finn", "Ruby", "Leo", "Nora", "Milo", "Ivy", "Ezra", "Aria", "Jax", "Cleo", "Theo", "Ella", "Owen", "Lily", "Ryder", "Nico", "Stella", "Blake"];
  const NAME_TAIL = ["Ree", "Pro", "Boy", "Kid", "Zone", "Plays", "YT", "TV", "Lord", "King", "Max", "Ace", "Bro", "Fan"];
  const pickOf = (list) => list[randInt(list.length)];
  const LEET = [["e", "3", 60], ["o", "0", 35], ["i", "1", 30], ["a", "4", 20]];
  const leet = (w) => w.replace(/[eoia]/g, (ch) => (randInt(100) < LEET.find((x) => x[0] === ch)[2] ? LEET.find((x) => x[0] === ch)[1] : ch));
  function nameDigits() {
    const k = randInt(10);
    if (k < 3) return String(1998 + randInt(27));
    if (k < 4) return "";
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
      if (validName(name) && !unsafe(name, parts)) return name;
    }
    return pickOf(NAME_WORDS) + randomText(4, "0123456789");
  }
  const wordsOf = (t) => String(t || "").split(/[\s,;]+/).filter(Boolean);
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  // a joined name must not spell one of these across a join (a word that holds one inside itself, like grape or titan, is fine)
  const BAD_BITS = ["rape", "penis", "anus", "fuck", "shit", "cunt", "dick", "cock", "slut", "whore", "nazi", "porn", "nigg", "fag", "bitch", "sex", "tit", "thot", "boob", "pimp"];
  const unsafe = (name, parts) => {
    const n = name.toLowerCase();
    const ps = parts.map((p) => p.toLowerCase());
    return BAD_BITS.some((b) => n.includes(b) && !ps.some((p) => p.includes(b)));
  };
  // 2 or 3 words picked anywhere in the dictionary (plus the person's own), joined, maybe numbers after: CarterLevel, StormFalconPixel84
  function dictName(s) {
    const pool = [...new Set([...DICT, ...wordsOf(s.dictExtra).map((w) => w.toLowerCase())])];
    for (let t = 0; t < 120; t++) {
      const n = s.dictWords === "2" ? 2 : s.dictWords === "3" ? 3 : 2 + randInt(2);
      const picked = [];
      while (picked.length < n) {
        const w = pickOf(pool);
        if (!picked.includes(w)) picked.push(w);
      }
      let tail = "";
      if (s.dictNums === "always") while (!tail) tail = nameDigits();
      else if (s.dictNums !== "none") tail = nameDigits();
      const name = picked.map(cap).join("") + tail;
      if (validName(name) && !unsafe(name, picked)) return name;
    }
    throw new Error("Couldn't make a valid username from those words.");
  }
  function checkDict(s) {
    for (const w of wordsOf(s.dictExtra)) if (!/^[A-Za-z0-9]+$/.test(w)) return `"${w}": only letters and digits are allowed in your own words.`;
    return null;
  }
  const makeName = (s) => (s.usernameStyle === "dict" ? dictName(s) : s.usernameStyle === "format" ? makeUsername(s.usernameFormat) : wordName());
  function checkFormat(fmt) {
    if (!fmt || !fmt.includes("x")) return 'The format needs at least one lowercase "x" (each x becomes a random letter or digit).';
    const sample = makeUsername(fmt);
    if (sample.length < 3 || sample.length > 20) return "A Roblox username is 3 to 20 characters.";
    if (!/^[A-Za-z0-9_]+$/.test(sample)) return "Only letters, digits and _ are allowed in a username.";
    if (/^_|_$/.test(sample) || (sample.match(/_/g) || []).length > 1) return "A username can't start or end with _, and may hold only one _.";
    return null;
  }
  function parseBirthday(v) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(v || "").trim());
    if (!m) return null;
    const [y, mo, d] = m.slice(1).map(Number);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (y < 1900 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d || dt.getTime() > Date.now()) return null;
    return { year: y, month: mo, day: d };
  }
  function randomBirthday(ageMin, ageMax) {
    const n = new Date();
    const DAY = 86400000;
    const latest = Date.UTC(n.getUTCFullYear() - ageMin, n.getUTCMonth(), n.getUTCDate());
    const earliest = Date.UTC(n.getUTCFullYear() - ageMax - 1, n.getUTCMonth(), n.getUTCDate()) + DAY;
    const d = new Date(earliest + randInt(Math.floor((latest - earliest) / DAY) + 1) * DAY);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  }

  /* ---------- accounts store (the app's private storage) ---------- */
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
      } else if (head.endsWith(":")) head = head.slice(0, -1);
      const i = head.indexOf(":");
      if (i <= 0) {
        skipped++;
        continue;
      }
      accounts.push({ username: head.slice(0, i).trim(), password: head.slice(i + 1), cookie });
    }
    return { accounts, skipped };
  }
  const DEFAULTS = { dictWords: "mixed", dictNums: "some", dictExtra: "", look: "phone", birthdayMode: "fixed", birthday: "2000-01-01", ageMin: 18, ageMax: 30, usernameStyle: "dict", usernameFormat: "nispo_xxxx", count: 1, batchTag: "", copyFormat: "full" };
  const Store = {
    _get(k, d) {
      try {
        const v = JSON.parse(localStorage.getItem("nrg." + k));
        return v == null ? d : v;
      } catch {
        return d;
      }
    },
    _set(k, v) {
      localStorage.setItem("nrg." + k, JSON.stringify(v));
    },
    accounts() {
      return Store._get("accounts", []);
    },
    meta() {
      return Store._get("meta", {});
    },
    settings() {
      const v = { ...DEFAULTS, ...Store._get("settings", {}) };
      if (!["dict", "words", "format"].includes(v.usernameStyle)) v.usernameStyle = "dict";
      return v;
    },
    saveSettings(p) {
      Store._set("settings", { ...Store.settings(), ...p });
    },
    find(u) {
      return Store.accounts().find((a) => lc(a.username) === lc(u));
    },
    upsert(acc) {
      const all = Store.accounts();
      const cur = all.find((a) => lc(a.username) === lc(acc.username));
      if (cur) {
        for (const k of ["password", "cookie", "birthday", "tag"]) if (acc[k]) cur[k] = acc[k];
      } else all.push({ username: acc.username, password: acc.password || "", cookie: acc.cookie || "", ...(acc.birthday ? { birthday: acc.birthday } : {}), ...(acc.tag ? { tag: acc.tag } : {}), createdAt: Date.now() });
      Store._set("accounts", all);
    },
    setMeta(u, patch) {
      const m = Store.meta();
      m[lc(u)] = { ...(m[lc(u)] || {}), ...patch };
      Store._set("meta", m);
    },
    remove(us) {
      const set = new Set(us.map(lc));
      Store._set("accounts", Store.accounts().filter((a) => !set.has(lc(a.username))));
      const m = Store.meta();
      for (const u of set) delete m[u];
      Store._set("meta", m);
    },
    setTag(us, tag) {
      const set = new Set(us.map(lc));
      const all = Store.accounts();
      let n = 0;
      for (const a of all) {
        if (!set.has(lc(a.username))) continue;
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
      Store._set("accounts", all);
      return n;
    },
    importText(text) {
      const { accounts, skipped } = parseLines(text);
      let added = 0;
      let updated = 0;
      for (const a of accounts) {
        if (Store.find(a.username)) updated++;
        else added++;
        Store.upsert(a);
      }
      return { added, updated, skipped };
    },
    line(a, fmt) {
      if (fmt === "userpass") return `${a.username}:${a.password || ""}`;
      if (fmt === "cookie") return a.cookie || "";
      return `${a.username}:${a.password || ""}:${a.cookie || ""}`;
    },
    exportText(usernames, fmt) {
      const set = usernames && usernames.length ? new Set(usernames.map(lc)) : null;
      return Store.accounts().filter((a) => !set || set.has(lc(a.username))).map((a) => Store.line(a, fmt)).filter(Boolean).join("\n");
    },
    list() {
      const m = Store.meta();
      return Store.accounts().map((a) => ({ username: a.username, password: a.password, hasCookie: !!a.cookie, tag: a.tag || "", birthday: a.birthday || "", ...(m[lc(a.username)] || {}) }));
    }
  };

  /* ---------- the bridge to the app's native side ---------- */
  let seq = 0;
  const pending = {};
  window.__native = (id, json) => {
    const f = pending[id];
    if (!f) return;
    delete pending[id];
    let v;
    try {
      v = JSON.parse(json);
    } catch {
      v = null;
    }
    f(v);
  };
  const native = (name, arg) =>
    new Promise((res) => {
      const id = "c" + ++seq;
      pending[id] = res;
      window.Native.call(id, name, JSON.stringify(arg || {}));
    });

  /* The Roblox browser. Every page gets this small helper library so the app can find buttons and boxes by what they say. */
  const PAGE_LIB = `(function(){
if(window.__nrg)return 1;
var NAV='header, nav, [role="navigation"], [role="banner"], #header-container, [class*="navbar" i], [class*="header-nav" i]';
var N={
 vis:function(el){if(!el)return false;var r=el.getBoundingClientRect();if(r.width<2||r.height<2)return false;var cs=getComputedStyle(el);return cs.visibility!=='hidden'&&cs.display!=='none'&&cs.opacity!=='0';},
 text:function(el){return (el.getAttribute('aria-label')||el.textContent||el.value||'').replace(/\\s+/g,' ').trim();},
 inNav:function(el){return !!(el.closest&&el.closest(NAV));},
 disabled:function(el){return !!(el.disabled||el.getAttribute('aria-disabled')==='true');},
 // spec: {sel, re, flags, scope, anchor, noNav, maxLen}
 find:function(spec){
  var root=spec.scope?document.querySelector(spec.scope):document;
  if(spec.scope&&!root)return null;
  var re=spec.re?new RegExp(spec.re,spec.flags||'i'):null;
  function pick(r){
   var list=[].slice.call(r.querySelectorAll(spec.sel)).filter(N.vis);
   if(re)list=list.filter(function(e){var t=N.text(e);return (!spec.maxLen||t.length<=spec.maxLen)&&re.test(t);});
   if(spec.noNav!==false)list=list.filter(function(e){return !N.inNav(e);});
   return list[0]||null;
  }
  if(spec.anchor){
   var a=[].slice.call(document.querySelectorAll(spec.anchor)).filter(N.vis)[0];
   var f=a&&a.closest&&a.closest('form, [role="dialog"], [data-testid*="signup" i], [data-testid*="login" i]');
   if(f){var hit=pick(f);if(hit)return hit;}
  }
  return pick(root);
 },
 center:function(el){el.scrollIntoView({block:'center',inline:'center'});var r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,dpr:window.devicePixelRatio||1};},
 setVal:function(el,v){el.focus();var proto=el.tagName==='SELECT'?HTMLSelectElement.prototype:(el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype);Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));},
 errors:function(){return [].slice.call(document.querySelectorAll('[role="alert"], [class*="error" i], [class*="invalid" i]')).filter(N.vis).map(function(e){return N.text(e);}).join(' ').slice(0,300);},
 hook:function(){if(window.__lo)return 1;window.__lo=[];var rx=/logoutfromallsessionsandreauthenticate/i;
  var of=window.fetch;if(of)window.fetch=function(u,o){var url=String(u&&u.url||u);var p=of.apply(this,arguments);if(rx.test(url)){p.then(function(r){window.__lo.push({status:r.status,token:!!r.headers.get('x-csrf-token')});}).catch(function(){});}return p;};
  var oo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var url=String(u);if(rx.test(url)){this.addEventListener('loadend',function(){window.__lo.push({status:this.status,token:!!this.getResponseHeader('x-csrf-token')});});}return oo.apply(this,arguments);};return 1;}
};
window.__nrg=N;return 1;})()`;

  // the phone's browser would lay the page out as a phone; this makes it lay out like a desktop window
  let LOOK = "phone";
  const DESKTOP = `(function(){var h=document.head;if(!h)return;var m=document.querySelector('meta[name=viewport]');if(!m){m=document.createElement('meta');m.name='viewport';h.appendChild(m);}if(m.content!=='width=1100')m.content='width=1100';})();`;
  const rb = {
    quiet: false, // true while a CAPTCHA may be on screen: the app then leaves the page alone
    open(cookie) {
      rb.quiet = false;
      LOOK = Store.settings().look === "desktop" ? "desktop" : "phone";
      return native("rbOpen", { cookie: cookie || null, look: LOOK });
    },
    close: () => native("rbClose"),
    status: (text, stop = true) => native("rbStatus", { text, stop }),
    cookie: () => native("rbCookie"),
    async goto(url, timeout) {
      const ok = await native("rbGoto", { url, timeout: timeout || 45000 });
      await sleep(250);
      return ok;
    },
    async js(code) {
      await native("rbJs", { code: (LOOK === "desktop" && !rb.quiet ? DESKTOP : "") + PAGE_LIB });
      return native("rbJs", { code });
    },
    async jsAsync(body, timeout = 30000) {
      const id = "j" + ++seq;
      await rb.js(`(function(){window.__j=window.__j||{};(async function(){try{window.__j.${id}={v:await (async function(){${body}})()};}catch(e){window.__j.${id}={e:String(e&&e.message||e)};}})();return 1;})()`);
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const r = await native("rbJs", { code: `(window.__j&&window.__j.${id})||null` });
        if (r) {
          if (r.e) throw new Error(r.e);
          return r.v;
        }
        await sleep(250);
      }
      throw new Error("the page did not answer");
    },
    async tap(spec) {
      const c = await rb.js(`(function(){var e=__nrg.find(${JSON.stringify(spec)});if(!e||__nrg.disabled(e))return null;return __nrg.center(e);})()`);
      if (!c) return false;
      await sleep(80);
      await native("rbTap", { x: c.x, y: c.y, dpr: c.dpr });
      return true;
    },
    async fill(spec, value) {
      return rb.js(`(function(){var e=__nrg.find(${JSON.stringify(spec)});if(!e)return false;__nrg.setVal(e,${JSON.stringify(value)});return true;})()`);
    },
    exists: (spec) => rb.js(`!!__nrg.find(${JSON.stringify(spec)})`),
    async whoIs() {
      try {
        const j = await rb.jsAsync(`var r=await fetch(${JSON.stringify(AUTH_URL)},{credentials:'include'});return r.ok?await r.json():{status:r.status};`, 15000);
        return j && j.name ? j.name : null;
      } catch {
        return null;
      }
    }
  };

  function cleanCookie(v) {
    let c = String(v || "").trim().replace(/^\.?ROBLOSECURITY\s*=\s*/i, "").replace(/;.*$/, "").trim();
    return c.length >= 100 && !/\s/.test(c) ? c : "";
  }

  /* ---------- runs ---------- */
  class Stopped extends Error {}
  const Engine = {
    run: null,
    onLog: () => {},
    onProgress: () => {},
    onAccounts: () => {},
    log(text, level = "info") {
      Engine.onLog({ t: Date.now(), text, level });
    },
    busy: () => !!Engine.run,
    _begin(kind, total) {
      if (Engine.run) throw new Error("A run is already going. Stop it first.");
      Engine.run = { kind, stop: false, done: 0, total, ok: 0, failed: 0 };
      Engine.onProgress({ kind, done: 0, total, ok: 0, failed: 0, running: true });
      return Engine.run;
    },
    _tick(r, good) {
      r.done++;
      if (good) r.ok++;
      else r.failed++;
      Engine.onProgress({ kind: r.kind, done: r.done, total: r.total, ok: r.ok, failed: r.failed, running: true });
    },
    async _end(r, msg) {
      Engine.run = null;
      try {
        await rb.close();
      } catch {}
      Engine.onProgress({ kind: r.kind, done: r.done, total: r.total, ok: r.ok, failed: r.failed, running: false });
      Engine.log(msg || `Finished: ${r.ok} done, ${r.failed} failed.`, r.failed ? "warn" : "ok");
      Engine.onAccounts(Store.list());
    },
    _check(r) {
      if (r.stop) throw new Stopped();
    },
    async stop() {
      const r = Engine.run;
      if (!r) return;
      r.stop = true;
      Engine.log("Stopping...", "warn");
    },
    async _each(r, items, worker) {
      for (const it of items) {
        if (r.stop) break;
        let good = false;
        try {
          good = await worker(it);
        } catch (e) {
          if (!(e instanceof Stopped) && !r.stop) Engine.log(`${it.label}: ${(e && e.message) || e}`, "err");
        }
        if (!r.stop) Engine._tick(r, good);
      }
    },

    /* ----- create accounts ----- */
    start_signup(s) {
      Store.saveSettings(s);
      s = Store.settings();
      let bad = null;
      if (s.birthdayMode === "random") {
        const lo = Number(s.ageMin);
        const hi = Number(s.ageMax);
        if (!(Number.isInteger(lo) && Number.isInteger(hi) && lo >= 13 && hi <= 80 && lo <= hi)) bad = "Ages: whole numbers from 13 to 80, youngest not above oldest.";
      } else if (!parseBirthday(s.birthday)) bad = "Pick a valid birthday first.";
      if (!bad && s.usernameStyle === "format") bad = checkFormat(s.usernameFormat);
      if (!bad && s.usernameStyle === "dict") bad = checkDict(s);
      if (bad) throw new Error(bad);
      const count = Math.max(1, Math.min(100, Number(s.count) || 1));
      const r = Engine._begin("signup", count);
      Engine.log(`Creating ${count} account${count > 1 ? "s" : ""}. Solve the CAPTCHA in the Roblox window when it shows up.`);
      const items = Array.from({ length: count }, (_, i) => ({ label: `Account ${i + 1} of ${count}` }));
      Engine._each(r, items, (it) => Engine.signupOne(r, it, s)).then(() => Engine._end(r, r.stop ? "Stopped." : undefined)).catch((e) => {
        Engine.log(String((e && e.message) || e), "err");
        Engine._end(r, "Run ended with an error.");
      });
    },

    async signupOne(r, it, s) {
      const username = makeName(s);
      const password = makePassword();
      const birthday = s.birthdayMode === "random" ? randomBirthday(Number(s.ageMin), Number(s.ageMax)) : s.birthday;
      const bday = parseBirthday(birthday);
      const tag = String(s.batchTag || "").trim().slice(0, 24);
      const label = `${it.label} (${username})`;
      await rb.open(null);
      await rb.status(`${label}: opening the signup page`);
      await rb.goto(SIGNUP_URL);
      const F = { lastNav: Date.now(), bday: false, bdayTries: 0, user: false, pass: false, typedAt: 0, clicked: false, lastCont: 0, contTries: 0 };
      const t0 = Date.now();
      let announced = false;
      let cookie = null;
      for (;;) {
        Engine._check(r);
        cookie = await rb.cookie();
        if (cookie) break;
        const elapsed = Date.now() - t0;
        if (!F.clicked && elapsed > 150000) throw new Error("The signup form never finished loading");
        if (F.clicked && elapsed > 20 * 60 * 1000 + 150000) throw new Error("Timed out waiting for the CAPTCHA");
        if (!F.clicked) {
          const onSignup = await rb.js(`/CreateAccount/i.test(location.pathname)`);
          if (await rb.tap({ sel: 'a, button, [role="button"]', re: "^\\s*continue in browser\\s*$", maxLen: 40, noNav: false })) {
            await sleep(900);
            continue;
          }
          if (!onSignup && Date.now() - (F.lastNav || 0) > 3000) {
            F.lastNav = Date.now();
            await rb.goto(SIGNUP_URL);
            continue;
          }
          if (!F.bday) {
            F.bday = await Engine.setBirthday(bday).catch(() => false);
            if (!F.bday && ++F.bdayTries === 3) Engine.log(`${label}: the birthday won't go in. Set it by hand in the window; the app carries on after.`, "warn");
          }
          const userSpec = { sel: '#signup-username, input[name="username"]' };
          const passSpec = { sel: '#signup-password, input[type="password"]' };
          if (!F.user && (await rb.exists(userSpec))) F.user = await rb.fill(userSpec, username);
          const hasPass = await rb.exists(passSpec);
          if (hasPass) F.bday = F.user = true;
          if (F.bday && F.user && hasPass) {
            if (!F.pass) {
              F.pass = await rb.fill(passSpec, password);
              F.typedAt = Date.now();
            }
            const still = await rb.js(`(function(){var e=__nrg.find(${JSON.stringify(passSpec)});return e?e.value:null;})()`);
            if (Date.now() - F.typedAt > 1200 && still === password) {
              const hit = (await rb.tap({ sel: "#signup-button", anchor: passSpec.sel })) || (await rb.tap({ sel: 'button, [role="button"], input[type="submit"]', re: SUBMIT_RE, anchor: passSpec.sel }));
              if (hit) {
                F.clicked = true;
                F.clickedAt = Date.now();
                rb.quiet = true;
                await rb.status(`${label}: submitted - solve the CAPTCHA here if one shows up`);
                Engine.log(`${label}: submitted. Solve the CAPTCHA in the window if one shows up.`);
              }
            } else if (still !== password && F.pass) F.pass = false; // the page cleared it: type it again
          } else if (F.bday && F.user && Date.now() - F.lastCont > 1500 && F.contTries < 15) {
            if (await rb.tap({ sel: 'button, [role="button"]', re: CONTINUE_RE, anchor: userSpec.sel })) {
              F.lastCont = Date.now();
              F.contTries++;
            }
          }
        } else {
          if (Date.now() - (F.lastErr || 0) > 4000) {
            F.lastErr = Date.now();
            const msg = await rb.js(`__nrg.errors()`);
            if (msg && TAKEN_RE.test(msg)) throw new Error("Roblox refused the username: " + String(msg).slice(0, 120));
          }
          if (!announced && Date.now() - F.clickedAt > 4000) {
            announced = true;
            Engine.log(`${label}: waiting for you to finish in the Roblox window (CAPTCHA if one shows)`, "warn");
          }
        }
        await sleep(450);
      }
      await rb.goto(HOME_URL, 30000);
      const name = (await rb.whoIs()) || username;
      cookie = (await rb.cookie()) || cookie;
      Store.upsert({ username: name, password, cookie, birthday: birthday || "", tag });
      Store.setMeta(name, { alive: true, checkedAt: Date.now(), note: "" });
      Engine.log(`${label}: saved as ${name}`, "ok");
      Engine.onAccounts(Store.list());
      return true;
    },

    // the new page has Radix dropdowns (a button per field), the old one real <select>s
    async setBirthday(b) {
      const shown = async () => rb.js(`(function(){
        var m=${JSON.stringify(MONTHS[b.month - 1])},d=${b.day},y=${JSON.stringify(String(b.year))};
        var t=[].slice.call(document.querySelectorAll('button,[role="combobox"],select,[role="button"]')).filter(__nrg.vis).map(function(e){return (e.tagName==='SELECT'?(e.options[e.selectedIndex]||{}).textContent:__nrg.text(e)||'').trim().toLowerCase();});
        var hm=t.some(function(x){return x===m||x===m.slice(0,3);});
        var hd=t.some(function(x){return x===String(d)||x===('0'+d).slice(-2);});
        var hy=t.some(function(x){return x===y;});
        return hm&&hd&&hy;})()`);
      if (await shown()) return true;
      const want = { MonthDropdown: b.month, DayDropdown: b.day, YearDropdown: b.year };
      let all = true;
      for (const id of ["YearDropdown", "MonthDropdown", "DayDropdown"]) {
        const v = want[id];
        const src = id === "MonthDropdown" ? `^(${MONTHS[v - 1]}|${MONTHS[v - 1].slice(0, 3)})$` : id === "DayDropdown" ? `^0?${v}$` : `^${v}$`;
        const info = await rb.js(`(function(){
          var rx=new RegExp(${JSON.stringify(src)},'i');
          var s=document.querySelector('select#${id}');
          if(s&&__nrg.vis(s)){var o=[].slice.call(s.options).filter(function(x){return x.value===${JSON.stringify(String(v))}})[0]||[].slice.call(s.options).filter(function(x){return rx.test(x.textContent.trim());})[0];if(!o)return {kind:'select',ok:false};__nrg.setVal(s,o.value);return {kind:'select',ok:true};}
          var b=document.querySelector('#${id} button[role="combobox"]');
          if(!b||!__nrg.vis(b))return {kind:null};
          return {kind:'combo',shown:__nrg.text(b),done:rx.test(__nrg.text(b))};})()`);
        if (!info || !info.kind) {
          all = false;
          continue;
        }
        if (info.kind === "select") {
          if (!info.ok) all = false;
          continue;
        }
        if (info.done) continue;
        const shown = () => rb.js(`(function(){var b=document.querySelector('#${id} button[role="combobox"]');return b?__nrg.text(b):'';})()`);
        const test = async () => new RegExp(src, "i").test(await shown());
        // close a list left open by an earlier try, then open this one
        await rb.js(`(function(){var b=document.querySelector('#${id} button[role="combobox"]');if(b&&b.getAttribute('aria-expanded')==='true')document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));return 1;})()`);
        await sleep(200);
        await rb.tap({ sel: `#${id} button[role="combobox"]` });
        const opt = { sel: '[role="option"], [role="menuitem"], [data-radix-collection-item]', re: src.replace(/^\^|\$$/g, "").replace(/^/, "^\\s*(?:").concat(")\\s*$"), noNav: false };
        let done = false;
        for (let k = 0; k < 8 && !done; k++) {
          if (await rb.exists(opt)) {
            await rb.tap(opt);
            await sleep(300);
            done = await test();
            break;
          }
          await sleep(300);
        }
        if (!done) {
          // type-ahead: the open list jumps to what is typed, Enter picks it
          const text = id === "MonthDropdown" ? MONTHS[v - 1] : id === "DayDropdown" ? pad2(v) : String(v);
          await rb.js(`(function(){var t=${JSON.stringify(text)};var tgt=document.activeElement||document.body;for(var i=0;i<t.length;i++){tgt.dispatchEvent(new KeyboardEvent('keydown',{key:t[i],bubbles:true}));}tgt.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return 1;})()`);
          await sleep(300);
          done = await test();
        }
        if (!done) {
          await rb.js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
          all = false;
        }
      }
      if (!all && (await shown())) all = true;
      return all;
    },

    /* ----- change password ----- */
    start_password({ usernames, mode, password }) {
      const list = usernames.map((u) => Store.find(u)).filter(Boolean);
      if (!list.length) throw new Error("Tick at least one account.");
      if (mode === "same" && (!password || password.length < 8 || password.length > 200 || password !== password.trim())) throw new Error("The new password must be 8 to 200 characters, with no space at either end.");
      const r = Engine._begin("password", list.length);
      Engine.log(`Changing the password of ${list.length} account${list.length > 1 ? "s" : ""}.`);
      const items = list.map((a) => ({ label: a.username, acc: a }));
      Engine._each(r, items, (it) => Engine.passwordOne(r, it.acc, mode === "same" ? password : makePassword())).then(() => Engine._end(r, r.stop ? "Stopped." : undefined)).catch((e) => {
        Engine.log(String((e && e.message) || e), "err");
        Engine._end(r, "Run ended with an error.");
      });
    },
    async passwordOne(r, acc, newPass) {
      const u = acc.username;
      if (!acc.cookie) throw new Error("no saved login (import it with its cookie first)");
      if (lc(newPass) === lc(u)) throw new Error("the new password can't be the username");
      await rb.open(acc.cookie);
      await rb.status(`${u}: changing the password`);
      await rb.goto(INFO_URL);
      Engine._check(r);
      const who = await rb.whoIs();
      if (!who) {
        Store.setMeta(u, { alive: false, checkedAt: Date.now() });
        throw new Error("this login is dead (Roblox says it is signed out)");
      }
      if (lc(who) !== lc(u)) throw new Error(`this cookie belongs to ${who}, not ${u}`);
      const res = await rb.jsAsync(`
        var call=function(tok){var h={'content-type':'application/json'};if(tok)h['x-csrf-token']=tok;return fetch(${JSON.stringify(PW_API)},{method:'POST',credentials:'include',headers:h,body:JSON.stringify({currentPassword:${JSON.stringify(acc.password)},newPassword:${JSON.stringify(newPass)}})});};
        var resp=await call('');
        if(resp.status===403&&resp.headers.get('x-csrf-token'))resp=await call(resp.headers.get('x-csrf-token'));
        var body='';try{body=await resp.text();}catch(e){}
        return {status:resp.status,body:body.slice(0,300),challenge:!!resp.headers.get('rblx-challenge-id')};`);
      if (res.status >= 200 && res.status < 300) {
        await sleep(300);
        const fresh = (await rb.cookie()) || acc.cookie;
        const now = (await rb.whoIs()) || u;
        if (lc(now) !== lc(u)) throw new Error("Roblox answered OK but the login now belongs to " + now + " - nothing was saved");
        Store.upsert({ username: u, password: newPass, cookie: fresh });
        Store.setMeta(u, { alive: true, checkedAt: Date.now(), note: "password changed", previousPassword: acc.password });
        Engine.log(`${u}: password changed`, "ok");
        return true;
      }
      let why = "";
      try {
        why = (JSON.parse(res.body).errors || []).map((e) => e.message).join("; ");
      } catch {}
      if (res.challenge) why = "Roblox wants a verification step (2-step or CAPTCHA). Change it by hand once in a normal browser";
      Store.setMeta(u, { note: "password change failed" });
      throw new Error(`Roblox said ${res.status}${why ? ": " + why : ""}. The saved password is unchanged.`);
    },

    /* ----- log out of other devices ----- */
    start_logout({ usernames }) {
      const list = usernames.map((u) => Store.find(u)).filter(Boolean);
      if (!list.length) throw new Error("Tick at least one account.");
      const r = Engine._begin("logout", list.length);
      Engine.log(`Logging ${list.length} account${list.length > 1 ? "s" : ""} out of all other devices.`);
      const items = list.map((a) => ({ label: a.username, acc: a }));
      Engine._each(r, items, (it) => Engine.logoutOne(r, it.acc)).then(() => Engine._end(r, r.stop ? "Stopped." : undefined)).catch((e) => {
        Engine.log(String((e && e.message) || e), "err");
        Engine._end(r, "Run ended with an error.");
      });
    },
    async logoutOne(r, acc) {
      const u = acc.username;
      if (!acc.cookie) throw new Error("no saved login");
      await rb.open(acc.cookie);
      await rb.status(`${u}: logging out other devices`);
      await rb.goto(SECURITY_URL);
      Engine._check(r);
      const who = await rb.whoIs();
      if (!who) {
        Store.setMeta(u, { alive: false, checkedAt: Date.now() });
        throw new Error("this login is dead (Roblox says it is signed out)");
      }
      await rb.js(`__nrg.hook()`);
      const btn = { sel: "button, [role='button'], a", re: DEV_BUTTON_RE, maxLen: 80 };
      const t0 = Date.now();
      let pressed = false;
      while (!pressed && Date.now() - t0 < 30000) {
        Engine._check(r);
        await rb.tap({ sel: '[role="tab"], .menu-option, li, a', re: "^security$" }).then((x) => x && sleep(600));
        pressed = await rb.tap(btn);
        if (!pressed) await sleep(700);
      }
      if (!pressed) throw new Error('couldn\'t find Roblox\'s "Log out of all other sessions" button');
      let status = null;
      const t1 = Date.now();
      while (status == null && Date.now() - t1 < 25000) {
        Engine._check(r);
        const seen = (await rb.js(`window.__lo||[]`)) || [];
        const final = seen.filter((x, i) => !(x.status === 403 && x.token && i === 0));
        if (final.length) {
          status = final[final.length - 1].status;
          break;
        }
        await rb.tap({ sel: "button, [role='button'], a", re: DEV_CONFIRM_RE, scope: '[role="dialog"], [class*="modal"], [class*="popup"]', maxLen: 80 });
        await sleep(700);
      }
      if (status == null) throw new Error("Roblox never answered the log-out");
      if (status < 200 || status >= 300) throw new Error("Roblox answered " + status);
      await sleep(500);
      const fresh = await rb.cookie();
      const now = await rb.whoIs();
      if (fresh && now && lc(now) === lc(u)) {
        Store.upsert({ username: u, password: acc.password, cookie: fresh });
        Store.setMeta(u, { alive: true, checkedAt: Date.now(), note: "logged out of other devices" });
      } else Store.setMeta(u, { note: "logged out, but this login needs a check" });
      Engine.log(`${u}: logged out of all other devices`, "ok");
      return true;
    },

    /* ----- paste a cookie by hand ----- */
    async addCookie(u, raw) {
      const a = Store.find(u);
      if (!a) throw new Error("no such account");
      const c = cleanCookie(raw);
      if (!c) throw new Error("That doesn't look like a Roblox login cookie (it is one long text starting with _|WARNING).");
      const res = await native("http", { url: AUTH_URL, cookie: c });
      if (!res || res.status !== 200) throw new Error("Roblox says that cookie is signed out.");
      let name = "";
      try { name = JSON.parse(res.body).name || ""; } catch {}
      if (name && lc(name) !== lc(u)) throw new Error(`That cookie belongs to ${name}, not ${u}.`);
      Store.upsert({ username: u, password: a.password, cookie: c });
      Store.setMeta(u, { alive: true, checkedAt: Date.now(), note: "login added" });
      Engine.onAccounts(Store.list());
    },

    /* ----- get the login of accounts that have none: a normal login in the Roblox window ----- */
    start_login({ usernames }) {
      const list = usernames.map((u) => Store.find(u)).filter((a) => a && !a.cookie && a.password);
      if (!list.length) throw new Error("Tick accounts that have a password but no login yet.");
      const r = Engine._begin("login", list.length);
      Engine.log(`Logging in ${list.length} account${list.length > 1 ? "s" : ""}. If Roblox asks for a CAPTCHA or a code, do it in the window.`);
      const items = list.map((a) => ({ label: a.username, acc: a }));
      Engine._each(r, items, (it) => Engine.loginOne(r, it.acc)).then(() => Engine._end(r, r.stop ? "Stopped." : undefined)).catch((e) => {
        Engine.log(String((e && e.message) || e), "err");
        Engine._end(r, "Run ended with an error.");
      });
    },
    async loginOne(r, acc) {
      const u = acc.username;
      await rb.open(null);
      await rb.status(`${u}: logging in`);
      await rb.goto("https://www.roblox.com/login");
      const userSpec = { sel: '#login-username, input[name="username"]' };
      const passSpec = { sel: '#login-password, input[type="password"]' };
      const t0 = Date.now();
      let typed = false;
      let clickedAt = 0;
      let cookie = null;
      for (;;) {
        Engine._check(r);
        cookie = await rb.cookie();
        if (cookie) break;
        if (Date.now() - t0 > 10 * 60 * 1000) throw new Error("Timed out waiting for the login");
        if (!clickedAt) {
          const onLogin = await rb.js(`/login/i.test(location.pathname)`);
          if (!onLogin && Date.now() - t0 < 20000) {
            await rb.goto("https://www.roblox.com/login");
            continue;
          }
        }
        if (!clickedAt && (await rb.tap({ sel: 'a, button, [role="button"]', re: "^\\s*continue in browser\\s*$", maxLen: 40, noNav: false }))) {
          await sleep(900);
          continue;
        }
        if (!typed && (await rb.exists(userSpec)) && (await rb.exists(passSpec))) {
          await rb.fill(userSpec, u);
          await rb.fill(passSpec, acc.password);
          typed = true;
          await sleep(900);
        }
        if (typed && !clickedAt) { // press Log In once; after that the person is in charge
          const hit = (await rb.tap({ sel: "#login-button", anchor: passSpec.sel })) || (await rb.tap({ sel: 'button, [role="button"]', re: "^\\s*log\\s?in\\s*$", anchor: passSpec.sel }));
          if (hit) {
            clickedAt = Date.now();
            rb.quiet = true;
            await rb.status(`${u}: do any CAPTCHA or code Roblox asks for here`);
          }
        }
        await sleep(500);
      }
      await rb.goto(HOME_URL, 30000);
      const who = await rb.whoIs();
      if (who && lc(who) !== lc(u)) throw new Error(`logged in as ${who}, not ${u} - nothing saved`);
      cookie = (await rb.cookie()) || cookie;
      Store.upsert({ username: u, password: acc.password, cookie });
      Store.setMeta(u, { alive: true, checkedAt: Date.now(), note: "login added" });
      Engine.log(`${u}: login saved`, "ok");
      Engine.onAccounts(Store.list());
      return true;
    },

    /* ----- log in by hand: a clean Roblox window where you type and tap everything yourself; the app only takes the login once it exists ----- */
    start_handlogin() {
      const r = Engine._begin("login", 1);
      Engine.log("Log in to Roblox in the window. Type your username and password yourself - the app saves the login once you're in.");
      Engine._each(r, [{ label: "Login" }], () => Engine.handLoginOne(r)).then(() => Engine._end(r, r.stop ? "Stopped." : undefined)).catch((e) => {
        Engine.log(String((e && e.message) || e), "err");
        Engine._end(r, "Run ended with an error.");
      });
    },
    async handLoginOne(r) {
      await rb.open(null);
      rb.quiet = true; // the app does not touch the page at all
      await rb.status("Log in here yourself. The app saves it when you're in.");
      await rb.goto("https://www.roblox.com/login");
      const t0 = Date.now();
      let cookie = null;
      for (;;) {
        Engine._check(r);
        cookie = await rb.cookie();
        if (cookie) break;
        if (Date.now() - t0 > 15 * 60 * 1000) throw new Error("Timed out waiting for the login");
        await sleep(700);
      }
      let name = "";
      for (let k = 0; k < 6 && !name; k++) {
        await sleep(1000);
        Engine._check(r);
        cookie = (await rb.cookie()) || cookie;
        const res = await native("http", { url: AUTH_URL, cookie });
        if (res && res.status === 200) {
          try { name = JSON.parse(res.body).name || ""; } catch {}
        }
      }
      if (!name) throw new Error("Roblox didn't confirm the login, so nothing was saved.");
      Store.upsert({ username: name, password: "", cookie });
      Store.setMeta(name, { alive: true, checkedAt: Date.now(), note: "login added by hand" });
      Engine.log(`${name}: login saved`, "ok");
      Engine.onAccounts(Store.list());
      return true;
    },

    /* ----- alive check (no Roblox window) ----- */
    start_check({ usernames }) {
      const list = (usernames && usernames.length ? usernames.map((u) => Store.find(u)) : Store.accounts()).filter((a) => a && a.cookie);
      if (!list.length) throw new Error("No account with a saved login to check.");
      const r = Engine._begin("check", list.length);
      Engine.log(`Checking ${list.length} saved login${list.length > 1 ? "s" : ""}.`);
      (async () => {
        for (const a of list) {
          if (r.stop) break;
          let ok = false;
          try {
            const res = await native("http", { url: AUTH_URL, cookie: a.cookie });
            if (res && res.status === 200) {
              ok = true;
              Store.setMeta(a.username, { alive: true, checkedAt: Date.now(), note: "" });
            } else if (res && res.status === 401) Store.setMeta(a.username, { alive: false, checkedAt: Date.now(), note: "signed out" });
            else Store.setMeta(a.username, { checkedAt: Date.now(), note: res && res.status ? "HTTP " + res.status : "no answer" });
          } catch {
            Store.setMeta(a.username, { checkedAt: Date.now(), note: "no answer" });
          }
          Engine._tick(r, ok);
          Engine.onAccounts(Store.list());
          await sleep(250);
        }
      })().then(() => Engine._end(r, r.stop ? "Stopped." : `Check done: ${r.ok} alive, ${r.failed} not.`)).catch((e) => {
        Engine.log(String((e && e.message) || e), "err");
        Engine._end(r, "Check ended with an error.");
      });
    },

    /* ----- open one account in the Roblox window ----- */
    async openAccount(u) {
      const a = Store.find(u);
      if (!a || !a.cookie) throw new Error("no saved login for " + u);
      if (Engine.run) throw new Error("A run is going. Stop it first.");
      await rb.open(a.cookie);
      await rb.status(`${u}: opened - press Stop when you are done`);
      await rb.goto(HOME_URL);
      window.__stop = async () => {
        await rb.close();
        window.__stop = null;
      };
    }
  };

  window.NRG = { Engine, Store, rb, native, makeName, dictName, checkDict, DICT, wordName, randomBirthday, parseBirthday, checkFormat, makePassword, parseLines, PAGE_LIB };
})();
