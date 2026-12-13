"use strict";
(function () {
  const { Engine, Store, native, rb } = window.NRG;
  const $ = (s) => document.querySelector(s);
  const sel = new Set();
  let tagFilter = "";
  const NO_TAG = "\u0000none";
  const toast = (t) => { const e = $("#toast"); e.textContent = t; e.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove("on"), 2500); };
  const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message || String(e)); } };

  document.querySelectorAll("#tabs button").forEach((b) => b.onclick = () => {
    document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x === b));
    document.querySelectorAll(".page").forEach((p) => p.classList.toggle("on", p.id === "p-" + b.dataset.p));
  });

  /* settings -> form */
  const s = Store.settings();
  $("#count").value = s.count; $("#bmode").value = s.birthdayMode; $("#birthday").value = s.birthday;
  $("#ageMin").value = s.ageMin; $("#ageMax").value = s.ageMax; $("#ustyle").value = s.usernameStyle;
  $("#uformat").value = s.usernameFormat; $("#look").value = s.look;
  $("#look").onchange = () => Store.saveSettings({ look: $("#look").value }); $("#batchTag").value = s.batchTag; $("#fmt").value = s.copyFormat;
  const showModes = () => {
    $("#bfixed").classList.toggle("hide", $("#bmode").value !== "fixed");
    $("#brand").classList.toggle("hide", $("#bmode").value !== "random");
    $("#ufmt").classList.toggle("hide", $("#ustyle").value !== "format");
    $("#pw").classList.toggle("hide", $("#pwmode").value !== "same");
  };
  ["#bmode", "#ustyle", "#pwmode"].forEach((i) => $(i).onchange = showModes);
  showModes();
  $("#fmt").onchange = () => Store.saveSettings({ copyFormat: $("#fmt").value });

  /* run panel */
  Engine.onLog = (l) => {
    const d = document.createElement("div");
    d.className = "l-" + l.level; d.textContent = l.text;
    $("#log").prepend(d);
    while ($("#log").children.length > 120) $("#log").lastChild.remove();
  };
  Engine.onProgress = (p) => {
    $("#runbox").classList.toggle("hide", !p.running);
    if (!p.running) $("#manual").classList.add("hide");
    $("#runtitle").textContent = { signup: "Creating", login: "Logging in", password: "Changing passwords", logout: "Logging out", check: "Checking" }[p.kind] || "Working";
    $("#runnum").textContent = `${p.done}/${p.total}  ·  ${p.ok} ok, ${p.failed} failed`;
    $("#runbar").style.width = (p.total ? (100 * p.done) / p.total : 0) + "%";
  };
  window.__stop = () => Engine.run ? Engine.stop() : null;
  $("#stopBtn").onclick = () => Engine.stop();
  Engine.onAccounts = () => render();

  /* accounts */
  function tagList() { return [...new Set(Store.accounts().map((a) => a.tag).filter(Boolean))].sort(); }
  const visible = () => Store.list().filter((a) => !tagFilter ? true : tagFilter === NO_TAG ? !a.tag : a.tag === tagFilter);
  function render() {
    const all = Store.list();
    $("#sub").textContent = `${all.length} account${all.length === 1 ? "" : "s"}`;
    const tags = tagList();
    const f = $("#tagFilter");
    f.innerHTML = "";
    f.classList.toggle("hide", !tags.length);
    if (tagFilter && tagFilter !== NO_TAG && !tags.includes(tagFilter)) tagFilter = "";
    const add = (v, t) => { const o = document.createElement("option"); o.value = v; o.textContent = t; f.appendChild(o); };
    add("", `All groups (${all.length})`);
    for (const t of tags) add(t, `${t} (${all.filter((a) => a.tag === t).length})`);
    add(NO_TAG, `No group (${all.filter((a) => !a.tag).length})`);
    f.value = tagFilter;
    const list = $("#list");
    list.innerHTML = "";
    for (const a of visible()) {
      const row = document.createElement("div"); row.className = "acc";
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = sel.has(a.username);
      cb.onchange = () => { cb.checked ? sel.add(a.username) : sel.delete(a.username); counts(); };
      const box = document.createElement("div");
      const nm = document.createElement("div"); nm.className = "nm";
      const dot = document.createElement("span"); dot.className = "dot" + (a.alive === true ? " ok" : a.alive === false ? " bad" : "");
      nm.append(dot, a.username);
      if (a.tag) { const b = document.createElement("span"); b.className = "badge"; b.textContent = a.tag; nm.append(b); }
      const d = document.createElement("small");
      d.textContent = `${a.password || "(no password)"}${a.hasCookie ? "" : " · no login"}${a.birthday ? " · born " + a.birthday : ""}${a.note ? " · " + a.note : ""}`;
      box.append(nm, d);
      if (a.hasCookie) { const o = document.createElement("small"); o.textContent = "Open in Roblox"; o.style.color = "var(--red2)"; o.onclick = guard(() => Engine.openAccount(a.username)); box.append(o); }
      const ck = document.createElement("small"); ck.textContent = a.hasCookie ? "Replace cookie" : "Paste cookie"; ck.style.color = "var(--red2)";
      ck.onclick = () => { $("#ckWho").textContent = a.username; $("#ckBox").dataset.u = a.username; $("#ckBox").classList.remove("hide"); };
      box.append(ck);
      row.append(cb, box); list.appendChild(row);
    }
    counts();
  }
  const counts = () => { $("#selCount1").textContent = $("#selCount2").textContent = sel.size; };
  $("#tagFilter").onchange = () => { tagFilter = $("#tagFilter").value; render(); };
  $("#selAll").onclick = () => { const v = visible(); const allOn = v.every((a) => sel.has(a.username)); v.forEach((a) => allOn ? sel.delete(a.username) : sel.add(a.username)); render(); };
  const scoped = () => sel.size ? [...sel] : visible().map((a) => a.username);
  $("#copyBtn").onclick = guard(async () => { const t = Store.exportText(scoped(), $("#fmt").value); if (!t) throw new Error("Nothing to copy"); await native("copy", { text: t }); toast("Copied"); });
  $("#shareBtn").onclick = guard(async () => { const t = Store.exportText(scoped(), $("#fmt").value); if (!t) throw new Error("Nothing to export"); await native("share", { text: t, name: "accounts.txt" }); });
  $("#checkBtn").onclick = guard(async () => Engine.start_check({ usernames: [...sel] }));
  $("#delBtn").onclick = guard(async () => { if (!sel.size) throw new Error("Tick accounts first"); const b = $("#delBtn"); if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = `Tap again: delete ${sel.size}`; setTimeout(() => { b.dataset.sure = ""; b.textContent = "Delete"; }, 4000); return; } b.dataset.sure = ""; b.textContent = "Delete"; Store.remove([...sel]); sel.clear(); render(); });
  $("#loginBtn").onclick = guard(async () => Engine.start_login({ usernames: [...sel] }));
  $("#ckNo").onclick = () => $("#ckBox").classList.add("hide");
  $("#ckGo").onclick = guard(async () => { await Engine.addCookie($("#ckBox").dataset.u, $("#ckText").value); $("#ckText").value = ""; $("#ckBox").classList.add("hide"); toast("Login saved"); });
  $("#importBtn").onclick = () => $("#importBox").classList.remove("hide");
  $("#importNo").onclick = () => $("#importBox").classList.add("hide");
  $("#importGo").onclick = guard(async () => { const r = Store.importText($("#importText").value); $("#importText").value = ""; $("#importBox").classList.add("hide"); render(); toast(`${r.added} added, ${r.updated} updated, ${r.skipped} skipped`); });
  $("#tagBtn").onclick = guard(async () => { if (!sel.size) throw new Error("Tick accounts first"); $("#tagBox").classList.remove("hide"); });
  $("#tagNo").onclick = () => $("#tagBox").classList.add("hide");
  $("#tagApply").onclick = () => { Store.setTag([...sel], $("#tagName").value.trim().slice(0, 24)); $("#tagBox").classList.add("hide"); render(); };

  /* runs */
  Engine.manualAsk = (info, res) => {
    $("#mLabel").textContent = info.label;
    $("#mBday").textContent = info.birthday;
    $("#mUser").value = info.username;
    $("#mPass").value = info.password;
    $("#manual").classList.remove("hide");
    const end = (v) => { $("#manual").classList.add("hide"); res(v); };
    $("#mDone").onclick = () => { const c = $("#mCookie").value; $("#mCookie").value = ""; end({ v: "done", cookie: c }); };
    $("#mSkip").onclick = () => { $("#mCookie").value = ""; end({ v: "skip" }); };
    $("#mCopyU").onclick = () => native("copy", { text: info.username }).then(() => toast("Username copied"));
    $("#mCopyP").onclick = () => native("copy", { text: info.password }).then(() => toast("Password copied"));
    $("#mOpen").onclick = () => native("openUrl", { url: "https://www.roblox.com/CreateAccount" });
  };
  $("#go").onclick = guard(async () => {
    (($("#where").value === "browser") ? Engine.start_manual : Engine.start_signup)({ count: Number($("#count").value), birthdayMode: $("#bmode").value, birthday: $("#birthday").value, ageMin: Number($("#ageMin").value), ageMax: Number($("#ageMax").value), usernameStyle: $("#ustyle").value, usernameFormat: $("#uformat").value.trim(), look: $("#look").value, batchTag: $("#batchTag").value });
  });
  $("#pwGo").onclick = guard(async () => Engine.start_password({ usernames: [...sel], mode: $("#pwmode").value, password: $("#pw").value }));
  $("#loGo").onclick = guard(async () => Engine.start_logout({ usernames: [...sel] }));

  render();
})();
