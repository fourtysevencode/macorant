#!/usr/bin/env node
"use strict";

// Headless one-room host. No Electron, GPU, GLB, or trainer client assets required.
const path = require("node:path");
const { parseArgs } = require("node:util");
const { MatchServer } = require("./match-server.cjs");

function invite(publicUrl, room) {
  const url = new URL(publicUrl);
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol === "http:") url.protocol = "ws:";
  if (!['ws:', 'wss:'].includes(url.protocol)) throw new Error("PUBLIC_URL must be an HTTP(S) or WS(S) URL");
  url.pathname = "/ws";
  url.search = "";
  url.searchParams.set("room", room);
  return url.href;
}

async function main() {
  const { values } = parseArgs({ options: {
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "8787" },
    "public-url": { type: "string", default: "" },
  }});
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
  const server = new MatchServer({ host: values.host, port, runtime: "native" });
  let closing = false;
  const close = async signal => {
    if (closing) return;
    closing = true;
    console.log(`Stopping multiplayer host (${signal})`);
    await server.close();
  };
  process.once("SIGINT", () => { close("SIGINT").then(() => process.exit(0)); });
  process.once("SIGTERM", () => { close("SIGTERM").then(() => process.exit(0)); });
  const address = await server.listen();
  const advertised = values["public-url"] || address.url;
  const url = invite(advertised, address.room);
  console.log(JSON.stringify({ adapter: "private-3v3", map: "ascent", listen: address, invite: url }, null, 2));
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { invite };
