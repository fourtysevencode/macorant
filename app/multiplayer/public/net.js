/*
 * WebSocket boundary for the private 3v3 client. No other module writes protocol messages.
 *
 * Expected outbound protocol (JSON text frames):
 *   hello: {type:'hello', protocol:1, name, resumeToken?}
 *   ready: {type:'ready', ready:boolean}
 *   input: {type:'input', seq, yaw, pitch, buttons}
 *   ping:  {type:'ping', echo} -> {type:'pong', echo:<echo>, time}; without pong the HUD shows —.
 * Room selection is carried by /ws?room=CODE (or an existing /room/CODE URL), not hello.
 *
 * BUTTONS is the single client-side bit assignment and mirrors shared/sim.js:
 * W=1, S=2, A=4, D=8, jump=16, fire=32, reload=64, walk=128 (Shift).
 * Input is sampled every animation frame by app.js but emitted at most once per 50 ms (20 Hz).
 * A blur/disabled-control frame clears buttons to prevent stuck movement. break:true is retained
 * as a harmless optional hint for compatible servers; protocol v1 only needs the cleared mask.
 */

export const PROTOCOL = 1;
export const INPUT_INTERVAL_MS = 50;
export const BUTTONS = Object.freeze({
  FORWARD: 1 << 0,
  BACK: 1 << 1,
  LEFT: 1 << 2,
  RIGHT: 1 << 3,
  JUMP: 1 << 4,
  FIRE: 1 << 5,
  RELOAD: 1 << 6,
  WALK: 1 << 7,
});

const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : null;
const finite = (...values) => {
  for (const value of values) if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
};
const text = (value, fallback = "") => value === undefined || value === null ? fallback : String(value);
const bool = value => value === true || value === 1 || value === "true";

export function normalizeTeam(value) {
  if (value === 0) return "A";
  if (value === 1) return "B";
  const team = text(value).trim().toLowerCase();
  if (["a", "0", "atk", "attack", "attacker", "attackers", "red", "alpha", "team_a", "teama"].includes(team)) return "A";
  if (["b", "1", "def", "defense", "defence", "defender", "defenders", "blue", "bravo", "team_b", "teamb"].includes(team)) return "B";
  return null;
}

function vector(value) {
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    const x = finite(value[0]), y = finite(value[1]), z = finite(value[2]);
    return x !== null && y !== null && z !== null ? { x, y, z } : null;
  }
  const p = object(value);
  if (!p) return null;
  const x = finite(p.x), y = finite(p.y), z = finite(p.z);
  return x !== null && y !== null && z !== null ? { x, y, z } : null;
}

function positionOf(player) {
  // Canonical snapshot contract: x/y/z or position:[x,y,z] is the FEET position in metres.
  return vector(player.position) || vector(player.pos) || vector(player);
}

function rotationOf(player) {
  const rotation = object(player.rotation) || object(player.look) || {};
  const yaw = finite(player.yaw, player.lookYaw, rotation.yaw, rotation.y);
  const pitch = finite(player.pitch, player.lookPitch, rotation.pitch, rotation.x);
  if (Array.isArray(player.rotation)) {
    return { yaw: finite(player.rotation[1], yaw) ?? 0, pitch: finite(player.rotation[0], pitch) ?? 0 };
  }
  return { yaw: yaw ?? 0, pitch: pitch ?? 0 };
}

function ammoOf(player) {
  const ammo = player.ammo ?? player.magazine ?? object(player.weapon)?.ammo;
  if (typeof ammo === "number" && Number.isFinite(ammo)) return { mag: ammo, reserve: finite(player.reserve, player.reserveAmmo) };
  const source = object(ammo) || object(player.weapon);
  if (!source) return null;
  const mag = finite(source.mag, source.clip, source.current, source.ammo, player.ammoCurrent);
  const reserve = finite(source.reserve, source.reserveAmmo, source.stock, player.reserve, player.reserveAmmo);
  return mag === null && reserve === null ? null : { mag, reserve };
}

