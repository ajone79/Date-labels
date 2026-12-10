// Kitchen app shell: home screen with a tile for each part, first setup (site code + PIN),
// a section per part on the one Settings page, and a bridge so parts opened as their own page
// (parts/<id>/index.html, shipped only in the Kitchen app build, inside a frame) can use the shared login and printer.
// Only runs in Ajay's edition: edition.js (shipped only in the Kitchen app build) sets
// window.KITCHEN_APP. The Blank edition and the web version stay labels-only.
(() => {
  "use strict";
  if (!window.KITCHEN_APP || !window.KitchenCore) return;
  const K = window.KitchenCore;
  const $ = (s) => document.querySelector(s);
  const LS_HIDDEN = "kitchen.hiddenTiles";   // tiles hidden on this device
  const LS_SETUP = "kitchen.setupDone";      // first setup finished or skipped

  // ---------- parts ----------
  // To add a part: give it page: "parts/<id>/index.html" (opens in the frame) or open(),
  // and optionally settings(card) to fill its section on the Settings page.
  // Icons: simple line drawings (24 × 24, stroke), one accent colour per part.
  const ICONS = {
    labels: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
    preorders: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>',
    xmas: '<path d="M12 2 7 9h3l-4 6h4l-3 5h10l-3-5h4l-4-6h3z"/><path d="M12 20v2"/>',
    brunch: '<path d="M8 22h8"/><path d="M12 15v7"/><path d="M5 3h14l-1.5 7.5a5.6 5.6 0 0 1-11 0z"/><path d="M6 7h12"/>',
    specs: '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/>',
    buffet: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 6h8"/><path d="M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 19h.01M12 19h.01M16 19h.01"/>',
    tasks: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="m9 16 2 2 4-4"/>',
  };
  const PARTS = [
    { id: "labels", name: "Labels", sub: "Print date and use-by labels", color: "#0f766e", open: openLabels },
    { id: "preorders", name: "Pre-order labels", sub: "Labels for today's bookings", color: "#b45309", open: () => K.openPreorders(), settings: preorderSettings },
    { id: "xmas", name: "Xmas sheet", sub: "Bookings, prep and pre-orders", color: "#b91c1c", page: "parts/xmas/index.html" },
    { id: "brunch", name: "Brunch pre-orders", sub: "Collins kitchen sheet", color: "#7c3aed", page: "parts/brunch/index.html" },
    { id: "specs", name: "Specs", sub: "Dish specs and photos", color: "#1d4ed8", page: "parts/specs/index.html" },
    // Source not in a repo yet: opens the live site until its page is added to parts/buffet/.
    { id: "buffet", name: "Buffet calculator", sub: "Quantities for buffet orders", color: "#15803d", page: "https://slug26buffetcalculator.netlify.app/" },
    { id: "tasks", name: "Daily tasks", sub: "Defrost, prep and cleaning", color: "#a16207", page: "parts/tasks/index.html", settings: tasksSettings },
  ];
  const svg = (id, cls) => `<svg class="${cls || ""}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[id] || ""}</svg>`;

  function hiddenTiles() { try { return JSON.parse(K.store.get(LS_HIDDEN) || "[]") || []; } catch { return []; } }

  // ---------- app bar (over every screen) ----------
  let barTitle = "Kitchen";
  function updateBar(view) {
    const onHub = view === "hub" || view === "setup";
    $("#kbar").hidden = view === "setup";
    $("#kbar-back").hidden = onHub;
    $("#kbar-back span").textContent = view === "settings" ? "Back" : "Home";
    $("#kbar-title").textContent = view === "hub" ? "Kitchen" : view === "settings" ? "Settings" : view === "home" ? "Labels" : barTitle;
    $(".kbar-mark").hidden = !onHub;
    $("#hub-settings").hidden = view === "settings";
    const site = K.site();
    $("#kbar-site").textContent = site || "This tablet only";
    $("#kbar-site").classList.toggle("off", !site);
  }
  $("#kbar-back").addEventListener("click", () => {
    const v = K.view();
    if (v === "settings") { $("#close-settings").click(); return; }
    const nav = history.state && history.state.nav;
    if (nav === "labels" || nav === "tool") K.navPopSilently();
    goHub();
  });

  // ---------- home screen ----------
  function renderHub() {
    const h = new Date().getHours();
    $("#hub-greet").textContent = h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
    $("#hub-date").textContent = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
    const hide = new Set(hiddenTiles());
    $("#hub-tiles").innerHTML = PARTS.filter((p) => !hide.has(p.id)).map((p) => `
      <button class="ktile" data-part="${K.esc(p.id)}" style="--c:${K.esc(p.color)}">
        <span class="ktile-icon">${svg(p.id)}</span>
        <span class="ktile-text"><span class="ktile-name">${K.esc(p.name)}</span><span class="ktile-sub">${K.esc(p.sub)}</span></span>
        <svg class="ktile-go" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
      </button>`).join("");
    K.printerStatus();
  }
  $("#hub-tiles").addEventListener("click", (e) => {
    const b = e.target.closest(".ktile"); if (!b) return;
    const p = PARTS.find((x) => x.id === b.dataset.part); if (!p) return;
    if (!p.page) { p.open(); return; }
    if (/^https?:/.test(p.page)) { openPage(p); return; }
    // Xmas sheet and Brunch are added at build time from private repos: check this build has them.
    fetch(p.page, { method: "HEAD", cache: "no-store" })
      .then((r) => { if (r.ok) openPage(p); else throw 0; })
      .catch(() => K.toast(`${p.name} isn't in this build of the app`, 3500));
  });
  $("#hub-settings").addEventListener("click", () => K.openSettings());
  $("#hub-printer").addEventListener("click", () => K.connectPrinter());

  function goHub() {
    closeFrame();
    K.show("hub"); renderHub();
  }
  function openLabels() {
    K.navPush("labels");
    K.show("home"); K.renderLabels();
  }

  // ---------- parts that are their own page (opened in a frame) ----------
  let framePart = null;
  function openPage(p) {
    framePart = p; barTitle = p.name;
    $("#tool-frame").src = p.page;
    K.navPush("tool");
    K.show("tool");
  }
  function closeFrame() {
    if (!framePart) return;
    framePart = null;
    $("#tool-frame").src = "about:blank";
  }
  // Messages from a part's page: { kitchen: "hello" } -> session; { kitchen: "print", item, copies };
  // { kitchen: "home" }. Only the frame we opened is listened to.
  window.addEventListener("message", (e) => {
    const frame = $("#tool-frame");
    if (!framePart || e.source !== frame.contentWindow) return;
    const m = e.data || {};
    const reply = (data) => frame.contentWindow.postMessage(Object.assign({ kitchen: "reply", id: m.id }, data), "*");
    if (m.kitchen === "hello") reply({ site: K.site(), pin: K.pin(), native: K.native });
    else if (m.kitchen === "print" && m.item) {
      const it = m.item;
      const item = it.pre ? { pre: true, title: String(it.title || ""), sub: String(it.sub || ""), name: String(it.title || "label").slice(0, 30), days: 0 }
        : { free: true, text: String(it.text || ""), withDate: it.withDate !== false, name: String(it.text || "label").split("\n")[0].slice(0, 30), days: 0 };
      Promise.resolve(K.print(item, m.copies, it.initials)).then(() => reply({ ok: true }), (err) => reply({ ok: false, error: String(err && err.message || err) }));
    } else if (m.kitchen === "home") { if (history.state && history.state.nav === "tool") K.navPopSilently(); goHub(); }
  });

  // ---------- first setup: one site code + PIN for every part ----------
  function setupMsg(t) { const el = $("#setup-msg"); el.textContent = t || ""; el.hidden = !t; }
  function setupInputs() {
    const site = $("#setup-site").value.trim().toLowerCase().replace(/\s+/g, "-");
    const pin = $("#setup-pin").value.trim();
    if (site.length < 4) { setupMsg("Site code needs at least 4 characters."); return null; }
    if (pin.length < 4) { setupMsg("PIN needs at least 4 digits."); return null; }
    return { site, pin };
  }
  function openSetup() {
    setupMsg("");
    $("#setup-site").value = K.site();
    $("#setup-pin").value = "";
    $("#setup-skip").textContent = K.site() ? "Cancel" : "Use this tablet only for now";
    K.show("setup");
  }
  async function setupDone(text) {
    K.store.set(LS_SETUP, "1");
    $("#setup-pin").value = "";
    goHub(); K.toast(text, 3500);
    await K.reload();
  }
  $("#setup-join").addEventListener("click", async () => {
    const v = setupInputs(); if (!v) return;
    $("#setup-join").disabled = true; setupMsg("");
    try { await K.joinSite(v.site, v.pin); await setupDone("Signed in. Every part uses this site code and PIN."); }
    catch (err) { setupMsg(err.message || String(err)); }
    finally { $("#setup-join").disabled = false; }
  });
  $("#setup-create").addEventListener("click", async () => {
    const v = setupInputs(); if (!v) return;
    if (!confirm(`Create a new site "${v.site}" with this tablet's labels?`)) return;
    try { await K.createSite(v.site, v.pin, K.localConfig()); await setupDone("Site created. Use the same code and PIN on the other tablets."); }
    catch (err) { setupMsg(err.message || String(err)); }
  });
  $("#setup-skip").addEventListener("click", () => { K.store.set(LS_SETUP, "1"); goHub(); });

  // ---------- settings: one page, a section per part ----------
  function buildSettings() {
    const body = $("#settings-body");
    const nav = body.querySelector(".snav");
    // Kitchen app card first, then the shared printer, then each part's sections.
    const kcard = document.createElement("div");
    kcard.className = "card"; kcard.id = "sec-kitchen";
    kcard.innerHTML = `
      <h3>Kitchen app</h3>
      <p id="k-site-line"></p>
      <div class="row"><button type="button" id="k-change-site" class="ghost">Change site code / PIN</button><button type="button" id="k-leave-site" class="ghost">Sign out of site</button></div>
      <h4>Tiles on this tablet</h4>
      <p class="muted">Untick to hide a tile on this tablet. Saved straight away.</p>
      <div id="k-tiles" class="ktoggles"></div>`;
    nav.after(kcard);
    kcard.after($("#sec-printer"));
    $("#sec-printer").insertAdjacentHTML("afterend", `<h3 class="sgroup" id="sec-labels">Labels</h3>`);
    // The Kitchen app card replaces the Sharing card.
    $("#sec-share").hidden = true;
    const savebar = body.querySelector(".savebar");
    $("#sec-backup").insertAdjacentHTML("beforeend", `<p class="muted">Save changes (bottom bar) saves the Labels sections and printer. Kitchen app and part sections save straight away.</p>`);
    const labelLinks = [...nav.querySelectorAll("a")].filter((a) => !/#sec-(printer|share)$/.test(a.getAttribute("href")))
      .map((a) => `<a href="${a.getAttribute("href")}">Labels: ${a.textContent}</a>`).join("");
    let links = `<a href="#sec-kitchen">Kitchen app</a><a href="#sec-printer">Printer &amp; label</a>${labelLinks}`;
    for (const p of PARTS) {
      if (!p.settings) continue;
      const card = document.createElement("div");
      card.className = "card"; card.id = `sec-part-${p.id}`;
      card.innerHTML = `<h3>${K.esc(p.name)}</h3>`;
      savebar.before(card);
      p.settings(card);
      links += `<a href="#sec-part-${p.id}">${K.esc(p.name)}</a>`;
    }
    nav.innerHTML = links;
    $("#k-change-site").addEventListener("click", () => {
      if (history.state && history.state.nav === "settings") K.navPopSilently();
      openSetup();
    });
    $("#k-leave-site").addEventListener("click", () => {
      if (!confirm("Sign this tablet out of the site? It keeps a copy of the labels.")) return;
      K.leaveSite(); fillKitchenCard();
    });
    $("#k-tiles").addEventListener("change", (e) => {
      const id = e.target.dataset.tile; if (!id) return;
      const hide = new Set(hiddenTiles());
      if (e.target.checked) hide.delete(id); else hide.add(id);
      K.store.set(LS_HIDDEN, JSON.stringify([...hide]));
    });
    $("#open-settings").addEventListener("click", fillKitchenCard);
  }
  function fillKitchenCard() {
    const site = K.site();
    $("#k-site-line").innerHTML = site ? `Signed in to site <b>${K.esc(site)}</b>. Every part uses this site code and PIN.` : "Not signed in to a site. Labels are kept on this tablet only.";
    $("#k-leave-site").hidden = !site;
    const hide = new Set(hiddenTiles());
    $("#k-tiles").innerHTML = PARTS.map((p) => `<label class="check"><input type="checkbox" data-tile="${K.esc(p.id)}"${hide.has(p.id) ? "" : " checked"}> ${K.esc(p.name)}</label>`).join("");
  }

  function preorderSettings(card) {
    card.insertAdjacentHTML("beforeend", `
      <p class="muted">Used by Pre-orders and the Xmas sheet. Saved on this tablet only, straight away.</p>
      <label>Xmas Kitchen pass phrase <input id="k-xpass" type="password" autocomplete="off" autocapitalize="none" placeholder="Pass phrase"></label>`);
    const inp = card.querySelector("#k-xpass");
    $("#open-settings").addEventListener("click", () => { inp.value = K.store.get("dl.xmasPass") || ""; });
    inp.addEventListener("change", () => {
      const v = inp.value.trim();
      K.store.set("dl.xmasPass", v); K.store.set("xm26:pass", v);   // same pass phrase for the Xmas sheet
      K.toast("Pass phrase saved");
    });
  }

  function tasksSettings(card) {
    card.insertAdjacentHTML("beforeend", `
      <p class="muted">Saved on this tablet, straight away.</p>
      <label>Where the data is
        <select id="k-kw-backend">
          <option value="netlify">Old Daily tasks website (Netlify)</option>
          <option value="supabase">Kitchen database (Supabase, site code + PIN)</option>
        </select>
      </label>
      <label>Old website address <input id="k-kw-url" autocomplete="off" autocapitalize="none" placeholder="https://your-site.netlify.app"></label>
      <label>Shared database key (if the old site uses one) <input id="k-kw-key" type="password" autocomplete="off"></label>
      <h4>Data move</h4>
      <p class="muted">Copies everything from the old website into the kitchen database. The old website is not changed. Needs the site code + PIN and the database script run first.</p>
      <button type="button" id="k-kw-copy" class="ghost">Copy data from old website to kitchen database</button>
      <p id="k-kw-msg" class="muted"></p>`);
    const sel = card.querySelector("#k-kw-backend"), url = card.querySelector("#k-kw-url"), key = card.querySelector("#k-kw-key");
    $("#open-settings").addEventListener("click", () => {
      sel.value = K.store.get("kw.backend") === "supabase" ? "supabase" : "netlify";
      url.value = K.store.get("kw.netlifyUrl") || ""; key.value = K.store.get("kw.sitekey") || "";
    });
    sel.addEventListener("change", () => { K.store.set("kw.backend", sel.value); K.toast("Saved"); });
    url.addEventListener("change", () => { K.store.set("kw.netlifyUrl", url.value.trim().replace(/\/+$/, "")); K.toast("Saved"); });
    key.addEventListener("change", () => { K.store.set("kw.sitekey", key.value.trim()); K.toast("Saved"); });
    card.querySelector("#k-kw-copy").addEventListener("click", async () => {
      const msg = card.querySelector("#k-kw-msg");
      if (!K.site() || !K.pin()) { msg.textContent = "Sign in with the site code and PIN first (Kitchen app section)."; return; }
      if (!K.store.get("kw.netlifyUrl")) { msg.textContent = "Fill in the old website address first."; return; }
      if (!confirm("Copy all Daily tasks data from the old website into the kitchen database? Anything already in the kitchen database with the same name is replaced.")) return;
      msg.textContent = "Loading…";
      try {
        if (!window.KWStore) await new Promise((res, rej) => { const sc = document.createElement("script"); sc.src = "parts/tasks/kw-store.js"; sc.onload = res; sc.onerror = rej; document.head.append(sc); });
        const n = await window.KWStore.copyNetlifyToSupabase((i, total) => { msg.textContent = `Copying ${i} of ${total}…`; });
        msg.textContent = `Done: ${n} items copied. Set "Where the data is" to Kitchen database on every tablet.`;
      } catch (err) { msg.textContent = `Copy stopped: ${err.message || err}`; }
    });
  }

  // ---------- Android back key: go back a step, never close the app ----------
  const AppPlugin = K.native && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  function backStep() {
    const open = [...document.querySelectorAll("dialog[open]")].pop();
    if (open) { open.close("cancel"); return; }
    const v = K.view();
    if (v === "settings") { $("#close-settings").click(); return; }
    if (v === "home" || v === "tool") { $("#kbar-back").click(); return; }
    if (v === "setup" && K.site()) { goHub(); return; }
    if (AppPlugin) AppPlugin.minimizeApp();   // home screen: tuck the app away instead of closing it
  }
  if (AppPlugin) AppPlugin.addListener("backButton", backStep);

  // ---------- start ----------
  // Back button: Labels or a part's page goes back to the home screen.
  window.KitchenShell = {
    onBack() { const v = K.view(); if (v === "home" || v === "tool") goHub(); },
    onShow: updateBar,
    refresh() { if (K.view() === "hub") renderHub(); },
  };
  document.body.classList.add("kitchen");
  document.querySelectorAll(".hub-plates img[data-src]").forEach((im) => { im.onerror = () => im.remove(); im.src = im.dataset.src; });
  document.title = "Kitchen";
  buildSettings();
  if (!K.site() && !K.store.get(LS_SETUP)) openSetup();
  else goHub();
  // Printer status changes while on the home screen.
  setInterval(() => { if (K.view() === "hub") K.printerStatus(); }, 3000);
})();
