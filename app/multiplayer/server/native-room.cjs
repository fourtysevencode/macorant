"use strict";

/*
 * Trusted-friends native-runtime transport. This module owns membership, sequencing,
 * lifecycle and forwarding only. It deliberately never moves a player, raycasts,
 * computes damage, executes code, or invokes arbitrary engine/RPC methods.
 *
 * Client -> host:
 *   {type:"native-state", seq, state:{...}}        monotonically increasing per player
 *   {type:"native-event", event:{kind,...}}        max frame size remains 16 KiB
 *
 * Snapshots include player.native exactly as the most recently accepted native state.
 * Events retain the original payload and include sender id, event sequence, origin and
 * latest native gun/pose state. Claims about hits, origin visibility, fog and damage
 * are accepted from friends, not independently validated by this transport.
 */

const { Room, PROTOCOL_VERSION } = require("./room.cjs");
const { TICK_RATE, SNAPSHOT_RATE } = require("../shared/sim.js");

const MAX_POSITION = 2048;
const MAX_VELOCITY = 256;
const MAX_ANGLE = Math.PI * 32;
const MAX_PITCH = 1.6;

function object(value) { return !!value && typeof value === "object" && !Array.isArray(value); }
function finite(value, bound) { return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= bound; }
function validVector(value, bound) {
  if (!object(value)) return false;
  return finite(value.x, bound) && finite(value.y, bound) && finite(value.z, bound);
}
function vector(value) { return { x: value.x, y: value.y, z: value.z }; }
function label(value, max, optional) {
  return typeof value === "string" && value.length <= max && (!value.length || /^[A-Za-z0-9_+:.@/-]+$/.test(value)) && (!optional || value.length > 0);
}
function copyNative(native) {
  return {
    position: vector(native.position), velocity: vector(native.velocity),
    yaw: native.yaw, pitch: native.pitch, alive: native.alive, health: native.health,
    grounded: native.grounded, crouch: native.crouch, running: native.running,
    weapon: native.weapon, weaponSkin: native.weaponSkin, look: native.look,
    ammo: native.ammo, lifeId: native.lifeId
  };
}

// Implements only the membership methods used by Room's connection/resume helpers.
// The legacy Simulation constructed by Room is immediately replaced and never stepped.
class NativeRoster {
  constructor(owner, config) {
    this.owner = owner;
    this.players = new Map();
    this.hostId = null;
    this.events = [];
    this.config = {
      maxPlayers: 6,
      minPlayersPerTeam: config.minPlayersPerTeam === undefined ? 1 : config.minPlayersPerTeam,
      roundWins: config.roundWins === undefined ? 10 : config.roundWins,
      countdownTicks: 0,
      presentationDelayMs: 0
    };
  }

  emit(type, data) { this.events.push(Object.assign({ type }, data)); }
  drainEvents() { const events = this.events; this.events = []; return events; }
  getPlayer(id) { return this.players.get(id) || null; }
  setPresentationDelay() { return 0; } // Room's native-pong RTT hook has no simulation meaning here.

  teamCounts() {
    const count = { A: 0, B: 0 };
    this.players.forEach(player => { if (player.connected) count[player.team]++; });
    return count;
  }

  migrateHost() {
    this.hostId = null;
    this.players.forEach(player => { if (!this.hostId && player.connected) this.hostId = player.id; });
  }

  addPlayer(spec) {
    const counts = { A: 0, B: 0 };
    this.players.forEach(player => counts[player.team]++);
    // A fresh join can arrive before the old socket's seat expires. Balance
    // connected players while reserving space for authenticated resumes.
    const active = this.teamCounts();
    const team = counts.A >= 3 ? "B" : counts.B >= 3 ? "A" :
      active.A <= active.B ? "A" : "B";
    const player = {
      id: spec.id, name: spec.name, team, connected: true, ready: false,
      nativeSeq: 0, lastProcessedSeq: -1, hasNativeState: false,
      native: {
        position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
        yaw: 0, pitch: 0, alive: false, health: 0, grounded: true,
        crouch: false, running: false, weapon: "vandal", weaponSkin: "default",
        look: "phoenix", ammo: 0, lifeId: 0
      }
    };
    this.players.set(player.id, player);
    if (!this.hostId) this.hostId = player.id;
    this.emit("playerJoin", { playerId: player.id, name: player.name, team });
    return player;
  }

