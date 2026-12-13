/*
 * Original /aim launch and native-room attachment. All presentation, controls, HUD,
 * movement and combat remain in the captured original createThreadedGame session.
 */
import { attachNativeRoom } from "./native-session.mjs";
import { mountNativePlayers } from "./native-players.mjs";

export const ORIGINAL_PLAY_PATH = "/multiplayer/play";
export const PRIVATE_ASCENT_SOURCE = "/multiplayer/native/ascent-a-main-attack-pre-aim-easy.json";
const LAUNCH_MARKER = "openaim.multiplayer.original-native-launch";
const READY_TIMEOUT_MS = 240000;
let configuring = null;
let launching = null;
let gate;
function waiting(message) {
  if (!gate) {
    gate = document.createElement("dialog");
    gate.style.cssText = "background:#111d29;color:white;border:1px solid #496270;padding:32px;font:18px system-ui;text-align:center";
    gate.addEventListener("cancel", event => event.preventDefault());
    const label = document.createElement("div");
    label.setAttribute("role", "status");
    const leave = document.createElement("button");
    leave.textContent = "Return to multiplayer";
    leave.style.cssText = "margin-top:20px;padding:10px 18px;cursor:pointer";
    leave.onclick = async () => {
      const room = await globalThis.__aimNativeRoomAttachment?.catch(() => null);
      room?.close();
      sessionStorage.removeItem("openaim.multiplayer.native-binding");
      location.assign("/multiplayer/");
    };
    gate.append(label, leave);
    document.body.append(gate);
    gate.showModal();
  }
  gate.firstChild.textContent = message;
}
function blockStart(event) {
  if (gate?.open) event.stopImmediatePropagation();
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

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
  return launching ??= configureNativeSession();
}

function report(error) {
  console.error("Original native multiplayer session:", error);
  waiting(error.message || "Unable to enter the shared match");
}

export async function configureNativeSession({ attach = attachNativeRoom, now = () => Date.now(), sleep = wait } = {}) {
  if (configuring) return configuring;
  configuring = (async () => {
    waiting("Connecting to the Ascent room…");
    window.addEventListener("keydown", blockStart, true);
    const binding = JSON.parse(sessionStorage.getItem("openaim.multiplayer.native-binding"));
    let panel, failure, updateStart;
    const attachment = attach({
      onError(error) { failure = error; },
      onStatus({status}) {
        if (["left", "disconnected"].includes(status)) failure = new Error("Room connection lost");
      },
      onSnapshot(snapshot) { updateStart?.(snapshot); panel?.paintPlayers(); },
    });
    globalThis.__aimNativeRoomAttachment = attachment;
    const room = await attachment;
    const welcome = room.welcome;
    const scope = welcome?.scope || welcome?.room;
    if (!scope || welcome.runtime !== "native" || scope !== binding?.scope || welcome.playerId !== binding.playerId) {
      throw new Error("The game could not reconnect to your lobby.");
    }
    panel = mountNativePlayers(room);
    waiting("Loading Ascent…");
    await importPrivateAscent();
    const deadline = now() + READY_TIMEOUT_MS;
    let configuredEngine;
    while (now() < deadline) {
      if (failure) throw failure;
      const session = globalThis.__aimNativeGameSession;
      const engine = session?.engine;
      const start = document.querySelector(".al-scene-brief-actions button.al-primary-btn:not(:disabled)");
      if (engine && start && start.querySelector("kbd")?.textContent.trim() === "ENTER") {
        if (configuredEngine !== engine) {
          await engine.configureMultiplayer(binding);
          configuredEngine = engine;
        }
        const inspection = await engine.inspectMultiplayer();
        if (inspection?.scope === scope && inspection.hasScene && inspection.hasSimulation) {
          // The controller is prepared. From here the room alone releases the gate.
          return new Promise((resolve, reject) => {
            let lastReady = -Infinity;
            const timer = setInterval(() => updateStart?.(room.snapshot), 1000);
            function finish(error) {
              clearInterval(timer);
              updateStart = null;
              if (error) {
                room.setReady(false);
                reject(error);
                return;
              }
              gate.close();
              window.removeEventListener("keydown", blockStart, true);
              start.click();
              resolve({ room, session, inspection });
            }
            updateStart = snapshot => {
              if (failure) return finish(failure);
              if (now() >= deadline) return finish(new Error("The room did not start. Return to multiplayer and create a fresh room."));
              const players = snapshot?.players || [];
              const self = players.find(p => p.id === welcome.playerId && p.connected);
              if (snapshot?.roundPhase === "live" && self) {
                if (!start.isConnected || start.disabled) return finish(new Error("Ascent was closed. Return to multiplayer to rejoin."));
                return finish();
              }
              if (!self?.ready && now() - lastReady >= 2000) {
                lastReady = now();
                room.setReady(true);
              }
              const loaded = players.filter(p => p.connected && p.ready).length;
              const message = players.some(p => !p.connected) ? "Waiting for a player to reconnect…" :
                loaded < players.length ? `Waiting for players · ${loaded} / ${players.length} loaded` :
                new Set(players.map(p => p.team)).size < 2 ? "Waiting for the opposing team…" :
                "All players loaded · Waiting for the server to start…";
              if (gate.firstChild.textContent !== message) waiting(message);
            };
            updateStart(room.snapshot);
          });
        }
      }
      await sleep(50);
    }
    room.setReady(false);
    throw new Error("Timed out waiting for all players to load Ascent.");
  })();
  return configuring;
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
