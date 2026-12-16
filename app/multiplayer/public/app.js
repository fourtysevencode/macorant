import { BUTTONS, MultiplayerClient, hostConnection, normalizeSocketUrl } from "./net.js";
import { attachNativeRoom, connectNativeRoom } from "./native-session.mjs";
import { launchOriginalMatch } from "./embedded-native.mjs";
import { renderPlayerList } from "./native-players.mjs";

const $ = id => document.getElementById(id);
const menuScreens = ["home", "host", "join", "connecting"];
const canvas = $("game-canvas");
const desktop = () => window.__aimDesktop?.multiplayer;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const sharedSim = globalThis.OpenAimMultiplayer?.sim;
const FIRE_INTERVAL_MS = 1000 * (sharedSim?.DEFAULT_CONFIG?.fireIntervalTicks ?? 8) / (sharedSim?.TICK_RATE ?? 60);

let currentScreen = "home";
let session = 0;
let net = null;
let runtime = "legacy";
let welcome = null;
let welcomeRaw = null;
let snapshot = { phase: "lobby", players: [], scores: { A: 0, B: 0 } };
let lastConnection = null;
let nativeLaunchKey = "";
let hostInfo = null;
let renderer = null;
let mapPromise = null;
let mapReady = false;
let mapError = null;
let ping = null;
let disconnecting = false;
let lastFirePulse = 0;
let spawnSignature = "";
const controls = { yaw: 0, pitch: 0, keys: new Set(), firing: false };

function localPlayer() { return snapshot.players.find(player => player.id === welcome?.playerId) || null; }
function localIsHost() {
  return snapshot.hostId == null ? !!welcome?.host : snapshot.hostId === welcome?.playerId;
}
for (const view of ["teams", "players"]) {
  $(`lobby-tab-${view}`).addEventListener("click", () => {
    for (const other of ["teams", "players"]) {
      const selected = other === view;
      $(`lobby-tab-${other}`).setAttribute("aria-selected", String(selected));
      $(`lobby-${other}`).hidden = !selected;
    }
  });
}
function nativeRuntime() { return runtime === "native"; }
function connected() { return nativeRuntime() ? !!net?.welcome : !!net?.connected; }
function locked() { return document.pointerLockElement === canvas; }
function gameplayActive() { return currentScreen === "game" && connected() && !disconnecting; }

function setScreen(next) {
  currentScreen = next;
  document.body.dataset.screen = next;
  const menuPage = menuScreens.includes(next);
  $("menu").hidden = !menuPage;
  $("lobby").hidden = next !== "lobby";
  $("game").hidden = next !== "game";
  if (menuPage) for (const name of menuScreens) $(`screen-${name}`).hidden = name !== next;
  if (next === "game") requestAnimationFrame(() => { renderer?.resize(); updateOverlays(); });
  if (next !== "game" && locked()) document.exitPointerLock();
}

function cleanName(input) { return input.value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 20); }
function validateName(input, errorElement) {
  const name = cleanName(input);
  input.value = name;
  input.setAttribute("aria-invalid", name ? "false" : "true");
  if (!name) {
    errorElement.textContent = "Enter a display name before connecting.";
    errorElement.hidden = false;
    input.focus();
    return null;
  }
  errorElement.hidden = true;
  try { localStorage.setItem("openaim.multiplayer.name", name); } catch { /* private storage can be unavailable */ }
  return name;
}

function showError(id, error) {
  const element = $(id);
  element.textContent = error?.message || String(error);
  element.hidden = false;
}

async function copyAddress(url) {
  try {
    await navigator.clipboard.writeText(url);
    $("lobby-status").textContent = "Join address copied to clipboard.";
  } catch {
    $("lobby-status").textContent = url;
  }
}

function renderHostAddresses() {
  const visible = !!lastConnection?.hosted && !!hostInfo;
  $("host-addresses").hidden = !visible;
  $("host-url-list").replaceChildren();
  if (!visible) return;
  const invite = hostInfo.publicUrl || hostInfo.urls.find(entry => entry.kind === "public")?.url || hostInfo.urls[0]?.url;
  const inviteButton = $("copy-invite-link");
  inviteButton.disabled = !invite;
  inviteButton.textContent = hostInfo.online ? "Copy invite link" : "Copy join link (Local / LAN only)";
  inviteButton.onclick = () => copyAddress(invite);
  for (const entry of hostInfo.urls) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "host-url";
    button.textContent = `${entry.kind && entry.kind !== "network" ? `${entry.kind}: ` : ""}${entry.url}`;
    button.title = "Copy this join address";
    button.addEventListener("click", () => copyAddress(entry.url));
    $("host-url-list").append(button);
  }
}

