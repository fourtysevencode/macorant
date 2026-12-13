"use strict";

const { EventEmitter } = require("node:events");
const crypto = require("node:crypto");
const { Simulation, PROTOCOL_VERSION, TICK_RATE, SNAPSHOT_RATE } = require("../shared/sim.js");

class Room extends EventEmitter {
  constructor(options) {
    super();
    options = options || {};
    if (!options.arena) throw new Error("Room requires an Ascent arena");
    this.id = options.id || "default";
    this.arena = options.arena;
    this.sim = new Simulation({ arena: this.arena, config: options.config, seed: options.seed });
    this.now = options.now || Date.now;
    this.helloTimeoutMs = options.helloTimeoutMs || 10000;
    this.idleTimeoutMs = options.idleTimeoutMs || 60000;
    this.pingIntervalMs = options.pingIntervalMs || 15000;
    this.resumeTimeoutMs = options.resumeTimeoutMs === undefined ? 30000 : options.resumeTimeoutMs;
    this.maxMessageBytes = options.maxMessageBytes || 16384;
    this.sockets = new Set();
    this.socketState = new WeakMap();
    this.connections = new Map();
    this.tokens = new Map();
    this.disconnectTimers = new Map();
    this.interval = null;
    this.heartbeat = null;
    this.closed = false;
  }

  static token() { return crypto.randomBytes(32).toString("base64url"); }
  static playerId() { return crypto.randomBytes(16).toString("hex"); }

  start() {
    if (this.interval || this.closed) return;
    this.interval = setInterval(() => this._tick(), 1000 / TICK_RATE);
    this.heartbeat = setInterval(() => this._checkConnections(), 1000);
    // A launched Electron app should still be able to quit after closing its own owner.
    if (this.interval.unref) this.interval.unref();
    if (this.heartbeat.unref) this.heartbeat.unref();
  }

  attach(socket) {
    if (this.closed) {
      this._closeSocket(socket, 1001, "Server shutting down");
      return;
    }
    const state = {
      playerId: null, lastSeen: this.now(), lastPingAt: 0, pingNonce: 0,
      rttMs: null, helloTimer: null
    };
    this.sockets.add(socket);
    this.socketState.set(socket, state);
    socket.on("message", (data, isBinary) => {
      try { this._onMessage(socket, data, isBinary); }
      catch (error) { this._guardError(error, socket); }
    });
    socket.on("pong", data => {
      const time = this.now();
      state.lastSeen = time;
      if (state.lastPingAt > 0 && String(data) === String(state.pingNonce)) {
        state.rttMs = Math.max(0, time - state.lastPingAt);
        this.sim.setPresentationDelay(state.playerId, this.sim.config.presentationDelayMs + state.rttMs / 2);
      }
    });
    socket.on("close", () => this._onClose(socket));
    socket.on("error", error => {
      // A close event normally follows. Listening here prevents an EventEmitter crash.
      this.emit("socketError", error);
    });
    state.helloTimer = setTimeout(() => {
      if (!state.playerId) this._closeSocket(socket, 1008, "Hello required");
    }, this.helloTimeoutMs);
    if (state.helloTimer.unref) state.helloTimer.unref();
    this.start();
  }