  removePlayer(id) {
    const player = this.players.get(id);
    if (!player) return false;
    this.players.delete(id);
    if (this.hostId === id) this.migrateHost();
    this.emit("playerLeave", { playerId: id });
    // Keep disconnected seats during the resume window only.
    this.owner.loadingPlayers?.delete(id);
    this.owner._readyChanged();
    return true;
  }

  setConnected(id, connected) {
    const player = this.players.get(id);
    if (!player) return false;
    player.connected = !!connected;
    player.ready = false;
    if (connected && !this.hostId) this.hostId = id;
    if (!connected && this.hostId === id) this.migrateHost();
    return true;
  }

  setReady(id, ready) {
    const player = this.players.get(id);
    if (!player || !player.connected) return false;
    player.ready = ready;
    this.owner._readyChanged();
    return true;
  }
}

class NativeRoom extends Room {
  constructor(options) {
    super(options);
    this.runtime = "native";
    this.sim = new NativeRoster(this, Object.assign({}, options.config));
    this.phase = "lobby";
    this.startRequested = false;
    this.round = 0;
    this.transportTick = 0;
    this.nativeEventSeq = 0;
    this.roundWinner = null;
    this.matchWinner = null;
  }

  // Preserve Room's battle-tested socket/pong/resume lifecycle, but no Simulation.tick,
  // capsule movement, map raycast, spread, hit tests or damage are ever called here.
  _tick() {
    try {
      this.transportTick++;
      this._broadcast(this.sim.drainEvents());
      if (this.transportTick % (TICK_RATE / SNAPSHOT_RATE) === 0) this._broadcastSnapshot();
    } catch (error) {
      this.emit("roomError", error);
    }
  }

  _send(socket, message) {
    if (message.type === "welcome") {
      const player = this.sim.getPlayer(message.playerId);
      message.runtime = "native";
      message.nativeSeq = player ? player.nativeSeq : 0;
      if (player && this.arena?.spawns?.[player.team]) {
        const players = [...this.sim.players.values()].filter(peer => peer.team === player.team);
        const spawn = this.arena.spawns[player.team][Math.max(0, players.indexOf(player)) % this.arena.spawns[player.team].length];
        message.nativeSpawn = { position: { x: spawn.x, y: spawn.y, z: spawn.z }, yaw: spawn.yaw };
      }
      message.config = Object.assign({}, message.config, { countdownTicks: 0 });
    }
    super._send(socket, message);
  }

  _broadcastOne(message) {
    if (message && (message.type === "snapshot" || message.type === "native-event" || message.type === "event")) {
      message.runtime = "native";
    }
    super._broadcastOne(message);
  }

  _snapshot() {
    const players = [];
    this.sim.players.forEach(player => {
      const native = copyNative(player.native);
      players.push({
        id: player.id, name: player.name, team: player.team,
        host: player.id === this.sim.hostId, connected: player.connected, ready: player.ready,
        nativeSeq: player.nativeSeq, ack: player.nativeSeq, hasNativeState: player.hasNativeState,
        alive: native.alive, health: native.health,
        native
      });
    });
    return {
      protocol: PROTOCOL_VERSION, runtime: "native",
      tick: this.transportTick, tickRate: TICK_RATE, snapshotRate: SNAPSHOT_RATE,
      phase: this.phase, phaseRemainingTicks: 0, phaseRemainingMs: 0,
      round: this.round, roundsToWin: this.sim.config.roundWins,
      score: { A: 0, B: 0 }, roundWinner: this.roundWinner, matchWinner: this.matchWinner,
      hostId: this.sim.hostId, players
    };
  }

