/*
 * Original /aim launch and native-room attachment. All presentation, controls, HUD,
 * movement and combat remain in the captured original createThreadedGame session.
 */
import { attachNativeRoom } from "./native-session.mjs";
import { mountNativePlayers } from "./native-players.mjs";

export const ORIGINAL_PLAY_PATH = "/multiplayer/play";
export const PRIVATE_ASCENT_SOURCE = "/multiplayer/native/ascent-a-main-attack-pre-aim-easy.json";
const LAUNCH_MARKER = "openaim.multiplayer.original-native-launch";
const READY_TIMEOUT_MS = 120000;
let configuring = null;
let launching = null;
let configurationRequested = "";
let configured = "";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const object = value => value && typeof value === "object" ? value : null;
function mark(storage) {
  try { storage.setItem(LAUNCH_MARKER, PRIVATE_ASCENT_SOURCE); } catch (_) { /* explicit same-page calls still work */ }
}

// Go directly to the ordinary original root without public workshop routing.
export function launchOriginalAscent({ storage = globalThis.sessionStorage } = {}) {
  mark(storage);
  if (new URL(location.href).pathname.replace(/\/$/, "") === "/aim") {
    queueMicrotask(() => launchPrivateAscent().catch(report));
  } else {
    location.assign("/aim");
  }
  return "/aim";
}

/**
 * ChJ6FlD4.js's existing zc(input change) path parses a private JSON document with Ds() and
 * assigns HallView's real scene ref, mounting the original TrainLayer/HUD. Supplying its own
 * .hall-scene-import-file uses that lifecycle directly, without a share-code or workshop loader.
 * The real native binding replaces actors/spawners with connected peers in native prepareScene().
 */
export async function importPrivateAscent({ source = PRIVATE_ASCENT_SOURCE } = {}) {
  const response = await fetch(source);
  if (!response.ok) throw new Error(`Private Ascent document: HTTP ${response.status}`);
  const original = await response.json();
  const doc = original?.scene?.doc;
  if (!doc?.environment?.map) throw new Error("Private Ascent source has no original scene.doc");
  const privateDocument = {
    ...doc,
    meta: { ...(doc.meta || {}), name: "Private Ascent · Multiplayer" },
    // Actor records are asset templates; only connected humans spawn them, never the drill's bots.
    actors: doc.actors.filter(actor => actor.body?.shape === "humanoid"),
    spawners: [], dispatchers: [],
  };
  const deadline = performance.now() + 30000;
  let input;
  while (!(input = document.querySelector(".hall-scene-import-file"))) {
    if (performance.now() >= deadline) throw new Error("Original lobby document input did not mount");
    await wait(25);
  }
  const file = new File([JSON.stringify(privateDocument)], "private-ascent-multiplayer.json", { type: "application/json" });
  const transfer = new DataTransfer();
  transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return { input, file };
}

export function launchPrivateAscent() {
  return launching ??= (async () => {
    await importPrivateAscent();
    return configureNativeSession();
  })();
}

function report(error) {
  console.error("Original native multiplayer session:", error);
}

/**
 * Attach to, never rejoin, the room retained by its SharedWorker. The worker supplies the actual
 * welcome/scope through native-session. Broadcast configure/frame traffic stays in its owner; this
 * function only configures the real controller and reports the actual readiness edge.
 */
export async function configureNativeSession({ attach = attachNativeRoom, now = () => Date.now(), sleep = wait } = {}) {
  if (configuring) return configuring;
  configuring = (async () => {
    // Preserve navigation lifetime even if the returned session's own attach port later closes.
    // This state contains no credentials beyond what the SharedWorker already owns.
    let room;
    let playersPanel;
    const attachment = attach({
      onError: report,
      onSnapshot() { playersPanel?.paintPlayers(); },
    });
    globalThis.__aimNativeRoomAttachment ??= Promise.resolve(attachment);
    room = await globalThis.__aimNativeRoomAttachment;
    playersPanel = mountNativePlayers(room);
    playersPanel?.paintPlayers();
    const welcome = object(room?.welcome);
    const scope = typeof welcome?.scope === "string" ? welcome.scope : welcome?.room;
    const playerId = welcome?.playerId;
    if (welcome?.runtime !== "native" || !scope || typeof playerId !== "string") {
      throw new Error("The surviving room has no real native scope/playerId welcome");
    }
    const key = `${scope}:${playerId}`;
    const deadline = now() + READY_TIMEOUT_MS;
    let lastInspection = null;
    do {
      const original = globalThis.__aimNativeGameSession;
      const engine = original?.engine;
      if (engine) {
        if (typeof engine.configureMultiplayer !== "function" || typeof engine.inspectMultiplayer !== "function") {
          throw new Error("The captured original controller does not expose its native multiplayer API");
        }
        if (configurationRequested !== key) {
          await engine.configureMultiplayer({ scope, playerId, nativeSpawn: object(welcome.nativeSpawn) });
          configurationRequested = key;
        }
        lastInspection = await engine.inspectMultiplayer();
        const active = lastInspection?.scope === scope && lastInspection.hasScene === true &&
          lastInspection.hasSimulation === true && lastInspection.phase === "running";
        if (active) {
          // Dedupe readiness per real welcome; reattachment/repainting never produces a duplicate join.
          if (configured !== key) {
            room.setReady(true);
            configured = key;
          }
          return { room, session: original, inspection: lastInspection };
        }
      }
      await sleep(50);
    } while (now() < deadline);
    throw new Error(`Original scene/controller did not become active: ${JSON.stringify(lastInspection)}`);
  })();
  try { return await configuring; }
  finally { configuring = null; }
}

const path = new URL(location.href).pathname.replace(/\/$/, "");
if (path === ORIGINAL_PLAY_PATH) {
  queueMicrotask(() => launchOriginalAscent());
} else if (path === "/aim") {
  let launch = null;
  try { launch = sessionStorage.getItem(LAUNCH_MARKER); sessionStorage.removeItem(LAUNCH_MARKER); } catch (_) {}
  // No marker: ordinary /aim and Studio training remain entirely inert/unconfigured.
  if (launch === PRIVATE_ASCENT_SOURCE) queueMicrotask(() => launchPrivateAscent().catch(report));
}
