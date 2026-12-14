const object = value => value && typeof value === "object" ? value : null;

export function serverPlayers(snapshot) {
  return Array.isArray(object(snapshot)?.players) ? snapshot.players.filter(object) : [];
}

/** Render only roster data received from the server. No guessed alive/readiness values. */
export function renderPlayerList(container, welcome, snapshot) {
  const players = serverPlayers(snapshot);
  const signature = JSON.stringify([welcome?.playerId, players.map(p => [p.id, p.name, p.team, p.connected, p.ready, p.host, p.alive, p.kills, p.deaths, p.assists, p.ping]),
    snapshot?.roundPhase, snapshot?.scores]);
  if (container.dataset.roster === signature) return;
  container.dataset.roster = signature;
  container.replaceChildren();
  const header = document.createElement("header");
  const matchActive = ["live", "countdown", "roundend", "matchend"].includes(snapshot?.roundPhase);
  const title = document.createElement("strong"); title.textContent = matchActive
    ? `Attackers ${snapshot.scores.A} – ${snapshot.scores.B} Defenders`
    : `Players · ${players.filter(p => p.connected).length} / 6`;
  const room = document.createElement("code"); room.textContent = `Room ${welcome?.room || welcome?.roomId || welcome?.scope || "—"}`;
  header.append(title, room); container.append(header);
  if (!players.length) {
    const pending = document.createElement("p"); pending.textContent = "Waiting for the server roster…"; container.append(pending); return;
  }
  const columns = document.createElement("div"); columns.className = "player-list-columns";
  for (const label of ["Player", "Team", "Status", "K", "D", "A", "Ping"]) { const el = document.createElement("span"); el.textContent = label; columns.append(el); }
  container.append(columns);
  for (const player of [...players].sort((a,b) => a.team.localeCompare(b.team) || b.kills - a.kills || a.deaths - b.deaths)) {
    const row = document.createElement("div"); row.className = "server-player";
    if (player.id === welcome?.playerId) row.classList.add("is-local");
    const name = document.createElement("strong"); name.textContent = player.name || "Unnamed player";
    if (player.id === welcome?.playerId) name.textContent += " (you)";
    if (player.host || welcome?.host && player.id === welcome?.playerId) name.textContent += " · host";
    const team = document.createElement("span");
    team.textContent = player.team === "A" ? "Attacker" : player.team === "B" ? "Defender" : "Unassigned";
    const state = document.createElement("span");
    state.textContent = player.connected === false ? "Disconnected" : matchActive ? (player.alive ? "Alive" : "Out") : player.ready === true ? "Ready" : "Connected";
    row.append(name, team, state);
    for (const value of [player.kills, player.deaths, player.assists, player.ping == null ? "—" : `${player.ping} ms`]) {
      const cell = document.createElement("span");
      cell.textContent = value ?? 0;
      row.append(cell);
    }
    container.append(row);
  }
}

/**
 * Small companion room panel; this is not a replacement game HUD. The original
 * native TrainLayer, controls, models, map and HUD remain owned by the original game.
 */
