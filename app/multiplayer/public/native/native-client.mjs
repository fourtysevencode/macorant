/*
 * PROOF ONLY: the original worker + DOM + scenario engine. No replacement rendering, physics,
 * player models, weapons, sky, lights, animation, or audio are implemented in this directory.
 */
import { createThreadedGame } from "/local/threaded-game-bridge.mjs";
import { a5 as createCrosshairSettings, b5 as readExistingDisplaySettings } from "/_assets/r20261021-1/next/js/BiMsX6Xn.js";
import { bd as createSensitivitySettings, bf as createKeybindSettings } from "/_assets/r20261021-1/next/js/Dc2Dm9E6.js";
import { cancelHudFrame, requestHudFrame } from "/_assets/r20261021-1/next/js/hud-frame-scheduler.mjs";
import { connectNativeRoom } from "/multiplayer/native-session.mjs";

const RUNTIME_URL = new URL("/_assets/r20261021-1/next/js/OkAdunfX.js", location.origin).href;
const SCENARIO_URL = "/multiplayer/native/ascent-a-main-attack-pre-aim-easy.json";
const ref = current => ({ current });
const stage = document.getElementById("stage");
const gate = document.getElementById("gate");
const startButton = document.getElementById("start");
const statusElement = document.getElementById("status");
const errorElement = document.getElementById("error");
const reticle = document.getElementById("reticle");

let session = null;
let engine = null;
let scenario = null;
let activeSettings = null;
let crosshairSettings = null;
let drawExistingCrosshair = null;
let reticleRequest = null;
let latestTrainingStats = null;
let prepared = false;
let busy = false;
let roomConnection = null;

async function joinConfiguredRoom() {
  if (roomConnection) return roomConnection;
  const invite = localStorage.getItem("openaim.native.invite");
  if (!invite) return null;
  const name = localStorage.getItem("openaim.native.name") || "Player";
  await globalThis.__aimDesktop?.multiplayer?.authorize?.(invite);
  roomConnection = connectNativeRoom({
    invite,
    name,
    onStatus(status) { if (status.status === "connecting") statusElement.textContent = "Connecting to the private match…"; },
    onWelcome(welcome) { globalThis.__aimNativeRoomWelcome = welcome; },
    onSnapshot(snapshot) { globalThis.__aimNativeRoomSnapshot = snapshot; },
    onError(error) { reportError(error); },
  });
  const room = await roomConnection;
  globalThis.__aimNativeRoomSession = room;
  return room;
}

// Vw()/aimDrawCrosshairPreview is the project's actual reticle renderer. This canvas is only
// its presentation surface; profile, ADS state, settings and normalized offsets come from the engine.
function paintReticle() {
  reticleRequest = null;
  const bounds = reticle.getBoundingClientRect();
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const width = Math.max(2, Math.round(bounds.width * dpr));
  const height = Math.max(2, Math.round(bounds.height * dpr));
  if (reticle.width !== width) reticle.width = width;
  if (reticle.height !== height) reticle.height = height;
  const context = reticle.getContext("2d");
  context.clearRect(0, 0, width, height);
  const sight = activeSettings?.adsSight?.current;
  const profile = sight?.crosshair || "primary";
  const offset = sight?.crosshairOffset;
  reticle.style.transform = offset ? `translate(${offset.x * bounds.width / 2}px, ${-offset.y * bounds.height / 2}px)` : "";
  if (activeSettings?.phase?.current === "running" && crosshairSettings && drawExistingCrosshair) {
    drawExistingCrosshair(context, reticle, dpr, bounds.height, {
      profile,
      crosshair: crosshairSettings.crosshair.value,
      stretch: 1,
      focus: null,
      seconds: 0,
    });
  }
  scheduleReticle();
}

function scheduleReticle() {
  if (reticleRequest === null && !document.hidden) reticleRequest = requestHudFrame(paintReticle);
}

async function loadExistingReticle() {
  const module = await import("/_assets/r20261021-1/next/js/ChJ6FlD4.js");
  drawExistingCrosshair = module.aimDrawCrosshairPreview;
  crosshairSettings = createCrosshairSettings();
  scheduleReticle();
}

function reportError(error) {
  const detail = error?.workerStack || error?.stack || error?.message || String(error);
  errorElement.textContent = detail;
  errorElement.hidden = false;
  statusElement.textContent = "Native bootstrap failed. No fallback renderer was started.";
  gate.classList.remove("is-ready", "is-running");
  startButton.disabled = false;
  startButton.textContent = "Retry native bootstrap";
  console.error("Native Ascent proof:", detail);
}

