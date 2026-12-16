/*
 * Original /aim launch and native-room attachment. All presentation, controls, HUD,
 * movement and combat remain in the captured original createThreadedGame session.
 */
import { attachNativeRoom } from "./native-session.mjs";
import { mountNativePlayers } from "./native-players.mjs";
import { createNativeMapScene, nativeMapLabel, nativeMapSceneSource } from "./shared/native-map-scene.mjs";

export const ORIGINAL_PLAY_PATH = "/multiplayer/play";
const LAUNCH_VALUE = "native-room";
const LAUNCH_MARKER = "openaim.multiplayer.original-native-launch";
const READY_TIMEOUT_MS = 240000;
let configuring = null;
let launching = null;
let gate;
function waiting(message) {
  if (!gate) {
    gate = document.createElement("dialog");
    gate.className = "native-loading-gate";
    document.body.classList.add("aim-native-loading");
    gate.addEventListener("cancel", event => event.preventDefault());
    const label = document.createElement("div");
    label.setAttribute("role", "status");
    const leave = document.createElement("button");
    leave.textContent = "Return to multiplayer";
    leave.onclick = async () => {
      const room = await globalThis.__aimNativeRoomAttachment?.catch(() => null);
      room?.close();
      sessionStorage.removeItem("openaim.multiplayer.native-binding");
      location.assign("/multiplayer/");
    };
    const end = document.createElement("button");
    end.type = "button";
    end.textContent = "End match";
    end.hidden = true;
    end.onclick = async () => (await globalThis.__aimNativeRoomAttachment)?.returnToLobby();
    gate.append(label, leave, end);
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
  try { storage.setItem(LAUNCH_MARKER, LAUNCH_VALUE); } catch (_) { /* explicit same-page calls still work */ }
}

// Go directly to the ordinary original root without public workshop routing.
export function launchOriginalMatch({ storage = globalThis.sessionStorage } = {}) {
  mark(storage);
  if (new URL(location.href).pathname.replace(/\/$/, "") === "/aim") {
    queueMicrotask(() => launchPrivateMatch().catch(report));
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
export async function importNativeMap(mapId, spawn) {
  const response = await fetch(nativeMapSceneSource(mapId));
  if (!response.ok) throw new Error(`Could not load ${nativeMapLabel(mapId)} (HTTP ${response.status}).`);
  const payload = await response.json();
  const source = payload?.scene?.doc;
  const doc = typeof source === "string" ? JSON.parse(source) : source;
  const privateDocument = createNativeMapScene(doc, mapId, spawn);
  const deadline = performance.now() + 30000;
  let input;
  while (!(input = document.querySelector(".hall-scene-import-file"))) {
    if (performance.now() >= deadline) throw new Error("Original lobby document input did not mount");
    await wait(25);
  }
  const file = new File([JSON.stringify(privateDocument)], `private-${mapId}-multiplayer.json`, { type: "application/json" });
  const transfer = new DataTransfer();
  transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return { input, file };
}

export function launchPrivateMatch() {
  return launching ??= configureNativeSession();
}

function report(error) {
  console.error("Original native multiplayer session:", error);
  waiting(error.message || "Unable to enter the shared match");
}

export async function configureNativeSession({ attach = attachNativeRoom, now = () => Date.now(), sleep = wait } = {}) {
  if (configuring) return configuring;
  configuring = (async () => {
    waiting("Connecting to the room…");
    window.addEventListener("keydown", blockStart, true);
    const binding = JSON.parse(sessionStorage.getItem("openaim.multiplayer.native-binding"));
    const loading = new AbortController();
    const spots = new Map();
    let liveRound = null;
    let enemies = new Set();
    globalThis.__aimNativeMinimapSpots = () => {
      const now = performance.now();
      for (const [id, spot] of spots) if (spot.expires <= now) spots.delete(id);
      return [...spots.values()];
    };
    let panel, failure, updateStart, prepared = false, lastReady = -Infinity, returning = false;
    const attachment = attach({
      expected: binding,
      onError(error) { failure = error; },
      onStatus({status}) {
        if (["left", "disconnected"].includes(status)) {
          spots.clear();
          liveRound = null;
          failure = new Error("Room connection lost");
        }
      },
      onNativeEvent(event) {
        const position = event?.position;
        if (event?.kind === "native-spot" && event.round === liveRound && enemies.has(event.targetId) &&
            Number.isFinite(position?.x) && Number.isFinite(position?.z)) {
          spots.set(event.targetId, { x: position.x, z: position.z, expires: performance.now() + 1000 });
        }
      },
      onSnapshot(snapshot) {
        if (returning) return;
        const self = snapshot.players.find(player => player.id === binding.playerId);
        const round = snapshot.roundPhase === "live" ? self?.native?.lifeId ?? null : null;
        if (liveRound !== round) spots.clear();
        liveRound = round;
        enemies = new Set(snapshot.players.filter(player => player.connected && player.alive &&
          self && player.team !== self.team).map(player => player.id));
        for (const id of spots.keys()) if (!enemies.has(id)) spots.delete(id);
        if (snapshot.roundPhase === "lobby" || (snapshot.map && snapshot.map !== binding.map)) {
          returning = true;
          loading.abort();
          document.exitPointerLock?.();
          location.replace("/multiplayer/?return-to-room");
          return;
        }
        if (snapshot.matchId !== binding.matchId) {
          binding.matchId = snapshot.matchId;
          lastReady = -Infinity;
          sessionStorage.setItem("openaim.multiplayer.native-binding", JSON.stringify(binding));
        }
        gate.lastChild.hidden = !snapshot.players.some(player => player.id === binding.playerId && player.host);
        updateStart?.(snapshot);
        panel?.paintPlayers();
        if (prepared && !updateStart && snapshot.roundPhase !== "lobby" &&
            snapshot.players.some(player => player.id === binding.playerId && player.connected && !player.ready) &&
            now() - lastReady >= 2000) {
          lastReady = now();
          room.setReady(true, mapId, binding.matchId);
        }
      },
    });
    globalThis.__aimNativeRoomAttachment = attachment;
    const room = await attachment;
    window.addEventListener("pagehide", () => room.detach(), { once: true });
    if (returning) return;
    const welcome = room.welcome;
    const scope = welcome?.scope || welcome?.room;
    if (!scope || welcome.runtime !== "native" || scope !== binding?.scope || welcome.playerId !== binding.playerId) {
      throw new Error("The game could not reconnect to your lobby.");
    }
    document.body.classList.add("aim-native-match");
    panel = mountNativePlayers(room);
    const mapId = binding.map || welcome.map?.id || "ascent";
    const mapName = nativeMapLabel(mapId);
    waiting(`Loading ${mapName}…`);
    if (mapName) gate.style.setProperty("--mac-map-cover", `url("/aim-maps/${mapId}.cover.webp")`);
    await importNativeMap(mapId, binding.nativeSpawn);
    const deadline = now() + READY_TIMEOUT_MS;
    let configuredEngine;
    while (!returning && now() < deadline) {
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
          // Build the native session before reporting ready so Start has no asset work left.
          await engine.prepareScenario(progress => {
            const detail = typeof progress?.label === "string" ? progress.label : `Preparing ${mapName}…`;
            if (!returning) waiting(detail);
          }, loading.signal).catch(error => { if (!returning) throw error; });
          if (returning) return;
          globalThis.__aimNativePreparedEngine = engine;
          prepared = true;
          return new Promise((resolve, reject) => {
            const timer = setInterval(() => updateStart?.(room.snapshot), 1000);
            function finish(error) {
              clearInterval(timer);
              updateStart = null;
              if (error) {
                room.setReady(false, mapId, binding.matchId);
                reject(error);
                return;
              }
              gate.close();
              document.body.classList.remove("aim-native-loading");
              window.removeEventListener("keydown", blockStart, true);
              start.click();
              resolve({ room, session, inspection });
            }
            updateStart = snapshot => {
              if (returning) { clearInterval(timer); return resolve(); }
              if (failure) return finish(failure);
              if (now() >= deadline) return finish(new Error("The room did not start. Return to multiplayer and create a fresh room."));
              const players = snapshot?.players || [];
              const self = players.find(p => p.id === welcome.playerId && p.connected);
              if (["countdown", "live", "roundend", "matchend"].includes(snapshot?.roundPhase) && self && self.ready) {
                if (!start.isConnected || start.disabled) return finish(new Error("The map was closed. Return to multiplayer to rejoin."));
                return finish();
              }
              if (!self?.ready && now() - lastReady >= 2000) {
                lastReady = now();
                room.setReady(true, mapId, binding.matchId);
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
    if (returning) return;
    room.setReady(false, mapId, binding.matchId);
    throw new Error(`Timed out waiting for all players to load ${mapName}.`);
  })();
  return configuring;
}

const path = new URL(location.href).pathname.replace(/\/$/, "");
if (path === ORIGINAL_PLAY_PATH) {
  queueMicrotask(() => launchOriginalMatch());
} else if (path === "/aim") {
  let launch = null;
  try { launch = sessionStorage.getItem(LAUNCH_MARKER); sessionStorage.removeItem(LAUNCH_MARKER); } catch (_) {}
  // No marker: ordinary /aim and Studio training remain entirely inert/unconfigured.
  if (launch === LAUNCH_VALUE) queueMicrotask(() => launchPrivateMatch().catch(report));
}