export function mountNativePlayers(room, parent = document.body) {
  if (!room || parent.querySelector(".native-room-players")) return;
  const panel = document.createElement("section"); panel.className = "native-room-players";
  panel.setAttribute("aria-label", "Private room players");
  const tab = document.createElement("button"); tab.type = "button"; tab.className = "native-players-tab";
  tab.textContent = "Scoreboard"; tab.setAttribute("aria-label", "Show or hide room players"); tab.setAttribute("aria-expanded", "false");
  tab.title = "Room players · press Tab";
  const list = document.createElement("div"); list.className = "native-player-list"; list.hidden = true;
  const status = document.createElement("div"); status.className = "native-match-status";
  const feed = document.createElement("div"); feed.className = "native-match-feed"; feed.setAttribute("aria-live", "polite");
  const postgame = document.createElement("section"); postgame.className = "native-postgame"; postgame.hidden = true;
  postgame.setAttribute("role", "dialog"); postgame.setAttribute("aria-modal", "true"); postgame.setAttribute("aria-labelledby", "native-result-title");
  postgame.tabIndex = -1;
  const resultTitle = document.createElement("p"); resultTitle.className = "native-result-eyebrow"; resultTitle.textContent = "MATCH COMPLETE";
  const result = document.createElement("h1"); result.id = "native-result-title";
  const finalScore = document.createElement("strong"); finalScore.className = "native-final-score";
  const connection = document.createElement("p"); connection.className = "native-result-connection";
  const results = document.createElement("div"); results.className = "native-result-players";
  const actions = document.createElement("div"); actions.className = "native-result-actions";
  const rematch = document.createElement("button"); rematch.className = "native-result-primary";
  rematch.type = "button"; rematch.textContent = "Play again"; rematch.hidden = true;
  rematch.addEventListener("click", () => room.requestStart());
  const leave = document.createElement("button"); leave.className = "native-result-secondary"; leave.type = "button"; leave.textContent = "Leave room";
  leave.addEventListener("click", async () => {
    leave.disabled = true;
    const hosted = room.welcome?.host === true || room.snapshot?.players.some(player => player.id === room.welcome?.playerId && player.host);
    room.close();
    try {
      sessionStorage.removeItem("openaim.multiplayer.native-binding");
      sessionStorage.removeItem("openaim.multiplayer.original-native-launch");
    } catch (_) {}
    // A host leaving also closes its Electron-hosted process. Guests only leave their seat.
    if (hosted) try { await globalThis.__aimDesktop?.multiplayer?.stop?.(); } catch (_) {}
    location.assign("/multiplayer/");
  });
  actions.append(rematch, leave);
  postgame.append(resultTitle, result, finalScore, connection, results, actions);
  panel.append(status, feed, tab, list, postgame); parent.append(panel);
  tab.addEventListener("click", () => {
    list.hidden = !list.hidden;
    tab.setAttribute("aria-expanded", String(!list.hidden));
    paint();
  });
  let lastElimination = 0;
  const feedEntries = new Map();
  let wasPostgame = false;
  const paint = () => {
    const snapshot = room.snapshot;
    const self = snapshot?.players.find(player => player.id === room.welcome?.playerId);
    if (snapshot && self) {
      const { scores, round, roundPhase, timeLeft, roundWinner, matchWinner } = snapshot;
      const time = Math.ceil(timeLeft ?? 0);
      const clock = `${Math.floor(time / 60)}:${String(time % 60).padStart(2, "0")}`;
      const remaining = team => snapshot.players.filter(p => p.team === team && p.alive && p.connected).length;
      const outcome = winner => !winner ? "Draw" : winner === self.team ? "Victory" : "Defeat";
      const isPostgame = roundPhase === "matchend";
      let label = "";
      if (roundPhase === "live") label = self.alive ? `${clock} · ${self.health} HP · ${remaining("A")}v${remaining("B")}` : `${clock} · Eliminated`;
      if (roundPhase === "countdown") label = `Round starts in ${time}`;
      if (roundPhase === "roundend") label = `${outcome(roundWinner)} · Next round in ${time}s`;
      if (roundPhase === "matchend") label = `Match ${outcome(matchWinner).toLowerCase()}`;
      if (roundPhase === "loading") label = "Waiting for players to load";
      const limit = snapshot.roundsToWin === 0 ? " · Infinite rounds" : "";
      const headline = `${scores.A} – ${scores.B}${round ? ` · Round ${round}` : ""}${limit}${label ? ` · ${label}` : ""}`;
      if (status.textContent !== headline) status.textContent = headline;
      postgame.hidden = !isPostgame;
      panel.classList.toggle("is-postgame", isPostgame);
      if (isPostgame && !wasPostgame) {
        document.exitPointerLock?.();
        list.hidden = true;
        postgame.focus();
      }
      wasPostgame = isPostgame;
      rematch.hidden = !isPostgame || !self.host;
      if (isPostgame) {
        result.textContent = matchWinner === "A" ? "Attackers win" : matchWinner === "B" ? "Defenders win" : "Match drawn";
        finalScore.textContent = `${scores.A} — ${scores.B}`;
        connection.textContent = self.host ? `You are still in Room ${room.welcome?.room || room.welcome?.roomId || room.welcome?.scope}. Start a rematch or leave the room.` : "You are still in the room. Waiting for the host to start a rematch, or leave to return to the main menu.";
        results.replaceChildren();
        for (const player of [...snapshot.players].sort((a, b) => a.team.localeCompare(b.team) || b.kills - a.kills || a.deaths - b.deaths)) {
          const row = document.createElement("div"); row.className = "native-result-player";
          if (player.id === self.id) row.classList.add("is-local");
          const name = document.createElement("strong"); name.textContent = `${player.name || "Unnamed player"}${player.id === self.id ? " (you)" : ""}`;
          row.append(name);
          for (const value of [player.team === "A" ? "ATK" : "DEF", player.kills ?? 0, player.deaths ?? 0, player.assists ?? 0]) {
            const cell = document.createElement("span"); cell.textContent = value; row.append(cell);
          }
          results.append(row);
        }
      }
      for (const elimination of snapshot.events || []) {
        if (!Number.isSafeInteger(elimination?.id) || elimination.id <= lastElimination) continue;
        lastElimination = elimination.id;
        feedEntries.set(elimination.id, { elimination, seenAt: Date.now() });
      }
      const now = Date.now();
      for (const [id, entry] of feedEntries) if (now - entry.seenAt > 6000) feedEntries.delete(id);
      feed.replaceChildren(...[...feedEntries.values()].slice(-4).reverse().map(({ elimination }) => {
        const entry = document.createElement("div"); entry.className = "native-feed-entry";
        const attacker = document.createElement("strong"); attacker.textContent = elimination.attacker;
        const weapon = document.createElement("span"); weapon.textContent = elimination.melee || elimination.weapon === "melee" ? "KNIFE" : (elimination.weapon || "ELIMINATION").toUpperCase();
        const victim = document.createElement("strong"); victim.textContent = elimination.victim;
        entry.append(attacker, weapon, victim); return entry;
      }));
    }
    if (!list.hidden) renderPlayerList(list, room.welcome, snapshot);
  };
  panel.paintPlayers = paint;
  paint();
  const held = event => {
    if (event.key !== "Tab" || event.target?.closest?.("input, textarea, [contenteditable]") || !postgame.hidden) return;
    event.preventDefault(); event.stopPropagation();
    list.hidden = event.type === "keyup" || !document.hasFocus();
    tab.setAttribute("aria-expanded", String(!list.hidden));
    if (!list.hidden) paint();
  };
  window.addEventListener("keydown", held, true);
  window.addEventListener("keyup", held, true);
  window.addEventListener("blur", () => {
    list.hidden = true;
    tab.setAttribute("aria-expanded", "false");
  });
  return panel;
}