// Native matches run in /aim and inherit its settings and input mapping.
try {
  const name = localStorage.getItem("openaim.multiplayer.name");
  if (name) $("host-name").value = $("join-name").value = name;
} catch { /* fallback is deliberate */ }

$("host-mode").addEventListener("change", () => { $("host-network-field").hidden = $("host-mode").value !== "lan"; });
$("show-host").addEventListener("click", () => { setScreen("host"); $("host-name").focus(); });
$("show-join").addEventListener("click", () => { setScreen("join"); $("join-name").focus(); });
document.querySelectorAll("[data-back]").forEach(button => button.addEventListener("click", () => setScreen(button.dataset.back)));

async function stopHostedServer() {
  if (!lastConnection?.hosted) return;
  try { await desktop()?.stop?.(); }
  catch (error) { console.warn("Could not stop hosted multiplayer server:", error); }
  hostInfo = null;
}

function resetMatch() {
  releaseControls(true);
  disconnecting = false;
  $("disconnect-overlay").hidden = true;
  nativeLaunchKey = "";
  welcome = null; welcomeRaw = null;
  snapshot = { phase: "lobby", players: [], scores: { A: 0, B: 0 } };
  spawnSignature = "";
  ping = null;
  renderer?.clear();
}

async function leaveToMenu() {
  session++;
  try { sessionStorage.removeItem("openaim.multiplayer.native-binding"); sessionStorage.removeItem("openaim.multiplayer.original-native-launch"); } catch {}
  net?.close();
  await stopHostedServer();
  net = null;
  resetMatch();
  $("multiplayer-notice").hidden = true;
  lastConnection = null;
  setScreen("home");
}

$("back-to-modes").addEventListener("click", async () => {
  await leaveToMenu();
  location.assign("/multiplayer/modes.html");
});
$("leave-lobby").addEventListener("click", leaveToMenu);
$("disconnect-back").addEventListener("click", leaveToMenu);
$("cancel-connect").addEventListener("click", leaveToMenu);

$("host-form").addEventListener("submit", async event => {
  event.preventDefault();
  const name = validateName($("host-name"), $("host-error"));
  if (!name) return;
  const bridge = desktop();
  if (!bridge?.host) {
    showError("host-error", new Error("Desktop multiplayer controls are unavailable in this window. Join uses a direct WebSocket; hosting must be opened from the Electron app."));
    return;
  }
  const ownSession = ++session;
  setScreen("connecting");
  $("connecting-title").textContent = "Starting local server";
  $("connecting-detail").textContent = "Allocating a port for the private room…";
  const address = $("host-address").value.trim();
  const online = $("host-mode").value === "online";
  if (online) $("connecting-detail").textContent = "Starting an outbound Cloudflare tunnel. No router port forwarding is needed…";
  try {
    const info = await bridge.host({ online, ...(online || !address ? {} : { address }) });
    if (ownSession !== session) { try { await bridge.stop?.(); } catch { /* cancelled */ } return; }
    hostInfo = hostConnection(info);
    const connection = { url: hostInfo.url, name, room: hostInfo.room, hosted: true, resumeToken: null, runtime: hostInfo.runtime };
    await openConnection(connection, ownSession);
  } catch (error) {
    if (ownSession !== session) return;
    try { await bridge.stop?.(); } catch { /* preserve the original error */ }
    hostInfo = null;
    setScreen("host");
    showError("host-error", error);
  }
});

$("join-form").addEventListener("submit", async event => {
  event.preventDefault();
  const name = validateName($("join-name"), $("join-error"));
  if (!name) return;
  let url;
  try { url = normalizeSocketUrl($("join-address").value); }
  catch (error) { showError("join-error", error); return; }
  const connection = { url, name, room: $("join-room").value.trim() || null, hosted: false, resumeToken: null };
  const ownSession = ++session;
  await openConnection(connection, ownSession);
});

