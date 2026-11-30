// Ride24 Cloudflare Turnstile: explicit rendering only when a login modal
// becomes visible, one widget per container, no CSS transforms on the iframe
// (scaling/clipping the iframe makes Turnstile fail its interaction checks
// on mobile browsers and shows "Verification failed"), automatic recovery
// from transient errors and token expiry, and per-widget reset after use
// (a consumed token must never be sent again).
(function () {
  "use strict";
  var SITEKEY = "0x4AAAAAACu2gUuoR8cE8lAv";
  var SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  var MAX_AUTO_RETRIES = 3;
  var loading = null;
  var states = new WeakMap();

  function lang() {
    try { return localStorage.getItem("lang") === "en" ? "en" : "pl"; } catch (_) { return "pl"; }
  }
  function loadApi() {
    if (loading) return loading;
    // The global can expose render before Cloudflare has finished initializing.
    // Always use ready(), including the already-loaded API path.
    if (window.turnstile && window.turnstile.render) {
      var readyAttempt = new Promise(function (resolve, reject) {
        var ts = window.turnstile;
        if (typeof ts.ready !== "function") { resolve(ts); return; }
        var timer = setTimeout(function () { reject(new Error("TURNSTILE_READY_TIMEOUT")); }, 15000);
        try {
          ts.ready(function () { clearTimeout(timer); resolve(ts); });
        } catch (err) { clearTimeout(timer); reject(err); }
      });
      loading = readyAttempt.then(function (ts) { loading = null; return ts; }, function (err) { loading = null; throw err; });
      return loading;
    }
    var attempt = new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]');
      var script = existing || document.createElement("script");
      var settled = false;
      var timer;
      function finish(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        script.removeEventListener("load", loaded);
        script.removeEventListener("error", failed);
        if (error) {
          // A failed script cannot fire another load event; discard it before retry.
          if (script.parentNode) script.parentNode.removeChild(script);
          reject(new Error(error));
        } else resolve(window.turnstile);
      }
      function done() {
        finish(window.turnstile && window.turnstile.render ? null : "TURNSTILE_UNAVAILABLE");
      }
      function loaded() {
        if (window.turnstile && window.turnstile.ready) window.turnstile.ready(done);
        else done();
      }
      function failed() { finish("TURNSTILE_LOAD_FAILED"); }
      script.addEventListener("load", loaded);
      script.addEventListener("error", failed);
      timer = setTimeout(function () { finish("TURNSTILE_LOAD_TIMEOUT"); }, 15000);
      if (!existing && !settled) { script.src = SRC; script.async = true; document.head.appendChild(script); }
      else if (window.turnstile) loaded();
    });
    loading = attempt.then(function (ts) { loading = null; return ts; }, function (err) {
      loading = null;
      throw err;
    });
    return loading;
  }
  function notice(el, message, retry) {
    var s = state(el);
    if (!s.notice) {
      var node = document.createElement("div");
      node.setAttribute("role", "status");
      node.style.cssText = "font-size:13px;text-align:center;color:#14213d;background:#fff;border-radius:8px;margin:6px 0;padding:8px;";
      if (el.parentNode) el.parentNode.insertBefore(node, el.nextSibling);
      s.notice = node;
    }
    s.notice.textContent = message || "";
    s.notice.hidden = !message;
    if (retry) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = lang() === "en" ? "Retry verification" : "Ponów weryfikację";
      btn.style.cssText = "display:block;margin:6px auto 0;padding:5px 10px;color:#fff;background:#245be7;border:0;border-radius:6px;cursor:pointer;";
      btn.addEventListener("click", function () { reset(el); });
      s.notice.appendChild(btn);
    }
  }
  function failure(el) {
    notice(el, lang() === "en" ?
      "Security verification could not load. Check your connection or browser restrictions and retry." :
      "Nie udało się uruchomić weryfikacji. Sprawdź połączenie lub blokady przeglądarki i ponów próbę.", true);
  }
  function state(el) {
    var s = states.get(el);
    if (!s) { s = { id: null, token: null, errors: 0, rendering: false }; states.set(el, s); }
    return s;
  }
  function mount(el) {
    if (!el || el.hasAttribute("data-ride24-client-turnstile")) return Promise.resolve(null);
    var s = state(el);
    if (s.id !== null || s.rendering) return Promise.resolve(s.id);
    s.rendering = true;
    notice(el, lang() === "en" ? "Loading security verification…" : "Ładowanie weryfikacji…", false);
    function render() {
      return loadApi().then(function (ts) {
      s.id = ts.render(el, {
        sitekey: SITEKEY,
        theme: "light",
        size: "flexible",
        language: lang(),
        retry: "never",
        "refresh-expired": "auto",
        "response-field": false,
        callback: function (token) { s.token = token; s.errors = 0; el.removeAttribute("data-error"); notice(el, "", false); },
        "expired-callback": function () { s.token = null; },
        "timeout-callback": function () { s.token = null; failure(el); },
        "unsupported-callback": function () { s.token = null; failure(el); },
        "error-callback": function (code) {
          s.token = null;
          s.errors += 1;
          el.setAttribute("data-error", String(code || ""));
          if (window.console) console.warn("Turnstile error", code);
          failure(el);
          if (s.errors <= MAX_AUTO_RETRIES && !/^(110100|110110|110200|200100)$/.test(String(code))) {
            var retryCount = s.errors;
            setTimeout(function () {
              if (s.errors !== retryCount || s.token) return;
              try { ts.reset(s.id); } catch (_) { failure(el); }
            }, 1200 * retryCount);
            return true;
          }
          return false;
        }
      });
      if (!s.errors && !s.token) notice(el, "", false);
      return s.id;
      });
    }
    return render().catch(function (err) {
      // A load/render failure is distinct from a failed challenge. Retry
      // initialization once, as the manual retry button otherwise would.
      if (window.console) console.warn("Turnstile initialization retry", err && err.message);
      return new Promise(function (resolve) { setTimeout(resolve, 750); }).then(render);
    }).catch(function (err) {
      el.setAttribute("data-error", String(err && err.message || "TURNSTILE_RENDER_FAILED"));
      failure(el);
      return null;
    }).then(function (id) { s.rendering = false; return id; });
  }
  function reset(el) {
    if (!el) return;
    var s = state(el);
    if (s.rendering) return;
    if (s.id === null || !window.turnstile) { mount(el); return; }
    s.token = null; s.errors = 0;
    el.removeAttribute("data-error");
    notice(el, "", false);
    try { window.turnstile.reset(s.id); } catch (_) { failure(el); }
  }
  // Returns a fresh token or null. The widget is reset after each use.
  function token(el) {
    var s = el && states.get(el);
    if (!s || s.id === null || !window.turnstile || !s.token) return null;
    try {
      if (window.turnstile.isExpired && window.turnstile.isExpired(s.id)) { s.token = null; return null; }
      var t = window.turnstile.getResponse(s.id);
      return t === s.token ? t : null;
    } catch (_) { return null; }
  }
  function watch(root) {
    var nodes = (root || document).querySelectorAll("[data-ride24-turnstile]:not([data-ride24-client-turnstile])");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.__ride24Watch) return;
      el.__ride24Watch = true;
      if ("IntersectionObserver" in window) {
        new IntersectionObserver(function (entries) {
          entries.forEach(function (e) { if (e.isIntersecting) mount(el); });
        }).observe(el);
      } else { mount(el); }
    });
  }
  window.Ride24Turnstile = { mount: mount, reset: reset, token: token, watch: watch, preload: loadApi };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { watch(); });
  else watch();
})();
