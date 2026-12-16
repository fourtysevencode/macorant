"use strict";

// The room owns match state and applies bounded hit claims from the native
// runtime. Clients still perform their own movement, collision and hit detection.
const nativeMaps = require("../shared/native-maps.json");
const mapChoices = Object.entries(nativeMaps).map(([id, { name }]) => ({ id, name }));
const { Room, PROTOCOL_VERSION } = require("./room.cjs");
const { TICK_RATE, SNAPSHOT_RATE } = require("../shared/sim.js");
const nativeKit = require("../public/native-kit.js")();

const MAX_POSITION = 2048;
const MAX_VELOCITY = 256;
const MAX_ANGLE = Math.PI * 32;
const MAX_PITCH = 1.6;
const FINAL_ELIMINATION_MS = 1_400;
const MATCH_RESULTS_MS = 3_000;

const ARMOR = {
  light: { capacity: 25, absorption: .66, pool: 0 },
  regen: { capacity: 25, absorption: 1, pool: 50 },
  heavy: { capacity: 50, absorption: .66, pool: 0 }
};
const ARMOR_REGEN_DELAY_MS = 3_000;
const ARMOR_REGEN_PER_MS = .01;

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
    ammo: native.ammo, lifeId: native.lifeId,
    ...(native.kit && { kit: nativeKit.read(native.kit, native.look) })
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
      roundWins: config.roundWins ?? 5,
      infiniteAbilities: config.infiniteAbilities === true,
      roundMs: config.roundMs ?? 60_000,
      countdownMs: config.countdownMs ?? 3_000,
      intermissionMs: config.intermissionMs ?? 5_000,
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
    const occupied = new Set([...this.players.values()].filter(player => player.team === team).map(player => player.spawnSlot));
    const spawnSlot = [0, 1, 2].find(slot => !occupied.has(slot));
    const player = {
      id: spec.id, name: spec.name, team, spawnSlot, connected: true, ready: false,
      kills: 0, deaths: 0, assists: 0, damageBy: new Set(), lastShot: 0,
      nativeSeq: 0, lastProcessedSeq: -1, hasNativeState: false,
      native: {
        position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
        yaw: 0, pitch: 0, alive: false, health: 0, grounded: true,
        crouch: false, running: false, weapon: "vandal", weaponSkin: "default",
        look: "phoenix", ammo: 0, lifeId: this.owner.lifeId ?? 0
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
    if (!connected && ["countdown", "live"].includes(this.owner.phase)) {
      player.native.alive = false;
      player.native.health = 0;
      player.hasNativeState = false;
    }
    player.ready = false;
    if (connected && !this.hostId) this.hostId = id;
    if (!connected && this.hostId === id) this.migrateHost();
    if (!connected) this.owner._checkForfeit();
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
    this.mapId = "ascent";
    this.sim = new NativeRoster(this, Object.assign({}, options.config));
    this.phase = "lobby";
    this.round = 0;
    this.matchId = 0;
    this.lifeId = 0;
    this.transportTick = 0;
    this.nativeEventSeq = 0;
    this.roundWinner = null;
    this.matchWinner = null;
    this.score = { A: 0, B: 0 };
    this.phaseEndsAt = null;
    this.eliminations = [];
  }

  _beginRound() {
    this.phase = "countdown";
    this.phaseEndsAt = this.now() + this.sim.config.countdownMs;
    this.round++;
    this.lifeId++;
    this.roundWinner = null;
    for (const player of this.sim.players.values()) {
      player.native.lifeId = this.lifeId;
      player.native.alive = player.connected && player.ready;
      player.native.health = player.native.alive ? 100 : 0;
      player.hasNativeState = false;
      player.lastShot = 0;
      player.shieldSpent = null;
      player.armor = null;
      player.damageSeq = 0;
      player.healthClaimAt = player.footstepAt = -Infinity;
      delete player.native.kit;
      player.damageBy.clear();
    }
  }

  _endRound(winner) {
    this.roundWinner = winner;
    if (winner) this.score[winner]++;
    this.matchWinner = this.sim.config.roundWins > 0 && winner && this.score[winner] >= this.sim.config.roundWins ? winner : null;
    this.phase = "roundEnd";
    this.phaseEndsAt = this.now() + (this.matchWinner ? FINAL_ELIMINATION_MS : this.sim.config.intermissionMs);
  }

  _showMatchResults() {
    this.phase = "matchEnd";
    this.phaseEndsAt = this.now() + MATCH_RESULTS_MS;
  }

  _checkForfeit() {
    if (this.matchWinner || !["countdown", "live", "roundEnd"].includes(this.phase)) return;
    const { A, B } = this.sim.teamCounts();
    if ((A > 0) === (B > 0)) return;
    this.matchWinner = A > 0 ? "A" : "B";
    this._showMatchResults();
  }

  _advanceMatch() {
    if (this.phase === "countdown" && this.now() >= this.phaseEndsAt) {
      if (!this._canStart(false)) return;
      for (const player of this.sim.players.values()) {
        player.native.alive = player.connected && player.ready;
        player.native.health = player.native.alive ? 100 : 0;
      }
      this.phase = "live";
      this.phaseEndsAt = this.now() + this.sim.config.roundMs;
    }
    if (this.phase === "live") {
      const count = { A: 0, B: 0 }, health = { A: 0, B: 0 };
      for (const player of this.sim.players.values()) {
        if (!player.connected || !player.native.alive) continue;
        count[player.team]++;
        health[player.team] += player.native.health;
      }
      if (!count.A || !count.B || this.now() >= this.phaseEndsAt) {
        const difference = count.A - count.B || health.A - health.B;
        this._endRound(difference > 0 ? "A" : difference < 0 ? "B" : null);
      }
    }
    if (this.phase === "roundEnd" && this.now() >= this.phaseEndsAt) {
      if (this.matchWinner) {
        this._showMatchResults();
        this._broadcastSnapshot();
      } else if (this._canStart(false)) this._beginRound();
    }
    if (this.phase === "matchEnd" && this.now() >= this.phaseEndsAt) this._resetToLobby();
  }

  // Preserve Room's battle-tested socket/pong/resume lifecycle, but no Simulation.tick,
  // capsule movement, map raycast, spread, hit tests or damage are ever called here.
  _tick() {
    try {
      this.transportTick++;
      this._advanceMatch();
      if (this.phase === "live") this._regenerateArmor();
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
      message.maps = mapChoices;
      if (this.mapId !== "ascent") {
        const { name, spawns } = nativeMaps[this.mapId];
        message.map = { id: this.mapId, name, spawns };
      }
      message.nativeSpawn = this._spawnFor(player);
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

  _spawnFor(player) {
    if (!player) return null;
    const spawns = this.mapId === "ascent" ? this.arena.spawns : nativeMaps[this.mapId].spawns;
    const team = spawns?.[player.team];
    const spawn = team?.[player.spawnSlot] ?? team?.[0];
    if (!spawn) return null;
    const yaw = this.mapId === "ascent"
      ? spawn.yaw + (spawn.yaw > 0 ? -Math.PI : Math.PI)
      : spawn.yaw;
    return { position: { x: spawn.x, y: spawn.y, z: spawn.z }, yaw };
  }

  _selectMap(socket, playerId, mapId) {
    if (playerId !== this.sim.hostId) return this._error(socket, "map_host_required", "Only the room host can choose the map", false);
    if (this.phase !== "lobby") return this._error(socket, "map_locked", "The map is locked once loading starts", false);
    if (typeof mapId !== "string" || !Object.hasOwn(nativeMaps, mapId)) {
      return this._error(socket, "invalid_map", "Choose a bundled multiplayer map", false);
    }
    this.mapId = mapId;
    this._broadcastSnapshot();
  }

  _movePlayer(socket, hostId, playerId, team) {
    if (hostId !== this.sim.hostId) return this._error(socket, "team_host_required", "Only the room host can move players", false);
    if (this.phase !== "lobby") return this._error(socket, "teams_locked", "Teams are locked once loading starts", false);
    const player = this.sim.getPlayer(playerId);
    if (!player || !player.connected || (team !== "A" && team !== "B")) {
      return this._error(socket, "invalid_team_move", "Choose a connected player and a valid team", false);
    }
    if (player.team === team) return;
    const occupied = new Set([...this.sim.players.values()]
      .filter(member => member.team === team).map(member => member.spawnSlot));
    const spawnSlot = [0, 1, 2].find(slot => !occupied.has(slot));
    if (spawnSlot === undefined) return this._error(socket, "team_full", "That team has no open slots", false);
    Object.assign(player, { team, spawnSlot, ready: false });
    this._broadcastSnapshot();
  }

  _kickPlayer(socket, hostId, playerId) {
    if (hostId !== this.sim.hostId) return this._error(socket, "kick_host_required", "Only the room host can remove players", false);
    if (this.phase !== "lobby") return this._error(socket, "kick_locked", "Players can only be removed in the lobby", false);
    const player = this.sim.getPlayer(playerId);
    if (!player || playerId === hostId) return this._error(socket, "invalid_kick", "Choose another player in the lobby", false);

    const target = this.connections.get(playerId);
    if (target) {
      this.socketState.get(target).kicked = true;
      this.connections.delete(playerId);
      this.sim.setConnected(playerId, false);
    }
    this._removeExpired(playerId);
    if (target) this._closeSocket(target, 4003, "The host removed you from the lobby.");
  }

  _equipArmor(socket, playerId, message) {
    const player = this.sim.getPlayer(playerId);
    if (!player?.connected || !player.ready || !player.native.alive ||
        message.round !== this.lifeId || !["countdown", "live"].includes(this.phase) ||
        typeof message.armor !== "string" || !Object.hasOwn(ARMOR, message.armor)) {
      return this._error(socket, "invalid_armor", "Armor is available to active players in the current round", false);
    }
    if (player.damageSeq > 0 || player.armor?.kind === message.armor) return;
    const rule = ARMOR[message.armor];
    player.armor = { kind: message.armor, points: rule.capacity, pool: rule.pool, nextRegen: Infinity };
    this._broadcastSnapshot();
  }

  _regenerateArmor() {
    const now = this.now();
    for (const player of this.sim.players.values()) {
      const armor = player.armor;
      if (!player.connected || !player.native.alive || !armor || armor.kind !== "regen" ||
          armor.pool <= 0 || now <= armor.nextRegen) continue;
      const recovered = Math.min(ARMOR.regen.capacity - armor.points, armor.pool,
        (now - armor.nextRegen) * ARMOR_REGEN_PER_MS);
      armor.points += recovered;
      armor.pool -= recovered;
      armor.nextRegen = now;
    }
  }

  _damagePlayer(player, damage) {
    const armor = player.armor;
    if (armor) {
      const absorbed = Math.min(armor.points, damage * ARMOR[armor.kind].absorption);
      armor.points -= absorbed;
      armor.nextRegen = this.now() + ARMOR_REGEN_DELAY_MS;
      damage -= absorbed;
    }
    player.native.health = Math.max(0, player.native.health - damage);
  }

  _snapshot() {
    const players = [];
    this.sim.players.forEach(player => {
      const native = copyNative(player.native);
      if (player.shieldSpent != null) native.shieldSpent = player.shieldSpent;
      if (player.armor) {
        const { kind, points, pool, nextRegen } = player.armor;
        native.armor = { kind, points, regenerating: kind === "regen" && points < ARMOR.regen.capacity && pool > 0 && this.now() >= nextRegen };
        if (native.alive && points > 0) {
          const absorption = ARMOR[kind].absorption;
          const damageToDepleteHealth = absorption === 1 ? Infinity : native.health / (1 - absorption);
          native.damageCapacity = Math.min(native.health + points, damageToDepleteHealth);
        }
      }
      players.push({
        id: player.id, name: player.name, team: player.team,
        host: player.id === this.sim.hostId, connected: player.connected, ready: player.ready,
        nativeSeq: player.nativeSeq, ack: player.nativeSeq, hasNativeState: player.hasNativeState,
        alive: native.alive, health: native.health,
        damageSeq: player.damageSeq ?? 0,
        kills: player.kills, deaths: player.deaths, assists: player.assists,
        ping: Math.round(this.socketState.get(this.connections.get(player.id))?.rttMs ?? 0) || null,
        nativeSpawn: this._spawnFor(player),
        native
      });
    });
    return {
      protocol: PROTOCOL_VERSION, runtime: "native", map: this.mapId, mapName: nativeMaps[this.mapId].name,
      tick: this.transportTick, tickRate: TICK_RATE, snapshotRate: SNAPSHOT_RATE,
      phase: this.phase, phaseRemainingMs: this.phaseEndsAt === null ? 0 : Math.max(0, this.phaseEndsAt - this.now()),
      round: this.round, matchId: this.matchId, roundsToWin: this.sim.config.roundWins, infiniteAbilities: this.sim.config.infiniteAbilities, roundMs: this.sim.config.roundMs,
      score: { ...this.score }, events: this.eliminations.slice(), roundWinner: this.roundWinner, matchWinner: this.matchWinner,
      hostId: this.sim.hostId, players
    };
  }

  _broadcastSnapshot() {
    this._broadcastOne({ type: "snapshot", runtime: "native", roomId: this.id, serverTime: this.now(), snapshot: this._snapshot() });
  }

  _canStart(requireEveryone = true) {
    if (requireEveryone) {
      for (const id of this.loadingPlayers || []) if (!this.sim.getPlayer(id)?.connected) return false;
    }
    const ready = { A: 0, B: 0 };
    for (const player of this.sim.players.values()) {
      if (!player.connected) continue;
      if (player.ready) ready[player.team]++;
      else if (requireEveryone) return false;
    }
    const minimum = this.sim.config.minPlayersPerTeam;
    return ready.A >= minimum && ready.B >= minimum;
  }

  _readyChanged() {
    if (this.phase === "loading" && this._canStart()) {
      this.loadingPlayers.clear();
      this._beginRound();
    }
  }

  _requestStart(socket, playerId, rules) {
    if (playerId !== this.sim.hostId) return this._error(socket, "start_host_required", "Only the native room host can start the match", false);
    if (this.phase !== "lobby") return true;
    const counts = this.sim.teamCounts();
    if (counts.A < 1 || counts.B < 1) return this._error(socket, "start_teams_required", "Both A and B need a connected player", false);
    if (rules !== undefined) {
      const boundedInteger = (value, min, max) => value === undefined || Number.isInteger(value) && value >= min && value <= max;
      if (!object(rules) || !boundedInteger(rules.roundWins, 0, 15) || !boundedInteger(rules.roundSeconds, 15, 300) ||
          (rules.infiniteAbilities !== undefined && typeof rules.infiniteAbilities !== "boolean")) {
        return this._error(socket, "invalid_round_rules", "Use infinite or 1–15 rounds to win and 15–300 seconds per round", false);
      }
      if (rules.infiniteAbilities !== undefined) this.sim.config.infiniteAbilities = rules.infiniteAbilities;
      if (rules.roundWins !== undefined) this.sim.config.roundWins = rules.roundWins;
      if (rules.roundSeconds !== undefined) this.sim.config.roundMs = rules.roundSeconds * 1000;
    }
    // A disconnect during loading must not silently shrink the starting roster.
    this.matchId++;
    this.loadingPlayers = new Set();
    for (const player of this.sim.players.values()) {
      player.ready = false;
      if (player.connected) this.loadingPlayers.add(player.id);
    }
    this.score = { A: 0, B: 0 };
    this.round = 0;
    this.eliminations = [];
    for (const player of this.sim.players.values()) {
      player.kills = player.deaths = player.assists = 0;
    }
    this.phase = "loading";
    this.roundWinner = null;
    this.matchWinner = null;
    this.sim.emit("nativeMatchLoading", { round: this.round + 1, hostId: playerId });
    this._broadcast(this.sim.drainEvents());
    this._broadcastSnapshot();
    return true;
  }

  _returnToLobby(socket, playerId, matchId) {
    if (playerId !== this.sim.hostId) return this._error(socket, "end_host_required", "Only the room host can return everyone to the lobby", false);
    if (matchId !== this.matchId || this.phase === "lobby" || this.matchWinner) return;
    this._resetToLobby();
  }

  _resetToLobby() {
    this.phase = "lobby";
    this.phaseEndsAt = null;
    this.loadingPlayers?.clear();
    this.round = 0;
    this.lifeId++;
    this.roundWinner = this.matchWinner = null;
    this.score = { A: 0, B: 0 };
    this.eliminations = [];
    for (const player of this.sim.players.values()) {
      player.ready = player.hasNativeState = false;
      player.native.alive = false;
      player.native.health = 0;
      player.armor = null;
      player.native.lifeId = this.lifeId;
      player.kills = player.deaths = player.assists = 0;
      player.damageBy.clear();
    }
    this._broadcastSnapshot();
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
    player.nativeSeq = message.seq;
    if (native.lifeId !== player.native.lifeId) return;
    native.lifeId = player.native.lifeId;
    native.health = player.native.health;
    native.alive = player.native.alive;
    if (native.kit?.shield != null && native.kit.shield <= player.shieldSpent && player.shieldSpent != null) native.kit.shield = null;
    player.native = native;
    player.hasNativeState = true;
  }

  _validNativeEvent(event) {
    if (!object(event) || typeof event.kind !== "string" || !/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(event.kind) ||
        /^(?:eval|rpc|execute|command)$/i.test(event.kind)) return false;
    for (const key of ["origin", "direction", "hitPoint"]) {
      if (event[key] !== undefined && !(key === "hitPoint" && event[key] === null) && !validVector(event[key], key === "direction" ? MAX_VELOCITY : MAX_POSITION)) return false;
    }
    if (event.targetId !== undefined && (typeof event.targetId !== "string" || !this.sim.getPlayer(event.targetId))) return false;
    if (event.kind === "native-shot" && event.pellets !== undefined &&
        (!Array.isArray(event.pellets) || event.pellets.length > 16 ||
          !event.pellets.every(pellet => object(pellet) && validVector(pellet.direction, MAX_VELOCITY) &&
            (pellet.hitPoint === null || validVector(pellet.hitPoint, MAX_POSITION))))) return false;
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
    if (event.kind === "native-spot") return this._shareSpot(player, event);
    if (["native-shot", "native-melee", "native-reload", "native-fall", "native-footstep", "native-kit-hit", "native-reyna-health"].includes(event.kind)) {
      if (this.phase !== "live" || !player.native.alive || event.round !== this.lifeId ||
          !Number.isSafeInteger(event.shotSeq) || event.shotSeq <= player.lastShot) return;
      player.lastShot = event.shotSeq;
      if (event.kind === "native-fall") {
        player.native.alive = false;
        player.native.health = 0;
        player.deaths++;
        this._advanceMatch();
        this._broadcastSnapshot();
        return;
      }
      if (event.kind === "native-footstep") {
        if (this.now() - player.footstepAt < 90 || !event.origin || typeof event.landing !== "boolean") return;
        player.footstepAt = this.now();
      }
      if (event.kind === "native-reyna-health") {
        if (player.native.look !== "reyna" || this.now() - player.healthClaimAt < 55 ||
            !finite(event.delta, 8) || (event.delta > 0 && player.native.kit?.devour == null)) return;
        player.healthClaimAt = this.now();
        const min = event.delta < 0 ? Math.min(100, player.native.health) : 0;
        player.native.health = Math.max(min, Math.min(150, player.native.health + event.delta));
        return;
      }
      if (event.kind === "native-kit-hit" && (player.native.look !== "raze" || event.targetId === undefined ||
          !["razeRocketBoom", "razeSatchelBoom"].includes(event.ability))) return;
      if (["native-shot", "native-melee", "native-kit-hit"].includes(event.kind) && event.targetId !== undefined) {
        const target = this.sim.getPlayer(event.targetId);
        const damage = finite(event.damage, 1000) && event.damage > 0 ? event.damage : 0;
        if (target?.connected && target.native.alive && target.team !== player.team && target.native.kit?.ms !== 8) {
          if ((damage > 0 || event.shieldHit === true) && target.native.kit?.shield != null) {
            target.shieldSpent = target.native.kit.shield;
            target.native.kit.shield = null;
          } else if (damage > 0) {
            this._damagePlayer(target, damage);
            target.damageSeq++;
            target.damageBy.add(playerId);
          }
        }
        if (target?.native.alive && !target.native.health) {
          target.native.alive = false;
          target.deaths++;
          player.kills++;
          for (const id of target.damageBy) {
            const helper = this.sim.getPlayer(id);
            if (helper && id !== playerId) helper.assists++;
          }
          this.eliminations.push({
            id: this.nativeEventSeq + 1, attackerId: playerId, victimId: target.id,
            attacker: player.name, victim: target.name, weapon: event.kind === "native-kit-hit" ?
              (event.ability === "razeRocketBoom" ? "showstopper" : "blast pack") :
              event.kind === "native-melee" ? "melee" : nativeKit.gun(event.weapon) || player.native.weapon,
            melee: event.kind === "native-melee", backstab: event.backstab === true
          });
          if (this.eliminations.length > 5) this.eliminations.shift();
        }
        if (target && target.team !== player.team) {
          this._advanceMatch();
          this._broadcastSnapshot();
        }
      }
    }
    const native = copyNative(player.native);
    const envelope = {
      type: "native-event", runtime: "native", protocol: PROTOCOL_VERSION, roomId: this.id,
      eventSeq: ++this.nativeEventSeq, playerId,
      // Preserve event.origin when the original runtime supplies it; otherwise provide
      // the sender's latest native position for third-person presentation.
      origin: event.origin ? vector(event.origin) : vector(native.position),
      weapon: nativeKit.gun(event.weapon) || native.weapon, weaponSkin: native.weaponSkin, shooter: native,
      event
    };
    if (event.targetId !== undefined && !["native-shot", "native-melee"].includes(event.kind)) {
      const target = this.connections.get(event.targetId);
      if (target && event.targetId !== playerId) this._send(target, envelope);
    } else {
      this.connections.forEach((peer, id) => { if (id !== playerId) this._send(peer, envelope); });
    }

  }

  _shareSpot(player, event) {
    const target = this.sim.getPlayer(event.targetId);
    if (this.phase !== "live" || event.round !== this.lifeId || !player.native.alive ||
        !target?.connected || !target.native.alive || !target.hasNativeState || target.team === player.team ||
        !Number.isSafeInteger(event.shotSeq) || event.shotSeq <= player.lastShot) return;
    player.lastShot = event.shotSeq;
    const now = this.now();
    if (player.spotLife !== this.lifeId) {
      player.spotLife = this.lifeId;
      player.spotTimes = new Map();
    }
    if (now - (player.spotTimes.get(target.id) ?? -Infinity) < 95) return;
    player.spotTimes.set(target.id, now);
    const envelope = {
      type: "native-event", runtime: "native", protocol: PROTOCOL_VERSION, roomId: this.id,
      eventSeq: ++this.nativeEventSeq, playerId: player.id,
      event: { kind: "native-spot", round: this.lifeId, targetId: target.id, position: vector(target.native.position) }
    };
    this.connections.forEach((connection, id) => {
      if (this.sim.getPlayer(id)?.team === player.team) this._send(connection, envelope);
    });
  }

  _onMessage(socket, data, isBinary) {
    if (this.socketState.get(socket)?.kicked) return;
    if (isBinary || (Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data))) > this.maxMessageBytes) {
      return super._onMessage(socket, data, isBinary);
    }
    let message;
    try { message = JSON.parse(String(data)); } catch (_) {
      return super._onMessage(socket, data, isBinary); // Shared invalid-JSON response.
    }
    if (this.socketState.get(socket)?.playerId && message?.type === "ready" && message.matchId !== undefined &&
        (this.phase === "lobby" || message.matchId !== this.matchId)) return;
    if (this.socketState.get(socket)?.playerId && message?.type === "ready" && message.ready === true &&
        (message.map !== undefined || this.mapId !== "ascent") && message.map !== this.mapId) {
      return this._error(socket, "wrong_ready_map", "Load the host's selected map using a current Macorant build", false);
    }
    if (!message || !["native-state", "native-event", "input", "start", "select-map", "move-player", "kick-player", "equip-armor", "return-to-lobby"].includes(message.type)) {
      return super._onMessage(socket, data, isBinary);
    }
    const state = this.socketState.get(socket);
    if (!state) return;
    state.lastSeen = this.now();
    if (!state.playerId) return this._closeSocket(socket, 1008, "Hello must be first");
    if (message.type === "input") return this._error(socket, "legacy_input_disabled", "Use native-state/native-event in native runtime", false);
    if (message.type === "move-player") return this._movePlayer(socket, state.playerId, message.playerId, message.team);
    if (message.type === "kick-player") return this._kickPlayer(socket, state.playerId, message.playerId);
    if (message.type === "select-map") return this._selectMap(socket, state.playerId, message.map);
    if (message.type === "equip-armor") return this._equipArmor(socket, state.playerId, message);
    if (message.type === "start") return this._requestStart(socket, state.playerId, message.rules);
    if (message.type === "return-to-lobby") return this._returnToLobby(socket, state.playerId, message.matchId);
    if (message.type === "native-state") return this._nativeState(socket, state.playerId, message);
    return this._nativeEvent(socket, state.playerId, message);
  }
}

module.exports = { NativeRoom };