  _broadcastSnapshot() {
    this._broadcastOne({ type: "snapshot", runtime: "native", roomId: this.id, serverTime: this.now(), snapshot: this._snapshot() });
  }

  _canStart() {
    for (const id of this.loadingPlayers || []) if (!this.sim.getPlayer(id)?.connected) return false;
    const counts = this.sim.teamCounts();
    if (counts.A < this.sim.config.minPlayersPerTeam || counts.B < this.sim.config.minPlayersPerTeam) return false;
    let connected = 0;
    let ready = true;
    this.sim.players.forEach(player => {
      if (!player.connected) return;
      connected++;
      if (!player.ready) ready = false;
    });
    return connected > 0 && ready;
  }

  _readyChanged() {
    if (!this.startRequested || (this.phase !== "loading" && this.phase !== "roundEnd") || !this._canStart()) return;
    this.phase = "live";
    this.round++;
    this.roundWinner = null;
    this.sim.emit("nativeStart", { round: this.round });
  }

  _requestStart(socket, playerId) {
    if (playerId !== this.sim.hostId) return this._error(socket, "start_host_required", "Only the native room host can start the match", false);
    if (this.phase === "loading" || this.phase === "live") return true; // Host Start is idempotent.
    if (this.phase !== "lobby" && this.phase !== "roundEnd") {
      return this._error(socket, "invalid_start_phase", "The native match cannot start in this phase", false);
    }
    const counts = this.sim.teamCounts();
    if (counts.A < 1 || counts.B < 1) return this._error(socket, "start_teams_required", "Both A and B need a connected player", false);
    // A disconnect during loading must not silently shrink the starting roster.
    this.loadingPlayers = new Set();
    for (const player of this.sim.players.values()) {
      player.ready = false;
      if (player.connected) this.loadingPlayers.add(player.id);
    }
    this.startRequested = true;
    this.phase = "loading";
    this.roundWinner = null;
    this.matchWinner = null;
    this.sim.emit("nativeMatchLoading", { round: this.round + 1, hostId: playerId });
    this._broadcast(this.sim.drainEvents());
    this._broadcastSnapshot();
    return true;
  }

  _validNativeState(value) {
    if (!object(value) || !validVector(value.position, MAX_POSITION) || !validVector(value.velocity, MAX_VELOCITY) ||
        !finite(value.yaw, MAX_ANGLE) || !finite(value.pitch, MAX_PITCH) ||
        typeof value.alive !== "boolean" || !finite(value.health, 1000) || value.health < 0 ||
        typeof value.grounded !== "boolean" || typeof value.running !== "boolean" ||
        !(typeof value.crouch === "boolean" || finite(value.crouch, 1) && value.crouch >= 0) ||
        !label(value.weapon, 64, true) || !label(value.weaponSkin, 96, false) ||
        !label(value.look, 64, true) || !(value.ammo === null || Number.isSafeInteger(value.ammo) && value.ammo >= 0 && value.ammo <= 10000) ||
        !(value.lifeId === undefined || Number.isSafeInteger(value.lifeId) && value.lifeId >= 0)) return null;
    return copyNative(value);
  }

  _nativeState(socket, playerId, message) {
    const player = this.sim.getPlayer(playerId);
    if (!player || !player.connected || !Number.isSafeInteger(message.seq) || message.seq < 1 || message.seq <= player.nativeSeq) {
      return this._error(socket, "invalid_native_sequence", "native-state seq must increase", false);
    }
    const native = this._validNativeState(message.state);
    if (!native) return this._error(socket, "invalid_native_state", "native-state has invalid or unbounded fields", false);
    // lifeId identifies a native incarnation; it is metadata only and is never simulated here.
    if (native.lifeId === undefined) native.lifeId = player.native.lifeId;
    player.native = native;
    player.nativeSeq = message.seq;
    player.hasNativeState = true;
  }

