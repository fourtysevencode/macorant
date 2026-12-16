/*
 * One native-room WebSocket SharedWorker for navigation between /multiplayer/ and the
 * original /aim document. It owns transport only: no actors, states, physics, damage,
 * rendering or gameplay are created here.
 *
 * Constructor (app origin):
 *   new SharedWorker("/multiplayer/native-room-worker.mjs", {
 *     type: "module", name: "open-aim-native-room-v1"
 *   });
 *
 * Port input (call port.start() when using addEventListener):
 *   {type:"configure", invite, name, resumeToken?}
 *   {type:"start"}                         original native scene ready=true
 *   {type:"start-match"}                   host asks Node to start shared loading
 *   {type:"set-ready", ready:boolean}
 *   {type:"status"}                       replay status/welcome/latest roster on this port
 *   {type:"leave"}                        explicit close; ordinary navigation never calls this
 *
 * Port output:
 *   {type:"status", status, scope, room, name, playerId?, runtime?, message?}
 *     status is idle|connecting|connected|disconnected|error|left.
 *   {type:"welcome", ...serverWelcome, scope, room, name, playerId, runtime}
 *   {type:"snapshot", scope, room, playerId, snapshot} normalized by net.js.
 *   {type:"native-event", ...serverNativeEvent, scope}
 *
 * BroadcastChannel "aim-native-peer-v1" uses the existing bridge's v:1/scope protocol:
 *   configure {playerId,runtime} and native-welcome advertise each real welcome;
 *   peer-state {peerId,seq,sequence,tick,state} for newer connected peers only;
 *   peer-remove {peerId} for disconnections and roster removals;
 *   local-state/local-combat are accepted from the original game bridge and sent to Node;
 *   local-combat {playerId:targetId,healthAfter} is the only combat feedback bounced here.
 * This plants socket continuity above navigation, not another game lifecycle. A browser
 * without SharedWorker/BroadcastChannel cannot use this transport; Electron 44 supports both.
 */

import { NativeRoomClient, normalizeSocketUrl } from "./net.js";
import * as kitModule from "./native-kit.js";

export const NATIVE_ROOM_CHANNEL = "aim-native-peer-v1";
const VERSION = 1;
const kitCodec = (kitModule.default ?? globalThis.createNativeKitCodec)();

const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : null;
const finite = (value, bound) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= bound;
const vec = value => object(value) && finite(value.x, 2048) && finite(value.y, 2048) && finite(value.z, 2048)
  ? { x: value.x, y: value.y, z: value.z } : null;
const playerLabel = value => typeof value === "string" && value.length > 0 && value.length <= 64 && /^[A-Za-z0-9_-]+$/.test(value);
const scopeLabel = value => playerLabel(value) ? value.toUpperCase() : null;
const textLabel = (value, max, nonempty = false) => typeof value === "string" && value.length <= max && (!nonempty || !!value) && /^[A-Za-z0-9_+:.@/-]*$/.test(value);

function nativeState(value) {
  const position = vec(value?.position);
  const velocity = object(value?.velocity) && finite(value.velocity.x, 256) && finite(value.velocity.y, 256) && finite(value.velocity.z, 256)
    ? { x: value.velocity.x, y: value.velocity.y, z: value.velocity.z } : null;
  if (!position || !velocity || !finite(value.yaw, Math.PI * 32) || !finite(value.pitch, 1.6) ||
    typeof value.alive !== "boolean" || !finite(value.health, 1000) || value.health < 0 ||
    typeof value.grounded !== "boolean" || typeof value.running !== "boolean" ||
    !(typeof value.crouch === "boolean" || finite(value.crouch, 1) && value.crouch >= 0) ||
    !textLabel(value.weapon, 64, true) || !textLabel(value.weaponSkin, 96) || !textLabel(value.look, 64, true) ||
    !(value.ammo === null || Number.isSafeInteger(value.ammo) && value.ammo >= 0 && value.ammo <= 10000) ||
    !(value.lifeId === undefined || Number.isSafeInteger(value.lifeId) && value.lifeId >= 0)) return null;
  return { position, velocity, yaw: value.yaw, pitch: value.pitch, alive: value.alive, health: value.health,
    grounded: value.grounded, crouch: value.crouch, running: value.running,
    weapon: value.weapon, weaponSkin: value.weaponSkin, look: value.look, ammo: value.ammo, lifeId: value.lifeId,
    ...(value.kit && { kit: kitCodec.read(value.kit, value.look) }) };
}

