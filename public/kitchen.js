// Kitchen app shell: home screen with a tile for each part, first setup (site code + PIN),
// a section per part on the one Settings page, and a bridge so parts opened as their own page
// (public/parts/<id>/index.html, inside a frame) can use the shared login and printer.
// Only runs in Ajay's edition: edition.js (shipped only in the "mine" Android build) sets
// window.KITCHEN_APP. The Blank edition and the web version stay labels-only.
(() => {
  "use strict";
  if (!window.KITCHEN_APP || !window.KitchenCore) return;
  const K = window.KitchenCore;
  const $ = (s) => document.querySelector(s);
  const LS_HIDDEN = "kitchen.hiddenTiles";   // tiles hidden on this device
  const LS_SETUP = "kitchen.setupDone";      // first setup finished or skipped

  // ---------- parts ----------
  // To add a part later: give it page: "parts/<id>/index.html" (opens in the frame) or open(),
  // drop "soon", and optionally settings(card) to fill its section on the Settings page.
  const PARTS = [
    { id: "labels", name: "Labels", icon: "🏷️", color: "#0f766e", open: openLabels },
    { id: "preorders", name: "Pre-orders", icon: "📋", color: "#b45309", open: () => K.openPreorders(), settings: preorderSettings },
    { id: "xmas", name: "Xmas sheet", icon: "🎄", color: "#be123c", soon: true },
    { id: "brunch", name: "Brunch pre-orders", icon: "🥂", color: "#7c3aed", soon: true },
    { id: "specs", name: "Specs", icon: "📖", color: "#1d4ed8", soon: true },
    { id: "buffet", name: "Buffet calculator", icon: "🧮", color: "#15803d", soon: true },
    { id: "tasks", name: "Daily tasks", icon: "✅", color: "#a16207", soon: true },
  ];

  function hiddenTiles() { try { return JSON.parse(K.store.get(LS_HIDDEN) || "[]") || []; } catch { return []; } }

  // ---------- home screen ----------
  function renderHub() {
    const hide = new Set(hiddenTiles());
    $("#hub-tiles").innerHTML = PARTS.filter((p) => !hide.has(p.id)).map((p) => `
      <button class="ktile${p.soon ? " soon" : ""}" data-part="${K.esc(p.id)}" style="--c:${K.esc(p.color)}">
        <span class="kicon" aria-hidden="true">${p.icon}</span>
        <span class="kname">${K.esc(p.name)}</span>
        ${p.soon ? `<span class="ksoon">Coming soon</span>` : ""}
      </button>`).join("");
    const site = K.site();
    $("#hub-site").textContent = site ? `Site: ${site}` : "This tablet only";
    K.printerStatus();
  }
  $("#hub-tiles").addEventListener("click", (e) => {
    const b = e.target.closest(".ktile"); if (!b) return;
    const p = PARTS.find((x) => x.id === b.dataset.part); if (!p) return;
    if (p.soon) { K.toast(`${p.name} is coming soon`); return; }
    if (p.page) openPage(p); else p.open();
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
  $("#go-home").hidden = false;
  $("#go-home").addEventListener("click", () => {
    if (history.state && history.state.nav === "labels") K.navPopSilently();
    goHub();
  });

  // ---------- parts that are their own page (opened in a frame) ----------
  let framePart = null;
  function openPage(p) {
    framePart = p;
    $("#tool-title").textContent = p.name;
    $("#tool-frame").src = p.page;
    K.navPush("tool");
    K.show("tool");
  }
  function closeFrame() {
    if (!framePart) return;
    framePart = null;
    $("#tool-frame").src = "about:blank";
  }
  $("#tool-home").addEventListener("click", () => {
    if (history.state && history.state.nav === "tool") K.navPopSilently();
    goHub();
  });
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
    $("#setup-skip").textContent = K.site() ? "Cancel" : "Skip: use this tablet only for now";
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
    $("#k-tiles").innerHTML = PARTS.map((p) => `<label class="check"><input type="checkbox" data-tile="${K.esc(p.id)}"${hide.has(p.id) ? "" : " checked"}> ${p.icon} ${K.esc(p.name)}${p.soon ? " (coming soon)" : ""}</label>`).join("");
  }

  function preorderSettings(card) {
    card.insertAdjacentHTML("beforeend", `
      <p class="muted">Reads bookings from the Xmas Kitchen app. The pass phrase is saved on this tablet only. Saved straight away.</p>
      <label>Xmas Kitchen pass phrase <input id="k-xpass" type="password" autocomplete="off" autocapitalize="none" placeholder="Pass phrase"></label>`);
    const inp = card.querySelector("#k-xpass");
    $("#open-settings").addEventListener("click", () => { inp.value = K.store.get("dl.xmasPass") || ""; });
    inp.addEventListener("change", () => { K.store.set("dl.xmasPass", inp.value.trim()); K.toast("Pass phrase saved"); });
  }

  // ---------- start ----------
  // Back button: Labels or a part's page goes back to the home screen.
  window.KitchenShell = {
    onBack() { const v = K.view(); if (v === "home" || v === "tool") goHub(); },
    refresh() { if (K.view() === "hub") renderHub(); },
  };
  document.body.classList.add("kitchen");
  document.title = "Kitchen";
  $(".bar h1").textContent = "Labels";
  buildSettings();
  if (!K.site() && !K.store.get(LS_SETUP)) openSetup();
  else goHub();
  // Printer status changes while on the home screen.
  setInterval(() => { if (K.view() === "hub") K.printerStatus(); }, 3000);
})();
