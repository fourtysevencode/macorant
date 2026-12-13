(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./arena.js"));
  else {
    var namespace = root.OpenAimMultiplayer = root.OpenAimMultiplayer || {};
    namespace.sim = factory(namespace.arena);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (arenaMath) {
  "use strict";

  if (!arenaMath) throw new Error("Load shared/arena.js before shared/sim.js");
  var PROTOCOL_VERSION = 1;
  var TICK_RATE = 60;
  var SNAPSHOT_RATE = 30;
  var BUTTONS = Object.freeze({ FORWARD: 1, BACK: 2, LEFT: 4, RIGHT: 8, JUMP: 16, FIRE: 32, RELOAD: 64, WALK: 128 });
  var BUTTON_MASK = 255;
  var DEFAULT_CONFIG = Object.freeze({
    maxPlayers: 6,
    minPlayersPerTeam: 1,
    roundWins: 10,
    countdownTicks: 180,
    intermissionTicks: 180,
    moveSpeed: 6.75,
    walkSpeed: 3.3,
    groundAcceleration: 42,
    airAcceleration: 10,
    groundFriction: 38,
    jumpSpeed: 5.2,
    gravity: 15,
    stepHeight: 0.55,
    playerRadius: 0.34,
    playerHeight: 1.8,
    eyeHeight: 1.62,
    headHeight: 1.62,
    headRadius: 0.23,
    bodyHitHeight: 1.40,
    headDamage: 160,
    bodyDamage: 34,
    fireIntervalTicks: 8,
    range: 200,
    magazineSize: 25,
    reloadTicks: 132,
    baseSpread: 0.0015,
    movingSpread: 0.028,
    airborneSpread: 0.025,
    presentationDelayMs: 100,
    maxLagCompensationMs: 300,
    historyDurationMs: 300,
    killY: -60
  });

  function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }
  function approach(value, target, amount) {
    return value < target ? Math.min(target, value + amount) : Math.max(target, value - amount);
  }
  function normalizedYaw(value) {
    value = (value + Math.PI) % (Math.PI * 2);
    return (value < 0 ? value + Math.PI * 2 : value) - Math.PI;
  }
  function copyPosition(p) { return { x: p.x, y: p.y, z: p.z }; }

  function Simulation(options) {
    options = options || {};
    if (!options.arena) throw new Error("Simulation requires a shared Arena");
    this.arena = options.arena;
    this.config = Object.assign({}, DEFAULT_CONFIG, options.config || {});
    if (options.config && options.config.roundsToWin !== undefined) this.config.roundWins = options.config.roundsToWin;
    this.players = new Map();
    this.phase = "lobby";
    this.tick = 0;
    this.round = 0;
    this.score = { A: 0, B: 0 };
    this.hostId = null;
    this.phaseTicksRemaining = 0;
    this.roundWinner = null;
    this.matchWinner = null;
    this.rng = (options.seed === undefined ? 0x51a7c0de : options.seed) >>> 0;
    this.events = [];
    this.history = [];
  }

  Simulation.prototype.emit = function (type, data) {
    this.events.push(Object.assign({ type: type, tick: this.tick }, data || {}));
  };

  Simulation.prototype.drainEvents = function () {
    var events = this.events;
    this.events = [];
    return events;
  };

  Simulation.prototype.teamCounts = function (connectedOnly) {
    var counts = { A: 0, B: 0 };
    this.players.forEach(function (p) {
      if (!connectedOnly || p.connected) counts[p.team]++;
    });
    return counts;
  };

  Simulation.prototype.addPlayer = function (spec) {
    spec = spec || {};
    if (!spec.id || this.players.has(spec.id)) throw new Error("Player id is missing or already present");
    if (this.players.size >= this.config.maxPlayers) throw new Error("Room is full");
    var counts = this.teamCounts(false);
    var team = spec.team === "A" || spec.team === "B" ? spec.team : counts.A <= counts.B ? "A" : "B";
    var player = {
      id: String(spec.id), name: String(spec.name || "Player").slice(0, 20), team: team,
      connected: true, ready: false, alive: false, health: 0,
      position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
      yaw: 0, pitch: 0, grounded: false, kills: 0, deaths: 0,
      ammo: this.config.magazineSize, reloadTicksRemaining: 0,
      buttons: 0, lastProcessedSeq: -1, nextFireTick: 0,
      presentationDelayMs: this.config.presentationDelayMs
    };
    this.players.set(player.id, player);
    if (!this.hostId) this.hostId = player.id;
    this.emit("playerJoin", { playerId: player.id, team: team, name: player.name });
    return player;
  };

  Simulation.prototype.removePlayer = function (id) {
    var player = this.players.get(id);
    if (!player) return false;
    if (player.alive) this._eliminate(player, null, "disconnect");
    this.players.delete(id);
    if (this.hostId === id) {
      this.hostId = null;
      this.players.forEach(function (p) { if (!this.hostId && p.connected) this.hostId = p.id; }, this);
    }
    this.emit("playerLeave", { playerId: id });
    return true;
  };

  Simulation.prototype.setHost = function (id) {
    if (id !== null && !this.players.has(id)) return false;
    this.hostId = id;
    return true;
  };

  Simulation.prototype.setConnected = function (id, connected) {
    var player = this.players.get(id);
    if (!player) return false;
    player.connected = !!connected;
    if (connected && !this.hostId) this.hostId = id;
    player.buttons = 0;
    if (!connected) {
      player.ready = false;
      if (player.alive) this._eliminate(player, null, "disconnect");
      if (this.phase === "countdown") this._toLobby();
    }
    if (this.hostId === id && !connected) this._migrateHost();
    return true;
  };

  Simulation.prototype._migrateHost = function () {
    this.hostId = null;
    this.players.forEach(function (p) { if (!this.hostId && p.connected) this.hostId = p.id; }, this);
  };

  Simulation.prototype.getPlayer = function (id) { return this.players.get(id) || null; };

  Simulation.prototype.setPresentationDelay = function (id, delayMs) {
    var player = this.players.get(id);
    if (!player || !Number.isFinite(delayMs)) return null;
    player.presentationDelayMs = clamp(delayMs, 0, this.config.maxLagCompensationMs);
    return player.presentationDelayMs;
  };

  Simulation.prototype.setReady = function (id, ready) {
    var player = this.players.get(id);
    if (!player || !player.connected || typeof ready !== "boolean") return false;
    player.ready = ready;
    if (!ready && this.phase === "countdown") this._toLobby();
    if ((this.phase === "lobby" || this.phase === "matchEnd") && this._canStart()) {
      if (this.phase === "matchEnd") {
        this.score = { A: 0, B: 0 }; this.round = 0; this.matchWinner = null;
      }
      this._beginCountdown();
    }
    return true;
  };

  Simulation.prototype.setInput = function (id, input) {
    var player = this.players.get(id);
    if (!player || !player.connected || !input || !Number.isSafeInteger(input.seq) || input.seq < 0 ||
        !Number.isFinite(input.yaw) || !Number.isFinite(input.pitch) ||
        !Number.isInteger(input.buttons) || input.buttons < 0 || input.buttons > BUTTON_MASK) return false;
    if (input.seq <= player.lastProcessedSeq) return false;
    player.lastProcessedSeq = input.seq;
    player.yaw = normalizedYaw(input.yaw);
    player.pitch = clamp(input.pitch, -1.45, 1.45);
    player.buttons = input.buttons;
    return true;
  };

  Simulation.prototype._canStart = function () {
    var counts = this.teamCounts(true);
    if (!counts.A || !counts.B || counts.A < this.config.minPlayersPerTeam || counts.B < this.config.minPlayersPerTeam) return false;
    var ready = true, connected = 0;
    this.players.forEach(function (p) {
      if (!p.connected) return;
      connected++;
      if (!p.ready) ready = false;
    });
    return connected > 0 && ready;
  };

  Simulation.prototype._toLobby = function () {
    this.phase = "lobby";
    this.phaseTicksRemaining = 0;
    this.emit("phase", { phase: this.phase });
  };

  Simulation.prototype._beginCountdown = function () {
    this.phase = "countdown";
    this.phaseTicksRemaining = this.config.countdownTicks;
    this.emit("phase", { phase: this.phase, round: this.round + 1 });
  };

  Simulation.prototype._spawnPlayer = function (player, spawnIndex) {
    var list = this.arena.spawns[player.team] || [];
    var spawn = list[spawnIndex % Math.max(1, list.length)] || { x: 0, y: 0, z: 0, yaw: player.team === "A" ? 0 : Math.PI };
    player.position = { x: spawn.x, y: spawn.y, z: spawn.z };
    player.velocity = { x: 0, y: 0, z: 0 };
    player.yaw = spawn.yaw || 0;
    player.pitch = 0;
    player.grounded = true;
    player.alive = player.connected;
    player.health = player.connected ? 100 : 0;
    player.ammo = this.config.magazineSize;
    player.reloadTicksRemaining = 0;
    player.nextFireTick = 0;
    player.buttons = 0;
    player.lastProcessedSeq = -1;
  };

  Simulation.prototype._startLive = function () {
    this.round++;
    this.roundWinner = null;
    this.history = [];
    var indices = { A: 0, B: 0 };
    var self = this;
    this.players.forEach(function (p) {
      self._spawnPlayer(p, indices[p.team]++);
    });
    this.phase = "live";
    this.phaseTicksRemaining = 0;
    this.emit("roundStart", { round: this.round, score: Object.assign({}, this.score) });
    this._checkElimination();
  };

  Simulation.prototype._endRound = function (winner) {
    if (this.phase !== "live") return;
    this.roundWinner = winner;
    if (winner) this.score[winner]++;
    this.players.forEach(function (p) { p.buttons = 0; p.reloadTicksRemaining = 0; });
    this.phase = this.score.A >= this.config.roundWins || this.score.B >= this.config.roundWins ? "matchEnd" : "roundEnd";
    if (this.phase === "matchEnd") {
      this.matchWinner = this.score.A > this.score.B ? "A" : "B";
      this.phaseTicksRemaining = 0;
      this.players.forEach(function (p) { p.ready = false; });
      this.emit("matchEnd", { winner: this.matchWinner, score: Object.assign({}, this.score) });
    } else {
      this.phaseTicksRemaining = this.config.intermissionTicks;
      this.emit("roundEnd", { winner: winner, score: Object.assign({}, this.score), nextRound: this.round + 1 });
    }
  };

  Simulation.prototype._checkElimination = function () {
    if (this.phase !== "live") return;
    var aliveTeams = { A: 0, B: 0 };
    this.players.forEach(function (p) { if (p.alive && p.connected) aliveTeams[p.team]++; });
    if (!aliveTeams.A && !aliveTeams.B) this._endRound(null);
    else if (!aliveTeams.A) this._endRound("B");
    else if (!aliveTeams.B) this._endRound("A");
  };

  Simulation.prototype._random = function () {
    this.rng = (Math.imul(this.rng, 1664525) + 1013904223) >>> 0;
    return this.rng / 4294967296;
  };

  Simulation.prototype._tryAxis = function (player, dx, dz) {
    var targetX = player.position.x + dx, targetZ = player.position.z + dz;
    var y = player.position.y;
    if (player.grounded) {
      var ground = this.arena.groundHeight(targetX, targetZ, y + this.config.stepHeight, y - 0.65);
      // Official Ascent navmesh defines where players can move while grounded.
      if (ground === null) return;
    }
    if (this.arena.canOccupy(targetX, y, targetZ, this.config.playerRadius, this.config.playerHeight, this.config.stepHeight)) {
      player.position.x = targetX;
      player.position.z = targetZ;
    }
  };

  Simulation.prototype._move = function (player, dt) {
    var c = this.config, input = player.buttons;
    var forward = (input & BUTTONS.FORWARD ? 1 : 0) - (input & BUTTONS.BACK ? 1 : 0);
    var right = (input & BUTTONS.RIGHT ? 1 : 0) - (input & BUTTONS.LEFT ? 1 : 0);
    var length = Math.hypot(forward, right) || 1;
    forward /= length; right /= length;
    var sin = Math.sin(player.yaw), cos = Math.cos(player.yaw);
    var speedLimit = (input & BUTTONS.WALK) ? c.walkSpeed : c.moveSpeed;
    var targetX = (sin * forward + cos * right) * speedLimit;
    var targetZ = (-cos * forward + sin * right) * speedLimit;
    var acceleration = player.grounded ? c.groundAcceleration : c.airAcceleration;
    if (!forward && !right && player.grounded) {
      player.velocity.x = approach(player.velocity.x, 0, c.groundFriction * dt);
      player.velocity.z = approach(player.velocity.z, 0, c.groundFriction * dt);
    } else {
      player.velocity.x = approach(player.velocity.x, targetX, acceleration * dt);
      player.velocity.z = approach(player.velocity.z, targetZ, acceleration * dt);
      // Diagonal acceleration may briefly exceed the cap after turning; clamp horizontal speed.
      var horizontalSpeed = Math.hypot(player.velocity.x, player.velocity.z);
      if (horizontalSpeed > speedLimit) {
        player.velocity.x *= speedLimit / horizontalSpeed;
        player.velocity.z *= speedLimit / horizontalSpeed;
      }
    }
    if ((input & BUTTONS.JUMP) && player.grounded) {
      player.velocity.y = c.jumpSpeed;
      player.grounded = false;
      this.emit("jump", { playerId: player.id });
    }
    this._tryAxis(player, player.velocity.x * dt, 0);
    this._tryAxis(player, 0, player.velocity.z * dt);
    var y = player.position.y;
    if (player.grounded) {
      var ground = this.arena.groundHeight(player.position.x, player.position.z, y + c.stepHeight, y - 0.65);
      if (ground !== null) {
        player.position.y = ground;
        player.velocity.y = 0;
      } else player.grounded = false;
    }
    if (!player.grounded) {
      var oldY = player.position.y;
      player.velocity.y -= c.gravity * dt;
      var newY = oldY + player.velocity.y * dt;
      if (player.velocity.y > 0 && this.arena.ceilingHeight) {
        var ceiling = this.arena.ceilingHeight(player.position.x, player.position.z,
          oldY + c.playerHeight - 0.001, newY + c.playerHeight + 0.001);
        if (ceiling !== null) {
          newY = Math.max(oldY, ceiling - c.playerHeight);
          player.velocity.y = 0;
        }
      }
      var landing = this.arena.groundHeight(player.position.x, player.position.z, oldY + 0.03, newY - 0.03);
      if (player.velocity.y <= 0 && landing !== null) {
        player.position.y = landing;
        player.velocity.y = 0;
        player.grounded = true;
      } else player.position.y = newY;
    }
    if (player.position.y < c.killY) this._eliminate(player, null, "fall");
  };

  Simulation.prototype._recordHistory = function () {
    var duration = Math.max(this.config.historyDurationMs, this.config.maxLagCompensationMs);
    var firstTick = this.tick - Math.ceil(duration * TICK_RATE / 1000);
    var positions = new Map();
    this.players.forEach(function (p) {
      positions.set(p.id, {
        position: copyPosition(p.position), alive: p.alive, connected: p.connected, team: p.team
      });
    });
    this.history.push({ tick: this.tick, players: positions });
    while (this.history.length && (this.history[0].tick < firstTick || this.history[0].tick > this.tick)) this.history.shift();
  };

  Simulation.prototype._historyFrame = function (rewindTick) {
    for (var i = this.history.length - 1; i >= 0; i--) {
      if (this.history[i].tick <= rewindTick) return this.history[i];
    }
    // At a new round there may not yet be enough history: use the oldest live spawn state.
    return this.history.length ? this.history[0] : null;
  };

  Simulation.prototype._rayPlayers = function (shooter, origin, direction, wallDistance, rewindTick) {
    var nearest = null, c = this.config;
    var needsHistory = rewindTick < this.tick;
    var historical = needsHistory ? this._historyFrame(rewindTick) : null;
    this.players.forEach(function (target) {
      // A historical entry cannot let an already-eliminated target shoot back or score twice
      // later in the same tick. The current alive check intentionally remains authoritative.
      if (target.id === shooter.id || !target.connected || !target.alive || target.team === shooter.team) return;
      var position = target.position;
      if (historical) {
        var recorded = historical.players.get(target.id);
        if (!recorded || !recorded.alive || !recorded.connected || recorded.team !== target.team) return;
        position = recorded.position;
      } else if (needsHistory) return;
      var headCenter = { x: position.x, y: position.y + c.headHeight, z: position.z };
      var headCenter = { x: position.x, y: position.y + c.headHeight, z: position.z };
      var head = arenaMath.raySphere(origin, direction, headCenter, c.headRadius, wallDistance);
      var body = arenaMath.rayAABB(origin, direction, {
        x: position.x - c.playerRadius, y: position.y, z: position.z - c.playerRadius
      }, {
        x: position.x + c.playerRadius, y: position.y + c.bodyHitHeight, z: position.z + c.playerRadius
      }, wallDistance);
      var hit = head >= 0 && (body < 0 || head < body) ? { player: target, distance: head, part: "head" } :
        body >= 0 ? { player: target, distance: body, part: "body" } : null;
      if (hit && (!nearest || hit.distance < nearest.distance)) nearest = hit;
    });
    return nearest;
  };

  Simulation.prototype._fire = function (player) {
    var c = this.config;
    if (player.reloadTicksRemaining > 0 || this.tick < player.nextFireTick) return;
    if (player.ammo <= 0) {
      player.reloadTicksRemaining = c.reloadTicks;
      this.emit("reloadStart", { playerId: player.id, automatic: true });
      return;
    }
    player.ammo--;
    player.nextFireTick = this.tick + c.fireIntervalTicks;
    var speed = Math.hypot(player.velocity.x, player.velocity.z);
    var spread = c.baseSpread + c.movingSpread * clamp(speed / c.moveSpeed, 0, 1);
    if (!player.grounded) spread += c.airborneSpread;
    var angle = this._random() * Math.PI * 2;
    var radius = Math.sqrt(this._random()) * spread;
    var yaw = player.yaw + Math.cos(angle) * radius;
    var pitch = clamp(player.pitch + Math.sin(angle) * radius, -1.55, 1.55);
    var pitchCos = Math.cos(pitch);
    var direction = { x: Math.sin(yaw) * pitchCos, y: Math.sin(pitch), z: -Math.cos(yaw) * pitchCos };
    var origin = { x: player.position.x, y: player.position.y + c.eyeHeight, z: player.position.z };
    var wall = this.arena.raycast(origin, direction, c.range);
    var wallDistance = wall ? wall.distance : c.range;
    var rewindTick = this.tick - Math.round(player.presentationDelayMs * TICK_RATE / 1000);
    var hit = this._rayPlayers(player, origin, direction, wallDistance, rewindTick);
    var shot = { playerId: player.id, origin: origin, direction: direction, ammo: player.ammo, rewindTick: rewindTick };
    if (hit) {
      var damage = hit.part === "head" ? c.headDamage : c.bodyDamage;
      hit.player.health = Math.max(0, hit.player.health - damage);
      shot.hit = { playerId: hit.player.id, part: hit.part, damage: damage, health: hit.player.health, distance: hit.distance };
      this.emit("hit", shot);
      if (hit.player.health <= 0) {
        player.kills++;
        this._eliminate(hit.player, player, hit.part);
      }
    } else {
      shot.hit = wall ? { type: "map", distance: wall.distance } : null;
      this.emit("shot", shot);
    }
    if (player.ammo === 0) {
      player.reloadTicksRemaining = c.reloadTicks;
      this.emit("reloadStart", { playerId: player.id, automatic: true });
    }
  };

  Simulation.prototype._eliminate = function (player, killer, cause) {
    if (!player.alive) return;
    player.alive = false;
    player.health = 0;
    player.buttons = 0;
    player.velocity = { x: 0, y: 0, z: 0 };
    player.deaths++;
    this.emit("elimination", {
      playerId: player.id, victimId: player.id, victimName: player.name,
      killerId: killer ? killer.id : null, killerName: killer ? killer.name : null,
      weapon: "vandal", cause: cause
    });
  };

  Simulation.prototype.step = function (count) {
    count = count === undefined ? 1 : count;
    for (var steps = 0; steps < count; steps++) {
      this.tick++;
      if (this.phase === "countdown") {
        this.phaseTicksRemaining--;
        if (this.phaseTicksRemaining <= 0) this._startLive();
      } else if (this.phase === "roundEnd") {
        this.phaseTicksRemaining--;
        if (this.phaseTicksRemaining <= 0) {
          if (this._canStart()) this._beginCountdown(); else this._toLobby();
        }
      } else if (this.phase === "live") {
        var self = this;
        this.players.forEach(function (p) { if (p.connected && p.alive) self._move(p, 1 / TICK_RATE); });
        this.players.forEach(function (p) {
          if (!p.connected || !p.alive || self.phase !== "live") return;
          if (p.reloadTicksRemaining > 0) {
            p.reloadTicksRemaining--;
            if (p.reloadTicksRemaining === 0) {
              p.ammo = self.config.magazineSize;
              self.emit("reloadEnd", { playerId: p.id, ammo: p.ammo });
            }
          }
          if ((p.buttons & BUTTONS.RELOAD) && p.reloadTicksRemaining <= 0 && p.ammo < self.config.magazineSize) {
            p.reloadTicksRemaining = self.config.reloadTicks;
            self.emit("reloadStart", { playerId: p.id, automatic: false });
          }
          if (p.buttons & BUTTONS.FIRE) self._fire(p);
        });
        this._checkElimination();
      }
      if (this.phase === "live") this._recordHistory();
    }
    return this.tick;
  };

  Simulation.prototype.snapshot = function () {
    var players = [];
    var hostId = this.hostId;
    this.players.forEach(function (p) {
      players.push({
        id: p.id, name: p.name, team: p.team, host: p.id === hostId,
        connected: p.connected, ready: p.ready, alive: p.alive, health: p.health,
        position: copyPosition(p.position), velocity: copyPosition(p.velocity),
        yaw: p.yaw, pitch: p.pitch, grounded: p.grounded,
        kills: p.kills, deaths: p.deaths, ammo: p.ammo,
        reloading: p.reloadTicksRemaining > 0, lastProcessedSeq: p.lastProcessedSeq, ack: p.lastProcessedSeq
      });
    });
    return {
      protocol: PROTOCOL_VERSION, tick: this.tick, tickRate: TICK_RATE, snapshotRate: SNAPSHOT_RATE,
      phase: this.phase, phaseRemainingTicks: this.phaseTicksRemaining,
      phaseRemainingMs: Math.ceil(this.phaseTicksRemaining * 1000 / TICK_RATE),
      round: this.round, roundsToWin: this.config.roundWins, score: Object.assign({}, this.score),
      roundWinner: this.roundWinner, matchWinner: this.matchWinner, hostId: this.hostId,
      players: players
    };
  };

  return {
    PROTOCOL_VERSION: PROTOCOL_VERSION,
    TICK_RATE: TICK_RATE,
    SNAPSHOT_RATE: SNAPSHOT_RATE,
    BUTTONS: BUTTONS,
    BUTTON_MASK: BUTTON_MASK,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    Simulation: Simulation
  };
});