const style = document.createElement("style");
style.textContent = `
.native-room-players { position: fixed; z-index: 2147483000; top: 104px; right: 24px; color: #eceff4; font: 13px system-ui, sans-serif; }
.native-players-tab { border: 1px solid #414856; padding: 9px 17px; background: #141822ee; color: inherit; font: inherit; cursor: pointer; }
.native-player-list { margin-top: 8px; min-width: 340px; padding: 14px; border: 1px solid #414856; background: #11151bef; }
.native-player-list header { display: flex; justify-content: space-between; margin-bottom: 13px; gap: 25px; }
.native-player-list code { color: #90d8d1; }
.native-player-list .player-list-columns, .native-player-list .server-player { display: grid; grid-template-columns: minmax(115px,1fr) 65px 85px repeat(3,20px) 46px; gap: 8px; }
.native-player-list .player-list-columns { color: #a5acb8; font-size: 10px; text-transform: uppercase; }
.native-player-list .server-player { padding: 8px 0; border-top: 1px solid #414856; }
.native-player-list .server-player span { color: #a5acb8; }
.native-match-status, .native-match-feed:not(:empty) { background: #11151bef; padding: 8px 12px; margin-bottom: 4px; }
.native-room-players button[hidden], .native-postgame[hidden] { display: none; }
body.aim-native-match [data-role="hud-scoreboard"] { visibility: hidden; }
body.aim-native-loading { background: #0b1017; }
body.aim-native-loading > :not(.native-loading-gate):not(.native-room-players) { display: none !important; }
body.aim-native-match .al-scene-brief { display: none !important; }
.native-player-list .is-local > strong { color: #90d8d1; }
.native-match-feed { display: grid; gap: 4px; margin-bottom: 8px; }
.native-match-feed:not(:empty) { padding: 0; background: transparent; }
.native-feed-entry { display: grid; grid-template-columns: minmax(80px,1fr) auto minmax(80px,1fr); align-items: center; gap: 10px; padding: 9px 12px; background: #11151bef; border-left: 2px solid #90d8d1; }
.native-feed-entry strong:last-child { text-align: right; }
.native-feed-entry span { color: #ff7784; font-size: 10px; letter-spacing: .08em; }
.native-postgame { position: fixed; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; box-sizing: border-box; padding: 48px 24px; background: #0b1017f5; text-align: center; }
.native-result-eyebrow { color: #90d8d1; font-size: 12px; letter-spacing: .18em; }
.native-postgame h1 { margin: 8px 0 4px; font-size: clamp(34px,5vw,64px); font-weight: 650; }
.native-final-score { font-size: 42px; letter-spacing: .08em; }
.native-result-connection { max-width: 560px; color: #a5acb8; line-height: 1.6; }
.native-result-players { width: min(620px,100%); margin: 18px 0 24px; }
.native-result-player { display: grid; grid-template-columns: 1fr 55px repeat(3,50px); gap: 10px; padding: 12px; border-top: 1px solid #414856; text-align: left; }
.native-result-player span { color: #a5acb8; text-align: center; }
.native-result-player.is-local > strong { color: #90d8d1; }
.native-result-actions { display: flex; gap: 12px; }
.native-result-primary, .native-result-secondary { min-width: 150px; padding: 12px 20px; border: 1px solid #90d8d1; color: #eceff4; font: 600 14px system-ui,sans-serif; cursor: pointer; }
.native-result-primary { background: #28635f; }
.native-result-secondary { background: #141822; border-color: #59616e; }
.native-room-players.is-postgame > .native-match-status, .native-room-players.is-postgame > .native-players-tab, .native-room-players.is-postgame > .native-match-feed, .native-room-players.is-postgame > .native-player-list { display: none; }
`;
document.head.append(style);