async function openConnection(connection, ownSession = ++session) {
  lastConnection = { ...connection };
  disconnecting = false;
  $("disconnect-overlay").hidden = true;
  setScreen("connecting");
  $("connecting-title").textContent = "Contacting server";
  $("connecting-detail").textContent = connection.url;
  try {
    const normalizedRoomUrl = new URL(connection.url);
    if (normalizedRoomUrl.pathname === "/" || normalizedRoomUrl.pathname === "/ws") {
      normalizedRoomUrl.pathname = "/ws";
      normalizedRoomUrl.searchParams.set("room", connection.room || normalizedRoomUrl.searchParams.get("room") || "default");
    }
    connection = {
      ...connection,
      url: normalizedRoomUrl.href,
      room: normalizedRoomUrl.searchParams.get("room") ?? connection.room,
    };
    lastConnection = { ...connection };
    $("connecting-detail").textContent = connection.url;
    await desktop()?.authorize?.(connection.url);
    if (ownSession !== session) return;
    const previousNet = net;
    runtime = connection.runtime === "legacy" ? "legacy" : "native";
    lastConnection.runtime = runtime;
    // New joins and native hosts use the surviving SharedWorker transport. An explicitly
    // labelled legacy connection retains the old direct-socket/controller-only path.
    const client = nativeRuntime()
      ? await connectNativeRoom({
        invite: connection.url, name: connection.name,
        ...(typeof connection.resumeToken === "string" ? { resumeToken: connection.resumeToken } : {}),
        ...networkHandlers(ownSession),
      })
      : new MultiplayerClient(networkHandlers(ownSession));
    net = client;
    previousNet?.close();
    if (!nativeRuntime()) await client.connect(connection);
    if (ownSession !== session) client.close();
  } catch (error) {
    if (ownSession !== session) return;
    if (lastConnection?.hosted && currentScreen === "connecting") {
      try { await desktop()?.stop?.(); } catch { /* retain connection error */ }
      hostInfo = null;
      setScreen("host");
      showError("host-error", error);
    } else {
      setScreen("join");
      showError("join-error", error);
    }
  }
}

function bindNativeMatch() {
  const scope = welcomeRaw?.scope || welcomeRaw?.roomId || welcome?.room;
  const playerId = welcome?.playerId;
  if (!scope || !playerId) return;
  const player = localPlayer();
  const nativeSpawn = player?.nativeSpawn || welcomeRaw?.nativeSpawn;
  const map = snapshot?.map || welcomeRaw?.map?.id || "ascent";
  sessionStorage.setItem("openaim.multiplayer.native-binding", JSON.stringify({
    scope, playerId, team: player?.team || welcome.team, nativeSpawn, map, matchId: snapshot.matchId
  }));
}

