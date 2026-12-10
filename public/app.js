(() => {
  "use strict";

  const API = "/api/config";
  const LS_CONFIG = "dl.config";        // cached / local-mode config
  const LS_MODE = "dl.mode";            // "server" | "local"
  const LS_INITIALS = "dl.initials";    // last initials on this device
  const SS_PIN = "dl.pin";

  const DEFAULT_CONFIG = {
    products: [],
    staff: [],
    shelfOptions: [7, 10, 15, 20, 21, 28, 56, 84, 168],
    shelfOptionsV: 2,
    label: { printer: "phomemo", widthMm: 50, heightMm: 30, offsetMm: 0, density: 3, showDay: true, quickPrint: false },
  };

  const $ = (s) => document.querySelector(s);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  };
  const sess = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch {} },
  };

  let config = clone(DEFAULT_CONFIG);
  let mode = "local";
  let draft = null;
  let dirty = false;
  let current = null;   // product being printed
  let editing = null;   // product being edited (in draft)

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function normalise(c) {
    const out = Object.assign(clone(DEFAULT_CONFIG), c || {});
    out.label = Object.assign(clone(DEFAULT_CONFIG.label), (c && c.label) || {});
    out.products = Array.isArray(out.products) ? out.products : [];
    out.staff = Array.isArray(out.staff) ? out.staff : [];
    if (!Array.isArray(out.shelfOptions) || !out.shelfOptions.length) out.shelfOptions = clone(DEFAULT_CONFIG.shelfOptions);
    if (!(c && c.shelfOptionsV >= 2)) { out.shelfOptions = [...new Set([...out.shelfOptions, 15, 20])]; out.shelfOptionsV = 2; }
    return out;
  }
  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function uid() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }
  function toast(msg, ms = 2200) {
    const t = $("#toast"); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
  }

  // ---------- dates (UK) ----------
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  function parseISO(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
  function addDays(d, n) { const r = new Date(d); r.setDate(r.getDate() + Number(n || 0)); return r; }
  function fmt(d, showDay) {
    const s = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getFullYear()).slice(-2)}`;
    return showDay ? `${DAYS[d.getDay()]} ${s}` : s;
  }
  function lifeText(days) {
    const n = Number(days);
    if (n <= 1) return "Use same day";
    if (n >= 56 && n % 28 === 0) return `${n / 28} months`;
    return `${n} days`;
  }

  // ---------- shared list in Supabase (site code + manager PIN) ----------
  const SB_URL = "https://eageecodtuyjjoxjswfn.supabase.co";   // Supabase project "date-labels" (org "Ajone work")
  const SB_KEY = "sb_publishable_BGZDprytDm1ieYa4Y9XQxw_eK0dAQsL";   // public key, safe to ship
  const LS_SITE = "dl.site";
  const LS_KPIN = "kitchen.pin";        // kitchen app: site PIN kept on the device for every part
  function sbOn() { return !!store.get(LS_SITE); }
  async function sbRpc(fn, args) {
    const url = `${SB_URL}/rest/v1/rpc/${fn}`;
    const headers = { apikey: SB_KEY, "Content-Type": "application/json" };
    let status, data;
    const http = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() && window.Capacitor.Plugins.CapacitorHttp;
    if (http) {
      const res = await http.request({ url, method: "POST", headers, data: args, connectTimeout: 15000, readTimeout: 30000 });
      status = res.status; data = typeof res.data === "string" && res.data ? JSON.parse(res.data) : res.data;
    } else {
      const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(args), cache: "no-store" });
      status = res.status; data = await res.json().catch(() => null);
    }
    if (status < 200 || status >= 300) {
      const msg = (data && (data.message || data.error)) || `Sync error ${status}`;
      throw new Error(/wrong pin/i.test(msg) ? "Wrong PIN" : msg);
    }
    return data;
  }
  const sb = {
    get: (site) => sbRpc("dl_get_config", { p_site: site }),            // -> {config, updated_at} or null
    save: (site, pin, cfg) => sbRpc("dl_save_config", { p_site: site, p_pin: pin, p_config: cfg }),
    check: (site, pin) => sbRpc("dl_check_pin", { p_site: site, p_pin: pin }),
  };

  // ---------- load / save ----------
  async function load() {
    const cached = store.get(LS_CONFIG);
    if (sbOn()) {
      try {
        const r = await sb.get(store.get(LS_SITE));
        mode = "server";
        if (r && r.config) { config = normalise(r.config); store.set(LS_CONFIG, JSON.stringify(config)); }
        else config = normalise(cached ? JSON.parse(cached) : null);
        store.set(LS_MODE, "server"); setNote("");
      } catch {
        mode = "server";
        config = normalise(cached ? JSON.parse(cached) : null);
        setNote("Offline: showing the last products this device saw. Labels still print.");
      }
      await fillFromPreset();
      renderGrid();
      return;
    }
    try {
      const res = await fetch(API, { cache: "no-store" });
      const isJson = (res.headers.get("content-type") || "").includes("application/json");
      if (res.ok && isJson) {
        mode = "server";
        const data = await res.json();
        config = normalise(data);
        store.set(LS_CONFIG, JSON.stringify(config));
        store.set(LS_MODE, "server");
        setNote("");
      } else {
        // No backend (opened as a plain file, or deployed without functions).
        mode = "local";
        config = normalise(cached ? JSON.parse(cached) : null);
        store.set(LS_MODE, "local");
        setNote("");
      }
    } catch {
      mode = store.get(LS_MODE) || "local";
      config = normalise(cached ? JSON.parse(cached) : null);
      if (mode === "server") setNote("Offline: showing the last products this device saw. Labels still print.");
    }
    if (mode === "local") await applyPreset(!cached);
    renderGrid();
  }

  // Preloaded products (only in builds that ship a preset.json). Adds products that aren't
  // already on the device (matched by name), once per preset version. Fills in missing photos
  // and applies preset renames, but never overwrites a photo or other edits.
  async function applyPreset(fresh) {
    let preset;
    try {
      const res = await fetch("preset.json", { cache: "no-store" });
      if (!res.ok || !(res.headers.get("content-type") || "").includes("json")) return;
      preset = await res.json();
    } catch { return; }
    const v = Number(preset.version) || 1;
    if (Number(store.get("dl.presetV")) >= v) return;
    const key = (n) => String(n || "").trim().toLowerCase();
    // Renames from the preset (old name -> new name), applied once, only if the new name isn't taken.
    for (const [from, to] of Object.entries(preset.renames || {})) {
      const p = config.products.find((x) => key(x.name) === key(from));
      if (p && !config.products.some((x) => key(x.name) === key(to))) p.name = to;
    }
    const byName = new Map(config.products.map((p) => [key(p.name), p]));
    const have = new Set(byName.keys());
    for (const p of preset.products || []) {
      const mine = byName.get(key(p.name));
      // Existing tile with no photo gets the preset photo; anything else stays as the user left it.
      if (mine && !mine.image && p.image) mine.image = p.image;
      if (have.has(key(p.name))) continue;
      config.products.push({ id: uid(), name: p.name, days: Number(p.days) || 0, image: p.image || "", color: p.color || "#64748b", dateWord: p.dateWord || "opened" });
      have.add(key(p.name));
    }
    if (Array.isArray(preset.shelfOptions)) config.shelfOptions = [...new Set([...config.shelfOptions, ...preset.shelfOptions].map(Number))];
    if (fresh && Array.isArray(preset.staff)) config.staff = preset.staff;
    if (fresh && preset.label) config.label = Object.assign(config.label, preset.label);
    store.set(LS_CONFIG, JSON.stringify(config));
    store.set("dl.presetV", String(v));
  }

  // Shared (Supabase) mode: the product list comes from the shared site, so the once-only preset
  // merge doesn't run. Still show the preset's photos on tiles that have none, and its renames.
  // Display only: nothing is written to the shared list unless someone saves Settings.
  let presetCache;
  async function fillFromPreset() {
    if (presetCache === undefined) {
      presetCache = null;
      try {
        const res = await fetch("preset.json", { cache: "no-store" });
        if (res.ok && (res.headers.get("content-type") || "").includes("json")) presetCache = await res.json();
      } catch {}
    }
    if (!presetCache) return;
    const key = (n) => String(n || "").trim().toLowerCase();
    for (const [from, to] of Object.entries(presetCache.renames || {})) {
      const p = config.products.find((x) => key(x.name) === key(from));
      if (p && !config.products.some((x) => key(x.name) === key(to))) p.name = to;
    }
    const imgs = new Map((presetCache.products || []).filter((p) => p.image).map((p) => [key(p.name), p.image]));
    for (const p of config.products) if (!p.image && imgs.has(key(p.name))) p.image = imgs.get(key(p.name));
  }

  async function saveConfig(next, pin) {
    next = normalise(next);
    if (mode === "server" && sbOn()) {
      const r = await sb.save(store.get(LS_SITE), pin || "", next);
      next.updatedAt = r && r.updated_at;
    } else if (mode === "server") {
      const res = await fetch(API, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-admin-pin": pin || "" },
        body: JSON.stringify(next),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Save failed (${res.status})`);
      next.updatedAt = body.updatedAt;
    }
    if (!store.set(LS_CONFIG, JSON.stringify(next)) && mode === "local") {
      throw new Error("This device's storage is full. Use smaller pictures.");
    }
    config = next;
    renderGrid();
  }

  function setNote(msg) { const n = $("#sync-note"); n.textContent = msg; n.hidden = !msg; }

  // ---------- expiry tracker: last printed use-by date per product (this device) ----------
  // One entry per product. A new label for the same product replaces the old date.
  const LS_EXPIRY = "dl.expiry";
  function useByISO(p, dateISO) {
    let exp = addDays(parseISO(dateISO), Math.max(0, Number(p.days) - 1));   // opening day = day 1
    if (p.packDate) { const pd = parseISO(p.packDate); if (pd < exp) exp = pd; }
    return `${exp.getFullYear()}-${String(exp.getMonth() + 1).padStart(2, "0")}-${String(exp.getDate()).padStart(2, "0")}`;
  }
  function getExpiry() { try { return JSON.parse(store.get(LS_EXPIRY) || "{}") || {}; } catch { return {}; } }
  function recordExpiry(p, dateISO) {
    if (!p || p.free || p.scan || !p.id) return;
    const all = getExpiry();
    all[p.id] = { useBy: useByISO(p, dateISO), opened: dateISO, name: p.name, at: Date.now() };
    store.set(LS_EXPIRY, JSON.stringify(all));
    renderExpiry();
  }
  function renderExpiry() {
    const box = $("#expiry"); if (!box) return;
    const today = todayISO();
    const tmr = useByISO({ days: 2 }, today);
    const all = getExpiry();
    const rows = Object.entries(all)
      .map(([id, e]) => { const p = config.products.find((x) => x.id === id); return Object.assign({ id, name: p ? p.name : e.name }, e); })
      .filter((e) => e.useBy === today || e.useBy === tmr)
      .sort((a, b) => a.useBy.localeCompare(b.useBy) || a.name.localeCompare(b.name));
    const chips = (when) => rows.filter((e) => e.useBy === when).map((e) =>
      `<button type="button" class="exp-chip" data-exp="${esc(e.id)}" title="Tap when it's used up or binned">${esc(e.name)} <span aria-hidden="true">✕</span></button>`).join("");
    const t = chips(today), m = chips(tmr);
    box.innerHTML =
      (t ? `<div class="exp-row today"><span class="exp-label">Use by today</span><div class="exp-chips">${t}</div></div>` : "") +
      (m ? `<div class="exp-row tomorrow"><span class="exp-label">Use by tomorrow</span><div class="exp-chips">${m}</div></div>` : "");
    box.hidden = !rows.length;
    box.dataset.day = today;
  }
  $("#expiry").addEventListener("click", (e) => {
    const b = e.target.closest("[data-exp]"); if (!b) return;
    const all = getExpiry(); const it = all[b.dataset.exp];
    delete all[b.dataset.exp]; store.set(LS_EXPIRY, JSON.stringify(all));
    renderExpiry();
    if (it) toast(`${it.name} cleared from the list`);
  });
  // Roll the list over at midnight and when the app comes back to the front
  setInterval(() => { if ($("#expiry").dataset.day !== todayISO()) renderExpiry(); }, 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") renderExpiry(); });

  // ---------- home grid ----------
  function tilePic(p) {
    if (p.image) return `<div class="pic img" style="background-image:url('${p.image}')"></div>`;
    const letter = esc((p.name || "?").trim().charAt(0).toUpperCase());
    return `<div class="pic" style="background:${esc(p.color || "#64748b")}">${letter}</div>`;
  }
  function applyTileSize() { document.body.dataset.tile = store.get("dl.tile") || "m"; }
  function renderGrid() {
    applyTileSize();
    renderWho();
    renderExpiry();
    const q = $("#search").value.trim().toLowerCase();
    const list = config.products.filter((p) => !q || p.name.toLowerCase().includes(q));
    $("#grid").innerHTML = list.map((p) => `
      <button class="tile" data-id="${esc(p.id)}">
        ${tilePic(p)}
        <div class="meta"><div class="name">${esc(p.name)}</div><div class="days">${esc(lifeText(p.days))}</div></div>
      </button>`).join("");
    $("#empty").hidden = config.products.length > 0;
    setPrinterStatus();
  }
  $("#search").addEventListener("input", renderGrid);
  async function connectAnyPrinter() {
    try { await (config.label.printer === "phomemo" ? phConnect() : connectPrinter()); toast("Printer connected"); }
    catch (err) { if (err && err.name !== "NotFoundError") toast(err.message || String(err), 5000); }
    setPrinterStatus();
  }
  $("#printer-btn").addEventListener("click", connectAnyPrinter);
  $("#grid").addEventListener("click", (e) => {
    const b = e.target.closest(".tile"); if (!b) return;
    const p = config.products.find((x) => x.id === b.dataset.id); if (!p) return;
    const who = getWho();
    if (who) { printLabels(p, who, todayISO(), 1); return; }   // one tap: name already picked
    const remembered = store.get(LS_INITIALS);
    if (config.label.quickPrint && remembered) {
      printLabels(p, remembered, todayISO(), 1);
      return;
    }
    openPrintDialog(p);
  });

  // ---------- "Who" bar: pick your name once, then every tile tap prints ----------
  const LS_WHO = "dl.who", LS_WHO_OTHER = "dl.whoOther";
  function getWho() {
    const w = store.get(LS_WHO) || "";
    if (w === "__other__") return (store.get(LS_WHO_OTHER) || "").trim();
    return config.staff.includes(w) ? w : "";
  }
  function renderWho() {
    const w = store.get(LS_WHO) || "";
    const otherOn = w === "__other__";
    const other = store.get(LS_WHO_OTHER) || "";
    $("#who-pills").innerHTML = config.staff.map((n) =>
      `<button type="button" class="pill${n === w ? " on" : ""}" data-who="${esc(n)}">${esc(n)}</button>`).join("") +
      (otherOn
        ? `<span class="pill on other-box"><input id="who-other" maxlength="20" placeholder="Type name" value="${esc(other)}" autocomplete="off"><button type="button" id="who-clear" aria-label="Clear name">✕</button></span>`
        : `<button type="button" class="pill ghost-pill" data-who="__other__">Other…</button>`);
    const sel = $("#who-pills .pill.on"); if (sel) sel.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  $("#who-pills").addEventListener("click", (e) => {
    if (e.target.closest("#who-clear")) {
      store.set(LS_WHO_OTHER, ""); store.set(LS_WHO, ""); renderWho(); return;
    }
    const b = e.target.closest("[data-who]"); if (!b) return;
    const v = b.dataset.who;
    store.set(LS_WHO, store.get(LS_WHO) === v ? "" : v);   // tap again to unselect
    renderWho();
    if (v === "__other__" && store.get(LS_WHO) === v) { const i = $("#who-other"); if (i) i.focus(); }
  });
  $("#who-pills").addEventListener("input", (e) => {
    if (e.target.id === "who-other") store.set(LS_WHO_OTHER, e.target.value.trim());
  });
  $("#who-pills").addEventListener("keydown", (e) => {
    if (e.target.id === "who-other" && e.key === "Enter") e.target.blur();
  });

  // ---------- long-press a tile: choose how many labels ----------
  let lpTimer = null, lpStart = null, lpFired = false;
  $("#grid").addEventListener("pointerdown", (e) => {
    const t = e.target.closest(".tile"); if (!t) return;
    lpFired = false; lpStart = [e.clientX, e.clientY];
    clearTimeout(lpTimer);
    lpTimer = setTimeout(() => { lpFired = true; openCopies(t.dataset.id); }, 550);
  });
  const lpCancel = () => clearTimeout(lpTimer);
  $("#grid").addEventListener("pointerup", lpCancel);
  $("#grid").addEventListener("pointercancel", lpCancel);
  $("#grid").addEventListener("pointerleave", lpCancel);
  $("#grid").addEventListener("pointermove", (e) => {
    if (lpStart && Math.hypot(e.clientX - lpStart[0], e.clientY - lpStart[1]) > 12) lpCancel();
  });
  $("#grid").addEventListener("contextmenu", (e) => { if (e.target.closest(".tile")) e.preventDefault(); });
  // Swallow the click that follows a long press
  $("#grid").addEventListener("click", (e) => { if (lpFired) { lpFired = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);

  let copiesFor = null;
  function openCopies(id) {
    const p = config.products.find((x) => x.id === id); if (!p) return;
    copiesFor = p;
    const who = getWho();
    $("#cd-name").textContent = p.name;
    $("#cd-who").textContent = who ? `How many labels? Printing as ${who}.` : "Tap your name at the top first.";
    $("#copies-form").querySelectorAll(".copies-grid button").forEach((b) => (b.disabled = !who));
    $("#cd-open").value = todayISO(); $("#cd-open").max = todayISO();
    $("#cd-pack").value = ""; packHint();
    $("#copies-dialog").showModal();
  }
  // Opened date for a replacement label (e.g. the old one fell off). Never in the future.
  function cdOpened() {
    const v = $("#cd-open").value;
    return v && v <= todayISO() ? v : todayISO();
  }
  function packHint() {
    const v = $("#cd-pack").value, h = $("#cd-pack-hint");
    const oh = $("#cd-open-hint");
    if (copiesFor) {
      const o = cdOpened();
      const ub = addDays(parseISO(o), Math.max(0, Number(copiesFor.days) - 1));
      oh.textContent = o === todayISO() ? "Change this to reprint a label for something opened earlier."
        : ub < parseISO(todayISO()) ? `⚠ Use by would be ${fmt(ub, true)}, which has already passed. Don't use this product.`
        : `Label will say opened ${fmt(parseISO(o), true)}, use by ${fmt(ub, true)}.`;
    }
    if (!v || !copiesFor) { h.textContent = "Only if the pack's own date is sooner than the usual shelf life."; return; }
    const normal = addDays(parseISO(cdOpened()), Math.max(0, Number(copiesFor.days) - 1));
    const pd = parseISO(v);
    h.textContent = pd < parseISO(todayISO()) ? "⚠ That date has already passed. Don't use this product."
      : pd < normal ? `Use by will be ${fmt(pd, true)} (the pack date) instead of ${fmt(normal, true)}.`
      : `The usual use by (${fmt(normal, true)}) is already sooner, so that will be used.`;
  }
  $("#cd-pack").addEventListener("input", packHint);
  $("#cd-open").addEventListener("input", packHint);
  $("#cd-open-today").addEventListener("click", () => { $("#cd-open").value = todayISO(); packHint(); });
  $("#cd-pack-clear").addEventListener("click", () => { $("#cd-pack").value = ""; packHint(); });
  $("#copies-dialog").addEventListener("close", () => {
    const n = Number($("#copies-dialog").returnValue);
    const who = getWho();
    const packDate = $("#cd-pack").value;
    if (copiesFor && n > 0 && who) printLabels(packDate ? Object.assign({}, copiesFor, { packDate }) : copiesFor, who, cdOpened(), n);
    copiesFor = null;
  });

  // ---------- free-text label ----------
  function freeItem() {
    const text = $("#fr-text").value;
    return { free: true, text, withDate: $("#fr-date").checked, name: (text.split("\n")[0] || "label").slice(0, 30), days: 0 };
  }
  function freePreview() {
    const c = drawLabel(freeItem(), getWho(), todayISO(), 8, true);
    c.className = "label-canvas";
    $("#fr-preview").replaceChildren(c);
  }
  $("#open-free").addEventListener("click", () => { $("#fr-copies").value = "1"; freePreview(); $("#free-dialog").showModal(); $("#fr-text").focus(); });
  $("#fr-text").addEventListener("input", freePreview);
  $("#fr-date").addEventListener("change", freePreview);
  $("#fr-clear").addEventListener("click", () => { $("#fr-text").value = ""; freePreview(); $("#fr-text").focus(); });
  $("#free-dialog").addEventListener("close", () => {
    if ($("#free-dialog").returnValue !== "print") return;
    const item = freeItem();
    if (!item.text.trim()) { toast("Type some text first"); return; }
    printLabels(item, getWho(), todayISO(), Number($("#fr-copies").value) || 1);
  });

  // ---------- pre-order labels (Ajay's edition only: preset.json has "preorders": true) ----------
  // Reads bookings from the Xmas Kitchen app (same Supabase project, its own pass phrase),
  // shows today / tomorrow / the day after. In a booking: tap a dish = 1 label for the whole
  // bulk-prepped amount; long-press = its components, tap one to print that.
  const $$ = (s) => [...document.querySelectorAll(s)];
  const LS_XPASS = "dl.xmasPass";
  // Fallback catalogue (dish parts, product/prep names + units), used when the kitchen app's
  // catalogue hasn't been edited there. Copied from the Xmas Kitchen app, Dec 2026.
  const XMAS_CAT = {"dishes":[{"id":"s_baked_camembert","name":"Baked Camembert","parts":[["r","camembert",1],["p","cranberry_sauce",40],["r","focaccia_croutes",1]]},{"id":"s_chicken_skewers","name":"Chicken Skewers","parts":[["r","chicken_skewer",2],["p","garlic_parsley_spread_st",15],["r","garlic_crumb",1],["p","grated_hard_cheese_tbc",10],["p","bb_fancy_lettuce_roquette_rocket_baby_leaf",10]]},{"id":"s_duck_gyozas","name":"Duck Gyozas","parts":[["p","iqf_duck_gyoza_with_hoisin_sauce",125],["p","lion_vegan_mayo",20],["p","lee_kum_kee_hoisin_sauce",20],["r","cucumber_ribbons",10],["r","spring_onion_curls",2]]},{"id":"s_garlic_mushrooms","name":"Garlic Mushrooms","parts":[["r","garlic_mushrooms",1],["r","focaccia_croutes",1.3333]]},{"id":"s_festive_cheeseboard_burger","name":"Festive Cheeseboard Burger","parts":[["p","craft_burger_buns",1],["p","beef_burger_95_110g",2],["p","monterey_jack_cheese_slices",20],["r","brie_portions",20],["r","stilton_wedges",20],["p","shaws_fig_and_honey_chutney",30],["p","baconaisse_sce",40],["r","miso_mayo",20],["r","burger_mix",10],["r","iceberg",20],["p","aviko_skin_on_fries",200]]},{"id":"s_chicken_cranberry_burger","name":"Chicken & Cranberry Burger","parts":[["p","craft_burger_buns",1],["p","baconaisse_sce",20],["r","red_cabbage",1],["p","crispy_coated_chicken_fillet",110],["r","turkey_sliced",30],["r","pigs_blankets",2],["p","aunt_bessie_s_stuffing_balls",1],["p","cranberry_sauce",30],["r","plain_gravy",40],["p","aviko_skin_on_fries",200]]},{"id":"s_stuffed_butternut_squash","name":"Stuffed Butternut Squash","parts":[["p","stuffed_butternut_with_peppers_basil_breadcrumbs",1],["p","coated_roast_pots",200],["r","tenderstem",50],["r","red_cabbage",0.5],["p","cranberry_sauce",40],["r","plain_gravy",100]]},{"id":"s_tinsel_topped_mac_n_cheese","name":"Tinsel Topped Mac 'n' Cheese","parts":[["r","monterey_mac",1],["r","brie_portions",30],["p","la_vie_pre_cooked_vegan_bacon",25],["p","cranberry_sauce",20],["r","side_salad",1]]},{"id":"s_festive_mac_n_cheese","name":"Festive Mac 'n' Cheese","parts":[["r","monterey_mac",1],["r","brie_portions",20],["p","aunt_bessie_s_stuffing_balls",1],["r","pigs_blankets",3],["p","cranberry_sauce",20],["r","side_salad",1]]},{"id":"s_s_l_turkey_feast","name":"S&L Turkey Feast","parts":[["r","turkey_sliced",200],["p","aunt_bessie_s_stuffing_balls",1],["r","pigs_blankets",3],["p","coated_roast_pots",200],["r","tenderstem",50],["p","honey_roast_parsnips",50],["r","red_cabbage",0.5],["r","plain_gravy",100],["p","cranberry_sauce",40]]},{"id":"s_surf_turf","name":"Surf & Turf","parts":[["p","8oz_beef_sirloin_steak_5x4x227g",1],["p","crispy_crumb_prawns",75],["p","aviko_skin_on_fries",200],["r","bearnaise",1],["p","choice_peas",100],["p","semi_dried_rustic_tomatoes",40],["p","shaws_caramelised_red_onion_chutney",40]]},{"id":"s_festive_salted_caramel_chocolate_brownie","name":"Festive Salted Caramel Chocolate Brownie","parts":[["p","gf_vgn_slt_brownie_oats",1],["p","belgian_choc_sauce",10],["p","swedish_dairy_free_vegan_ice_cream",100],["p","freeze_dried_raspberry_pieces",3]]},{"id":"s_gold_dusted_key_lime_pie","name":"Gold Dusted Key Lime Pie","parts":[["p","gf_vgn_key_lime_dessert_oats",1],["p","gingerbread_syrup",15],["p","freeze_dried_raspberry_pieces",3]]},{"id":"s_raspberry_white_chocolate_roulade","name":"Raspberry & White Chocolate Roulade","parts":[["p","raspberry_white_chocolate_roulade",1],["p","ott_white_choc_sauce",20],["p","prosecco_sorbet_tbc",100]]},{"id":"s_christmas_pudding","name":"Christmas Pudding","parts":[["p","mw_xmas_pudding_bd",150],["p","double_cream",50],["p","monin_amaretto_syrup_for_food_allergen",15]]},{"id":"b_pig_in_blanket_skewer","name":"Pig in Blanket Skewer","parts":[["r","pigs_blankets",1],["r","brie_portions",10],["p","cranberry_sauce",5]]},{"id":"b_duck_gyozas","name":"Duck Gyozas","parts":[["p","iqf_duck_gyoza_with_hoisin_sauce",50],["p","lee_kum_kee_hoisin_sauce",10]]},{"id":"b_corn_riblets","name":"Corn Riblets","parts":[["p","corn_riblets_tbc_new_2026",2],["p","new_garlic_and_herb_sauce",20]]},{"id":"b_festive_plant_based_loaded_fries","name":"Festive Plant-Based Loaded Fries","parts":[["p","aviko_skin_on_fries",100],["p","this_isn_t_plant_based_sausages",30],["p","la_vie_pre_cooked_vegan_bacon",12.5],["p","aunt_bessie_s_stuffing_balls",0.25],["r","plain_gravy",25],["p","cranberry_sauce",10]]},{"id":"b_smoked_salmon_avocado_and_pico_de_gallo_smash","name":"Smoked Salmon & Avocado and Pico de Gallo Smash","parts":[["r","focaccia_croutes",1],["r","avo_smash",15],["p","smoked_d_cut_salmon",15]]},{"id":"b_pigs_in_blankets","name":"Pigs in Blankets","parts":[["r","pigs_blankets",3],["r","spiced_bbq_cran",15]]},{"id":"b_crispy_corn_tostadas","name":"Crispy Corn Tostadas","parts":[["p","soft_corn_tortillas_tbc",1],["r","pulled_turkey",25],["r","pickled_slaw",20],["p","new_garlic_and_herb_sauce",5],["r","spring_onion_curls",1]]},{"id":"b_festive_turkey_loaded_fries","name":"Festive Turkey Loaded Fries","parts":[["p","aviko_skin_on_fries",100],["r","turkey_sliced",12.5],["p","smoked_streaky_bacon_2_5mm",20],["p","aunt_bessie_s_stuffing_balls",0.25],["r","plain_gravy",25],["p","cranberry_sauce",10]]},{"id":"b_chicken_wings","name":"Chicken Wings","parts":[["p","new_chicken_wings",80],["p","sticky_bbq_sauce",10]]},{"id":"b_cheeseburger_sliders","name":"Cheeseburger Sliders","parts":[["p","mini_lindseed_bun",1],["r","miso_mayo",5],["r","iceberg",10],["p","beef_burger_95_110g",0.5],["p","monterey_jack_cheese_slices",10],["p","sticky_bbq_sauce",5]]},{"id":"b_bravas_loaded_tater_bites","name":"Bravas Loaded Tater Bites","parts":[["p","tater_bites",100],["p","lion_peri_peri_sce",10],["p","new_garlic_and_herb_sauce",10]]},{"id":"b_tandoori_chicken_skewers","name":"Tandoori Chicken Skewers","parts":[["p","tandoori_chicken_skewer_tbc",1],["r","mango_slaw",10],["r","curried_mayo",10]]},{"id":"b_crispy_tofu","name":"Crispy Tofu","parts":[["r","fried_tofu",50],["p","gf_batter_mix",10],["p","sweet_chilli_sauce",15],["r","cucumber_ribbons",5],["p","bb_red_chillis",5]]},{"id":"b_crispy_coated_prawns","name":"Crispy Coated Prawns","parts":[["p","crispy_crumb_prawns",75],["p","peppadew_piquante_sauce",20],["p","lemon_loose_1_x_40_food_allergen",15]]},{"id":"b_crispy_shredded_chicken","name":"Crispy Shredded Chicken","parts":[["p","new_shredded_chicken",62.5],["p","sweet_chilli_sauce",25],["r","cucumber_ribbons",5],["r","spring_onion_curls",2],["p","salt_pepper_seasoning_mix",1]]},{"id":"b_hand_battered_fish_goujons","name":"Hand-Battered Fish Goujons","parts":[["r","fish_goujons",2],["p","gf_batter_mix",15],["r","tartare",10]]},{"id":"b_halloumi_fries","name":"Halloumi Fries","parts":[["p","mc_cain_halloumi_fries",50],["p","sticky_bbq_sauce",10]]},{"id":"b_ib_rico_ham_croquettes","name":"Ibérico Ham Croquettes","parts":[["p","croquettes_iberico_ham",2],["p","baconaisse_sce",10]]},{"id":"b_veggie_cheeseburger_sliders","name":"Veggie Cheeseburger Sliders","parts":[["p","mini_lindseed_bun",1],["r","miso_mayo",5],["r","iceberg",10],["p","this_isn_t_beef_burger",57],["p","monterey_jack_cheese_slices",10],["p","chilli_jam",10]]},{"id":"b_vegan_sheese_burger_sliders","name":"Vegan Sheese Burger Sliders","parts":[["p","mini_lindseed_bun",1],["r","miso_mayo",5],["r","iceberg",10],["p","this_isn_t_beef_burger",57],["p","sheese_vegan_grated_cheddar_style_cheese",10],["p","chilli_jam",10]]},{"id":"s_christmas_pudding_bites","name":"Christmas Pudding Bites","parts":[["p","mw_xmas_pudding_bd",75],["p","double_cream",25],["p","monin_amaretto_syrup_for_food_allergen",7.5]]},{"id":"s_warm_mini_churros","name":"Warm Mini Churros","parts":[["p","caramel_filled_churros",50]]},{"id":"s_chocolate_brownie_bites","name":"Chocolate Brownie Bites","parts":[["p","gf_vgn_slt_brownie_oats",0.5],["p","belgian_choc_sauce",5],["p","freeze_dried_raspberry_pieces",3]]}],"products":{"cranberry_sauce":["Cranberry Sauce","g"],"garlic_parsley_spread_st":["Garlic & Parsley Spread (ST)","g"],"grated_hard_cheese_tbc":["Grated Hard Cheese (TBC)","g"],"bb_fancy_lettuce_roquette_rocket_baby_leaf":["BB - Fancy Lettuce Roquette Rocket Baby Leaf","g"],"iqf_duck_gyoza_with_hoisin_sauce":["IQF Duck Gyoza With Hoisin Sauce","g"],"lion_vegan_mayo":["Lion Vegan Mayo","ml"],"lee_kum_kee_hoisin_sauce":["Lee Kum Kee Hoisin Sauce","g"],"craft_burger_buns":["Craft Burger Buns","ea"],"beef_burger_95_110g":["Beef Burger 95% 110g","ea"],"monterey_jack_cheese_slices":["Monterey Jack Cheese Slices","g"],"shaws_fig_and_honey_chutney":["Shaws Fig And Honey Chutney","g"],"baconaisse_sce":["Baconaisse Sauce","ml"],"aviko_skin_on_fries":["Aviko Skin on Fries","g"],"crispy_coated_chicken_fillet":["Crispy Coated Chicken Fillet","g"],"aunt_bessie_s_stuffing_balls":["Aunt Bessie's Stuffing Balls","ea"],"stuffed_butternut_with_peppers_basil_breadcrumbs":["Stuffed Butternut With Peppers Basil & Breadcrumbs","ea"],"coated_roast_pots":["Coated Roast Potatoes","g"],"la_vie_pre_cooked_vegan_bacon":["La Vie Pre Cooked Vegan Bacon","g"],"honey_roast_parsnips":["Honey Roast Parsnips","g"],"8oz_beef_sirloin_steak_5x4x227g":["8OZ BEEF SIRLOIN STEAK 5X4X227g","ea"],"crispy_crumb_prawns":["Crispy Crumb Prawns","g"],"choice_peas":["Choice Peas","g"],"semi_dried_rustic_tomatoes":["Semi Dried Rustic Tomatoes","g"],"shaws_caramelised_red_onion_chutney":["Shaws Caramelised Red Onion Chutney","g"],"gf_vgn_slt_brownie_oats":["GF/VGN Salted Brownie (OATS)","ea"],"belgian_choc_sauce":["Belgian Choc Sauce","g"],"swedish_dairy_free_vegan_ice_cream":["Swedish Dairy Free Vegan Ice Cream","ml"],"freeze_dried_raspberry_pieces":["Freeze Dried Raspberry Pieces","g"],"gf_vgn_key_lime_dessert_oats":["GF/VGN Key Lime Dessert (OATS)","ea"],"gingerbread_syrup":["Gingerbread Syrup","ml"],"raspberry_white_chocolate_roulade":["Raspberry & White Chocolate Roulade","ea"],"ott_white_choc_sauce":["OTT White Choc Sauce","g"],"prosecco_sorbet_tbc":["Prosecco Sorbet (TBC)","ml"],"mw_xmas_pudding_bd":["MW Xmas Pudding (BD)","g"],"double_cream":["Double Cream","ml"],"monin_amaretto_syrup_for_food_allergen":["Monin Amaretto Syrup (food allergen)","ml"],"corn_riblets_tbc_new_2026":["Corn Riblets (TBC - new 2026)","ea"],"new_garlic_and_herb_sauce":["New Garlic and Herb Sauce","g"],"this_isn_t_plant_based_sausages":["This Isn't Plant Based Sausages","g"],"smoked_d_cut_salmon":["Smoked D Cut Salmon","g"],"soft_corn_tortillas_tbc":["Soft Corn Tortillas (TBC)","ea"],"smoked_streaky_bacon_2_5mm":["Smoked Streaky Bacon 2.5mm","g"],"new_chicken_wings":["New Chicken Wings","g"],"sticky_bbq_sauce":["Sticky Bbq Sauce","ml"],"mini_lindseed_bun":["Mini Lindseed Bun","ea"],"tater_bites":["Tater Bites","g"],"lion_peri_peri_sce":["Lion Peri Peri Sauce","ml"],"tandoori_chicken_skewer_tbc":["Tandoori Chicken Skewer (TBC)","ea"],"gf_batter_mix":["GF Batter Mix","g"],"sweet_chilli_sauce":["Sweet Chilli Sauce","ml"],"bb_red_chillis":["BB - Red Chillis","g"],"peppadew_piquante_sauce":["Peppadew Piquante Sauce","ml"],"lemon_loose_1_x_40_food_allergen":["LEMON LOOSE 1 x 40 (FOOD ALLERGEN)","g"],"new_shredded_chicken":["New Shredded Chicken","g"],"salt_pepper_seasoning_mix":["Salt+pepper Seasoning Mix","g"],"mc_cain_halloumi_fries":["McCain Halloumi Fries","g"],"croquettes_iberico_ham":["Croquettes Iberico Ham","ea"],"this_isn_t_beef_burger":["This Isn't Beef Burger","g"],"chilli_jam":["Chilli Jam","g"],"sheese_vegan_grated_cheddar_style_cheese":["Sheese Vegan Grated Cheddar Style Cheese","g"],"caramel_filled_churros":["Caramel Filled Churros","g"]},"preps":{"camembert":["Rosemary & garlic camembert (1 petit camembert)","serving"],"focaccia_croutes":["Focaccia croutes (3 slices)","serving"],"chicken_skewer":["Chicken skewer (1/3 breast)","serving"],"garlic_crumb":["Garlic breadcrumbs","serving"],"cucumber_ribbons":["Cucumber ribbons","g"],"spring_onion_curls":["Spring onion curls","g"],"garlic_mushrooms":["Garlic mushrooms (200g serving)","serving"],"brie_portions":["Brie portions","g"],"stilton_wedges":["Blue Stilton wedges (20g)","g"],"miso_mayo":["Miso mayo","g"],"burger_mix":["Onion & gherkin burger mix","g"],"iceberg":["Iceberg lettuce (washed leaves)","g"],"red_cabbage":["Braised red cabbage & apple (100g pots)","serving"],"turkey_sliced":["Cooked turkey - defrost, slice & portion","g"],"pigs_blankets":["Pigs in blankets (roast & cool)","pig"],"plain_gravy":["Plain gravy","g"],"tenderstem":["Tenderstem broccoli - blanch","g"],"monterey_mac":["Monterey mac cheese portion","serving"],"side_salad":["Side salad (spinach, rocket, cucumber, pico)","serving"],"bearnaise":["Bearnaise tarragon sauce","serving"],"avo_smash":["Avocado & pico de gallo smash","g"],"spiced_bbq_cran":["Spiced BBQ cranberry sauce","g"],"pulled_turkey":["Smoky spiced pulled turkey","g"],"pickled_slaw":["Pickled rainbow slaw","g"],"mango_slaw":["Rainbow mango slaw","g"],"curried_mayo":["Curried mayo","g"],"fried_tofu":["Smoked tofu - cut & tear","g"],"fish_goujons":["Haddock goujons (1/8 fillet each)","goujon"],"tartare":["Tartare sauce","g"]}};
  const XMAS_PCS = { b_duck_gyozas: 2, b_chicken_wings: 2, b_crispy_coated_prawns: 3, b_halloumi_fries: 2, s_warm_mini_churros: 2 };
  // Parts the spec lists by weight but the kitchen counts: [grams each, label]
  const XMAS_PG = { s_duck_gyozas: { iqf_duck_gyoza_with_hoisin_sauce: [25, "gyoza"] }, s_surf_turf: { crispy_crumb_prawns: [25, "crispy prawns"] }, s_festive_cheeseboard_burger: { monterey_jack_cheese_slices: [20, "slice Monterey Jack"] }, s_tinsel_topped_mac_n_cheese: { la_vie_pre_cooked_vegan_bacon: [12.5, "slices vegan bacon"] }, b_festive_plant_based_loaded_fries: { la_vie_pre_cooked_vegan_bacon: [12.5, "slice vegan bacon"], this_isn_t_plant_based_sausages: [60, "plant sausage"] } };
  const pre = { bookings: null, cat: null, buffetMult: 1, day: 0, booking: null, lines: [], comp: null, loading: false, error: "" };

  async function getPresetFile() {
    if (getPresetFile._p) return getPresetFile._p;
    getPresetFile._p = (async () => {
      try {
        const res = await fetch("preset.json", { cache: "no-store" });
        if (res.ok && (res.headers.get("content-type") || "").includes("json")) return await res.json();
      } catch {}
      return null;
    })();
    return getPresetFile._p;
  }
  getPresetFile().then((p) => { if (p && p.preorders) $("#open-pre").hidden = false; });

  async function xmasList(col) {
    const pass = store.get(LS_XPASS) || "";
    try { return await sbRpc("xmas_list", { p: pass, c: col }); }
    catch (e) {
      if (/passcode|28000/i.test(e.message || "")) { const err = new Error("Wrong pass phrase"); err.badpass = true; throw err; }
      throw e;
    }
  }
  // Catalogue: built-in copy, overridden by the kitchen app's own lists where it has them.
  function xmasCat(catDocs) {
    const cat = { dish: {}, prod: {}, prep: {} };
    XMAS_CAT.dishes.forEach((d) => (cat.dish[d.id] = { name: d.name, parts: d.parts }));
    for (const [id, [name, unit]] of Object.entries(XMAS_CAT.products)) cat.prod[id] = { name, unit };
    for (const [id, [name, unit]] of Object.entries(XMAS_CAT.preps)) cat.prep[id] = { name, unit };
    const c = catDocs || {};
    const list = (k) => (c[k] && Array.isArray(c[k].list) ? c[k].list : null);
    (list("products") || []).forEach((p) => (cat.prod[p.id] = { name: p.name, unit: p.unit }));
    (list("preps") || []).forEach((p) => (cat.prep[p.id] = { name: p.name, unit: p.unit }));
    (list("dishes") || []).forEach((d) => (cat.dish[d.id] = { name: d.name, parts: d.parts || [], pcs: d.pcs }));
    for (const [id, d] of Object.entries(cat.dish)) {
      let n = d.pcs > 0 ? +d.pcs : XMAS_PCS[id] || 0;
      if (!n) {
        n = 1;
        for (const [k, ref, q] of d.parts || []) {
          const o = (k === "r" ? cat.prep : cat.prod)[ref];
          if (o && !/^(g|ml|serving)$/.test(o.unit) && q >= 1 && Number.isInteger(q)) { n = q; break; }
        }
      }
      d.pcs = n;
    }
    pre.buffetMult = c.settings && c.settings.buffetMult > 0 ? +c.settings.buffetMult : 1;
    return cat;
  }
  async function preLoad() {
    pre.loading = true; pre.error = ""; renderPre();
    try {
      const [bk, catDocs] = await Promise.all([xmasList("bookings"), xmasList("catalogue").catch(() => null)]);
      pre.bookings = Object.entries(bk || {}).map(([id, b]) => Object.assign({ id }, b));
      pre.cat = xmasCat(catDocs);
      store.set("dl.xmasCache", JSON.stringify({ at: Date.now(), bookings: pre.bookings, catDocs }));
    } catch (e) {
      if (e.badpass) { store.set(LS_XPASS, ""); pre.error = "That pass phrase didn't work. Try again."; }
      else {
        pre.error = `Couldn't load bookings (${e.message || e}).`;
        const c = JSON.parse(store.get("dl.xmasCache") || "null");
        if (c && !pre.bookings) { pre.bookings = c.bookings; pre.cat = xmasCat(c.catDocs); pre.error += " Showing the last list this device saw."; }
      }
    } finally { pre.loading = false; if (pre.booking || !preAutoOpen()) renderPre(); }
  }
  // Only one booking on the chosen day: go straight to it.
  function preAutoOpen() {
    if (pre.booking || !pre.bookings) return false;
    const bs = preDayBookings(pre.day);
    if (bs.length !== 1) return false;
    openBooking(bs[0]); return true;
  }
  function preDayISO(n) { const d = addDays(parseISO(todayISO()), n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
  function preDayBookings(n) {
    const D = preDayISO(n);
    return (pre.bookings || []).filter((b) => b.date === D && b.status !== "cancelled")
      .sort((a, b) => ((a.arrival || "99:99") + (a.name || "")).localeCompare((b.arrival || "99:99") + (b.name || "")));
  }
  function preMenu(b) {
    const it = b.items || [];
    if (it.some((x) => x.k === "buffet")) { const st = it.find((x) => x.k === "buffet"); return `Buffet ${st.n || ""}${it.some((x) => x.k === "sweet") ? " + sweet" : ""}`; }
    if (it.some((x) => x.k === "set")) return `Set ${it.some((x) => x.course === "dessert") ? 3 : 2} course`;
    if (it.some((x) => x.k === "alc" || x.k === "other")) return "A la carte";
    return "No food order yet";
  }
  const preNum = (n) => String(+Number(n).toFixed(1));
  // Booking -> one line per dish: set dishes (portions), buffet/sweet dishes (pieces), a la carte items.
  function preLinesFor(b) {
    const out = [], idx = {};
    const add = (key, o) => {
      if (!idx[key]) { idx[key] = Object.assign({ key, qty: 0, portions: 0, note: "" }, o, { qty: 0, portions: 0 }); out.push(idx[key]); }
      idx[key].qty += o.qty; idx[key].portions += o.portions;
    };
    const fed = (x) => (b.foodPax > 0 ? b.foodPax : x && x.sq > 1 ? x.sq : b.pax || 0);
    const dish = (id) => (pre.cat && pre.cat.dish[id]) || { name: id, pcs: 1, parts: [] };
    const order = { starter: 1, main: 2, dessert: 3 };
    (b.items || []).filter((x) => x.k === "set").sort((a, c) => (order[a.course] || 9) - (order[c.course] || 9)).forEach((x) => {
      const q = x.qty || 1;
      add("set:" + (x.dish || x.raw), { dish: x.dish || null, name: x.dish ? dish(x.dish).name : String(x.raw || "?"), qty: q, portions: q, note: x.course ? x.course[0].toUpperCase() + x.course.slice(1) : "", group: "Set menu" });
    });
    (b.items || []).filter((x) => x.k === "buffet" || x.k === "sweet").forEach((x) => {
      const portions = fed(x) * (x.qty || 1) * pre.buffetMult, group = x.k === "buffet" ? "Buffet" : "Sweet";
      (x.dishes || []).forEach((id, i) => {
        const nm = (x.names && x.names[i]) || "?";
        if (!id) { add("raw:" + nm, { dish: null, name: nm, qty: portions, portions, note: "not on the Xmas menu list", group }); return; }
        const d = dish(id);
        add("buf:" + id, { dish: id, name: d.name, qty: portions * d.pcs, portions, note: d.pcs > 1 ? `${preNum(portions)} guests × ${d.pcs}` : `${preNum(portions)} guests`, group });
      });
    });
    (b.items || []).forEach((x) => {
      if (x.k === "alc" || (x.k === "other" && !/^drink|note/i.test(x.type || ""))) add("alc:" + x.raw, { dish: null, name: String(x.raw || "").trim(), qty: x.qty || 1, portions: x.qty || 1, group: "A la carte" });
    });
    out.forEach((l) => { l.qty = +l.qty.toFixed(1); l.portions = +l.portions.toFixed(2); });
    return out;
  }
  function fmtAmount(q, unit) {
    if (unit === "g") return q >= 1000 ? `${+(Math.ceil(q / 10) / 100).toFixed(2)} kg` : `${Math.ceil(q)} g`;
    if (unit === "ml") return q >= 1000 ? `${+(Math.ceil(q / 10) / 100).toFixed(2)} l` : `${Math.ceil(q)} ml`;
    const r = Math.ceil(q * 10 - 1e-9) / 10;
    return `${r} ×`;
  }
  // A dish's components for this booking's amount, e.g. "160 g Cranberry Sauce".
  function preComponents(l) {
    const d = l.dish && pre.cat && pre.cat.dish[l.dish];
    if (!d) return [];
    return (d.parts || []).map(([k, ref, q]) => {
      const o = (k === "r" ? pre.cat.prep : pre.cat.prod)[ref]; if (!o) return null;
      const pg = XMAS_PG[l.dish] && XMAS_PG[l.dish][ref];
      const name = String(o.name).replace(/\s*\((?:ST|TBC)\)\s*$/i, "").replace(/^BB - /, "");
      if (pg) return { amount: `${preNum(q * l.portions / pg[0])} ×`, name: `${pg[1]} (${name})` };
      return { amount: fmtAmount(q * l.portions, o.unit), name };
    }).filter(Boolean);
  }
  function preBookingText(b) {
    const d = parseISO(b.date);
    return `${b.name || "Booking"} · ${DAYS[d.getDay()]} ${b.arrival || ""}`.trim();
  }
  function openBooking(b) { pre.booking = b; pre.lines = preLinesFor(b); pre.comp = null; renderPre(); }
  function preDishItem(l) { return { pre: true, title: `${preNum(l.qty)} × ${l.name}`, sub: preBookingText(pre.booking), name: l.name, days: 0 }; }
  function preCompItem(l, c) { return { pre: true, title: `${c.amount} ${c.name}`, sub: `${l.name} · ${preBookingText(pre.booking)}`, name: c.name, days: 0 }; }
  function prePrint(item) { printLabels(item, getWho() || store.get(LS_INITIALS) || "", todayISO(), 1); }

  function renderPre() {
    const body = $("#pre-body");
    $("#pre-back").hidden = !pre.booking;
    $("#pre-back").textContent = pre.comp ? "← Dishes" : "← Bookings";
    $("#pre-refresh").hidden = !!pre.booking || !store.get(LS_XPASS);
    if (!store.get(LS_XPASS)) {
      $("#pre-title").textContent = "Pre-orders";
      body.innerHTML = `<p class="muted">Enter the Xmas Kitchen pass phrase. It's saved on this device only.</p>
        ${pre.error ? `<p class="error">${esc(pre.error)}</p>` : ""}
        <form id="pre-pass-form" class="row"><input id="pre-pass" type="password" autocomplete="off" autocapitalize="none" placeholder="Pass phrase"><button class="primary">Open</button></form>`;
      $("#pre-pass-form").addEventListener("submit", (e) => {
        e.preventDefault(); const v = $("#pre-pass").value.trim(); if (!v) return;
        store.set(LS_XPASS, v); preLoad();
      });
      setTimeout(() => $("#pre-pass") && $("#pre-pass").focus(), 50);
      return;
    }
    if (!pre.booking) {
      $("#pre-title").textContent = "Pre-orders";
      const names = ["Today", "Tomorrow", "Day after"];
      const tabs = names.map((n, i) => {
        const d = parseISO(preDayISO(i)), cnt = pre.bookings ? preDayBookings(i).length : "";
        return `<button type="button" class="pill${pre.day === i ? " on" : ""}" data-day="${i}">${n} <small>${DAYS[d.getDay()]} ${d.getDate()}</small>${cnt !== "" ? ` <span class="pre-cnt">${cnt}</span>` : ""}</button>`;
      }).join("");
      let list;
      if (pre.loading && !pre.bookings) list = `<p class="muted">Loading bookings…</p>`;
      else if (!pre.bookings) list = "";
      else {
        const bs = preDayBookings(pre.day);
        list = bs.length ? bs.map((b) => `<button type="button" class="pre-bk" data-id="${esc(b.id)}">
            <span class="pre-time">${esc(b.arrival || "--:--")}</span>
            <span class="pre-bk-main"><b>${esc(b.name || "Booking")}</b><span class="muted">${esc(String(b.pax || "?"))} guests · ${esc(preMenu(b))}</span></span>
            <span class="pre-go">›</span></button>`).join("")
          : `<p class="muted">No bookings on this day.</p>`;
      }
      body.innerHTML = `<div class="pre-days">${tabs}</div>${pre.error ? `<p class="error">${esc(pre.error)}</p>` : ""}${pre.loading && pre.bookings ? `<p class="muted">Refreshing…</p>` : ""}<div class="pre-list">${list}</div>
        <p class="muted pre-foot"><button type="button" id="pre-forget" class="linkish">Change pass phrase</button></p>`;
      return;
    }
    const b = pre.booking;
    if (pre.comp != null) {
      const l = pre.lines[pre.comp], comps = preComponents(l);
      $("#pre-title").textContent = l.name;
      body.innerHTML = `<p class="muted">${esc(preNum(l.qty))} × ${esc(l.name)} · ${esc(preBookingText(b))}. Tap a component to print its label.</p>
        <div class="pre-list">${comps.map((c, i) => `<button type="button" class="pre-dish" data-c="${i}"><span class="pre-q">${esc(c.amount)}</span><span class="pre-dn">${esc(c.name)}</span><span class="pre-go">🖨</span></button>`).join("") || `<p class="muted">No components listed for this dish in the kitchen app.</p>`}</div>`;
      return;
    }
    $("#pre-title").textContent = b.name || "Booking";
    let lastGroup = "";
    const rows = pre.lines.map((l, i) => {
      const head = l.group !== lastGroup ? `<h4 class="pre-group">${esc(l.group)}</h4>` : ""; lastGroup = l.group;
      return `${head}<button type="button" class="pre-dish" data-i="${i}"><span class="pre-q">${esc(preNum(l.qty))}</span><span class="pre-dn">${esc(l.name)}${l.note ? `<small class="muted">${esc(l.note)}</small>` : ""}</span><span class="pre-go">🖨</span></button>`;
    }).join("");
    body.innerHTML = `<p class="muted">${esc(preBookingText(b))} · ${esc(String(b.pax || "?"))} guests · ${esc(preMenu(b))}<br>Tap a dish to print its label. Press and hold for its components.</p>
      <div class="pre-list">${rows || `<p class="muted">No food pre-order on this booking yet.</p>`}</div>`;
  }

  // Tap = print; long press on a dish = its components.
  let preHold = null, preHeld = false;
  $("#pre-body").addEventListener("pointerdown", (e) => {
    const row = e.target.closest(".pre-dish[data-i]"); if (!row) return;
    preHeld = false; clearTimeout(preHold);
    const x0 = e.clientX, y0 = e.clientY;
    preHold = setTimeout(() => { preHeld = true; pre.comp = Number(row.dataset.i); renderPre(); $("#pre-dialog").scrollTop = 0; }, 550);
    const cancel = (ev) => { if (ev.type !== "pointermove" || Math.hypot(ev.clientX - x0, ev.clientY - y0) > 12) { clearTimeout(preHold); off(); } };
    const off = () => ["pointermove", "pointerup", "pointercancel"].forEach((t) => row.removeEventListener(t, cancel));
    ["pointermove", "pointerup", "pointercancel"].forEach((t) => row.addEventListener(t, cancel));
  });
  $("#pre-body").addEventListener("contextmenu", (e) => { if (e.target.closest(".pre-dish")) e.preventDefault(); });
  $("#pre-body").addEventListener("click", (e) => {
    const day = e.target.closest("[data-day]"); if (day) { pre.day = Number(day.dataset.day); if (!preAutoOpen()) renderPre(); return; }
    const bk = e.target.closest(".pre-bk"); if (bk) { const b = (pre.bookings || []).find((x) => x.id === bk.dataset.id); if (b) openBooking(b); return; }
    const dish = e.target.closest(".pre-dish[data-i]");
    if (dish) { if (preHeld) { preHeld = false; return; } prePrint(preDishItem(pre.lines[Number(dish.dataset.i)])); return; }
    const comp = e.target.closest(".pre-dish[data-c]");
    if (comp) { const l = pre.lines[pre.comp]; prePrint(preCompItem(l, preComponents(l)[Number(comp.dataset.c)])); return; }
    if (e.target.id === "pre-forget") { store.set(LS_XPASS, ""); pre.bookings = null; pre.error = ""; renderPre(); return; }
  });
  $("#open-pre").addEventListener("click", () => {
    pre.booking = null; pre.comp = null; pre.error = "";
    renderPre(); $("#pre-dialog").showModal();
    if (store.get(LS_XPASS)) preLoad();
  });
  $("#pre-refresh").addEventListener("click", () => preLoad());
  $("#pre-back").addEventListener("click", () => { if (pre.comp != null) pre.comp = null; else pre.booking = null; renderPre(); });
  $("#pre-close").addEventListener("click", () => $("#pre-dialog").close("cancel"));

  // Pre-order label: big "42 × Pigs in Blankets" (up to 3 lines), booking in a bar along the bottom.
  function drawPreLabel(p, pxPerMm, forPrinter) {
    const L = config.label;
    let W = Math.round(L.widthMm * pxPerMm);
    const H = Math.round((L.heightMm + (forPrinter ? Number(L.lenAdjMm) || 0 : 0)) * pxPerMm);
    if (forPrinter && (L.printer === "niimbot" || L.printer === "phomemo")) W = Math.min(W, NIIMBOT_HEAD_PX);
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); ctx.fillStyle = "#000";
    const pad = Math.round(1.5 * pxPerMm), innerW = W - pad * 2;
    const row = Math.round(H * 0.17);
    const boxTop = H - row - Math.round(pad * 1.2);
    ctx.fillRect(0, boxTop, W, H - boxTop);
    ctx.fillStyle = "#fff";
    fitFont(ctx, p.sub, "bold", innerW, row, 8);
    ctx.textAlign = "center"; ctx.fillText(p.sub, W / 2, H - pad); ctx.textAlign = "left";
    ctx.fillStyle = "#000";
    const availH = boxTop - pad * 1.5;
    let px = Math.round(H * 0.34), lines;
    for (;;) {
      ctx.font = `bold ${px}px Arial, Helvetica, sans-serif`;
      lines = wrap(ctx, p.title, innerW);
      if ((lines.length <= 3 && lines.every((l) => ctx.measureText(l).width <= innerW) && lines.length * px * 1.05 <= availH) || px <= 10) break;
      px -= 1;
    }
    const blockH = lines.length * px * 1.05;
    let y = pad + Math.max(0, (availH - blockH) / 2) + px * 0.88;
    ctx.textAlign = "center";
    for (const l of lines.slice(0, 3)) { ctx.fillText(l, W / 2, y); y += px * 1.05; }
    ctx.textAlign = "left";
    return c;
  }

  // ---------- scan packaging (photo -> Groq vision -> editable label) ----------
  const LS_GROQ_KEY = "dl.groqKey", LS_GROQ_MODEL = "dl.groqModel", GROQ_DEFAULT_MODEL = "qwen/qwen3.8-27b";
  const SCAN_PROMPT = `You are reading a photo of food packaging in a UK kitchen. Return ONLY a JSON object:
{"product": string|null, "date": string|null, "date_type": "use_by"|"best_before"|null, "batch": string|null}
- product: short product name a chef would write, including the variety/flavour (e.g. "Heinz Vegan Mayo", "Strawberry Puree"). Max 40 characters.
- date: the use-by or best-before date printed on the pack, as DD/MM/YY. If only month and year, use the last day of that month. Day comes before month (UK).
- date_type: "use_by" if marked Use by / Use before / UB, "best_before" if marked Best before / BB / BBE / Best by. If unmarked, "best_before".
- batch: the batch / lot code exactly as printed (often after L, LOT, Batch, or next to the date). Not barcodes.
Use null for anything you cannot read clearly. Do not guess.`;
  let scanImg = null;
  function scanItem() {
    return { scan: true, name: $("#sc-name").value.trim(), date: $("#sc-date").value.trim(), dateType: $("#sc-type").value, batch: $("#sc-batch").value.trim(), days: 0 };
  }
  function scanPreview() {
    const c = drawLabel(scanItem(), "", todayISO(), 8, true);
    c.className = "label-canvas";
    $("#sc-preview").replaceChildren(c);
  }
  ["#sc-name", "#sc-date", "#sc-batch"].forEach((id) => $(id).addEventListener("input", scanPreview));
  $("#sc-type").addEventListener("change", scanPreview);
  $("#open-scan").addEventListener("click", () => {
    if (!store.get(LS_GROQ_KEY) && !config.groqKey) { toast("Add your Groq API key in Settings first", 4000); return; }
    $("#scan-file").click();
  });
  $("#sc-retake").addEventListener("click", () => $("#scan-file").click());
  $("#scan-file").addEventListener("change", async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    try { scanImg = await resizeImage(f, 1280, 0.82); } catch { toast("Couldn't read that photo"); return; }
    $("#sc-photo").src = scanImg;
    for (const id of ["#sc-name", "#sc-date", "#sc-batch"]) $(id).value = "";
    $("#sc-type").value = "use_by"; $("#sc-copies").value = "1";
    $("#sc-status").textContent = "Reading the packaging…";
    $("#sc-print").disabled = true;
    scanPreview();
    if (!$("#scan-dialog").open) $("#scan-dialog").showModal();
    try {
      const r = await groqRead(scanImg);
      $("#sc-name").value = r.product || "";
      $("#sc-date").value = r.date || "";
      $("#sc-type").value = r.date_type === "best_before" ? "best_before" : "use_by";
      $("#sc-batch").value = r.batch || "";
      $("#sc-status").textContent = "Check everything below matches the pack, fix anything wrong, then Print.";
    } catch (err) {
      $("#sc-status").textContent = `Couldn't read it automatically (${err.message || err}). Type the details in, or Retake.`;
    }
    $("#sc-print").disabled = false;
    scanPreview();
  });
  $("#scan-dialog").addEventListener("close", () => {
    if ($("#scan-dialog").returnValue !== "print") return;
    const item = scanItem();
    if (!item.name) { toast("Add a product name first"); return; }
    printLabels(item, getWho(), todayISO(), Number($("#sc-copies").value) || 1);
  });

  async function groqRead(dataUrl) {
    const key = (store.get(LS_GROQ_KEY) || config.groqKey || "").trim();
    const model = (store.get(LS_GROQ_MODEL) || "").trim() || GROQ_DEFAULT_MODEL;
    const body = {
      model, temperature: 0, max_completion_tokens: 1024,
      response_format: { type: "json_object" },
      messages: [{ role: "user", content: [{ type: "text", text: SCAN_PROMPT }, { type: "image_url", image_url: { url: dataUrl } }] }],
    };
    const url = "https://api.groq.com/openai/v1/chat/completions";
    const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
    let status, data;
    const http = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() && window.Capacitor.Plugins.CapacitorHttp;
    if (http) {   // native request: no CORS limits inside the Android app
      const res = await http.request({ url, method: "POST", headers, data: body, connectTimeout: 30000, readTimeout: 60000 });
      status = res.status; data = typeof res.data === "string" ? JSON.parse(res.data) : res.data;
    } else {
      const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
      status = res.status; data = await res.json().catch(() => ({}));
    }
    if (status < 200 || status >= 300) {
      const msg = (data && data.error && (data.error.message || data.error.code)) || "";
      const why = status === 401 ? "Groq key not accepted" : status === 429 ? "Groq says limit reached" : `Groq error ${status}`;
      throw new Error(msg ? `${why}: ${msg}` : why);
    }
    let txt = String(data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "");
    txt = txt.replace(/<think>[\s\S]*?<\/think>/g, "");
    const m = txt.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("no answer");
    const r = JSON.parse(m[0]);
    if (r.date) r.date = normDate(String(r.date));
    return r;
  }
  // Tidy a date into DD/MM/YY where possible
  function normDate(s) {
    const t = s.trim();
    let m = t.match(/^(\d{1,2})[\/.\- ](\d{1,2})[\/.\- ](\d{2,4})$/);
    if (m) return `${m[1].padStart(2, "0")}/${m[2].padStart(2, "0")}/${m[3].slice(-2)}`;
    m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return `${m[3]}/${m[2]}/${m[1].slice(-2)}`;
    return t;
  }

  // ---------- label (drawn on a canvas, same image for both print methods) ----------
  const NIIMBOT_PX_PER_MM = 8;      // 203 dpi
  const NIIMBOT_HEAD_PX = 384;      // B1 print head width (48 mm)

  function fitFont(ctx, text, weight, maxW, startPx, minPx) {
    let px = startPx;
    for (; px > minPx; px -= 1) {
      ctx.font = `${weight} ${px}px Arial, Helvetica, sans-serif`;
      if (ctx.measureText(text).width <= maxW) break;
    }
    ctx.font = `${weight} ${px}px Arial, Helvetica, sans-serif`;
    return px;
  }
  function wrap(ctx, text, maxW) {
    const words = String(text).split(/\s+/); const lines = []; let line = "";
    for (const w of words) {
      const t = line ? line + " " + w : w;
      if (ctx.measureText(t).width <= maxW || !line) line = t; else { lines.push(line); line = w; }
    }
    if (line) lines.push(line);
    return lines;
  }

  // Draws the label. pxPerMm 8 = printer resolution.
  function drawLabel(p, initials, dateISO, pxPerMm = NIIMBOT_PX_PER_MM, forPrinter = false) {
    if (p.free) return drawFreeLabel(p, initials, dateISO, pxPerMm, forPrinter);
    if (p.scan) return drawScanLabel(p, pxPerMm, forPrinter);
    if (p.pre) return drawPreLabel(p, pxPerMm, forPrinter);
    const L = config.label;
    let W = Math.round(L.widthMm * pxPerMm);
    const H = Math.round((L.heightMm + (forPrinter ? Number(L.lenAdjMm) || 0 : 0)) * pxPerMm);
    if (forPrinter && (L.printer === "niimbot" || L.printer === "phomemo")) W = Math.min(W, NIIMBOT_HEAD_PX);
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#000"; ctx.textBaseline = "alphabetic";

    const pad = Math.round(1.5 * pxPerMm);
    const innerW = W - pad * 2;
    const opened = parseISO(dateISO);
    let exp = addDays(opened, Math.max(0, Number(p.days) - 1)); // today counts as day 1
    if (p.packDate) { const pd = parseISO(p.packDate); if (pd < exp) exp = pd; }   // pack's own date is sooner
    const openedTxt = fmt(opened, L.showDay);
    const expTxt = fmt(exp, L.showDay);

    // Bottom block: "Use by <date>" big, and "Opened <date>  By XX" above it.
    const rowSmall = Math.round(H * 0.15);
    const rowBig = Math.round(H * 0.25);
    const rule = Math.max(2, Math.round(0.3 * pxPerMm));
    const yBigBase = H - pad;
    const ySmallBase = yBigBase - rowBig - Math.round(rowSmall * 0.35);
    const nameBottom = ySmallBase - rowSmall - Math.round(rowSmall * 0.3);

    // Name: up to 2 lines, shrink to fit.
    let namePx = Math.round(H * 0.26);
    let lines;
    for (;;) {
      ctx.font = `bold ${namePx}px Arial, Helvetica, sans-serif`;
      lines = wrap(ctx, p.name, innerW);
      const fitsW = lines.every((l) => ctx.measureText(l).width <= innerW);
      if ((lines.length <= 2 && fitsW && lines.length * namePx * 1.05 <= nameBottom - pad + 2) || namePx <= 10) break;
      namePx -= 1;
    }
    lines = lines.slice(0, 2);
    lines.forEach((l, i) => ctx.fillText(l, pad, pad + namePx * 0.88 + i * namePx * 1.05));

    // Rule above opened line
    ctx.fillRect(pad, nameBottom, innerW, rule);

    // Opened line
    const byTxt = `By ${initials}`;
    ctx.font = `bold ${rowSmall}px Arial, Helvetica, sans-serif`;
    const byW = ctx.measureText(byTxt).width;
    const word = p.dateWord === "defrosted" ? "Defrosted" : "Opened";
    fitFont(ctx, `${word} ${openedTxt}`, "bold", innerW - byW - pad, rowSmall, 8);
    ctx.fillText(`${word} ${openedTxt}`, pad, ySmallBase);
    ctx.font = `bold ${rowSmall}px Arial, Helvetica, sans-serif`;
    ctx.textAlign = "right"; ctx.fillText(byTxt, W - pad, ySmallBase); ctx.textAlign = "left";

    // Use by line (inverted box so it stands out)
    const boxTop = ySmallBase + Math.round(rowSmall * 0.3);
    ctx.fillRect(0, boxTop, W, H - boxTop);
    ctx.fillStyle = "#fff";
    fitFont(ctx, `USE BY ${expTxt}`, "bold", innerW, rowBig, 10);
    ctx.textAlign = "center";
    ctx.fillText(`USE BY ${expTxt}`, W / 2, yBigBase - Math.round(rowBig * 0.05));
    ctx.textAlign = "left"; ctx.fillStyle = "#000";
    return c;
  }

  // Free-text label: big text, shrunk to fit; optional small "date  By XX" line at the bottom.
  function drawFreeLabel(p, initials, dateISO, pxPerMm, forPrinter) {
    const L = config.label;
    let W = Math.round(L.widthMm * pxPerMm);
    const H = Math.round((L.heightMm + (forPrinter ? Number(L.lenAdjMm) || 0 : 0)) * pxPerMm);
    if (forPrinter && (L.printer === "niimbot" || L.printer === "phomemo")) W = Math.min(W, NIIMBOT_HEAD_PX);
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); ctx.fillStyle = "#000";
    const pad = Math.round(1.5 * pxPerMm), innerW = W - pad * 2;
    let bottom = H - pad;
    if (p.withDate) {
      const row = Math.round(H * 0.15);
      const left = fmt(parseISO(dateISO), L.showDay), right = initials ? `By ${initials}` : "";
      ctx.font = `bold ${row}px Arial, Helvetica, sans-serif`;
      const rightW = right ? ctx.measureText(right).width + pad : 0;
      if (right) { ctx.textAlign = "right"; ctx.fillText(right, W - pad, H - pad); ctx.textAlign = "left"; }
      fitFont(ctx, left, "bold", innerW - rightW, row, 8);
      ctx.fillText(left, pad, H - pad);
      bottom = H - pad - row - Math.round(row * 0.3);
      ctx.fillRect(pad, bottom, innerW, Math.max(2, Math.round(0.3 * pxPerMm)));
      bottom -= Math.round(row * 0.2);
    }
    const text = (p.text || "").trim() || " ";
    const availH = bottom - pad;
    let px = Math.round(H * 0.5), lines;
    for (;;) {
      ctx.font = `bold ${px}px Arial, Helvetica, sans-serif`;
      lines = text.split(/\n/).flatMap((ln) => wrap(ctx, ln, innerW));
      if ((lines.length * px * 1.08 <= availH && lines.every((l) => ctx.measureText(l).width <= innerW)) || px <= 10) break;
      px -= 1;
    }
    const blockH = lines.length * px * 1.08;
    let y = pad + Math.max(0, (availH - blockH) / 2) + px * 0.88;
    ctx.textAlign = "center";
    for (const l of lines) { if (y > bottom + px * 0.2) break; ctx.fillText(l, W / 2, y); y += px * 1.08; }
    ctx.textAlign = "left";
    return c;
  }

  // Scanned-packaging label: product name, "Batch ...", and the pack's own use-by / best-before date.
  function drawScanLabel(p, pxPerMm, forPrinter) {
    const L = config.label;
    let W = Math.round(L.widthMm * pxPerMm);
    const H = Math.round((L.heightMm + (forPrinter ? Number(L.lenAdjMm) || 0 : 0)) * pxPerMm);
    if (forPrinter && (L.printer === "niimbot" || L.printer === "phomemo")) W = Math.min(W, NIIMBOT_HEAD_PX);
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); ctx.fillStyle = "#000";
    const pad = Math.round(1.5 * pxPerMm), innerW = W - pad * 2;
    const rowSmall = Math.round(H * 0.15), rowBig = Math.round(H * 0.25);
    const rule = Math.max(2, Math.round(0.3 * pxPerMm));
    const yBigBase = H - pad;
    const ySmallBase = yBigBase - rowBig - Math.round(rowSmall * 0.35);
    const nameBottom = ySmallBase - rowSmall - Math.round(rowSmall * 0.3);
    let namePx = Math.round(H * 0.26), lines;
    for (;;) {
      ctx.font = `bold ${namePx}px Arial, Helvetica, sans-serif`;
      lines = wrap(ctx, p.name || " ", innerW);
      const fitsW = lines.every((l) => ctx.measureText(l).width <= innerW);
      if ((lines.length <= 2 && fitsW && lines.length * namePx * 1.05 <= nameBottom - pad + 2) || namePx <= 10) break;
      namePx -= 1;
    }
    lines.slice(0, 2).forEach((l, i) => ctx.fillText(l, pad, pad + namePx * 0.88 + i * namePx * 1.05));
    ctx.fillRect(pad, nameBottom, innerW, rule);
    const batch = p.batch ? `Batch ${p.batch}` : "Batch —";
    fitFont(ctx, batch, "bold", innerW, rowSmall, 8);
    ctx.fillText(batch, pad, ySmallBase);
    const boxTop = ySmallBase + Math.round(rowSmall * 0.3);
    ctx.fillRect(0, boxTop, W, H - boxTop);
    ctx.fillStyle = "#fff";
    const big = `${p.dateType === "best_before" ? "BB" : "USE BY"} ${p.date || "—"}`;
    fitFont(ctx, big, "bold", innerW, rowBig, 10);
    ctx.textAlign = "center"; ctx.fillText(big, W / 2, yBigBase - Math.round(rowBig * 0.05));
    ctx.textAlign = "left"; ctx.fillStyle = "#000";
    return c;
  }

  // ---------- printing ----------
  let nbClient = null;
  function nbAvailable() { return !!(window.niimbluelib && navigator.bluetooth); }
  function setPrinterStatus() {
    const type = config.label.printer;
    const bluetooth = type === "niimbot" || type === "phomemo";
    const on = bluetooth && (type === "niimbot" ? (nbClient && nbClient.isConnected()) : phIsConnected());
    const known = type === "phomemo" && (NATIVE ? !!(nat.deviceId || store.get("dl.phDeviceId")) : !!ph.device);
    for (const b of document.querySelectorAll("[data-printer-btn]")) {
      b.hidden = !bluetooth;
      if (b.classList.contains("kbar-printer")) b.textContent = on ? "Printer connected" : (sharePrinter() && known ? "Printer ready" : "Connect printer");
      else b.textContent = on ? "🖨 Connected" : (sharePrinter() && known ? "🖨 Ready (shared)" : "🖨 Connect printer");
      b.classList.toggle("on", !!on);
    }
  }
  // Remember the BluetoothDevice the user picked, so we can reconnect without the picker
  // (e.g. after the printer sleeps) for as long as the page stays open.
  let btDevice = null;
  if (navigator.bluetooth && navigator.bluetooth.requestDevice) {
    const orig = navigator.bluetooth.requestDevice.bind(navigator.bluetooth);
    navigator.bluetooth.requestDevice = async (opts) => { btDevice = await orig(opts); return btDevice; };
  }
  let reconnectTimer = null;
  function scheduleReconnect(delayMs) {
    clearTimeout(reconnectTimer);
    if (!btDevice || config.label.printer !== "niimbot") return;
    reconnectTimer = setTimeout(async () => {
      if (nbClient && nbClient.isConnected()) return;
      try { await connectPrinter(); } catch { scheduleReconnect(Math.min(60000, delayMs * 2)); }
    }, delayMs);
  }
  async function connectPrinter() {
    if (!navigator.bluetooth) throw new Error("This browser can't use Bluetooth. Use Chrome on Android, or Chrome/Edge on a PC.");
    if (!window.niimbluelib) throw new Error("Printer library didn't load. Check the internet connection and reload.");
    if (nbClient && nbClient.isConnected()) return nbClient;
    if (nbClient) { try { await nbClient.disconnect(); } catch {} }
    nbClient = new niimbluelib.NiimbotBluetoothClient();
    nbClient.on("disconnect", () => { setPrinterStatus(); scheduleReconnect(3000); });
    // Device to reuse: one picked earlier on this page, or one the browser already allows.
    let authorizedDevice = btDevice || undefined;
    if (!authorizedDevice) {
      try {
        if (navigator.bluetooth.getDevices) {
          const devs = await navigator.bluetooth.getDevices();
          const last = store.get("dl.printerName");
          authorizedDevice = devs.find((d) => d.name === last);
        }
      } catch {}
    }
    const info = await nbClient.connect(authorizedDevice ? { authorizedDevice } : undefined);
    if (authorizedDevice) btDevice = authorizedDevice;
    if (info && info.deviceName) store.set("dl.printerName", info.deviceName);
    // Keep the printer awake as long as the model allows.
    try { await nbClient.setAutoShutdownTime(4); } catch {}
    setPrinterStatus();
    return nbClient;
  }
  let printing = false;
  async function printNiimbot(p, initials, dateISO, copies) {
    if (printing) return;
    printing = true;
    try {
      const client = await connectPrinter();
      const canvas = drawLabel(p, initials, dateISO, NIIMBOT_PX_PER_MM, true);
      const meta = client.getModelMetadata();
      const taskName = client.getPrintTaskType() || "B1";
      const encoded = niimbluelib.ImageEncoder.encodeCanvas(canvas, 0, (meta && meta.printDirection) || "top");
      const task = client.protocol.newPrintTask(taskName, {
        totalPages: copies,
        density: Number(config.label.density) || 3,
        labelType: 1,
      });
      toast(`Printing ${copies > 1 ? copies + " × " : ""}${p.name}…`, 4000);
      try {
        await task.printInit();
        await task.printPage(encoded, copies);
        await task.waitForFinished();
      } finally {
        await client.protocol.printEnd();
      }
      toast("Printed");
      recordExpiry(p, dateISO);
    } catch (err) {
      toast(`Print failed: ${err.message || err}`, 5000);
      setPrinterStatus();
    } finally { printing = false; }
  }
  // The M110 head is 48 mm (384 px) and the label sits centred under it: place the label image in the middle.
  function centerOnHead(label) {
    const off = Math.round((Number(config.label.offsetMm) || 0) * NIIMBOT_PX_PER_MM);
    const head = document.createElement("canvas");
    head.width = NIIMBOT_HEAD_PX; head.height = label.height;
    const ctx = head.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, head.width, head.height);
    // M110: the right-hand roll guide is fixed, so narrow rolls sit against the right edge of the head
    const x = label.width < NIIMBOT_HEAD_PX ? NIIMBOT_HEAD_PX - label.width : Math.round((NIIMBOT_HEAD_PX - label.width) / 2);
    ctx.drawImage(label, x + off, 0);
    return head;
  }

  // ---------- Phomemo M110 / M120 / M200-style Bluetooth printers (ESC/POS raster) ----------
  // Protocol from the open-source phomemo-tools project: header, GS v 0 raster blocks, footer.
  const PH_SERVICES = [0xff00, 0xff80, 0x18f0, 0xae30, 0xfee7,
    "e7810a71-73ae-499d-8c15-faa9aef0c3f2", "49535343-fe7d-4ae5-8fa9-9fafd205e455"];
  const ph = { device: null, char: null, timer: null };
  // Diagnostics shown in Settings → Printer info
  const diag = { device: "", services: [], chosen: "", mtu: "", mode: "", sent: 0, lastError: "", at: "", replies: [] };
  // Pick the printer's data channel: prefer the Phomemo ff02 characteristic, then anything writable in ff00, then any writable.
  function pickWritable(list) {
    const all = [];
    for (const s of list) for (const c of s.chars) if (c.write || c.wnr) all.push({ svc: s.uuid, ...c });
    const lc = (u) => String(u).toLowerCase();
    return all.find((c) => lc(c.uuid).startsWith("0000ff02")) ||
      all.find((c) => lc(c.svc).startsWith("0000ff00")) || all[0] || null;
  }
  function describe(list) {
    return list.map((s) => s.uuid.slice(4, 8) + ": " + s.chars.map((c) => c.uuid.slice(4, 8) + (c.write ? " w" : "") + (c.wnr ? " wnr" : "") + (c.notify ? " n" : "")).join(", "));
  }

  // "Share this printer" (per device): connect only while printing, then let go so other tablets can use it.
  const sharePrinter = () => store.get("dl.sharePrinter") === "1";
  async function phRelease() {
    if (!sharePrinter()) return;
    await new Promise((r) => setTimeout(r, 2500));   // let the printer finish receiving
    if (NATIVE) {
      if (!nat.connected) return;
      nat.refreshing = true;
      try { await BLE.disconnect({ deviceId: nat.deviceId }); } catch {}
      nat.connected = false; nat.refreshing = false;
    } else if (ph.device && ph.device.gatt.connected) {
      ph.refreshing = true;
      try { ph.device.gatt.disconnect(); } catch {}
      ph.char = null; ph.refreshing = false;
    }
    setPrinterStatus();
  }

  // ---------- Android app (Capacitor): native Bluetooth instead of Web Bluetooth ----------
  const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const BLE = NATIVE && window.Capacitor.Plugins ? window.Capacitor.Plugins.BluetoothLe : null;
  // Date Labels apps keep the system back key as it always was (closes the app). The Kitchen app
  // handles it itself in kitchen.js.
  if (NATIVE && !window.KITCHEN_APP && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
    try { window.Capacitor.Plugins.App.toggleBackButtonHandler({ enabled: false }); } catch {}
  }
  const nat = { ready: false, deviceId: null, svc: null, chr: null, wnr: false, mtu: 23, connected: false, listening: null, timer: null };
  function uuid128(x) { return typeof x === "number" ? `0000${x.toString(16).padStart(4, "0")}-0000-1000-8000-00805f9b34fb` : x; }
  function toHex(bytes) { let h = ""; for (const b of bytes) h += (b < 16 ? "0" : "") + b.toString(16); return h; }
  function natScheduleReconnect(ms) {
    clearTimeout(nat.timer);
    if (config.label.printer !== "phomemo" || !nat.deviceId || sharePrinter()) return;
    nat.timer = setTimeout(() => natConnect().then(setPrinterStatus).catch(() => natScheduleReconnect(Math.min(60000, ms * 2))), ms);
  }
  async function natConnect(pick = false) {
    if (!BLE) throw new Error("Bluetooth plugin missing from this app build.");
    if (!nat.ready) { await BLE.initialize({}); nat.ready = true; }
    if (nat.connected) return nat;
    let id = pick ? null : (nat.deviceId || store.get("dl.phDeviceId"));
    if (!id) {
      const d = await BLE.requestDevice({ optionalServices: PH_SERVICES.map(uuid128) });
      id = d.deviceId; store.set("dl.phName", d.name || "");
    }
    if (nat.listening !== id) {
      await BLE.addListener(`disconnected|${id}`, () => { nat.connected = false; setPrinterStatus(); if (!nat.refreshing && !sharePrinter()) natScheduleReconnect(3000); });
      nat.listening = id;
    }
    try { await BLE.connect({ deviceId: id, timeout: 10000 }); }
    catch (e) { throw new Error("Printer not found. Is it switched on and nearby?"); }
    const res = await BLE.getServices({ deviceId: id });
    const list = (res.services || []).map((sv) => ({ uuid: sv.uuid, chars: (sv.characteristics || []).map((c) => ({ uuid: c.uuid, write: !!(c.properties && c.properties.write), wnr: !!(c.properties && c.properties.writeWithoutResponse), notify: !!(c.properties && c.properties.notify) })) }));
    const sel = pickWritable(list);
    nat.svc = sel ? sel.svc : null; nat.chr = sel ? sel.uuid : null;
    nat.wnr = !!(sel && sel.wnr);
    diag.device = (store.get("dl.phName") || "") + " " + id; diag.services = describe(list);
    diag.chosen = sel ? sel.svc.slice(4, 8) + "/" + sel.uuid.slice(4, 8) : "none";
    diag.mode = nat.wnr ? "write without response" : "write with response";
    nat.notify = (list.find((x) => x.uuid.toLowerCase().startsWith("0000ff00")) || { chars: [] }).chars.find((c) => c.notify) || null;
    if (!nat.chr) { try { await BLE.disconnect({ deviceId: id }); } catch {} throw new Error("Connected, but couldn't find the printer's data channel. Is this a Phomemo M110/M120?"); }
    try { nat.mtu = (await BLE.getMtu({ deviceId: id })).value || 23; } catch {}
    diag.mtu = nat.mtu;
    nat.deviceId = id; store.set("dl.phDeviceId", id);
    nat.connected = true; nat.connectedAt = Date.now();
    if (nat.notify) {
      try {
        const key = `notification|${id}|${nat.svc}|${nat.notify.uuid}`;
        if (nat.notifyKey !== key) { await BLE.addListener(key, (ev) => logReply(ev && ev.value)); nat.notifyKey = key; }
        await BLE.startNotifications({ deviceId: id, service: nat.svc, characteristic: nat.notify.uuid });
      } catch (e) { diag.lastError = "notify: " + (e.message || e); }
    }
    setPrinterStatus();
    return nat;
  }
  async function natWrite(bytes) {
    const CHUNK = Math.max(20, Math.min(128, nat.mtu - 3));
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const value = toHex(bytes.subarray(i, i + CHUNK));
      const args = { deviceId: nat.deviceId, service: nat.svc, characteristic: nat.chr, value };
      if (nat.wnr) { await BLE.writeWithoutResponse(args); await new Promise((r) => setTimeout(r, 20)); }
      else await BLE.write(args);
      diag.sent += Math.min(CHUNK, bytes.length - i);
    }
  }
  function logReply(v) {
    let hex = typeof v === "string" ? v : "";
    if (v && v.buffer) hex = toHex(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    hex = hex.replace(/\s+/g, "").replace(/(..)/g, "$1 ").trim();
    diag.replies.push(new Date().toLocaleTimeString("en-GB") + "  " + hex);
    if (diag.replies.length > 12) diag.replies.shift();
  }
  // Unpaired M110 links go stale after ~30 s: reconnect before a job if the link is older than 20 s.
  async function phFreshLink() {
    if (NATIVE) {
      if (nat.connected && Date.now() - (nat.connectedAt || 0) > 20000) {
        nat.refreshing = true;
        try { await BLE.disconnect({ deviceId: nat.deviceId }); } catch {}
        nat.connected = false;
        await new Promise((r) => setTimeout(r, 300));
        try { await natConnect(); } finally { nat.refreshing = false; }
      }
      return;
    }
    if (ph.device && ph.device.gatt.connected && Date.now() - (ph.connectedAt || 0) > 20000) {
      ph.refreshing = true;
      try { ph.device.gatt.disconnect(); } catch {}
      ph.char = null;
      await new Promise((r) => setTimeout(r, 300));
      try { await phConnect(); } finally { ph.refreshing = false; }
    }
  }
  async function natForget() {
    clearTimeout(nat.timer);
    if (nat.deviceId && nat.connected) { try { await BLE.disconnect({ deviceId: nat.deviceId }); } catch {} }
    nat.deviceId = null; nat.connected = false;
    try { localStorage.removeItem("dl.phDeviceId"); } catch {}
    setPrinterStatus();
  }


  function phIsConnected() { if (NATIVE) return nat.connected; return !!(ph.char && ph.device && ph.device.gatt && ph.device.gatt.connected); }
  async function phFindChar(server) {
    const services = await server.getPrimaryServices();
    const list = [], map = new Map();
    for (const svc of services) {
      const chars = [];
      for (const c of await svc.getCharacteristics()) {
        chars.push({ uuid: c.uuid, write: !!c.properties.write, wnr: !!c.properties.writeWithoutResponse, notify: !!c.properties.notify });
        map.set(svc.uuid + "|" + c.uuid, c);
      }
      list.push({ uuid: svc.uuid, chars });
    }
    const pick = pickWritable(list);
    diag.device = ph.device ? (ph.device.name || "") : ""; diag.services = describe(list);
    diag.chosen = pick ? pick.svc.slice(4, 8) + "/" + pick.uuid.slice(4, 8) : "none";
    return pick ? map.get(pick.svc + "|" + pick.uuid) : null;
  }
  async function phConnect() {
    if (NATIVE) return natConnect();
    if (!navigator.bluetooth) throw new Error("This browser can't use Bluetooth. Use Chrome on Android, or Chrome/Edge on a PC.");
    if (phIsConnected()) return ph;
    if (!ph.device) {
      let dev;
      try {
        if (navigator.bluetooth.getDevices) {
          const name = store.get("dl.phName");
          dev = (await navigator.bluetooth.getDevices()).find((d) => d.name && d.name === name);
        }
      } catch {}
      if (!dev) dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: PH_SERVICES });
      ph.device = dev;
      store.set("dl.phName", dev.name || "");
      dev.addEventListener("gattserverdisconnected", () => {
        ph.char = null; setPrinterStatus();
        clearTimeout(ph.timer);
        if (ph.refreshing || sharePrinter()) return;
        const retry = (ms) => { ph.timer = setTimeout(() => phConnect().then(setPrinterStatus).catch(() => retry(Math.min(60000, ms * 2))), ms); };
        if (config.label.printer === "phomemo") retry(3000);
      });
    }
    const server = await ph.device.gatt.connect();
    ph.char = await phFindChar(server);
    ph.connectedAt = Date.now();
    try {
      const svc = ph.char && ph.char.service;
      const chars = svc ? await svc.getCharacteristics() : [];
      const n = chars.find((c) => c.properties.notify);
      if (n) { n.addEventListener("characteristicvaluechanged", (e) => logReply(e.target.value)); await n.startNotifications(); }
    } catch (e) { diag.lastError = "notify: " + (e.message || e); }
    if (!ph.char) throw new Error("Connected, but couldn't find the printer's data channel. Is this a Phomemo M110/M120/M200?");
    setPrinterStatus();
    return ph;
  }
  async function phWrite(bytes) {
    if (NATIVE) return natWrite(bytes);
    const CHUNK = 128;
    const c = ph.char;
    diag.mode = c.properties.writeWithoutResponse ? "write without response" : "write with response";
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const part = bytes.subarray(i, i + CHUNK);
      if (c.properties.writeWithoutResponse && c.writeValueWithoutResponse) { await c.writeValueWithoutResponse(part); await new Promise((r) => setTimeout(r, 20)); }
      else if (c.writeValueWithResponse) await c.writeValueWithResponse(part);
      else await c.writeValue(part);
      diag.sent += part.length;
    }
  }


  // Canvas -> 1-bit rows, MSB first, black = 1.
  function phRaster(canvas) {
    const W = canvas.width, H = canvas.height, bpr = Math.ceil(W / 8);
    const px = canvas.getContext("2d").getImageData(0, 0, W, H).data;
    const out = new Uint8Array(bpr * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        if (lum < 128 && px[i + 3] > 127) out[y * bpr + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    return { bpr, rows: H, data: out };
  }
  // Job as separate steps with pauses, matching known-working M110 clients (phomemo-tools / phomymo).
  function phJob(r, density) {
    const dens = [6, 8, 10, 12, 14][Math.min(5, Math.max(1, density)) - 1];
    const steps = [
      { b: Uint8Array.from([0x1b, 0x4e, 0x0d, 0x05]), wait: 30 },   // speed
      { b: Uint8Array.from([0x1b, 0x4e, 0x04, dens]), wait: 30 },   // darkness
      { b: Uint8Array.from([0x1f, 0x11, 0x0a]), wait: 30 },         // labels with gaps
    ];
    const raster = [];
    for (let y = 0; y < r.rows; y += 255) {
      const n = Math.min(255, r.rows - y);
      raster.push(Uint8Array.from([0x1d, 0x76, 0x30, 0x00, r.bpr & 0xff, r.bpr >> 8, n & 0xff, n >> 8]));
      raster.push(r.data.subarray(y * r.bpr, (y + n) * r.bpr));
    }
    const total = raster.reduce((x, p) => x + p.length, 0);
    const rb = new Uint8Array(total); let o = 0;
    for (const p of raster) { rb.set(p, o); o += p.length; }
    steps.push({ b: rb, wait: 300 });
    steps.push({ b: Uint8Array.from([0x1f, 0xf0, 0x05, 0x00, 0x1f, 0xf0, 0x03, 0x00]), wait: 500 }); // feed to next label
    return steps;
  }
  async function printPhomemo(p, initials, dateISO, copies) {
    if (printing) return;
    printing = true;
    try {
      try { await phConnect(); }
      catch (e) {
        if (!sharePrinter() || !(NATIVE ? nat.deviceId : ph.device)) throw e;
        toast("Printer busy, trying again…", 3000);
        await new Promise((r) => setTimeout(r, 2500));
        try { await phConnect(); } catch { throw new Error("Printer busy or off. Another tablet may be printing; try again in a moment."); }
      }
      diag.sent = 0; diag.lastError = ""; diag.at = new Date().toLocaleTimeString("en-GB");
      const job = phJob(phRaster(centerOnHead(drawLabel(p, initials, dateISO, NIIMBOT_PX_PER_MM, true))), Number(config.label.density) || 3);
      toast(`Printing ${copies > 1 ? copies + " × " : ""}${p.name}…`, 4000);
      await phFreshLink();
      for (let i = 0; i < copies; i++) {
        for (const st of job) { await phWrite(st.b); await new Promise((r) => setTimeout(r, st.wait)); }
        if (i < copies - 1) await new Promise((r) => setTimeout(r, 1500));
      }
      toast("Printed");
      recordExpiry(p, dateISO);
      phRelease();
    } catch (err) {
      diag.lastError = String(err && err.message || err); toast(`Print failed: ${err.message || err}`, 5000);
      setPrinterStatus();
    } finally { printing = false; }
  }

  function printSystem(p, initials, dateISO, copies) {
    const L = config.label;
    const url = drawLabel(p, initials, dateISO, 12).toDataURL("image/png");
    $("#page-size").textContent = `@page { size: ${L.widthMm}mm ${L.heightMm}mm; margin: 0; }`;
    $("#print-area").innerHTML = Array.from({ length: copies }, () =>
      `<img class="label-img" src="${url}" style="width:${L.widthMm}mm;height:${L.heightMm}mm">`).join("");
    setTimeout(() => { window.print(); }, 50);
    recordExpiry(p, dateISO);
  }
  function printLabels(p, initials, dateISO, copies) {
    store.set(LS_INITIALS, initials);
    if (config.label.printer === "niimbot") return printNiimbot(p, initials, dateISO, copies);
    if (config.label.printer === "phomemo") return printPhomemo(p, initials, dateISO, copies);
    return printSystem(p, initials, dateISO, copies);
  }

  // ---------- print dialog ----------
  function selectedInitials() { return $("#pd-initials").value.trim().toUpperCase(); }
  function renderStaffChips() {
    const cur = selectedInitials();
    $("#pd-staff").innerHTML = config.staff.map((s) =>
      `<button type="button" class="chip ${s === cur ? "on" : ""}" data-v="${esc(s)}">${esc(s)}</button>`).join("");
  }
  function updatePreview() {
    if (!current) return;
    const c = drawLabel(current, selectedInitials() || "—", $("#pd-date").value || todayISO(), 8, true);
    c.className = "label-canvas";
    $("#pd-preview").replaceChildren(c);
    $("#pd-print").disabled = !selectedInitials();
  }
  function openPrintDialog(p) {
    current = p;
    $("#pd-name").textContent = p.name;
    $("#pd-life").textContent = `Shelf life: ${lifeText(p.days)}`;
    $("#pd-initials").value = store.get(LS_INITIALS) || "";
    $("#pd-date").value = todayISO();
    $("#pd-copies").value = "1";
    renderStaffChips();
    updatePreview();
    $("#print-dialog").showModal();
  }
  $("#pd-staff").addEventListener("click", (e) => {
    const b = e.target.closest(".chip"); if (!b) return;
    $("#pd-initials").value = b.dataset.v;
    renderStaffChips(); updatePreview();
    // One tap: print straight away (1 copy, today). Tap the product again for another.
    $("#print-dialog").close("print");
  });
  $("#pd-initials").addEventListener("input", () => { renderStaffChips(); updatePreview(); });
  $("#pd-date").addEventListener("change", updatePreview);
  $("#print-dialog").addEventListener("close", () => {
    if ($("#print-dialog").returnValue !== "print" || !current) return;
    const initials = selectedInitials();
    if (!initials) return;
    printLabels(current, initials, $("#pd-date").value || todayISO(), Number($("#pd-copies").value) || 1);
  });

  // ---------- settings ----------
  // Android back button: Capacitor goes "back" in page history before closing the app,
  // so opening Settings or a pop-up adds a history step, and Back closes that instead.
  let ignorePop = 0;
  function navPush(kind) { try { history.pushState({ nav: kind }, ""); } catch {} }
  function navPopSilently() { ignorePop++; history.back(); }
  window.addEventListener("popstate", () => {
    if (ignorePop > 0) { ignorePop--; return; }
    const open = [...document.querySelectorAll("dialog[open]")].pop();
    if (open) { open._fromPop = true; open.close("cancel"); return; }
    if (!$("#settings").hidden) {
      if (dirty && !confirm("You have unsaved changes. Leave without saving?")) { navPush("settings"); return; }
      leaveSettings(); return;
    }
    if (window.KitchenShell) window.KitchenShell.onBack();
  });
  const origShowModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    origShowModal.call(this);
    if (!this._navHooked) {
      this._navHooked = true;
      this.addEventListener("close", () => {
        if (this._fromPop) { this._fromPop = false; return; }
        if (history.state && history.state.nav === "dialog") navPopSilently();
      });
    }
    navPush("dialog");
  };

  // Views: "home" (labels), "settings", and in the kitchen app also "hub", "tool", "setup".
  let curView = "home";
  let settingsReturn = "home";
  function show(view) {
    curView = view;
    $("#home").hidden = view !== "home";
    $(".bar").hidden = view !== "home";
    $("#settings").hidden = view !== "settings";
    for (const id of ["hub", "tool", "setup"]) { const el = document.getElementById(id); if (el) el.hidden = view !== id; }
    if (window.KitchenShell && window.KitchenShell.onShow) window.KitchenShell.onShow(view);
    window.scrollTo(0, 0);
  }
  function leaveSettings() {
    dirty = false; show(settingsReturn);
    if (settingsReturn === "home") renderGrid();
    if (window.KitchenShell) window.KitchenShell.refresh();
  }
  $("#open-settings").addEventListener("click", () => {
    if (curView !== "settings") settingsReturn = curView;
    navPush("settings");
    show("settings");
    $("#mode-badge").textContent = mode === "server" ? (sbOn() ? `Shared: ${store.get(LS_SITE)}` : "Shared across devices") : "This device only";
    renderShare();
    const needPin = mode === "server" && !sess.get(SS_PIN);
    $("#pin-gate").hidden = !needPin;
    $("#settings-body").hidden = needPin;
    if (!needPin) startEditing(); else setTimeout(() => $("#pin-input").focus(), 50);
  });
  $("#close-settings").addEventListener("click", () => {
    if (dirty && !confirm("You have unsaved changes. Leave without saving?")) return;
    leaveSettings();
    if (history.state && history.state.nav === "settings") navPopSilently();
  });
  $("#pin-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pin = $("#pin-input").value;
    $("#pin-error").hidden = true;
    try {
      if (sbOn()) {
        if (!(await sb.check(store.get(LS_SITE), pin))) throw new Error("Wrong PIN");
      } else {
        const res = await fetch(API + "?check=1", { method: "POST", headers: { "x-admin-pin": pin } });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || "Wrong PIN");
      }
      sess.set(SS_PIN, pin);
      if (window.KITCHEN_APP && sbOn()) store.set(LS_KPIN, pin);
      $("#pin-input").value = "";
      $("#pin-gate").hidden = true; $("#settings-body").hidden = false;
      startEditing();
    } catch (err) {
      $("#pin-error").textContent = err.message; $("#pin-error").hidden = false;
    }
  });

  function startEditing() {
    draft = clone(config); dirty = false;
    fillFields();
    $("#save-status").textContent = config.updatedAt ? `Last saved ${new Date(config.updatedAt).toLocaleString("en-GB")}` : "";
  }
  function fillFields() {
    $("#staff-input").value = draft.staff.join(", ");
    $("#groq-key").value = store.get("dl.groqKey") || draft.groqKey || "";
    $("#share-printer").checked = sharePrinter();
    $("#groq-model").value = store.get("dl.groqModel") || "";
    $("#label-w").value = draft.label.widthMm;
    $("#label-off").value = draft.label.offsetMm || 0;
    $("#label-len").value = draft.label.lenAdjMm || 0;
    $("#tile-size").value = store.get("dl.tile") || "m";
    $("#label-preset").value = PRESETS.includes(`${draft.label.widthMm}x${draft.label.heightMm}`) ? `${draft.label.widthMm}x${draft.label.heightMm}` : "custom";
    $("#label-h").value = draft.label.heightMm;
    $("#printer-type").value = draft.label.printer;
    $("#density").value = draft.label.density;
    $("#density-wrap").hidden = draft.label.printer === "system";
    $("#show-day").checked = !!draft.label.showDay;
    $("#quick-print").checked = !!draft.label.quickPrint;
    renderProductList();
  }
  function markDirty() { dirty = true; $("#save-status").textContent = "Unsaved changes"; }

  let cutId = null;
  function renderProductList() {
    const cut = cutId && draft.products.find((p) => p.id === cutId);
    if (!cut) cutId = null;
    $("#cut-bar").hidden = !cutId;
    if (cut) $("#cut-msg").textContent = `Moving “${cut.name}”: tap Paste where it should go.`;
    $("#product-list").innerHTML = draft.products.map((p, i) => `
      <div class="pitem${p.id === cutId ? " cut" : ""}" data-id="${esc(p.id)}">
        <div class="thumb" style="${p.image ? `background-image:url('${p.image}')` : `background:${esc(p.color || "#64748b")}`}">${p.image ? "" : esc((p.name || "?").charAt(0).toUpperCase())}</div>
        <div class="grow"><b>${esc(p.name)}</b><div class="muted">${esc(lifeText(p.days))}</div></div>
        ${!cutId ? `<button type="button" class="cutbtn">✂ Cut</button>`
          : p.id === cutId ? `<span class="muted">Moving</span>`
          : `<button type="button" class="pastebtn primary">Paste above</button>`}
        <div class="drag" aria-label="Drag to reorder">☰</div>
      </div>`).join("") || `<p class="muted">No products yet.</p>`;
  }
  function moveCut(beforeId) {
    const from = draft.products.findIndex((p) => p.id === cutId); if (from < 0) return;
    const [item] = draft.products.splice(from, 1);
    const to = beforeId ? draft.products.findIndex((p) => p.id === beforeId) : -1;
    if (to < 0) draft.products.push(item); else draft.products.splice(to, 0, item);
    cutId = null; markDirty(); renderProductList();
  }
  $("#cut-end").addEventListener("click", () => moveCut(null));
  $("#cut-cancel").addEventListener("click", () => { cutId = null; renderProductList(); });
  $("#product-list").addEventListener("click", (e) => {
    const row = e.target.closest(".pitem"); if (!row) return;
    if (e.target.closest(".drag")) return;
    if (e.target.closest(".cutbtn")) { cutId = row.dataset.id; renderProductList(); return; }
    if (e.target.closest(".pastebtn")) { moveCut(row.dataset.id); return; }
    if (cutId) return;
    const idx = draft.products.findIndex((p) => p.id === row.dataset.id);
    openEditor(draft.products[idx]);
  });

  // Drag ☰ to reorder (touch and mouse). Rows swap live; order is saved into the draft on release.
  // Holding near the top or bottom of the screen keeps scrolling the page.
  let drag = null;
  const dragStep = () => {
    if (!drag) return;
    const list = $("#product-list");
    const dy = drag.y + scrollY - drag.startY;
    drag.row.style.transform = `translateY(${dy - drag.offset}px)`;
    for (let guard = 0; guard < 50; guard++) {
      const prev = drag.row.previousElementSibling, next = drag.row.nextElementSibling;
      const r = drag.row.getBoundingClientRect(), mid = r.top + r.height / 2;
      if (next && mid > next.getBoundingClientRect().top + next.offsetHeight / 2) {
        const step = next.offsetHeight + 8; list.insertBefore(next, drag.row); drag.offset += step;
      } else if (prev && mid < prev.getBoundingClientRect().top + prev.offsetHeight / 2) {
        const step = prev.offsetHeight + 8; list.insertBefore(drag.row, prev); drag.offset -= step;
      } else break;
      drag.row.style.transform = `translateY(${dy - drag.offset}px)`;
    }
  };
  const dragScroll = () => {
    if (!drag) return;
    const edge = 120, y = drag.y;
    let v = 0;
    if (y < edge) v = -Math.ceil((edge - y) / 6); else if (y > innerHeight - edge) v = Math.ceil((y - (innerHeight - edge)) / 6);
    if (v) { const before = scrollY; scrollBy(0, v); if (scrollY !== before) dragStep(); }
    drag.raf = requestAnimationFrame(dragScroll);
  };
  $("#product-list").addEventListener("pointerdown", (e) => {
    const h = e.target.closest(".drag"); if (!h) return;
    const row = h.closest(".pitem");
    e.preventDefault(); h.setPointerCapture(e.pointerId);
    drag = { row, handle: h, startY: e.clientY + scrollY, y: e.clientY, offset: 0 };
    row.classList.add("dragging");
    drag.raf = requestAnimationFrame(dragScroll);
  });
  $("#product-list").addEventListener("pointermove", (e) => {
    if (!drag) return;
    drag.y = e.clientY;
    dragStep();
  });
  const endDrag = () => {
    if (!drag) return;
    cancelAnimationFrame(drag.raf);
    drag.row.classList.remove("dragging"); drag.row.style.transform = "";
    const ids = [...$("#product-list").querySelectorAll(".pitem")].map((r) => r.dataset.id);
    const before = draft.products.map((p) => p.id).join();
    draft.products.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    if (draft.products.map((p) => p.id).join() !== before) markDirty();
    drag = null;
  };
  $("#product-list").addEventListener("pointerup", endDrag);
  $("#product-list").addEventListener("pointercancel", endDrag);

  const COLORS = ["#0f766e", "#b45309", "#7c3aed", "#be123c", "#1d4ed8", "#15803d", "#a16207", "#475569"];
  $("#add-product").addEventListener("click", () => {
    openEditor({ id: uid(), name: "", days: 3, image: "", color: COLORS[draft.products.length % COLORS.length], _new: true });
  });

  let edImage = "";
  function setEdImage(src, color, name) {
    edImage = src || "";
    const el = $("#ed-img");
    el.style.background = edImage ? `#fff center/contain no-repeat url('${edImage}')` : (color || "#64748b");
    el.textContent = edImage ? "" : (name || "?").charAt(0).toUpperCase();
  }
  function openEditor(p) {
    editing = p;
    $("#ed-title").textContent = p._new ? "Add product" : "Edit product";
    $("#ed-name").value = p.name;
    $("#ed-days").value = p.days;
    fillLife(Number(p.days));
    $("#ed-color").value = p.color || "#64748b";
    $("#ed-word").value = p.dateWord === "defrosted" ? "defrosted" : "opened";
    $("#ed-delete").hidden = !!p._new;
    setEdImage(p.image, p.color, p.name);
    $("#edit-dialog").showModal();
  }
  // Shelf-life dropdown: options are day counts; months = 28 days each
  function lifeLabel(n) { return n <= 1 ? "Use same day" : (n >= 56 && n % 28 === 0) ? `${n / 28} months (${n} days)` : `${n} days`; }
  function sortedOpts() { return [...new Set(draft.shelfOptions.map(Number))].sort((a, b) => a - b); }
  function fillLife(days) {
    const opts = sortedOpts();
    const list = opts.includes(days) ? opts : [...opts, days].sort((a, b) => a - b);
    $("#ed-life").innerHTML = list.map((n) => `<option value="${n}">${esc(lifeLabel(n))}</option>`).join("") + `<option value="other">Other… (add / remove options)</option>`;
    $("#ed-life").value = String(days);
    $("#ed-other").hidden = true;
    $("#ed-opts").innerHTML = opts.map((n) => `<button type="button" class="ghost" data-rm="${n}">${esc(lifeLabel(n))} ✕</button>`).join("");
  }
  $("#ed-life").addEventListener("change", () => {
    const v = $("#ed-life").value;
    if (v === "other") { $("#ed-other").hidden = false; $("#ed-life").value = String($("#ed-days").value); $("#ed-new-n").focus(); return; }
    $("#ed-days").value = v;
  });
  $("#ed-add-opt").addEventListener("click", () => {
    const n = parseInt($("#ed-new-n").value, 10);
    if (!(n >= 0)) { toast("Type a number first"); return; }
    const days = $("#ed-new-unit").value === "months" ? n * 28 : n;
    if (!draft.shelfOptions.map(Number).includes(days)) draft.shelfOptions.push(days);
    $("#ed-days").value = days; $("#ed-new-n").value = "";
    fillLife(days); markDirty(); toast(`Added ${lifeLabel(days)}`);
  });
  $("#ed-opts").addEventListener("click", (e) => {
    const b = e.target.closest("[data-rm]"); if (!b) return;
    const n = Number(b.dataset.rm);
    if (draft.shelfOptions.length <= 1) { toast("Keep at least one option"); return; }
    draft.shelfOptions = draft.shelfOptions.filter((x) => Number(x) !== n);
    fillLife(Number($("#ed-days").value)); $("#ed-other").hidden = false; markDirty();
  });
  $("#ed-color").addEventListener("input", () => setEdImage(edImage, $("#ed-color").value, $("#ed-name").value));
  $("#ed-clear-img").addEventListener("click", () => setEdImage("", $("#ed-color").value, $("#ed-name").value));
  $("#ed-file").addEventListener("change", async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    try { setEdImage(await resizeImage(f, 320, 0.72), $("#ed-color").value, $("#ed-name").value); }
    catch { toast("Couldn't read that picture"); }
  });
  $("#ed-delete").addEventListener("click", () => {
    if (!confirm(`Delete ${editing.name}?`)) return;
    draft.products = draft.products.filter((p) => p.id !== editing.id);
    $("#edit-dialog").close("deleted");
    markDirty(); renderProductList();
  });
  $("#edit-dialog").addEventListener("close", () => {
    if ($("#edit-dialog").returnValue !== "ok" || !editing) return;
    const name = $("#ed-name").value.trim();
    if (!name) return;
    const updated = { id: editing.id, name, days: Math.max(0, parseInt($("#ed-days").value, 10) || 0), image: edImage, color: $("#ed-color").value, dateWord: $("#ed-word").value };
    const i = draft.products.findIndex((p) => p.id === editing.id);
    if (i >= 0) draft.products[i] = updated; else draft.products.push(updated);
    editing = null; markDirty(); renderProductList();
  });

  function resizeImage(file, max, quality) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad image")); };
      img.src = url;
    });
  }

  $("#share-printer").addEventListener("change", () => { store.set("dl.sharePrinter", $("#share-printer").checked ? "1" : "0"); if ($("#share-printer").checked) phRelease(); else setPrinterStatus(); });
  $("#groq-key").addEventListener("input", () => { const k = $("#groq-key").value.trim(); store.set("dl.groqKey", k); draft.groqKey = k; markDirty(); });
  $("#groq-model").addEventListener("input", () => store.set("dl.groqModel", $("#groq-model").value.trim()));
  $("#staff-input").addEventListener("input", () => {
    draft.staff = $("#staff-input").value.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean);
    draft.staff = [...new Set(draft.staff)];
    markDirty();
  });
  const PRESETS = ["40x30", "50x30", "50x25", "40x20", "50x40", "50x50", "30x20"];
  $("#label-preset").addEventListener("input", () => {
    const v = $("#label-preset").value; if (v === "custom") return;
    const [w, h] = v.split("x").map(Number);
    draft.label.widthMm = w; draft.label.heightMm = h;
    $("#label-w").value = w; $("#label-h").value = h; markDirty();
  });
  $("#tile-size").addEventListener("change", () => { store.set("dl.tile", $("#tile-size").value); applyTileSize(); });
  // Section shortcuts: scroll below the sticky header
  document.querySelector(".snav").addEventListener("click", (e) => {
    const a = e.target.closest("a"); if (!a) return; e.preventDefault();
    const el = document.querySelector(a.getAttribute("href"));
    const y = el.getBoundingClientRect().top + window.scrollY - document.querySelector(".snav").offsetHeight - 70;
    window.scrollTo({ top: y, behavior: "smooth" });
  });
  $("#label-len").addEventListener("input", () => { draft.label.lenAdjMm = Math.max(-6, Math.min(3, Number($("#label-len").value) || 0)); markDirty(); });
  $("#label-off").addEventListener("input", () => { draft.label.offsetMm = Math.max(-10, Math.min(10, Number($("#label-off").value) || 0)); markDirty(); });
  for (const sel of ["#label-w", "#label-h"]) $(sel).addEventListener("input", () => {
    const k = `${$("#label-w").value}x${$("#label-h").value}`;
    $("#label-preset").value = PRESETS.includes(k) ? k : "custom";
  });
  for (const [sel, key, num] of [["#label-w", "widthMm", 1], ["#label-h", "heightMm", 1], ["#density", "density", 2], ["#printer-type", "printer", 3], ["#show-day", "showDay"], ["#quick-print", "quickPrint"]]) {
    $(sel).addEventListener("input", () => {
      const el = $(sel);
      draft.label[key] = num === 1 ? Math.max(10, Number(el.value) || 0)
        : num === 2 ? Math.min(5, Math.max(1, Number(el.value) || 3))
        : num === 3 ? el.value : el.checked;
      if (key === "printer") $("#density-wrap").hidden = el.value === "system";
      markDirty();
    });
  }
  $("#test-print").addEventListener("click", () => {
    const saved = config; const savedInitials = store.get(LS_INITIALS);
    config = normalise(draft);
    Promise.resolve(printLabels({ name: "Test label – long product name", days: 3 }, "AB", todayISO(), 1))
      .finally(() => { config = saved; if (savedInitials) store.set(LS_INITIALS, savedInitials); setPrinterStatus(); });
  });

  $("#save").addEventListener("click", async () => {
    $("#save").disabled = true; $("#save-status").textContent = "Saving…";
    try {
      await saveConfig(draft, sess.get(SS_PIN));
      dirty = false;
      $("#save-status").textContent = mode === "server" ? "Saved. Other devices update when reopened (or within 5 minutes)." : "Saved on this device.";
      toast("Saved");
    } catch (err) {
      $("#save-status").textContent = err.message;
      if (/PIN/i.test(err.message)) { sessionStorage.removeItem(SS_PIN); }
    } finally { $("#save").disabled = false; }
  });

  // Share card: join / create a shared list, or leave it
  function renderShare() {
    const on = sbOn();
    $("#share-off").hidden = on; $("#share-on").hidden = !on;
    $("#share-site-name").textContent = store.get(LS_SITE) || "";
    $("#share-msg").hidden = true;
  }
  function shareMsg(t) { $("#share-msg").textContent = t; $("#share-msg").hidden = false; }
  function shareInputs() {
    const site = $("#share-site").value.trim().toLowerCase().replace(/\s+/g, "-");
    const pin = $("#share-pin").value.trim();
    if (site.length < 4) { shareMsg("Site code needs at least 4 characters."); return null; }
    if (pin.length < 4) { shareMsg("PIN needs at least 4 digits."); return null; }
    return { site, pin };
  }
  // Join an existing site / create a new one. Used by the Sharing card and the kitchen app's first setup.
  async function joinSite(site, pin) {
    if (!(await sb.check(site, pin))) throw new Error("Site code or PIN not right.");
    const r = await sb.get(site);
    if (!r || !r.config) throw new Error("No shared list with that site code.");
    store.set(LS_SITE, site); sess.set(SS_PIN, pin);
    if (window.KITCHEN_APP) store.set(LS_KPIN, pin);
    config = normalise(r.config); store.set(LS_CONFIG, JSON.stringify(config)); mode = "server"; store.set(LS_MODE, "server");
    await fillFromPreset();
  }
  async function createSite(site, pin, cfg) {
    const existing = await sb.get(site);
    if (existing && existing.config) throw new Error("That site code is taken. Use Join, or pick another code.");
    await sb.save(site, pin, normalise(cfg));
    store.set(LS_SITE, site); sess.set(SS_PIN, pin);
    if (window.KITCHEN_APP) store.set(LS_KPIN, pin);
    config = normalise(cfg); store.set(LS_CONFIG, JSON.stringify(config)); mode = "server"; store.set(LS_MODE, "server");
  }
  function leaveSite() {
    store.set(LS_SITE, ""); store.set(LS_KPIN, ""); sessionStorage.removeItem(SS_PIN); mode = "local"; store.set(LS_MODE, "local");
  }
  $("#share-join").addEventListener("click", async () => {
    const v = shareInputs(); if (!v) return;
    try {
      await joinSite(v.site, v.pin);
      draft = clone(config); dirty = false; fillFields(); renderProductList(); renderShare();
      $("#mode-badge").textContent = `Shared: ${v.site}`;
      toast("Joined. This device now uses the shared list.");
    } catch (err) { shareMsg(err.message || String(err)); }
  });
  $("#share-create").addEventListener("click", async () => {
    const v = shareInputs(); if (!v) return;
    try {
      await createSite(v.site, v.pin, draft);
      dirty = false;
      renderShare(); $("#mode-badge").textContent = `Shared: ${v.site}`;
      toast("Shared list created. Join it on the other devices with the same code and PIN.", 5000);
    } catch (err) { shareMsg(err.message || String(err)); }
  });
  $("#share-leave").addEventListener("click", () => {
    if (!confirm("Stop sharing on this device? It keeps a copy of the current list.")) return;
    leaveSite();
    renderShare(); $("#mode-badge").textContent = "This device only";
  });
  // Pick up changes made on other devices when the app comes back to the front
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && sbOn() && !$("#home").hidden) load();
  });
  setInterval(() => { if (sbOn() && !$("#home").hidden && document.visibilityState === "visible") load(); }, 5 * 60 * 1000);

  $("#export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(normalise(draft), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `date-labels-backup-${todayISO()}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $("#import").addEventListener("change", async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    try {
      const data = normalise(JSON.parse(await f.text()));
      draft = data; startEditingFromDraft(); markDirty();
      toast("Backup loaded. Press Save to keep it.");
    } catch { toast("That file isn't a valid backup"); }
  });
  function startEditingFromDraft() {
    const d = draft; startEditing(); draft = d;
    fillFields();
  }

  // Refresh products when a tablet comes back to the app.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !$("#home").hidden) load();
  });

  // Keep the screen on (kiosk use).
  let wakeLock = null;
  async function keepAwake() {
    try { if ("wakeLock" in navigator && document.visibilityState === "visible") wakeLock = await navigator.wakeLock.request("screen"); } catch {}
  }
  document.addEventListener("visibilitychange", keepAwake);

  // ---------- kitchen app core ----------
  // The kitchen app (Ajay's edition: edition.js sets window.KITCHEN_APP) wraps the labels app in a
  // home screen (kitchen.js). Everything shared by its parts lives here: one site code + PIN,
  // one printer connection, one settings page.
  window.KitchenCore = {
    store, sess, toast, esc, todayISO, show, navPush, navPopSilently, sbRpc,
    view: () => curView,
    native: NATIVE,
    site: () => store.get(LS_SITE) || "",
    pin: () => store.get(LS_KPIN) || sess.get(SS_PIN) || "",
    joinSite, createSite, leaveSite,
    localConfig: () => clone(config),
    reload: () => load(),
    renderLabels: () => renderGrid(),
    connectPrinter: connectAnyPrinter,
    printerStatus: setPrinterStatus,
    // Print a label from any part. item: { free: true, text, withDate } or { pre: true, title, sub }.
    print(item, copies = 1, initials) {
      const who = initials != null ? initials : (getWho() || store.get(LS_INITIALS) || "");
      return printLabels(item, who, todayISO(), Math.max(1, Math.min(50, Number(copies) || 1)));
    },
    openPreorders: () => $("#open-pre").click(),
    openSettings(sectionId) {
      $("#open-settings").click();
      if (sectionId) setTimeout(() => { const el = document.getElementById(sectionId); if (el) el.scrollIntoView(); }, 60);
    },
  };

  // ---------- kill switch ----------
  // Builds that ship an edition.json (Blank: "blank", Kitchen app: "kitchen") check a small file on GitHub at start
  // and when brought back to the front. If that file says this edition is "off", the app shows
  // a full-screen message with a download link instead of the labels. The last answer is kept
  // on the device, so a switched-off app stays off without internet. A missing file = keep working.
  const KILL_URL = "https://raw.githubusercontent.com/ajone79/date-labels/main/kill-switch.json";
  const LS_KILL = "dl.kill";
  let edition = null;
  async function getEdition() {
    if (edition !== null) return edition;
    try {
      const res = await fetch("edition.json", { cache: "no-store" });
      edition = res.ok ? ((await res.json()).edition || "") : "";
    } catch { edition = ""; }
    return edition;
  }
  async function fetchKill() {
    const url = KILL_URL + "?t=" + Date.now();
    const http = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() && window.Capacitor.Plugins.CapacitorHttp;
    let status, data;
    if (http) {
      const res = await http.request({ url, method: "GET", connectTimeout: 10000, readTimeout: 10000 });
      status = res.status; data = typeof res.data === "string" && res.data ? JSON.parse(res.data) : res.data;
    } else {
      const res = await fetch(url, { cache: "no-store" });
      status = res.status; data = res.ok ? await res.json() : null;
    }
    if (status === 404) return {};          // no file yet = everything on
    if (status < 200 || status >= 300 || !data || typeof data !== "object") throw new Error("kill " + status);
    return data;
  }
  function showKill(k) {
    let el = document.getElementById("kill-screen");
    if (!k || !k.off) { if (el) el.remove(); return; }
    document.querySelectorAll("dialog[open]").forEach((d) => { try { d.close(); } catch {} });
    if (!el) { el = document.createElement("div"); el.id = "kill-screen"; document.body.appendChild(el); }
    el.innerHTML = "";
    const box = document.createElement("div"); box.className = "kill-box";
    const h = document.createElement("h2"); h.textContent = k.title || "Thanks for using Date Labels";
    const p = document.createElement("p"); p.textContent = k.message || "This version has now ended. Please download the new version here:";
    box.append(h, p);
    if (k.link && /^https:\/\//i.test(k.link)) {
      const a = document.createElement("a"); a.className = "primary kill-link"; a.href = k.link;
      a.textContent = k.linkText || "Download the new version";
      box.append(a);
    }
    el.append(box);
  }
  async function checkKill() {
    const ed = await getEdition();
    if (!ed) return;
    let saved = null;
    try { saved = JSON.parse(store.get(LS_KILL) || "null"); } catch {}
    if (saved) showKill(saved);
    try {
      const all = await fetchKill();
      const k = all[ed] || { off: false };
      store.set(LS_KILL, JSON.stringify(k));
      showKill(k);
    } catch { /* offline: keep the last answer */ }
  }
  checkKill();
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkKill(); });

  load().then(async () => {
    keepAwake();
    // Android app: reconnect to the saved printer automatically.
    if (NATIVE && config.label.printer === "phomemo" && store.get("dl.phDeviceId") && !sharePrinter()) {
      natConnect().catch(() => natScheduleReconnect(5000));
    }
    // If the browser already allows the printer, connect without a tap.
    if (config.label.printer === "niimbot" && navigator.bluetooth && navigator.bluetooth.getDevices && window.niimbluelib) {
      try {
        const devs = await navigator.bluetooth.getDevices();
        const d = devs.find((x) => x.name === store.get("dl.printerName"));
        if (d) { btDevice = d; await connectPrinter(); }
      } catch {}
    }
  });

  const infoBtn = document.getElementById("printer-info-btn");
  if (infoBtn) infoBtn.addEventListener("click", async () => {
    const el = document.getElementById("printer-info");
    el.hidden = false; el.textContent = "Asking the printer…";
    try {
      if (config.label.printer === "phomemo" && phIsConnected() && !printing) {
        await phWrite(Uint8Array.from([0x1f, 0x11, 0x08])); await new Promise((r) => setTimeout(r, 300)); // battery
        await phWrite(Uint8Array.from([0x1f, 0x11, 0x11])); await new Promise((r) => setTimeout(r, 300)); // paper
        await phWrite(Uint8Array.from([0x1f, 0x11, 0x07])); await new Promise((r) => setTimeout(r, 500)); // firmware
      }
    } catch (e) { diag.lastError = "query: " + (e.message || e); }
    el.textContent = [
      "App: " + (NATIVE ? "Android app" : "browser"),
      "Printer: " + (diag.device || "not connected yet"),
      "Connected: " + (phIsConnected() ? "yes" : "no"),
      "Channel used: " + (diag.chosen || "-") + "  (" + (diag.mode || "-") + ")",
      "MTU: " + (diag.mtu || "-"),
      "Last print: " + (diag.at || "-") + ", bytes sent " + diag.sent,
      "Last error: " + (diag.lastError || "none"),
      "Printer replies:", ...(diag.replies.length ? diag.replies.map((x) => "  " + x) : ["  none"]),
      "Services:", ...diag.services.map((x) => "  " + x),
    ].join("\n");
  });

  // Forget / change printer (Settings)
  const forgetBtn = document.getElementById("forget-printer");
  if (forgetBtn) forgetBtn.addEventListener("click", async () => {
    if (NATIVE) await natForget();
    ph.device = null; ph.char = null;
    try { localStorage.removeItem("dl.phName"); localStorage.removeItem("dl.printerName"); } catch {}
    toast("Printer forgotten. Tap Connect printer to pick one.");
  });

  if (!NATIVE && "serviceWorker" in navigator) { try { navigator.serviceWorker.register("sw.js"); } catch {} }
})();