function boundedEvent(value) {
  if (!object(value) || typeof value.kind !== "string" || !/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(value.kind) ||
    /^(?:eval|rpc|execute|command)$/i.test(value.kind)) return false;
  for (const key of ["origin", "direction", "hitPoint"]) {
    if (value[key] !== undefined && !(key === "hitPoint" && value[key] === null) && !vec(value[key])) return false;
  }
  if (value.targetId !== undefined && !playerLabel(value.targetId)) return false;
  if (value.healthAfter !== undefined && (!finite(value.healthAfter, 1000) || value.healthAfter < 0)) return false;
  const seen = new WeakSet();
  let nodes = 0;
  function bounded(item, depth) {
    if (++nodes > 1024 || depth > 12) return false;
    if (item === null || typeof item === "boolean") return true;
    if (typeof item === "number") return Number.isFinite(item);
    if (typeof item === "string") return item.length <= 4096;
    if (typeof item !== "object") return false;
    if (seen.has(item)) return false;
    seen.add(item);
    if (Array.isArray(item)) return item.length <= 256 && item.every(entry => bounded(entry, depth + 1));
    const keys = Object.keys(item);
    return !Array.isArray(item) && keys.length <= 128 && keys.every(key => key.length <= 128 && key !== "__proto__" && bounded(item[key], depth + 1));
  }
  return bounded(value, 0);
}

function readInvite(invite, name) {
  if (typeof invite !== "string" || invite.length > 2048 || typeof name !== "string") throw new TypeError("Expected invite and name");
  const url = new URL(normalizeSocketUrl(invite));
  const match = url.pathname.match(/^\/room\/([^/]+)\/?$/);
  const room = scopeLabel(url.searchParams.get("room") || (match ? decodeURIComponent(match[1]) : ""));
  const cleanName = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 20);
  if (!room || !cleanName) throw new TypeError("Invite needs a room and name needs a visible character");
  return { url: url.href, room, name: cleanName };
}