function networkHandlers(ownSession) {
  const live = () => ownSession === session;
  return {
    onOpen() { if (live()) $("connecting-detail").textContent = "Connected. Waiting for welcome and roster…"; },
    onStatus(value) {
      if (live() && value.status === "kicked") {
        void leaveToMenu().then(() => {
          $("multiplayer-notice").textContent = value.message || "The host removed you from the lobby.";
          $("multiplayer-notice").hidden = false;
        });
        return;
      }
      if (!live() || !["error", "disconnected"].includes(value.status)) return;
      disconnecting = true;
      releaseControls(true);
      $("disconnect-reason").textContent = value.message || "The native room connection was interrupted.";
      $("disconnect-title").textContent = value.status === "error" ? "Native room error" : "Disconnected";
      $("disconnect-overlay").hidden = false;
    },
    onWelcome(value, raw) {
      if (!live()) return;
      welcome = value; welcomeRaw = raw;
      if (raw.runtime === "native") {
        const maps = Array.isArray(raw.maps) ? raw.maps : [];
        $("native-map-select").replaceChildren(...maps.map(map => new Option(map.name, map.id)));
        bindNativeMatch();
      }
      if (lastConnection) {
        lastConnection.room = value.room ?? raw.roomId ?? lastConnection.room;
        lastConnection.resumeToken = raw.resumeToken ?? lastConnection.resumeToken;
      }
      $("room-code").textContent = value.room ?? raw.roomId ?? lastConnection?.room ?? "default";
      $("ready-button").disabled = false;
      ping = null;
      $("ping-value").textContent = "— ms";
      setScreen("lobby");
      renderHostAddresses();
      updateRoster();
      if (value.runtime === "native" || raw.runtime === "native" || nativeRuntime()) {
        runtime = "native";
        document.body.dataset.runtime = "native";
        // Keep the host/guest in this shared lobby until they explicitly start their game.
        updateRoster();
        return;
      }
      ensureMap();
    },
    onSnapshot(next) {
      if (!live()) return;
      if (nativeRuntime()) {
        if (next.roundPhase === "lobby" && snapshot.roundPhase !== "lobby") {
          const wins = $("native-round-wins"), infinite = $("native-round-infinite");
          infinite.checked = next.roundsToWin === 0;
          $("native-infinite-abilities").checked = next.infiniteAbilities;
          wins.disabled = infinite.checked;
          wins.value = next.roundsToWin > 0 ? next.roundsToWin : wins.defaultValue;
          if (next.roundMs > 0) $("native-round-seconds").value = next.roundMs / 1000;
        }
        snapshot = next;
        updateRoster();
        // Every client follows the host's server-authorized shared loading/live state.
        const key = `${welcome?.room || welcomeRaw?.roomId}:${next.matchId ?? 0}`;
        if (next.roundPhase === "lobby") nativeLaunchKey = "";
        if (["loading", "countdown", "live", "roundend", "matchend"].includes(next.roundPhase) && nativeLaunchKey !== key) {
          nativeLaunchKey = key;
          bindNativeMatch();
          launchOriginalMatch();
        }
        return;
      }
      const before = localPlayer();
      snapshot = next;
      const you = localPlayer();
      if (you?.alive) {
        const signature = `${you.id}:${next.round}:${you.position?.x},${you.position?.y},${you.position?.z}`;
        if ((!before?.alive || spawnSignature === "") && signature !== spawnSignature) {
          controls.yaw = you.yaw; controls.pitch = you.pitch;
          spawnSignature = signature;
        }
      }
      renderer?.setSnapshot(next, welcome?.playerId, performance.now());
      if (next.phase === "playing") {
        if (currentScreen !== "game") { setScreen("game"); releaseControls(false); }
        ensureMap();
      } else if (next.phase === "lobby" && currentScreen !== "lobby") {
        setScreen("lobby");
        releaseControls(false);
      }
      updateRoster(); updateHud(); updateOverlays();
    },
    onLobby(next) { if (live()) $("connection-state").textContent = `${next.players.filter(player => player.connected).length} / 6 connected`; },
    onEvent(event) {
      if (!live()) return;
      if (["elimination", "kill", "killed", "death"].includes(event.kind)) addKill(event);
    },
    onPing(value) {
      if (!live()) return;
      ping = value;
      $("ping-value").textContent = `${value} ms`;
    },
    onServerError(error) {
      if (!live()) return;
      console.warn("Multiplayer server:", error.message);
      if (currentScreen === "lobby") $("lobby-status").textContent = error.message;
    },
    onDisconnect(detail) {
      if (!live() || detail.intentional) return;
      disconnecting = true;
      releaseControls(true);
      const reason = detail.reason || (detail.code ? `WebSocket closed with code ${detail.code}.` : "The network connection was lost.");
      $("disconnect-reason").textContent = reason;
      $("disconnect-title").textContent = currentScreen === "join" ? "Could not join" : "Disconnected";
      $("disconnect-overlay").hidden = false;
      updateOverlays();
    },
    onUnknown(message) { console.debug("Multiplayer message not displayed:", message.type); },
  };
}

async function resumeRoomLobby() {
  const params = new URL(location.href);
  if (!params.searchParams.has("return-to-room")) return;
  params.searchParams.delete("return-to-room");
  history.replaceState(null, "", params);
  let expected;
  try { expected = JSON.parse(sessionStorage.getItem("openaim.multiplayer.native-binding")); } catch {}
  if (!expected?.scope || !expected.playerId) return;
  const ownSession = ++session;
  runtime = "native";
  setScreen("connecting");
  $("connecting-title").textContent = "Returning to room";
  $("connecting-detail").textContent = "Restoring the multiplayer lobby…";
  try {
    const room = await attachNativeRoom({ expected, ...networkHandlers(ownSession) });
    if (ownSession !== session) { room.detach(); return; }
    net = room;
    const value = await desktop()?.status?.();
    if (ownSession !== session) return;
    const hosted = value?.room === expected.scope;
    if (hosted) hostInfo = hostConnection(value);
    lastConnection = hosted ? { hosted, runtime, name: welcome.name, room: expected.scope, url: hostInfo.url } : null;
    renderHostAddresses();
    updateRoster();
  } catch (error) {
    if (ownSession !== session) return;
    $("disconnect-overlay").hidden = true;
    setScreen("join");
    showError("join-error", error);
  }
}