  _onMessage(socket, data, isBinary) {
    const state = this.socketState.get(socket);
    if (!state) return;
    state.lastSeen = this.now();
    if (isBinary) return this._error(socket, "binary_messages", "Protocol messages are UTF-8 JSON text");
    const length = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data));
    if (length > this.maxMessageBytes) {
      this._error(socket, "message_too_large", "Message exceeds 16 KiB");
      return this._closeSocket(socket, 1009, "Message too large");
    }
    let message;
    try { message = JSON.parse(String(data)); }
    catch (_) { return this._error(socket, "invalid_json", "Expected a JSON protocol message"); }
    if (!message || typeof message !== "object" || Array.isArray(message) || typeof message.type !== "string") {
      return this._error(socket, "invalid_message", "Expected a JSON object with a string type");
    }
    if (!state.playerId) {
      if (message.type !== "hello") return this._closeSocket(socket, 1008, "Hello must be first");
      return this._hello(socket, state, message);
    }
    if (message.type === "hello") return this._error(socket, "duplicate_hello", "Already joined this room");
    if (message.type === "ready") {
      if (typeof message.ready !== "boolean") return this._error(socket, "invalid_ready", "ready must be boolean");
      this.sim.setReady(state.playerId, message.ready);
      this._broadcastSnapshot();
      return;
    }
    if (message.type === "input") {
      const rttMs = state.rttMs === null ? 0 : state.rttMs;
      this.sim.setPresentationDelay(state.playerId, this.sim.config.presentationDelayMs + rttMs / 2);
      if (!this.sim.setInput(state.playerId, message)) {
        this._error(socket, "invalid_input", "Expected increasing safe-integer seq, finite yaw/pitch, and a valid button mask");
      }
      return;
    }
    if (message.type === "ping") {
      this._send(socket, { type: "pong", time: this.now(), echo: message.echo === undefined ? null : message.echo });
      return;
    }
    this._error(socket, "unknown_type", "Unknown protocol message type", false);
  }

  _hello(socket, state, message) {
    if (message.protocol !== PROTOCOL_VERSION) {
      this._error(socket, "protocol_mismatch", "Expected protocol " + PROTOCOL_VERSION);
      return this._closeSocket(socket, 1002, "Protocol mismatch");
    }
    const reconnect = typeof message.resumeToken === "string" && message.resumeToken.length <= 256;
    let player;
    if (reconnect) {
      const id = this.tokens.get(message.resumeToken);
      player = id ? this.sim.getPlayer(id) : null;
      if (player) {
        const oldSocket = this.connections.get(player.id);
        if (oldSocket && oldSocket !== socket) this._closeSocket(oldSocket, 4001, "Resumed elsewhere");
        state.playerId = player.id;
        this.connections.set(player.id, socket);
        this._clearDisconnect(player.id);
        this.sim.setConnected(player.id, true);
        player.name = this._name(message.name, player.name);
      }
    }
    if (!player) {
      if (this.sim.players.size >= this.sim.config.maxPlayers) {
        this._error(socket, "room_full", "Room is limited to six players");
        return this._closeSocket(socket, 1008, "Room full");
      }
      const id = Room.playerId();
      const resumeToken = Room.token();
      player = this.sim.addPlayer({ id: id, name: this._name(message.name), team: undefined });
      this.tokens.set(resumeToken, id);
      player.resumeToken = resumeToken;
      state.playerId = id;
      this.connections.set(id, socket);
    }
    clearTimeout(state.helloTimer);
    state.lastSeen = this.now();
    this._send(socket, {
      type: "welcome", protocol: PROTOCOL_VERSION, roomId: this.id,
      playerId: player.id, team: player.team, host: player.id === this.sim.hostId,
      resumed: reconnect && !!this.tokens.get(message.resumeToken), resumeToken: player.resumeToken,
      lastProcessedSeq: player.lastProcessedSeq,
      tickRate: TICK_RATE, snapshotRate: SNAPSHOT_RATE, map: this.arena.publicMap,
      limits: { maxPlayers: this.sim.config.maxPlayers, resumeTimeoutMs: this.resumeTimeoutMs },
      config: {
        roundsToWin: this.sim.config.roundWins,
        minPlayersPerTeam: this.sim.config.minPlayersPerTeam,
        countdownTicks: this.sim.config.countdownTicks
      }
    });
    this._broadcast(this.sim.drainEvents());
    this._broadcastSnapshot();
  }

  _name(value, fallback) {
    if (typeof value !== "string") return fallback || "Player";
    const name = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 20);
    return name || fallback || "Player";
  }

  _onClose(socket) {
    const state = this.socketState.get(socket);
    if (!state) return;
    clearTimeout(state.helloTimer);
    this.sockets.delete(socket);
    const id = state.playerId;
    if (!id || this.connections.get(id) !== socket) return;
    this.connections.delete(id);
    this.sim.setConnected(id, false);
    if (this.resumeTimeoutMs <= 0) this._removeExpired(id);
    else {
      const timer = setTimeout(() => this._removeExpired(id), this.resumeTimeoutMs);
      if (timer.unref) timer.unref();
      this.disconnectTimers.set(id, timer);
    }
    this._broadcast(this.sim.drainEvents());
    this._broadcastSnapshot();
  }

  _clearDisconnect(id) {
    const timer = this.disconnectTimers.get(id);
    if (timer) clearTimeout(timer);
    this.disconnectTimers.delete(id);
  }

  _removeExpired(id) {
    this._clearDisconnect(id);
    const player = this.sim.getPlayer(id);
    if (!player || player.connected) return;
    for (const [token, playerId] of this.tokens) if (playerId === id) this.tokens.delete(token);
    this.sim.removePlayer(id);
    this._broadcast(this.sim.drainEvents());
    this._broadcastSnapshot();
    if (this.sim.players.size === 0) this.emit("empty", this);
  }

  _tick() {
    try {
      this.sim.step();
      this._broadcast(this.sim.drainEvents());
      if (this.sim.tick % (TICK_RATE / SNAPSHOT_RATE) === 0) this._broadcastSnapshot();
    } catch (error) {
      this.emit("roomError", error);
    }
  }

  _broadcastSnapshot() {
    this._broadcastOne({
      type: "snapshot", roomId: this.id, serverTime: this.now(), snapshot: this.sim.snapshot()
    });
  }

  _broadcast(events) {
    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      const envelope = { type: "event", kind: event.type === "elimination" ? "kill" : event.type, event: event };
      // Duplicate only canonical UI fields; the complete simulation event stays nested.
      for (const key of ["killerId", "victimId", "killerName", "victimName", "weapon", "cause"]) {
        if (event[key] !== undefined) envelope[key] = event[key];
      }
      this._broadcastOne(envelope);
    }
  }

  _broadcastOne(message) {
    let encoded;
    try { encoded = JSON.stringify(message); }
    catch (error) { this.emit("roomError", error); return; }
    this.connections.forEach(socket => {
      if (socket.readyState === 1) {
        try { socket.send(encoded); }
        catch (error) { this.emit("socketError", error); }
      }
    });
  }

  _send(socket, message) {
    if (socket.readyState !== 1) return;
    try { socket.send(JSON.stringify(message)); }
    catch (error) { this.emit("socketError", error); }
  }

  _error(socket, code, message, retainEvents) {
    this._send(socket, { type: "error", code: code, message: message });
    if (retainEvents !== false && this.sim.events.length) {
      // Command errors should not leave old events queued for an unrelated later snapshot.
      this._broadcast(this.sim.drainEvents());
    }
  }

  _guardError(error, socket) {
    this.emit("roomError", error);
    this._error(socket, "internal_message_error", "Message was rejected");
  }

  _closeSocket(socket, code, reason) {
    try { socket.close(code, reason); }
    catch (_) { try { socket.terminate(); } catch (_) {} }
  }

  _checkConnections() {
    const time = this.now();
    this.sockets.forEach(socket => {
      const state = this.socketState.get(socket);
      if (!state) return;
      const idle = time - state.lastSeen;
      if (idle >= this.idleTimeoutMs) {
        try { socket.terminate(); } catch (_) {}
      } else if (state.playerId && time - state.lastPingAt >= this.pingIntervalMs && socket.readyState === 1) {
        // Sending is not proof of life: only received messages and matching native pongs
        // advance lastSeen. A completely idle open socket must eventually terminate.
        state.pingNonce++;
        try {
          socket.ping(String(state.pingNonce));
          state.lastPingAt = time;
        } catch (_) {}
      }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.interval);
    clearInterval(this.heartbeat);
    this.interval = this.heartbeat = null;
    this.disconnectTimers.forEach(timer => clearTimeout(timer));
    this.disconnectTimers.clear();
    this.sockets.forEach(socket => {
      const state = this.socketState.get(socket);
      if (state) clearTimeout(state.helloTimer);
      this._closeSocket(socket, 1001, "Server shutting down");
    });
  }
}

module.exports = { Room, PROTOCOL_VERSION };