export function normalizePlayer(value, fallbackId) {
  const player = object(value) || {};
  const idValue = player.id ?? player.playerId ?? player.uid ?? fallbackId;
  const health = finite(player.health, player.hp);
  const position = positionOf(player);
  const rotation = rotationOf(player);
  return {
    id: text(idValue),
    name: text(player.name ?? player.displayName ?? player.username, "Player"),
    team: normalizeTeam(player.team ?? player.side ?? player.teamId),
    ready: bool(player.ready ?? player.isReady),
    host: bool(player.host ?? player.isHost),
    position,
    velocity: vector(player.velocity),
    yaw: rotation.yaw,
    pitch: rotation.pitch,
    health,
    maxHealth: finite(player.maxHealth, player.maxHp) ?? 100,
    ammo: ammoOf(player),
    alive: player.alive === undefined ? health !== 0 : bool(player.alive),
    kills: finite(player.kills) ?? 0,
    deaths: finite(player.deaths) ?? 0,
    ...(Number.isSafeInteger(player.damageSeq) && { damageSeq: player.damageSeq }),
    assists: finite(player.assists) ?? 0,
    ping: finite(player.ping),
    ack: finite(player.ack, player.lastInput, player.lastSeq, player.lastProcessedSeq),
    grounded: !!player.grounded,
    connected: player.connected === undefined ? true : bool(player.connected),
    reloading: !!player.reloading,
    native: object(player.native) ? {
      ...player.native,
      ...(object(player.native.position) ? { position: { ...player.native.position } } : {}),
      ...(object(player.native.velocity) ? { velocity: { ...player.native.velocity } } : {}),
    } : null,
    nativeSeq: finite(player.nativeSeq),
    nativeSpawn: object(player.nativeSpawn),
    hasNativeState: bool(player.hasNativeState),
  };
}

function playerArray(value) {
  if (Array.isArray(value)) return value.map((player, index) => normalizePlayer(player, index));
  const map = object(value);
  if (!map) return [];
  return Object.entries(map).map(([id, player]) => normalizePlayer(player, id));
}

function canonicalPhase(value) {
  const phase = text(value, "lobby").toLowerCase();
  if (["play", "playing", "game", "gameplay", "live", "active", "round", "countdown", "roundend", "matchend"].includes(phase)) return "playing";
  if (["load", "loading", "spawning", "warmup-loading"].includes(phase)) return "loading";
  if (["ended", "end", "complete", "completed", "postgame", "post-game"].includes(phase)) return "ended";
  return phase;
}

function scoresOf(raw, state) {
  const scores = object(raw.scores) || object(raw.score) || object(state.scores) || object(state.score) || {};
  return {
    A: finite(raw.scoreA, raw.teamAScore, scores.A, scores.a, scores.attack, scores.attackers, scores.teamA, scores.alpha) ?? 0,
    B: finite(raw.scoreB, raw.teamBScore, scores.B, scores.b, scores.defense, scores.defence, scores.defenders, scores.teamB, scores.bravo) ?? 0,
  };
}

/** Accepts the envelope as well as {state:{…}} snapshots and id-keyed player maps. */
export function normalizeSnapshot(message) {
  const raw = object(message) || {};
  const state = object(raw.state) || object(raw.snapshot) || {};
  const playersValue = raw.players ?? state.players ?? raw.roster ?? state.roster;
  const hostValue = raw.hostId ?? state.hostId ?? (typeof raw.host !== "boolean" ? raw.host : undefined);
  return {
    phase: canonicalPhase(raw.phase ?? state.phase ?? raw.status ?? state.status),
    players: playerArray(playersValue),
    scores: scoresOf(raw, state),
    roundPhase: text(raw.phase ?? state.phase, "lobby").toLowerCase(),
    round: finite(raw.round, state.round),
    matchId: finite(raw.matchId, state.matchId),
    timeLeft: finite(raw.timeLeft, raw.remaining, state.timeLeft, state.remaining) ?? (finite(state.phaseRemainingMs) !== null ? state.phaseRemainingMs / 1000 : null),
    roundWinner: state.roundWinner ?? raw.roundWinner ?? null,
    matchWinner: state.matchWinner ?? raw.matchWinner ?? null,
    roundsToWin: finite(raw.roundsToWin, state.roundsToWin),
    infiniteAbilities: (state.infiniteAbilities ?? raw.infiniteAbilities) === true,
    roundMs: finite(raw.roundMs, state.roundMs),
    runtime: text(state.runtime ?? raw.runtime),
    tick: finite(raw.tick, state.tick),
    serverTime: finite(raw.serverTime, raw.time, state.serverTime, state.time),
    hostId: hostValue === undefined || hostValue === null ? null : text(hostValue),
    map: text(raw.map ?? state.map, "ascent"),
    mapName: text(raw.mapName ?? state.mapName, "Ascent"),
    events: Array.isArray(raw.events) ? raw.events : Array.isArray(state.events) ? state.events : [],
  };
}