$("reconnect-button").addEventListener("click", () => {
  if (!lastConnection) return leaveToMenu();
  disconnecting = false;
  $("disconnect-overlay").hidden = true;
  openConnection(lastConnection, ++session);
});

async function ensureMap() {
  if (nativeRuntime()) return;
  if (!renderer) {
    try {
      // Compatibility only: never load a second renderer for native-room sessions.
      const { createRenderer } = await import("./renderer.mjs");
      if (nativeRuntime()) return;
      renderer = createRenderer(canvas, {
        onProgress(text) {
          $("map-loading-detail").textContent = text;
          if (currentScreen === "lobby" && !mapReady) $("lobby-status").textContent = text;
        },
      });
      renderer.setSnapshot(snapshot, welcome?.playerId);
    } catch (error) {
      mapError = error;
      console.error("WebGL initialization:", error);
      updateOverlays();
      return Promise.resolve();
    }
  }
  if (!mapPromise) {
    mapPromise = renderer.load().then(() => {
      mapReady = true;
      renderer.setSnapshot(snapshot, welcome?.playerId);
      updateOverlays();
    }).catch(error => {
      mapError = error;
      console.error("Ascent map loading:", error);
      $("map-loading-title").textContent = "Map could not load";
      $("map-loading-detail").textContent = error.message || String(error);
      updateOverlays();
    });
  }
  return mapPromise;
}

