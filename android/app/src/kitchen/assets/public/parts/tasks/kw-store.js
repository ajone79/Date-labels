// Daily tasks storage. Two places the data can live:
//  - "netlify" (default until the data move): the old Kitchen-week site's /api/data, address set in
//    the app's Settings → Daily tasks. Same shared key (x-site-key) as before.
//  - "supabase" (after the data move): kw_ functions in the kitchen Supabase project, signed in with
//    the kitchen app's site code + PIN. Script: supabase/kitchen_tasks.sql.
// Every function returns a promise and rejects when the store can't be reached.
window.KWStore = (function () {
  var SB_URL = "https://eageecodtuyjjoxjswfn.supabase.co";
  var SB_KEY = "sb_publishable_BGZDprytDm1ieYa4Y9XQxw_eK0dAQsL";   // public key, safe to ship
  function ls(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function mode() { return ls("kw.backend") === "supabase" ? "supabase" : "netlify"; }
  function netlifyBase() { return ls("kw.netlifyUrl").replace(/\/+$/, "") + "/api/data"; }
  function headers() { var h = { "Content-Type": "application/json" }; var k = ls("kw.sitekey"); if (k) h["x-site-key"] = k; return h; }
  function rpc(fn, args) {
    args = Object.assign({ p_site: ls("dl.site"), p_pin: ls("kitchen.pin") }, args);
    return fetch(SB_URL + "/rest/v1/rpc/" + fn, { method: "POST", headers: { apikey: SB_KEY, "Content-Type": "application/json" }, body: JSON.stringify(args), cache: "no-store" })
      .then(function (r) { return r.text().then(function (t) { var j = t ? JSON.parse(t) : null; if (!r.ok) throw new Error((j && j.message) || ("Error " + r.status)); return j; }); });
  }
  var netlify = {
    get: function (key) { return fetch(netlifyBase() + "?key=" + encodeURIComponent(key), { headers: headers(), cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("Error " + r.status); return r.json(); }).then(function (d) { return d.value === undefined ? null : d.value; }); },
    set: function (key, value) { return fetch(netlifyBase(), { method: "POST", headers: headers(), body: JSON.stringify({ key: key, value: value }) }).then(function (r) { return r.ok; }); },
    list: function (prefix) { return fetch(netlifyBase() + "?prefix=" + encodeURIComponent(prefix || ""), { headers: headers(), cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("Error " + r.status); return r.json(); }).then(function (d) { return d.keys || []; }); },
    del: function (key) { return fetch(netlifyBase(), { method: "POST", headers: headers(), body: JSON.stringify({ key: key, action: "delete" }) }).then(function (r) { return r.ok; }); },
  };
  var supabase = {
    get: function (key) { return rpc("kw_get", { p_key: key }).then(function (v) { return v === undefined ? null : v; }); },
    set: function (key, value) { return rpc("kw_set", { p_key: key, p_value: value }).then(function () { return true; }); },
    list: function (prefix) { return rpc("kw_list", { p_prefix: prefix || "" }).then(function (k) { return k || []; }); },
    del: function (key) { return rpc("kw_delete", { p_key: key }).then(function () { return true; }); },
  };
  function cur() { return mode() === "supabase" ? supabase : netlify; }
  return {
    mode: mode, netlify: netlify, supabase: supabase,
    get: function (k) { return cur().get(k); },
    set: function (k, v) { return cur().set(k, v); },
    list: function (p) { return cur().list(p); },
    del: function (k) { return cur().del(k); },
    // One-off data move: copies every key from the Netlify site into Supabase. Netlify is not changed.
    copyNetlifyToSupabase: function (onProgress) {
      return netlify.list("").then(function (keys) {
        var i = 0, n = keys.length;
        function next() {
          if (i >= n) return n;
          var k = keys[i++];
          return netlify.get(k).then(function (v) { return supabase.set(k, v); }).then(function () { if (onProgress) onProgress(i, n); return next(); });
        }
        return next();
      });
    },
  };
})();
