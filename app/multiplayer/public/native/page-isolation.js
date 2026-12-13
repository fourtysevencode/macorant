// Keep the embedded trainer's Vue router inside its own document. This page is a standalone
// multiplayer window; its worker must not be redirected to the /aim trainer route on startup.
(() => {
  const href = location.href;
  const originals = Object.create(null);
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method].bind(history);
    originals[method] = original;
    history[method] = (state, title, url) => {
      if (!url || new URL(url, href).href === href) return original(state, title, url);
    };
  }
  globalThis.__aimNativeRestoreRouter = () => {
    history.pushState = originals.pushState;
    history.replaceState = originals.replaceState;
  };
  addEventListener("pagehide", () => globalThis.__aimNativeRestoreRouter(), { once: true });
})();