function updateRoster() {
  const players = snapshot.players || [];
  const canManageTeams = nativeRuntime() && localIsHost() && snapshot.roundPhase === "lobby";
  for (const team of ["A", "B"]) {
    const members = players.filter(player => player.team === team).sort((a, b) => Number(b.host) - Number(a.host) || a.name.localeCompare(b.name));
    const roster = $(`team-${team.toLowerCase()}-roster`);
    const destination = team === "A" ? "B" : "A";
    const canMoveToTeam = canManageTeams && players.filter(player => player.team === destination).length < 3;
    const rosterKey = JSON.stringify([welcome?.playerId, canManageTeams, canMoveToTeam,
      members.map(({ id, name, host, ready, connected, kills }) => [id, name, host, ready, connected, kills])]);
    if (roster.dataset.rosterKey === rosterKey) continue;
    roster.dataset.rosterKey = rosterKey;
    roster.replaceChildren();
    for (let slot = 0; slot < 3; slot++) {
      const player = members[slot];
      const row = document.createElement("div");
      row.className = `player-slot${player ? "" : " empty"}`;
      if (!player) {
        row.innerHTML = `<span class="player-avatar">0${slot + 1}</span><div class="player-details"><span class="player-name">Open slot</span><span class="player-sub">Waiting for player</span></div>`;
      } else {
        if (player.id === welcome?.playerId) row.classList.add("is-you");
        if (player.ready) row.classList.add("is-ready");
        const avatar = document.createElement("span"); avatar.className = "player-avatar"; avatar.textContent = (player.name.trim()[0] || "?").toUpperCase();
        const details = document.createElement("div"); details.className = "player-details";
        const name = document.createElement("span"); name.className = "player-name"; name.textContent = player.name;
        const sub = document.createElement("span"); sub.className = "player-sub"; sub.textContent = [player.host ? "Host" : "", player.id === welcome?.playerId ? "You" : ""].filter(Boolean).join(" · ") || `${player.kills} kills`;
        details.append(name, sub);
        const state = document.createElement("span"); state.className = "ready-state"; state.textContent = !player.connected ? "Offline" : player.ready ? "Ready" : "Not ready";
        row.append(avatar, details, state);
        const actions = document.createElement("div");
        actions.className = "player-slot-actions";
        if (canMoveToTeam && player.connected) {
          const move = document.createElement("button");
          move.type = "button";
          const destinationName = destination === "A" ? "Attackers" : "Defenders";
          move.textContent = `Move to ${destinationName}`;
          move.setAttribute("aria-label", `Move ${player.name} to ${destinationName}`);
          move.addEventListener("click", () => net?.movePlayer(player.id, destination));
          actions.append(move);
        }
        if (canManageTeams && player.id !== welcome?.playerId) {
          const kick = document.createElement("button");
          kick.type = "button";
          kick.textContent = "Kick";
          kick.setAttribute("aria-label", `Kick ${player.name}`);
          kick.addEventListener("click", () => {
            if (window.confirm(`Remove ${player.name} from the lobby?`)) net?.kickPlayer(player.id);
          });
          actions.append(kick);
        }
        if (actions.childElementCount) row.append(actions);
      }
      roster.append(row);
    }
    $(`team-${team.toLowerCase()}-count`).textContent = `${members.length} / 3`;
  }
  const you = localPlayer();
  $("ready-button").classList.toggle("is-ready", !!you?.ready);
  $("ready-button").innerHTML = you?.ready ? `Ready <span aria-hidden="true">✓</span>` : `Ready up <span aria-hidden="true">✓</span>`;
  const connectedPlayers = players.filter(player => player.connected);
  $("connection-state").textContent = `${connectedPlayers.length} / 6 connected`;
  $("room-player-count").textContent = String(connectedPlayers.length);
  renderPlayerList($("lobby-players"), welcomeRaw || welcome, snapshot);
  if (nativeRuntime()) {
    const teams = new Set(connectedPlayers.map(player => player.team));
    const isHost = localIsHost();
    const starting = snapshot.phase === "playing" || snapshot.roundPhase === "loading";
    $("native-match-rules").hidden = !isHost || starting;
    const mapName = snapshot.mapName || welcomeRaw?.map?.name || "Ascent";
    if ($("lobby-map-name").textContent !== mapName) $("lobby-map-name").textContent = mapName;
    const mapSelect = $("native-map-select");
    mapSelect.disabled = starting || !isHost || mapSelect.options.length < 2;
    if (mapSelect.value !== snapshot.map && [...mapSelect.options].some(option => option.value === snapshot.map)) {
      mapSelect.value = snapshot.map;
    }
    $("ready-button").disabled = !net || starting && !localIsHost() || !starting && (!isHost || !teams.has("A") || !teams.has("B"));
    $("ready-button").innerHTML = starting ? `Enter match <span aria-hidden="true">→</span>` : isHost ? `Start for everyone <span aria-hidden="true">→</span>` : `Waiting for host`;
    $("lobby-status").textContent = !teams.has("A") || !teams.has("B")
      ? `${connectedPlayers.length} / 6 connected. Waiting for a player on the opposing team.`
      : !isHost ? `${connectedPlayers.length} players in this room. The host will start the game for everyone.` : starting
        ? "Both players' original games are loading. Check the Players tab to verify this room."
        : `${connectedPlayers.length} players in this room. Start match when everyone is here.`;
    return;
  }
  if (snapshot.phase === "lobby") {
    const readyCount = connectedPlayers.filter(player => player.ready).length;
    const teamA = connectedPlayers.filter(player => player.team === "A").length;
    const teamB = connectedPlayers.filter(player => player.team === "B").length;
    const minimum = Math.max(1, Number(welcomeRaw?.config?.minPlayersPerTeam) || 1);
    $("lobby-status").textContent = teamA < minimum || teamB < minimum
      ? `One connected player on each team is enough for 1v1; up to three per side are supported.`
      : `${readyCount} / ${connectedPlayers.length} players ready. The match starts when everyone is ready.`;
  }
}

$("native-map-select").addEventListener("change", event => net?.selectMap(event.target.value));
$("native-round-infinite").addEventListener("change", event => {
  $("native-round-wins").disabled = event.target.checked;
});

$("ready-button").addEventListener("click", () => {
  if (nativeRuntime()) {
    if (!net) { $("lobby-status").textContent = "Not connected to the server."; return; }
    if (snapshot.phase === "playing" || snapshot.roundPhase === "loading") {
      bindNativeMatch();
      launchOriginalMatch();
      return;
    }
    const wins = $("native-round-wins"), infinite = $("native-round-infinite"), seconds = $("native-round-seconds");
    if (!infinite.checked && !wins.reportValidity() || !seconds.reportValidity()) return;
    net.requestStart({ roundWins: infinite.checked ? 0 : wins.valueAsNumber, roundSeconds: seconds.valueAsNumber,
      infiniteAbilities: $("native-infinite-abilities").checked });
    return;
  }
  const ready = !localPlayer()?.ready;
  if (!net?.setReady(ready)) $("lobby-status").textContent = "Not connected to the server.";
});