function reportProgress(label, completed) {
  if (completed === 0 && /assets/i.test(label)) return;
  statusElement.textContent = label;
}

async function assertNativeRuntime() {
  const runtime = await import(RUNTIME_URL);
  const missing = ["__workerCreateGame", "__workerGameAudio"]
    .filter(name => typeof runtime[name] !== "function");
  if (missing.length) {
    throw new Error(
      `${RUNTIME_URL} is missing required native export(s): ${missing.join(", ")}.\n` +
      "worker-game-entry.mjs requires these exact exports. They are installed by the patched " +
      "worker-test-main.cjs loader; the ordinary main.js source launcher serves the unmodified module. " +
      "This proof intentionally does not replace createThreadedGame or manufacture another renderer."
    );
  }
  return runtime;
}

function makeSettings(doc) {
  // ix() applies existing defaults/migrations and saved al-display-settings-v1 values, including
  // frameMode/renderEveryNthFrame/renderScale/viewmodel; no independent frame settings are guessed.
  const display = readExistingDisplaySettings();
  // Fs() reads al-sensitivity-v1 with the original 0.5 fallback. Ls() restores normalized
  // al-keybinds-v1 or the original `me` default bindings and resolves conflicts using game rules.
  const sensitivity = createSensitivitySettings();
  const keybinds = createKeybindSettings();
  const settings = {
    phase: ref("paused"),
    duration: ref(doc.rules?.duration ?? 60),
    timerPaused: ref(false),
    sensitivity: ref(sensitivity.sensitivity.value),
    zoomSensitivity: ref({ ads: display.adsSensitivity, scoped: display.scopedSensitivity }),
    aspectRatio: ref(stage.clientWidth / Math.max(1, stage.clientHeight)),
    renderResolution: ref(null),
    keybinds: ref(keybinds.keybinds.value),
    openingLoadout: ref(() => []),
    audio: undefined, // qp's existing default audio record.
    rankedTicket: ref(null),
    botOrderWanted: ref(false),
    botOrderParts: ref(false),
    preaimAssist: ref(null),
    preaimReport: ref(null),
    // Exact output keys consumed by the lobby overlay in Hwnlm6zD.js. The threaded bridge
    // updates these refs in place; they must exist before the worker serializes its outputs.
    playerPose: ref({ x: 0, y: 0, z: 0, yaw: 0 }),
    soundRings: ref({ rings: [], now: 0 }),
    botMarkers: ref({ alive: [], downs: [], now: 0 }),
    botOrder: ref({ labels: [], next: 0, nextId: null, ready: false, aim: { shown: false, x: 0, y: 0, deltaM: 0 } }),
    preaimHud: ref({ line: false, spots: [] }),
    adsSight: ref({}),
    ammo: ref({}),
    vitals: ref({}),
    jett: ref(null),
    lockdown: ref({ state: null, now: 0 }),
    weaponSlots: ref({}),
    killBanner: ref({ now: 0 }),
    canBuy: ref(false),
  };
  for (const key of [
    "renderScale", "renderEveryNthFrame", "frameMode", "maxFps", "lowLatency", "shadows",
    "viewModel", "viewModelFov", "viewModelHand", "viewModelGun", "adsMode", "defaultToWalk",
    "crouchToggle", "autoRestartOnDeath", "invertMouseY", "tracers", "flashLook",
    "showPerformance", "bulletHoles",
  ]) settings[key] = ref(display[key]);
  // The scenario selects the rifle, while Xs() in the original loader resolves its lobby skin.
  settings.viewModelGun.current = doc.rules?.weapon ?? display.viewModelGun;
  return settings;
}

