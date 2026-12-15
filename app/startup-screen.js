// Startup screen: covers the lobby while it is still half loaded ("Loading…", 0 tasks)
// and lifts once the page has really finished. Steps follow real page state:
// page started, interface in place, training list filled. Never stays longer than
// MAX_MS, and never shows on later in-page navigation (only on a page load).
//
// Uses a bundled map cover behind the startup progress.
(() => {
  if (window.__aimStartupScreen) return;
  window.__aimStartupScreen = true;
  // creator-loading-v1: the lobby (the app's start page, also reloaded when leaving the Creator) and the Creator
  // page (/studio/) each get this screen while they load. Every other page only gets the cover shown when you
  // open the Creator (window.__aimLoadingCover, below).
  const onLobby = /^\/aim\/?$/.test(location.pathname);
  const onCreator = location.pathname.startsWith("/studio/");
  const MAX_MS = 20000;
  const STABLE_MS = 350;
  const started = performance.now();

  const style = document.createElement("style");
  style.textContent = `
.es-startup { position: fixed; inset: 0; z-index: 2147483000; isolation: isolate; display: grid; align-content: center; justify-items: start; padding: var(--mac-edge); overflow: hidden; background: var(--mac-black); color: var(--mac-white); transition: opacity .22s ease-out; cursor: progress; }
.es-startup.is-done { opacity: 0; pointer-events: none; }
body:has(.al-wkload, .tl-wait) .es-startup.su-launch { display: none; }
.es-startup .su-art { position: absolute; inset: 0; z-index: -1; opacity: .16; background: center / cover no-repeat; }
.es-startup .su-corner { position: absolute; inset: 24px auto auto var(--mac-edge); display: flex; align-items: center; gap: 10px; font: 800 1rem var(--mac-display); letter-spacing: .04em; }
.es-startup .su-corner img { inline-size: 34px; block-size: 34px; }
.es-startup .su-lock-tag { margin-bottom: 16px; color: var(--mac-secondary); font: 800 .88rem var(--mac-display); letter-spacing: .08em; }
.es-startup .su-lock-step { font: 900 clamp(26px, min(7vw, 10dvh), 84px)/1 var(--mac-display); font-stretch: condensed; letter-spacing: -.03em; text-transform: uppercase; }
@media (prefers-reduced-motion: reduce) { .es-startup { transition: none; } }`;
  document.head.append(style);
  const pageStyle = style;

  // Came back with the Studio's Lobby button (studio.js sets this just before leaving).
  let fromStudio = false;
  try { fromStudio = sessionStorage.getItem("aim-from-studio") === "1"; sessionStorage.removeItem("aim-from-studio"); } catch {}
  // drill-launch-screen-v1: the lobby page loaded only to start a drill (Play / Record in the Creator, a review play,
  // a ?pw= drill link). The drill's own loading screen (.al-wkload) follows, so this screen hands over to it as soon
  // as it is up, instead of waiting for the lobby and then showing a second loading screen.
  const fromCreatorPlay = onLobby && /(^|[#&])studio-(play|record)=/.test(location.hash);
  let launching = fromCreatorPlay || (onLobby && /[?&]pw=/.test(location.search));
  try { if (onLobby && sessionStorage.getItem("review-play")) launching = true; } catch {}

  const MAPS = ["ascent", "bonsai", "canyon", "duality", "jam", "juliett", "pitt", "plummet", "port", "rook", "triad"];
  const coverContent = (map, tag = "") =>
    `<div class="su-art" style="background-image:url(/aim-maps/${map}.cover.webp)" aria-hidden="true"></div>` +
    '<div class="su-corner"><img src="/icon-aim-192.png" alt="">MACORANT</div>' +
    (tag ? `<div class="su-lock-tag">${tag}</div>` : "") +
    '<div class="su-lock-step"></div>';

  // Shown the moment you open the Creator from the lobby (or anywhere else in the game), so the jump isn't flat:
  // the Creator page then starts on the same screen and lifts it once your drills are on screen.
  // Returns a promise that settles once the cover has been drawn (two frames plus a short gap: its first paint over
  // the busy lobby took 220-300 ms in tests), so the page can be left only after that.
  const drawn = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))));
  window.__aimLoadingCover = () => {
    if (document.querySelector(".es-startup.su-cover")) return drawn();
    const cover = document.createElement("div");
    cover.className = "es-startup su-studio su-cover";
    cover.setAttribute("role", "status");
    cover.innerHTML = coverContent("ascent", "CREATOR");
    cover.querySelector(".su-lock-step").textContent = "Opening the Creator · 1/4";
    document.body.append(cover);
    // If the page is still here after a while (the jump didn't happen), take it away again.
    setTimeout(() => { cover.classList.add("is-done"); setTimeout(() => cover.remove(), 320); }, 9000);
    return drawn();
  };
  const toCreator = (url) => { try { const u = new URL(url, location.href); return u.origin === location.origin && /^\/(studio(\/|$)|aim\/studio(\/|$))/.test(u.pathname); } catch { return false; } };
  if (!onCreator && window.navigation && !window.__aimCreatorNavHook) {
    window.__aimCreatorNavHook = true;
    let letGo = false;
    window.navigation.addEventListener("navigate", (e) => {
      if (letGo || !toCreator(e.destination.url) || e.hashChange || e.downloadRequest) return;
      const ready = window.__aimLoadingCover();
      if (!e.cancelable) return;
      // Hold the jump until the cover is on screen.
      e.preventDefault();
      const url = e.destination.url;
      ready.then(() => { letGo = true; location.assign(url); });
    });
  }
  if (!onLobby && !onCreator) return;

  const root = document.createElement("div");
  root.className = launching ? "es-startup su-launch" : "es-startup";
  root.setAttribute("role", "status");
  root.setAttribute("aria-live", "polite");
  root.setAttribute("aria-label", "Loading");
  const creatorCover = fromStudio || onCreator || fromCreatorPlay;
  const backdrop = creatorCover ? "ascent" : MAPS[Math.floor(Math.random() * MAPS.length)];
  root.innerHTML = coverContent(backdrop, creatorCover ? "CREATOR" : "");
  document.body.append(root);
  performance.mark("aim-startup-screen");

  const TITLES = onCreator ? ["Opening the Creator", "Loading the Creator", "Loading your drills", "Ready"]
    : launching ? ["Opening your drill", "Loading the game", "Loading your drill", "Ready"]
    : ["Starting up", "Loading the interface", "Loading your training list", "Ready"];
  let step = -1;
  function show(n) {
    if (n <= step) return;
    step = n;
    root.querySelector(".su-lock-step").textContent = `${TITLES[Math.min(n, 3)]} · ${Math.min(n + 1, 4)}/4`;
  }
  show(0);

  // Still loading while any visible text outside this screen reads "Loading…".
  function stillLoading() {
    for (const el of document.querySelectorAll("body *")) {
      if (el.children.length || root.contains(el)) continue;
      const t = el.textContent.trim();
      if (/^(Loading|加载中|正在加载|로딩|불러오는 중|読み込み中|ロード中)/.test(t) && el.offsetParent) return true;
    }
    return false;
  }

  let quietSince = 0;
  let finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    show(3);
    // Handing over to a drill's loading screen: gone at once (the page is busy loading the drill then, and the fade's
    // timers ran up to 4 s late in tests).
    if (launching && document.querySelector(".al-wkload, .tl-wait")) { root.remove(); return; }
    setTimeout(() => {
      root.classList.add("is-done");
      // The lobby keeps the style: the Creator cover above uses it later.
      setTimeout(() => { root.remove(); if (onCreator) pageStyle.remove(); }, 320);
    }, 180);
  }

  const timer = setInterval(() => {
    const now = performance.now();
    if (now - started > MAX_MS) return finish();
    if (launching) {
      // Hand over once the drill's loading screen (or the round) is up; if no drill comes (bad code), the lobby
      // shows after it has been ready for 2.5 s.
      if (document.querySelector(".al-wkload, .tl-wait") || document.body.classList.contains("al-training-active")) return finish();
      if (!document.querySelector(".hall-topnav")) return show(1);
      show(2);
      if (!document.querySelector(".hall-root")) { quietSince = 0; return; }
      if (!quietSince) quietSince = now;
      else if (now - quietSince >= 2500) finish();
      return;
    }
    // Creator: its home (.library) or a drill opened straight away (.editor) is on screen and nothing reads "Loading…".
    if (!document.querySelector(onCreator ? "#app > *" : ".hall-topnav")) return show(1);
    show(2);
    if (!document.querySelector(onCreator ? ".library, .editor" : ".hall-root") || stillLoading()) {
      quietSince = 0;
      return;
    }
    if (!quietSince) quietSince = now;
    else if (now - quietSince >= STABLE_MS) finish();
  }, 100);
})();
