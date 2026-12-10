// Loaded first by every part page (public/parts/<id>/index.html). Same origin as the app,
// so parts share the app's storage: one site code + PIN, one printer, one Xmas pass phrase.
(function () {
  var parentCore = null;
  try { if (window.parent !== window && window.parent.KitchenCore) parentCore = window.parent.KitchenCore; } catch (e) {}
  function ls(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  // Xmas Kitchen pass phrase: one copy for the Xmas sheet (xm26:pass) and Pre-order labels (dl.xmasPass).
  if (ls("dl.xmasPass") && !ls("xm26:pass")) lsSet("xm26:pass", ls("dl.xmasPass"));
  if (ls("xm26:pass") && !ls("dl.xmasPass")) lsSet("dl.xmasPass", ls("xm26:pass"));
  window.addEventListener("pagehide", function () { if (ls("xm26:pass")) lsSet("dl.xmasPass", ls("xm26:pass")); });
  window.Kitchen = {
    inApp: !!parentCore,
    site: function () { return ls("dl.site"); },
    pin: function () { return ls("kitchen.pin"); },
    // item: { text: "line 1\nline 2", withDate: true } or { pre: true, title: "12 × Pigs in Blankets", sub: "Smith 7pm" }
    print: function (item, copies) {
      if (!parentCore) return Promise.reject(new Error("Printing works inside the kitchen app"));
      var it = item && item.pre ? { pre: true, title: String(item.title || ""), sub: String(item.sub || ""), name: String(item.title || "label").slice(0, 30), days: 0 }
        : { free: true, text: String((item && item.text) || ""), withDate: !item || item.withDate !== false, name: String((item && item.text) || "label").split("\n")[0].slice(0, 30), days: 0 };
      return Promise.resolve(parentCore.print(it, copies || 1));
    },
    home: function () { if (window.parent !== window) window.parent.postMessage({ kitchen: "home" }, "*"); },
  };
})();