export async function bootNativeProof({ beforeLoadScene, afterPrepare } = {}) {
  if (busy || prepared) return;
  busy = true;
  startButton.disabled = true;
  errorElement.hidden = true;
  const href = location.href, historyState = history.state;
  const push = history.pushState, replace = history.replaceState;
  // This is a standalone game page, not a route in the trainer's embedded Vue app.
  // Imports can initialize that router; don't let it take this document to /aim.
  const guard = original => function (state, title, url) {
    if (new URL(url || href, href).href === href) return original.call(history, state, title, url);
  };
  history.pushState = guard(push); history.replaceState = guard(replace);
  try {
    statusElement.textContent = "Checking native worker exports…";
    await assertNativeRuntime();
    statusElement.textContent = "Loading existing Ascent scenario metadata…";
    const response = await fetch(SCENARIO_URL);
    if (!response.ok) throw new Error(`${SCENARIO_URL}: HTTP ${response.status}`);
    const source = await response.json();
    scenario = source.scene?.doc ?? source.scene ?? source;
    if (!scenario?.environment?.map || !scenario?.playerSpawn) throw new Error("Existing scenario has no compiled scene document");
    const room = await joinConfiguredRoom();
    if (room) {
           if (room.welcome?.team === "B") {
        const start = scenario.spawners?.find(spawn => spawn.kind === "fixed") || scenario.spawners?.[0];
        if (start) scenario = { ...scenario, playerSpawn: { ...scenario.playerSpawn, position: { ...start.position } } };
      }
    }
    const settings = activeSettings = makeSettings(scenario);
    if (room) settings.autoRestartOnDeath.current = false;
    const callbacks = {
      onPhaseChange(phase) { settings.phase.current = phase; },
      onWorkerFatal(error) { reportError(error); },
      onHud(stats) {
        latestTrainingStats = stats;
        if (globalThis.__aimNativeProof) globalThis.__aimNativeProof.trainingStats = stats;
      },
    };
    statusElement.textContent = "Starting the original worker and renderer…";
    session = createThreadedGame(stage, settings, callbacks, {}, RUNTIME_URL);
    engine = session.engine;
    if (beforeLoadScene) await beforeLoadScene(engine);
    if (room) await engine.configureMultiplayer({ scope: room.welcome.room, playerId: room.welcome.playerId });
    // loadScene is queued before preparation by worker-game-entry.mjs's command chain. The worker
    // also loads the real map collision before Jy().loadScene compiles/mounts the actual scene.
    engine.loadScene(scenario);
    const originalReticle = loadExistingReticle();
    await engine.prepareScenario(reportProgress);
    await originalReticle;
    if (afterPrepare) await afterPrepare(engine);
    if (room) await engine.configureMultiplayer({ scope: room.welcome.room, playerId: room.welcome.playerId });
    prepared = true;
    gate.classList.add("is-ready");
    statusElement.textContent = "Original Ascent assets are prepared. Click to enter with the original movement, recoil, pointer-lock, and audio path.";
    startButton.textContent = "Enter native scene";
    // Useful to the parent integration harness without exposing a second rendering path.
    globalThis.__aimNativeProof = { session, engine, scenario, settings, trainingStats: latestTrainingStats };
  } catch (error) {
    session?.dispose();
    session = engine = null;
    prepared = false;
    reportError(error);
  } finally {
    history.pushState = push; history.replaceState = replace;
    if (location.href !== href) replace.call(history, historyState, "", href);
    busy = false;
    startButton.disabled = false;
  }
}

async function enterNativeScene() {
  if (!engine || !prepared || busy) return;
  busy = true;
  startButton.disabled = true;
  errorElement.hidden = true;
  try {
    // start() enters the original game through a real pointer-lock gesture. As in the trainer UI,
    // the phase setting tells its worker scheduler to advance the native simulation.
    await engine.start();
    activeSettings.phase.current = "running";
    roomConnection?.then(room => room?.setReady(true)).catch(reportError);
    scheduleReticle();
    gate.classList.remove("is-ready");
    gate.classList.add("is-running");
  } catch (error) {
    reportError(error);
  } finally {
    busy = false;
    startButton.disabled = false;
  }
}

startButton.addEventListener("click", () => prepared ? enterNativeScene() : bootNativeProof());
document.getElementById("native-back").addEventListener("click", async () => {
  if (reticleRequest !== null) cancelHudFrame(reticleRequest);
  reticleRequest = null;
  globalThis.__aimNativeRoomSession?.close?.();
  try { await session?.dispose(); } catch (error) { console.warn("Native scene cleanup:", error); }
  try { await globalThis.__aimDesktop?.multiplayer?.stop?.(); }
  catch (error) { console.warn("Could not stop hosted match:", error); }
  location.assign("/aim");
});
addEventListener("resize", () => {
  const settings = globalThis.__aimNativeProof?.settings;
  if (settings) settings.aspectRatio.current = stage.clientWidth / Math.max(1, stage.clientHeight);
});
addEventListener("pagehide", () => {
  if (reticleRequest !== null) cancelHudFrame(reticleRequest);
  reticleRequest = null;
  session?.dispose();
}, { once: true });
