/*
 * MessagePort-only native-room session. connectNativeRoom configures the existing
 * SharedWorker; attachNativeRoom only asks its surviving worker for the current session.
 * Neither function touches a global WebSocket, navigation lifecycle, rendering or gameplay.
 */
const WORKER_URL = "/multiplayer/native-room-worker.mjs";
const WORKER_NAME = "open-aim-native-room-v1";
const WELCOME_TIMEOUT_MS = 12000;
const object = value => value && typeof value === "object" ? value : null;
const callbacks = value => {
  value = object(value) || {};
  for (const key of ["onWelcome", "onSnapshot", "onStatus", "onError"]) {
    if (value[key] !== undefined && typeof value[key] !== "function") throw new TypeError(`${key} must be a function`);
  }
  return value;
};

function openSession(options, configure) {
  options = callbacks(options);
  let timer = null;
  let settled = false;
  let closed = false;
  let state = { welcome: null, snapshot: null };
  if (typeof SharedWorker !== "function") throw new Error("SharedWorker is required for native-room transport");
  const worker = new SharedWorker(WORKER_URL, { type: "module", name: WORKER_NAME, extendedLifetime: true });
  const port = worker.port;
  if (!port || typeof port.postMessage !== "function") throw new Error("SharedWorker returned no usable MessagePort");

  function listeners(active) {
    if (active) {
      if (typeof port.addEventListener === "function") {
        port.addEventListener("message", stateListener);
        port.addEventListener("error", portError);
      } else {
        port.onmessage = stateListener;
        port.onerror = portError;
      }
    } else {
      if (typeof port.removeEventListener === "function") {
        port.removeEventListener("message", stateListener);
        port.removeEventListener("error", portError);
      }
      port.onmessage = null;
      port.onerror = null;
    }
  }
  function fail(error) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    listeners(false);
    port.close?.();
    reject(new Error(error));
  }
  function portError() {
    const error = new Error("Native-room MessagePort failed");
    options.onError?.(error);
    if (!settled) fail(error.message);
  }
  function stateListener(event) {
    const message = object(event.data);
    if (!message || typeof message.type !== "string") return;
    if (message.type === "status") {
      options.onStatus?.(message);
      if (!settled && ["idle", "left", "disconnected"].includes(message.status) && !configure) {
        return fail("No currently connected native-room session");
      }
      if (message.status === "error") {
        const detail = message.message || "Native-room connection failed";
        options.onError?.(new Error(detail));
        if (!settled) fail(detail);
      }
      return;
    }
    if (message.type === "welcome") {
      if (options.expected && (message.scope !== options.expected.scope || message.playerId !== options.expected.playerId)) {
        return fail("The room session no longer matches this window");
      }
      if (message.runtime !== "native") {
        const detail = `Expected runtime 'native', received '${message.runtime || "unknown"}'`;
        if (!settled) fail(detail);
        options.onError?.(new Error(detail));
        api().close();
        return;
      }
      state.welcome = message;
      // NativeRoomClient supplies (normalizedWelcome, rawWelcome). The SharedWorker
      // envelope deliberately contains both sets of fields, so preserve that exact
      // two-argument callback contract (roomId/resumeToken are read from the second).
      options.onWelcome?.(message, message);
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(api());
      }
      return;
    }
    if (message.type === "snapshot") {
      state.snapshot = message.snapshot ?? null;
      options.onSnapshot?.(message.snapshot, message);
    }
    if (message.type === "native-event") options.onNativeEvent?.(message.event);
  }
  function api() {
    return {
      port,
      get welcome() { return state.welcome; },
      get snapshot() { return state.snapshot; },
      getWelcome: () => state.welcome,
      getSnapshot: () => state.snapshot,
      // Clears this port's local cache only. The shared socket and worker cache survive.
      clear() { state = { welcome: null, snapshot: null }; },
      setReady(ready, map, matchId) {
        if (closed) throw new Error("Native-room session is closed");
        if (typeof ready !== "boolean") throw new TypeError("ready must be boolean");
        port.postMessage({ type: "set-ready", ready, map, ...(matchId != null && { matchId }) });
      },
      movePlayer(playerId, team) {
        if (closed) throw new Error("Native-room session is closed");
        port.postMessage({ type: "move-player", playerId, team });
      },
      kickPlayer(playerId) {
        if (closed) throw new Error("Native-room session is closed");
        port.postMessage({ type: "kick-player", playerId });
      },
      selectMap(map) {
        if (closed) throw new Error("Native-room session is closed");
        port.postMessage({ type: "select-map", map });
      },
      requestStart(rules) {
        if (closed) throw new Error("Native-room session is closed");
        port.postMessage({ type: "start-match", rules });
      },
      returnToLobby() {
        if (closed || !Number.isSafeInteger(state.snapshot?.matchId)) return;
        port.postMessage({ type: "return-to-lobby", matchId: state.snapshot.matchId });
      },
      detach() {
        if (closed) return;
        closed = true;
        listeners(false);
        port.postMessage({ type: "detach" });
        port.close?.();
      },
      close() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        listeners(false);
        // Ordinary document unload never calls this. Explicit leave closes the client
        // socket inside the shared worker, not the Electron-hosted room.
        try { port.postMessage({ type: "leave" }); } catch (_) {}
        state = { welcome: null, snapshot: null };
        if (typeof port.close === "function") port.close();
      }
    };
  }
  let resolve, reject;
  const ready = new Promise((res, rej) => { resolve = res; reject = rej; });

  // Start native port delivery before any configuration or status request.
  port.start();
  listeners(true);
  timer = setTimeout(() => fail(`No native-runtime welcome within ${WELCOME_TIMEOUT_MS / 1000} seconds`), WELCOME_TIMEOUT_MS);
  if (configure) {
    port.postMessage({ type: "configure", invite: configure.invite, name: configure.name, resumeToken: configure.resumeToken });
  } else {
    // Deliberately no invite/name: the surviving SharedWorker owns both.
    port.postMessage({ type: "status" });
  }
  return ready;
}

export async function connectNativeRoom(options) {
  options = object(options);
  for (const key of ["invite", "name"]) {
    if (typeof options?.[key] !== "string" || !options[key].trim()) throw new TypeError(`${key} must be a non-empty string`);
  }
  if (options.invite.length > 2048) throw new TypeError("invite is too long");
  if (!options.name.replace(/[\u0000-\u001f\u007f]/g, "").trim()) throw new TypeError("name needs a visible character");
  if (options.resumeToken !== undefined && (typeof options.resumeToken !== "string" || options.resumeToken.length > 256)) {
    throw new TypeError("resumeToken must be a string of at most 256 characters");
  }
  return openSession(options, { invite: options.invite, name: options.name, resumeToken: options.resumeToken });
}

export async function attachNativeRoom(options = {}) {
  return openSession(options, null);
}