function updateHud() {
  const you = localPlayer();
  $("score-a").textContent = snapshot.scores?.A ?? 0;
  $("score-b").textContent = snapshot.scores?.B ?? 0;
  $("hud-name").textContent = you?.name || "YOU";
  $("hud-team").textContent = you?.team === "B" ? "DEFENDER" : "ATTACKER";
  $("health-value").textContent = you?.health === null || you?.health === undefined ? "—" : Math.ceil(you.health);
  $("health-fill").style.width = `${clamp((you?.health ?? 0) / (you?.maxHealth || 100) * 100, 0, 100)}%`;
  $("ammo-value").textContent = you?.ammo?.mag ?? "—";
  $("reserve-value").textContent = you?.reloading ? "RELOAD" : (you?.ammo?.reserve ?? "∞");
  const phase = snapshot.roundPhase || snapshot.phase;
  $("game-phase").textContent = ({ countdown: "READY", live: "LIVE", roundend: "ROUND END", matchend: "MATCH END" })[phase] || "LIVE";
  let roundLabel = snapshot.round ? `ROUND ${snapshot.round}` : "ASCENT";
  if (snapshot.timeLeft !== null && snapshot.timeLeft !== undefined) roundLabel = `${Math.max(0, Math.ceil(snapshot.timeLeft))}s · ${roundLabel}`;
  if (snapshot.matchWinner) roundLabel = `${snapshot.matchWinner === "A" ? "ATTACKERS" : "DEFENDERS"} WIN`;
  else if (snapshot.roundWinner) roundLabel = `${snapshot.roundWinner === "A" ? "ATTACKERS" : "DEFENDERS"} TAKE ROUND`;
  $("round-time").textContent = roundLabel;
  if (you && !you.alive) $("crosshair").style.opacity = ".25";
  else $("crosshair").style.opacity = "1";
}

function updateOverlays() {
  const playing = currentScreen === "game";
  const loading = playing && !mapReady;
  $("map-loading").hidden = !loading;
  if (loading) {
    $("map-loading-title").textContent = mapError ? "Map could not load" : "Loading map";
    $("map-loading-detail").textContent = mapError?.message || $("map-loading-detail").textContent;
    $("map-loading").querySelector(".spinner").hidden = !!mapError;
  }
  if (!playing || loading || disconnecting) { $("resume-overlay").hidden = true; return; }
  const you = localPlayer();
  if (!you?.alive) {
    $("resume-overlay").hidden = false;
    $("resume-button").disabled = true;
    $("resume-title").textContent = snapshot.roundPhase === "countdown" ? "Round starting" : "Eliminated";
    $("resume-detail").textContent = snapshot.roundPhase === "countdown" ? "Spawn positions are being prepared by the server." : "Watch the round result. You will respawn next round.";
    $("resume-overlay").querySelector(".step-label").textContent = snapshot.roundPhase === "countdown" ? "Ascent / countdown" : "Server-authoritative round";
  } else if (!locked()) {
    $("resume-overlay").hidden = false;
    $("resume-button").disabled = false;
    $("resume-title").textContent = "Click to resume";
    $("resume-detail").textContent = "Capture the mouse to return to Ascent. Escape releases it.";
    $("resume-overlay").querySelector(".step-label").textContent = "Pointer released";
  } else {
    $("resume-overlay").hidden = true;
  }
}

