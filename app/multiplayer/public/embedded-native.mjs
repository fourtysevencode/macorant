/*
 * Original /aim launch and native-room attachment. All presentation, controls, HUD,
 * movement and combat remain in the captured original createThreadedGame session.
 */
import { attachNativeRoom } from "./native-session.mjs";

export const ASCENT_SHARE_CODE = "8bc169307d5a99cd";
export const ORIGINAL_PLAY_PATH = "/multiplayer/play";
const LAUNCH_MARKER = "openaim.multiplayer.original-native-launch";
const READY_TIMEOUT_MS = 120000;
let configuring = null;
let configurationRequested = "";
let configured = "";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const object = value => value && typeof value === "object" ? value : null;
function mark(storage) {
  try { storage.setItem(LAUNCH_MARKER, "1"); } catch (_) { /* explicit same-page calls still work */ }
}

// The share code selects the existing workshop card and scene.doc, not a new scenario or renderer.
export function originalTrainingHref(code = ASCENT_SHARE_CODE) {
  if (!/^[a-f0-9]{16}$/i.test(code)) throw new TypeError("Expected an original 16-character scene share code");
  return `/aim#studio-play=${encodeURIComponent(code)}`;
}

/**
 * Existing launcher: studio-launch.js waits for .hall-tab, finds the share-code workshop card,
 * then clicks its .al-wk-split-go / .al-wk-go. Readiness remains false until configureNativeSession
 * observes the real original game running; this function never calls setReady().
 */
export function launchOriginalAscent({ code = ASCENT_SHARE_CODE, storage = globalThis.sessionStorage } = {}) {
  const href = originalTrainingHref(code);
  if (new URL(location.href).pathname.replace(/\/$/, "") === "/aim") {
    location.hash = href.slice(href.indexOf("#"));
    // Calls made by an owning menu do not depend on storage surviving navigation.
    mark(storage);
    queueMicrotask(() => configureNativeSession().catch(report));
  } else {
    mark(storage);
    location.assign(href);
  }
  return href;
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
    globalThis.__aimNativeRoomAttachment ??= Promise.resolve(attach({
      onError: report,
    }));
    const room = await globalThis.__aimNativeRoomAttachment;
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
          await engine.configureMultiplayer({ scope, playerId });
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
  if (launch === "1") queueMicrotask(() => configureNativeSession().catch(report));
}