export function normalizeWelcome(message) {
  const raw = object(message) || {};
  const you = object(raw.you);
  const playerId = raw.playerId ?? raw.youId ?? you?.id ?? (typeof raw.you !== "object" ? raw.you : undefined) ?? raw.id;
  return {
    playerId: text(playerId),
    team: normalizeTeam(raw.team ?? you?.team),
    host: bool(raw.host ?? raw.isHost) || (typeof raw.host === "string" && raw.host === text(playerId)),
    room: raw.room ?? raw.roomId ?? null,
    lastProcessedSeq: finite(raw.lastProcessedSeq, raw.nativeSeq, you?.lastProcessedSeq),
    nativeSeq: finite(raw.nativeSeq),
    runtime: text(raw.runtime),
  };
}

/** Kill events can be direct or under event/data; unknown kinds are preserved for future UI. */
export function normalizeEvent(message) {
  const raw = object(message) || {};
  const nested = object(raw.event) || object(raw.data) || {};
  const kind = typeof raw.event === "string" ? raw.event : nested.kind ?? nested.type ?? nested.t ?? raw.kind ?? raw.type ?? raw.t;
  return {
    kind: text(kind, (raw.t ?? raw.type) === "kill" ? "kill" : "event").toLowerCase(),
    playerId: text(raw.playerId ?? nested.playerId),
    killerId: text(raw.killerId ?? nested.killerId ?? raw.killer?.id ?? nested.killer?.id),
    victimId: text(raw.victimId ?? nested.victimId ?? raw.victim?.id ?? nested.victim?.id ?? ((nested.kind ?? nested.type) === "elimination" ? nested.playerId : undefined)),
    killerName: text(raw.killerName ?? nested.killerName ?? (typeof raw.killer === "string" ? raw.killer : undefined) ?? (typeof nested.killer === "string" ? nested.killer : undefined)),
    victimName: text(raw.victimName ?? nested.victimName ?? (typeof raw.victim === "string" ? raw.victim : undefined) ?? (typeof nested.victim === "string" ? nested.victim : undefined)),
    weapon: text(raw.weapon ?? nested.weapon),
  };
}

export function normalizeSocketUrl(value) {
  let input = text(value).trim();
  if (!input) throw new Error("Enter the host WebSocket address.");
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(input)) input = `ws://${input}`;
  const url = new URL(input);
  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol === "https:") url.protocol = "wss:";
  if (!(["ws:", "wss:"].includes(url.protocol)) || url.username || url.password || url.hash) {
    throw new Error("Use a ws:// or wss:// server address.");
  }
  return url.href;
}

/**
 * The host API currently returns url plus urls:[{address,kind,port,url}], but this also accepts
 * string URLs, a lone address, and {port,room}. Unspecified listen addresses become loopback only
 * for the host player's own connection; the advertised LAN URLs are left untouched.
 */
