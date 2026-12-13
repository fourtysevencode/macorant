"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const { Room, PROTOCOL_VERSION } = require("./room.cjs");
const { NativeRoom } = require("./native-room.cjs");
const { loadAscent } = require("./ascent-arena.cjs");

function validRoomCode(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(value) ? value.toUpperCase() : null;
}

class MatchServer {
  constructor(options) {
    options = options || {};
    this.host = options.host || "127.0.0.1";
    this.port = options.port === undefined ? 0 : options.port;
    this.mapPath = options.mapPath;
    this.runtime = options.runtime === undefined ? "legacy" : options.runtime;
    if (this.runtime !== "legacy" && this.runtime !== "native") throw new Error("runtime must be 'legacy' or 'native'");
    this.config = options.config || {};
    if (options.roomCode !== undefined && !validRoomCode(options.roomCode)) throw new Error("Invalid multiplayer room code");
    this.roomCode = validRoomCode(options.roomCode) || crypto.randomBytes(6).toString("base64url").toUpperCase();
    this.roomOptions = options.roomOptions || {};
    this.wsModule = options.wsModule;
    this.rooms = new Map();
    this.arena = null;
    this.httpServer = null;
    this.wss = null;
  }

  getRoom(code) { return this.rooms.get(validRoomCode(code)) || null; }
  info() { return { room: this.roomCode, ...(this.runtime === "native" ? { runtime: "native" } : {}) }; }

  async listen() {
    if (this.httpServer) throw new Error("MatchServer is already listening");
    // Deliberately lazy: simulation/UMD consumers do not need ws installed.
    const ws = this.wsModule || require("ws");
    this.arena = loadAscent(this.mapPath);
    this.httpServer = http.createServer((request, response) => {
      if (request.url === "/health") {
        const body = JSON.stringify({ ok: true, protocol: PROTOCOL_VERSION, rooms: this.rooms.size });
        response.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
        response.end(body);
      } else {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("Not found\n");
      }
    });
    this.wss = new ws.WebSocketServer({ noServer: true, maxPayload: 16384, clientTracking: true });
    this.wss.on("connection", (socket, request, code) => {
      const room = this.rooms.get(code);
      if (!room) return socket.close(1013, "Room expired");
      room.attach(socket);
    });
    this.httpServer.on("upgrade", (request, socket, head) => {
      try {
        const url = new URL(request.url, "http://localhost");
        let rawCode = url.searchParams.get("room");
        const match = request.url && url.pathname.match(/^\/room\/([^/]+)\/?$/);
        if (match) rawCode = decodeURIComponent(match[1]);
        // The full invite is a bearer secret. Never let a roomless request join it.
        // Browser clients originate only at the app's loopback UI; native test/bot clients
        // have no Origin and still need the secret. Host's explicit port must be ours.
        const origin = request.headers.origin;
        if (origin) {
          const source = new URL(origin);
          if (source.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(source.hostname)) throw new Error("Unexpected browser origin");
        }
        const requestHost = new URL("http://" + String(request.headers.host || ""));
        if (Number(requestHost.port || 80) !== this.httpServer.address().port) throw new Error("Unexpected host");
        const code = validRoomCode(rawCode);
        if (!code || code !== this.roomCode || (!match && url.pathname !== "/ws")) {
          socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nInvalid room\n");
          socket.destroy();
          return;
        }
        if (!this.rooms.has(code)) this._createRoom(code);
        this.wss.handleUpgrade(request, socket, head, client => {
          this.wss.emit("connection", client, request, code);
        });
      } catch (_) {
        try {
          socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\nConnection rejected\n");
          socket.destroy();
        } catch (_) {}
      }
    });
    await new Promise((resolve, reject) => {
      const onError = error => { reject(error); };
      this.httpServer.once("error", onError);
      this.httpServer.listen(this.port, this.host, () => {
        this.httpServer.off("error", onError);
        resolve();
      });
    });
    const address = this.httpServer.address();
    return {
      address: address.address, port: address.port, family: address.family,
      room: this.roomCode,
      url: "ws://" + (this.host.includes(":") ? "[" + this.host + "]" : this.host) + ":" + address.port + "/ws?room=" + encodeURIComponent(this.roomCode)
    };
  }

  _createRoom(code) {
    const RoomType = this.runtime === "native" ? NativeRoom : Room;
    const room = new RoomType(Object.assign({}, this.roomOptions, {
      id: code, arena: this.arena, config: this.config,
      seed: crypto.createHash("sha256").update(code).digest().readUInt32LE(0)
    }));
    room.on("empty", emptyRoom => {
      if (this.rooms.get(code) === emptyRoom && !emptyRoom.sockets.size) this.rooms.delete(code);
    });
    room.on("roomError", error => {
      // One bad connection/message must not terminate the process. App owners can attach logging.
      if (this.listenerCount && this.listenerCount("error")) this.emit("error", error);
    });
    this.rooms.set(code, room);
    return room;
  }

  async close() {
    if (!this.httpServer) return;
    const httpServer = this.httpServer, wss = this.wss;
    this.rooms.forEach(room => room.close());
    this.rooms.clear();
    wss.clients.forEach(client => { try { client.terminate(); } catch (_) {} });
    await new Promise(resolve => wss.close(() => resolve()));
    await new Promise(resolve => httpServer.close(() => resolve()));
    this.httpServer = this.wss = null;
    this.arena = null;
  }
}

module.exports = MatchServer;
module.exports.MatchServer = MatchServer;
module.exports.PROTOCOL_VERSION = PROTOCOL_VERSION;
module.exports.loadAscent = loadAscent;