export function createNativeRoomWorker(options = {}) {
  const Client = options.NativeRoomClient || NativeRoomClient;
  const channel = options.channel || new BroadcastChannel(NATIVE_ROOM_CHANNEL);
  const ports = new Set();
  let session = null;
  let previousRoom = null;

  function postPort(port, message) {
    try { port.postMessage(message); }
    catch (error) { console.error("Native-room MessagePort post failed:", error?.stack || error); }
  }
  function postChannel(message) {
    try { channel.postMessage({ v: VERSION, ...message }); }
    catch (error) { console.error("Native-room BroadcastChannel post failed:", error?.stack || error); }
  }
  function status(port, value, message) {
    const packet = {
      type: "status", status: value, scope: session?.room || previousRoom || null,
      room: session?.room || previousRoom || null, name: session?.name ?? "",
      playerId: session?.welcome?.playerId ?? null,
      runtime: session?.welcome?.runtime ?? null
    };
    if (message) packet.message = String(message).slice(0, 500);
    if (port) postPort(port, packet);
    else for (const peer of ports) postPort(peer, packet);
  }

  function removeAllPeers() {
    if (!session) return;
    for (const peerId of session.peerSeqs.keys()) postChannel({ scope: session.room, type: "peer-remove", peerId });
    session.peerSeqs.clear();
    session.roster.clear();
  }

  function publishPeers(force = false) {
    if (!session?.snapshot) return;
    const self = session.snapshot.players.find(player => player.id === session.welcome?.playerId);
    const local = self?.native;
    if (local) {
      const match = { round: local.lifeId, phase: session.snapshot.roundPhase,
        health: local.health, team: self.team, armor: local.armor ?? null,
        infiniteAbilities: session.snapshot.infiniteAbilities, seconds: session.snapshot.timeLeft ?? 0,
        ...(self.damageSeq != null && { damageSeq: self.damageSeq }),
        ...(local.shieldSpent != null && { shieldSpent: local.shieldSpent }) };
      const key = JSON.stringify(match);
      if (force || key !== session.matchKey) {
        session.matchKey = key;
        postChannel({ scope: session.room, type: "match-state", ...match });
      }
    }
    const present = new Set();
    for (const peer of session.snapshot.players || []) {
      if (!playerLabel(peer.id) || peer.id === session.welcome?.playerId) continue;
      if (peer.connected !== false && peer.hasNativeState && Number.isSafeInteger(peer.nativeSeq) && peer.nativeSeq > 0) {
        present.add(peer.id);
        const state = nativeState(peer.native);
        if (!state) continue;
        // Native hit detection works against damage capacity, including purchased armor.
        // The room snapshot still carries actual health for the roster and local HUD.
        if (state.alive && finite(peer.native.damageCapacity, 1000) &&
            peer.native.damageCapacity >= state.health) state.health = peer.native.damageCapacity;
        const previous = session.peerSeqs.get(peer.id);
        const vitals = `${state.lifeId}:${state.health}:${state.alive}`;
        session.roster.set(peer.id, peer);
        if (force || !previous || peer.nativeSeq > previous.seq || vitals !== previous.vitals) {
          session.peerSeqs.set(peer.id, { seq: peer.nativeSeq, vitals });
          postChannel({
            scope: session.room, type: "peer-state", peerId: peer.id,
            seq: peer.nativeSeq, sequence: peer.nativeSeq,
            tick: session.snapshot.tick ?? null, team: peer.team, authoritative: true, state
          });
        }
      } else if (session.peerSeqs.has(peer.id)) {
        postChannel({ scope: session.room, type: "peer-remove", peerId: peer.id });
        session.peerSeqs.delete(peer.id);
        session.roster.delete(peer.id);
      }
    }
    for (const peerId of [...session.peerSeqs.keys()]) if (!present.has(peerId)) {
      postChannel({ scope: session.room, type: "peer-remove", peerId });
      session.peerSeqs.delete(peerId);
      session.roster.delete(peerId);
    }
  }

  function advertiseWelcome(port) {
    if (!session?.welcome || !session.rawWelcome) return;
    const welcome = { ...session.rawWelcome, ...session.welcome,
      scope: session.room, room: session.room, name: session.name,
      playerId: session.welcome.playerId, runtime: "native"
    };
    if (port) postPort(port, { type: "welcome", ...welcome });
    else for (const peer of ports) postPort(peer, { type: "welcome", ...welcome });
    postChannel({ scope: session.room, type: "configure", playerId: session.welcome.playerId, runtime: "native" });
    postChannel({ scope: session.room, type: "native-welcome", playerId: session.welcome.playerId,
      name: session.name, runtime: "native" });
  }

  function replay(port) {
    if (!session) return status(port, "idle");
    if (session.welcome) advertiseWelcome(port);
    if (session.snapshot) postPort(port, {
      type: "snapshot", scope: session.room, room: session.room,
      playerId: session.welcome?.playerId ?? null, snapshot: session.snapshot
    });
    if (session.welcome) publishPeers(true); // Repaint original-page actors after navigation.
  }

  function closeSession(reason) {
    if (!session) return;
    const closing = session;
    previousRoom = closing.room;
    removeAllPeers();
    closing.left = true;
    // Retain invite/name/last resume token for an explicit later join. This is the
    // only command here that closes the WebSocket; it never stops the Electron host.
    try { closing.client.close(); } catch (_) {}
    status(null, "left", reason);
  }

  async function configure(port, command) {
    let config;
    try { config = readInvite(command.invite, command.name); }
    catch (error) { return status(port, "error", error.message); }
    const same = session && session.url === config.url && session.room === config.room && session.name === config.name;
    if (same && !session.left && (session.connecting || session.client.connected)) {
      status(port, session.welcome ? "connected" : "connecting");
      replay(port);
      return;
    }
    if (session) {
      removeAllPeers();
      try { session.client.close(); } catch (_) {}
    }
    const inheritedToken = same && typeof command.resumeToken !== "string" ? session?.rawWelcome?.resumeToken : undefined;
    const resumeToken = typeof command.resumeToken === "string" ? command.resumeToken.slice(0, 256) : inheritedToken;
    const next = {
      ...config, client: null, welcome: null, rawWelcome: null, snapshot: null,
      peerSeqs: new Map(), roster: new Map(), connecting: true, left: false,
      desiredReady: null, resumeToken
    };
    previousRoom = next.room;
    next.client = new Client({
      onWelcome(welcome, raw) {
        if (session !== next || next.left) return;
        if (raw.runtime !== "native" || !playerLabel(welcome.playerId)) {
          next.connecting = false;
          status(null, "error", "The server did not join its native runtime");
          next.client.close();
          return;
        }
        next.welcome = welcome;
        next.rawWelcome = raw;
        next.connecting = false;
        advertiseWelcome();
        status(null, "connected");
        if (next.desiredReady !== null) next.client.setReady(next.desiredReady, next.readyMap, next.readyMatchId);
      },
      onSnapshot(snapshot) {
        if (session !== next || next.left) return;
        if (snapshot.roundPhase === "lobby") next.desiredReady = null;
        next.snapshot = snapshot;
        for (const peer of snapshot.players || []) if (playerLabel(peer.id)) next.roster.set(peer.id, peer);
        for (const peer of ports) postPort(peer, {
          type: "snapshot", scope: next.room, room: next.room,
          playerId: next.welcome?.playerId ?? null, snapshot
        });
        publishPeers();
      },
      onNativeEvent(event) {
        if (session !== next || next.left) return;
        if (["native-shot", "native-melee", "native-reload", "native-footstep"].includes(event.event?.kind)) {
          postChannel({ scope: next.room, type: "peer-action", peerId: event.playerId,
            kind: event.event.kind, round: event.event.round, eventSeq: event.eventSeq, origin: vec(event.origin),
            direction: vec(event.event.direction), hitPoint: vec(event.event.hitPoint), pellets: event.event.pellets,
            weapon: kitCodec.gun(event.weapon), landing: event.event.landing === true });
        }
        for (const peer of ports) postPort(peer, { ...event, type: "native-event", scope: next.room });
      },
      onServerError(error) {
        if (session === next && !next.left) status(null, "error", error.message);
      },
      onDisconnect(info) {
        if (session !== next || next.left) return;
        next.connecting = false;
        if (info?.code === 4003) {
          removeAllPeers();
          session = null;
          status(null, "kicked", info.reason);
          return;
        }
        status(null, "disconnected", info?.reason);
      }
    });
    session = next;
    status(null, "connecting");
    try {
      await next.client.connect({ url: next.url, room: next.room, name: next.name, resumeToken: next.resumeToken });
    } catch (error) {
      if (session === next && !next.left) {
        next.connecting = false;
        status(null, "error", error.message);
      }
    }
  }

  function handleChannel(data) {
    if (!object(data) || data.v !== VERSION || !session?.welcome || session.left || data.scope !== session.room) return;
    const self = session.welcome.playerId;
    if (data.type === "local-state") {
      if (data.playerId !== self || !Number.isSafeInteger(data.seq) || data.seq < 1) return;
      const state = nativeState(data.state);
      if (state) session.client.sendState(state); // net.js supplies its server sequence/resume handling and rate limit.
      return;
    }
    if (data.type === "equip-armor") {
      if (data.playerId === self && ["light", "regen", "heavy"].includes(data.armor) &&
          Number.isSafeInteger(data.round)) session.client.equipArmor(data.armor, data.round);
      return;
    }
    if (data.type === "combat-event") {
      if (data.playerId !== self || !boundedEvent(data.event)) return;
      session.client.sendNativeEvent(data.event);
    }
  }

  channel.onmessage = event => handleChannel(event.data);

  function attach(port) {
    if (!port || typeof port.postMessage !== "function") return;
    ports.add(port);
    port.onmessage = event => {
      const message = object(event.data);
      if (!message || typeof message.type !== "string") return;
      if (message.type === "configure") void configure(port, message).catch(error => {
        console.error("Native-room configure rejected:", error?.stack || error);
        status(port, "error", error?.stack || error?.message || String(error));
      });
      else if (message.type === "move-player") {
        if (session?.client.connected && !session.left && playerLabel(message.playerId) &&
            (message.team === "A" || message.team === "B")) {
          session.client.movePlayer(message.playerId, message.team);
        }
      }
      else if (message.type === "kick-player") {
        if (session?.client.connected && !session.left && playerLabel(message.playerId)) {
          session.client.kickPlayer(message.playerId);
        }
      }
      else if (message.type === "select-map") {
        if (!session || session.left || !session.client.connected) return status(port, "error", "Native room is not connected");
        if (playerLabel(message.map)) session.client.selectMap(message.map);
      }
      else if (message.type === "start-match") {
        if (!session || session.left || !session.client.connected) return status(port, "error", "Native room is not connected");
        session.client.requestStart(message.rules);
      }
      else if (message.type === "return-to-lobby") {
        if (session?.client.connected && message.matchId === session.snapshot?.matchId) {
          session.client.returnToLobby(message.matchId);
        }
      }
      else if (message.type === "start" || message.type === "set-ready") {
        if (!session || session.left || !session.client.connected) return status(port, "error", "Native room is not connected");
        const ready = message.type === "start" ? true : message.ready;
        if (typeof ready !== "boolean") return;
        session.desiredReady = ready;
        session.readyMap = playerLabel(message.map) ? message.map : undefined;
        session.readyMatchId = Number.isSafeInteger(message.matchId) ? message.matchId : undefined;
        session.client.setReady(ready, session.readyMap, session.readyMatchId);
      } else if (message.type === "status") {
        status(port, session ? session.welcome ? "connected" : session.left ? "left" : "connecting" : "idle");
        replay(port);
      } else if (message.type === "leave") closeSession("Explicit native-room leave");
      else if (message.type === "detach") ports.delete(port);
    };
    if (typeof port.start === "function") port.start();
  }

  function dispose() {
    for (const port of ports) port.onmessage = null;
    ports.clear();
    channel.onmessage = null;
    try { channel.close(); } catch (_) {}
    if (session) {
      try { session.client.close(); } catch (_) {}
      session = null;
    }
  }

  return { attach, handleChannel, replay, dispose,
    get session() { return session; }, get portCount() { return ports.size; } };
}

export function installNativeRoomWorker(scope = globalThis, options = {}) {
  const controller = createNativeRoomWorker(options);
  scope.onconnect = event => controller.attach(event.ports[0]);
  return controller;
}

if (typeof SharedWorkerGlobalScope !== "undefined" && globalThis instanceof SharedWorkerGlobalScope) {
  installNativeRoomWorker(globalThis);
}