export function hostConnection(info) {
  const raw = object(info) || {};
  const entries = Array.isArray(raw.urls) ? raw.urls : [];
  const candidates = [raw.url, ...entries.map(entry => typeof entry === "string" ? entry : object(entry)?.url)].filter(Boolean);
  let selected = candidates.find(value => !/^wss?:\/\/(?:0\.0\.0\.0|\[?::\]?)/i.test(text(value))) || candidates[0];
  if (!selected) {
    const port = finite(raw.port);
    if (port === null) throw new Error("The desktop host did not return a WebSocket URL or port.");
    let address = text(raw.address, "127.0.0.1").replace(/^wss?:\/\//i, "").replace(/\/$/, "");
    if (address === "0.0.0.0" || address === "::" || address === "[::]") address = "127.0.0.1";
    if (!address.includes(":")) address = `${address}:${port}`;
    else if (/^\d+$/.test(address) === false && !address.endsWith(`:${port}`) && !address.startsWith("[")) address = `${address}:${port}`;
    selected = `ws://${address}`;
  }
  const url = normalizeSocketUrl(selected);
  const urls = entries.map(entry => {
    if (typeof entry === "string") return { url: normalizeSocketUrl(entry), kind: "network" };
    const item = object(entry);
    if (item?.url) return { ...item, url: normalizeSocketUrl(item.url) };
    return null;
  }).filter(Boolean);
  if (!urls.length) urls.push({ url, kind: "local" });
  return { url, urls, room: raw.room ?? raw.roomId ?? null, port: finite(raw.port), address: raw.address ?? null, runtime: text(raw.runtime, "native") };
}

function withRoom(value, room) {
  const url = new URL(normalizeSocketUrl(value));
  const code = text(room).trim();
  if (url.pathname === "/" || url.pathname === "/ws") {
    url.pathname = "/ws";
    url.searchParams.set("room", code || url.searchParams.get("room") || "default");
  }
  return url.href;
}

export class MultiplayerClient {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.socket = null;
    this.intentional = false;
    this.seq = 0;
    this.lastInputAt = -Infinity;
    this.pingTimer = null;
    this.connected = false;
  }

  async connect({ url, name, room, resumeToken }) {
    this.close();
    const socketUrl = withRoom(url, room);
    const socket = new WebSocket(socketUrl);
    this.socket = socket;
    this.intentional = false;
    this.seq = 0;
    this.lastInputAt = -Infinity;

    await new Promise((resolve, reject) => {
      let opened = false;
      const timeout = setTimeout(() => {
        const error = new Error("The server did not respond within 12 seconds.");
        if (!opened) reject(error);
        socket.close();
      }, 12000);
      socket.onopen = () => {
        if (this.socket !== socket) return;
        opened = true;
        clearTimeout(timeout);
        this.connected = true;
        const hello = { type: "hello", protocol: PROTOCOL, name: text(name).trim() };
        if (typeof resumeToken === "string" && resumeToken) hello.resumeToken = resumeToken;
        socket.send(JSON.stringify(hello));
        this.handlers.onOpen?.();
        this.send({ type: "ping", echo: performance.now() });
        this.pingTimer = setInterval(() => this.send({ type: "ping", echo: performance.now() }), 2000);
        resolve();
      };
      socket.onerror = () => {
        if (!opened) {
          clearTimeout(timeout);
          reject(new Error("Could not open the WebSocket. Check the address and host server."));
        }
      };
      socket.onclose = event => {
        clearTimeout(timeout);
        clearInterval(this.pingTimer);
        this.pingTimer = null;
        if (this.socket === socket) this.socket = null;
        this.connected = false;
        if (!opened) {
          reject(new Error(event.reason || "The server closed the connection before joining."));
          return;
        }
        this.handlers.onDisconnect?.({
          code: event.code,
          reason: event.reason,
          intentional: this.intentional,
          clean: event.wasClean,
        });
      };
      socket.onmessage = event => this.receive(event.data);
    });
  }

  receive(data) {
    if (typeof data !== "string") return;
    let message;
    try { message = JSON.parse(data); }
    catch {
      console.warn("Multiplayer: ignored invalid JSON frame");
      return;
    }
    const raw = object(message);
    if (!raw) return;
    this.dispatchMessage(raw);
  }

  dispatchMessage(raw) {
    switch (raw.type ?? raw.t) {
      case "welcome": {
        const welcome = normalizeWelcome(raw);
        // A resumed live player must continue above the server's previously accepted sequence.
        if (Number.isSafeInteger(welcome.lastProcessedSeq)) {
          this.seq = Math.max(this.seq, Math.max(0, welcome.lastProcessedSeq));
        }
        this.handlers.onWelcome?.(welcome, raw);
        break;
      }
      case "snapshot": {
        const snapshot = normalizeSnapshot(raw);
        this.handlers.onSnapshot?.(snapshot, raw);
        for (const event of snapshot.events) this.handlers.onEvent?.(normalizeEvent(event));
        break;
      }
      case "lobby":
      case "state": {
        const snapshot = normalizeSnapshot(raw);
        this.handlers.onLobby?.(snapshot, raw);
        this.handlers.onSnapshot?.(snapshot, raw);
        break;
      }
      case "event":
      case "kill": this.handlers.onEvent?.(normalizeEvent(raw)); break;
      case "pong": {
        const sent = finite(raw.echo, raw.clientTime);
        const rtt = finite(raw.rtt, raw.ping) ?? (sent !== null ? performance.now() - sent : null);
        if (rtt !== null && rtt >= 0) this.handlers.onPing?.(Math.round(rtt));
        break;
      }
      case "ping": this.send({ type: "pong", echo: raw.echo, time: raw.time }); break;
      case "error": this.handlers.onServerError?.(new Error(text(raw.message ?? raw.reason, "The server rejected the request."))); break;
      default: this.handlers.onUnknown?.(raw);
    }
  }

  send(message) {
    if (!this.connected || this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  setReady(ready, map, matchId) { return this.send({ type: "ready", ready: !!ready, ...(map && { map }), ...(Number.isSafeInteger(matchId) && { matchId }) }); }

  sendInput({ yaw, pitch, buttons, break: interrupt = false }) {
    const now = performance.now();
    if (!interrupt && now - this.lastInputAt < INPUT_INTERVAL_MS) return false;
    const packet = {
      type: "input",
      seq: ++this.seq,
      yaw: finite(yaw) ?? 0,
      pitch: finite(pitch) ?? 0,
      buttons: buttons | 0,
    };
    if (interrupt) packet.break = true;
    if (!this.send(packet)) return 0;
    this.lastInputAt = now;
    return packet.seq;
  }

  close() {
    this.intentional = true;
    clearInterval(this.pingTimer);
    this.pingTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.connected = false;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, "Leaving match");
  }
}

// Rooms using the original renderer/controller relay native state instead of the
// legacy simplified input/collision simulation. Keep only this transport surface,
// not a second set of gameplay or rendering routines in the browser client.
export class NativeRoomClient extends MultiplayerClient {
  dispatchMessage(raw) {
    if (raw.type === "native-event") {
      this.handlers.onNativeEvent?.(raw);
      return;
    }
    super.dispatchMessage(raw);
  }

  sendState(state) {
    const now = performance.now();
    if (!object(state) || now - this.lastInputAt < 1000 / 30) return 0;
    const seq = this.seq + 1;
    if (!this.send({ type: "native-state", seq, state })) return 0;
    this.seq = seq;
    this.lastInputAt = now;
    return seq;
  }

  movePlayer(playerId, team) {
    return this.send({ type: "move-player", playerId, team });
  }

  kickPlayer(playerId) {
    return this.send({ type: "kick-player", playerId });
  }

  selectMap(map) {
    return this.send({ type: "select-map", map });
  }

  equipArmor(armor, round) {
    return this.send({ type: "equip-armor", armor, round });
  }

  requestStart(rules) {
    return this.send({ type: "start", ...(rules && { rules }) });
  }

  returnToLobby(matchId) {
    return Number.isSafeInteger(matchId) && this.send({ type: "return-to-lobby", matchId });
  }

  sendNativeEvent(event) {
    return object(event) && typeof event.kind === "string"
      ? this.send({ type: "native-event", event })
      : false;
  }
}