function requestLock() {
  if (!gameplayActive() || !mapReady || !localPlayer()?.alive || locked()) return;
  try {
    const result = canvas.requestPointerLock();
    if (result?.catch) result.catch(error => { $("resume-detail").textContent = error.message; });
  } catch (error) { $("resume-detail").textContent = error.message; }
}
$("resume-button").addEventListener("click", requestLock);
canvas.addEventListener("click", requestLock);
$("game").addEventListener("mousedown", event => {
  if (event.button !== 0 || event.target.closest("button")) return;
  if (!locked()) { requestLock(); return; }
  if (gameplayActive() && localPlayer()?.alive) controls.firing = true;
});
document.addEventListener("mouseup", event => { if (event.button === 0) controls.firing = false; });
document.addEventListener("pointerlockchange", () => { if (!locked()) releaseControls(true); updateOverlays(); });
document.addEventListener("mousemove", event => {
  if (!locked() || !gameplayActive()) return;
  // Only the retired direct-socket renderer uses this protocol conversion.
  if (nativeRuntime()) return;
  const sensitivity = .0015;
  controls.yaw = Math.atan2(Math.sin(controls.yaw + event.movementX * sensitivity), Math.cos(controls.yaw + event.movementX * sensitivity));
  controls.pitch = clamp(controls.pitch - event.movementY * sensitivity, -1.45, 1.45);
});
document.addEventListener("keydown", event => {
  if (!gameplayActive() || !locked() || /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
  if (["Space", "KeyW", "KeyA", "KeyS", "KeyD", "ShiftLeft", "ShiftRight", "KeyR"].includes(event.code)) event.preventDefault();
  controls.keys.add(event.code);
});
document.addEventListener("keyup", event => { controls.keys.delete(event.code); });
window.addEventListener("blur", () => releaseControls(true));
document.addEventListener("visibilitychange", () => { if (document.hidden) releaseControls(true); });

function releaseControls(notify) {
  controls.keys.clear(); controls.firing = false;
  $("crosshair").classList.remove("is-firing");
  if (notify && !nativeRuntime() && net?.connected) net.sendInput({ yaw: controls.yaw, pitch: controls.pitch, buttons: 0, break: true });
}

function addKill(event) {
  const name = (id, direct) => direct || snapshot.players.find(player => player.id === id)?.name || (id ? "Player" : "Ascent");
  const row = document.createElement("div"); row.className = "kill";
  const killer = document.createElement("span"); killer.className = "killer"; killer.textContent = name(event.killerId, event.killerName);
  const symbol = document.createElement("i"); symbol.textContent = "→";
  const victim = document.createElement("span"); victim.className = "victim"; victim.textContent = name(event.victimId, event.victimName);
  row.append(killer, symbol, victim);
  $("killfeed").prepend(row);
  while ($("killfeed").children.length > 5) $("killfeed").lastElementChild.remove();
  setTimeout(() => row.remove(), 6500);
}

function inputButtons() {
  if (nativeRuntime() || !gameplayActive() || !locked() || !localPlayer()?.alive || !["live", "playing", "play", "game"].includes(snapshot.roundPhase || "live")) return 0;
  let buttons = 0;
  if (controls.keys.has("KeyW")) buttons |= BUTTONS.FORWARD;
  if (controls.keys.has("KeyS")) buttons |= BUTTONS.BACK;
  if (controls.keys.has("KeyA")) buttons |= BUTTONS.LEFT;
  if (controls.keys.has("KeyD")) buttons |= BUTTONS.RIGHT;
  if (controls.keys.has("Space")) buttons |= BUTTONS.JUMP;
  if (controls.keys.has("ShiftLeft") || controls.keys.has("ShiftRight")) buttons |= BUTTONS.WALK;
  if (controls.keys.has("KeyR")) buttons |= BUTTONS.RELOAD;
  if (controls.firing) buttons |= BUTTONS.FIRE;
  return buttons;
}

function frame(now) {
  requestAnimationFrame(frame);
  if (nativeRuntime() || currentScreen !== "game") return;
  const input = { yaw: controls.yaw, pitch: controls.pitch, buttons: inputButtons() };
  // The local view updates every RAF; MultiplayerClient serializes the latest angles at <=20 Hz.
  const sentSeq = net?.sendInput(input) || 0;
  renderer?.setInput(input, sentSeq);
  renderer?.setLocalView(controls.yaw, controls.pitch);
  const you = localPlayer();
  const canFireVisual = locked() && controls.firing && you?.alive && !you?.reloading && you?.ammo?.mag !== 0 && snapshot.roundPhase === "live";
  $("crosshair").classList.toggle("is-firing", !!canFireVisual);
  // Responsive viewmodel cadence only. Authoritative server shots retain their own cadence and hits.
  if (canFireVisual && now - lastFirePulse >= FIRE_INTERVAL_MS) {
    renderer?.firePulse();
    lastFirePulse = now;
  } else if (!canFireVisual) lastFirePulse = 0;
  renderer?.render(now);
}
requestAnimationFrame(frame);
document.body.dataset.appReady = "true";
updateHud();
void resumeRoomLobby();