  _validNativeEvent(event) {
    if (!object(event) || typeof event.kind !== "string" || !/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(event.kind) ||
        /^(?:eval|rpc|execute|command)$/i.test(event.kind)) return false;
    for (const key of ["origin", "direction", "hitPoint"]) {
      if (event[key] !== undefined && !validVector(event[key], key === "direction" ? MAX_VELOCITY : MAX_POSITION)) return false;
    }
    if (event.targetId !== undefined && (typeof event.targetId !== "string" || !this.sim.getPlayer(event.targetId))) return false;
    let nodes = 0;
    function jsonValue(value, depth) {
      if (++nodes > 1024 || depth > 12) return false;
      if (value === null || typeof value === "boolean") return true;
      if (typeof value === "number") return Number.isFinite(value);
      if (typeof value === "string") return value.length <= 4096;
      if (Array.isArray(value)) return value.length <= 256 && value.every(item => jsonValue(item, depth + 1));
      if (object(value)) {
        const keys = Object.keys(value);
        return keys.length <= 128 && keys.every(key => key.length <= 128 && key !== "__proto__" && jsonValue(value[key], depth + 1));
      }
      return false;
    }
    return jsonValue(event, 0);
  }

  _nativeEvent(socket, playerId, message) {
    const player = this.sim.getPlayer(playerId);
    if (!player || !player.hasNativeState) return this._error(socket, "native_state_required", "Send native-state before native-event", false);
    const event = message.event;
    if (!this._validNativeEvent(event)) return this._error(socket, "invalid_native_event", "Invalid native event", false);
    const native = copyNative(player.native);
    const envelope = {
      type: "native-event", runtime: "native", protocol: PROTOCOL_VERSION, roomId: this.id,
      eventSeq: ++this.nativeEventSeq, playerId,
      // Preserve event.origin when the original runtime supplies it; otherwise provide
      // the sender's latest native position for third-person presentation.
      origin: event.origin ? vector(event.origin) : vector(native.position),
      weapon: native.weapon, weaponSkin: native.weaponSkin, shooter: native,
      event
    };
    if (event.targetId !== undefined) {
      const target = this.connections.get(event.targetId);
      if (target && event.targetId !== playerId) this._send(target, envelope);
    } else {
      this.connections.forEach((peer, id) => { if (id !== playerId) this._send(peer, envelope); });
    }
    // The host peer may advance transport lifecycle using native events. Winner/score
    // claims are descriptive only; there is intentionally no server hit or kill scoring.
    if (playerId === this.sim.hostId && (event.kind === "roundEnd" || event.kind === "matchEnd")) {
      this.phase = event.kind;
      this.startRequested = false;
      this.roundWinner = event.winnerTeam === "A" || event.winnerTeam === "B" ? event.winnerTeam : null;
      if (event.kind === "matchEnd") this.matchWinner = this.roundWinner;
      this.sim.players.forEach(peer => { peer.ready = false; });
      this.sim.emit("phase", { phase: this.phase, winner: this.roundWinner, round: this.round });
      this._broadcastSnapshot();
    }
  }

  _onMessage(socket, data, isBinary) {
    if (isBinary || (Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data))) > this.maxMessageBytes) {
      return super._onMessage(socket, data, isBinary);
    }
    let message;
    try { message = JSON.parse(String(data)); } catch (_) {
      return super._onMessage(socket, data, isBinary); // Shared invalid-JSON response.
    }
    if (!message || message.type !== "native-state" && message.type !== "native-event" && message.type !== "input" && message.type !== "start") {
      return super._onMessage(socket, data, isBinary);
    }
    const state = this.socketState.get(socket);
    if (!state) return;
    state.lastSeen = this.now();
    if (!state.playerId) return this._closeSocket(socket, 1008, "Hello must be first");
    if (message.type === "input") return this._error(socket, "legacy_input_disabled", "Use native-state/native-event in native runtime", false);
    if (message.type === "start") return this._requestStart(socket, state.playerId);
    if (message.type === "native-state") return this._nativeState(socket, state.playerId, message);
    return this._nativeEvent(socket, state.playerId, message);
  }
}

module.exports = { NativeRoom };
