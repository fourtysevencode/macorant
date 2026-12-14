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
  const title = document.createElement("strong"); title.textContent = snapshot?.phase === "playing"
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
    state.textContent = player.connected === false ? "Disconnected" : snapshot?.phase === "playing" ? (player.alive ? "Alive" : "Out") : player.ready === true ? "Ready" : "Connected";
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
  tab.title = "Room players · press Esc to release the mouse";
  const list = document.createElement("div"); list.className = "native-player-list"; list.hidden = true;
  const status = document.createElement("div"); status.className = "native-match-status";
  const feed = document.createElement("div"); feed.className = "native-match-feed";
  const rematch = document.createElement("button"); rematch.className = "native-players-tab";
  rematch.type = "button"; rematch.textContent = "Play again"; rematch.hidden = true;
  rematch.addEventListener("click", () => room.requestStart());
  panel.append(status, feed, tab, rematch, list); parent.append(panel);
  tab.addEventListener("click", () => {
    list.hidden = !list.hidden;
    tab.setAttribute("aria-expanded", String(!list.hidden));
    paint();
  });
  let lastElimination, hideFeed;
  const paint = () => {
    const snapshot = room.snapshot;
    const self = snapshot?.players.find(player => player.id === room.welcome?.playerId);
    if (snapshot && self) {
      const { scores, round, roundPhase, timeLeft, roundWinner, matchWinner } = snapshot;
      const time = Math.ceil(timeLeft ?? 0);
      const clock = `${Math.floor(time / 60)}:${String(time % 60).padStart(2, "0")}`;
      const remaining = team => snapshot.players.filter(p => p.team === team && p.alive && p.connected).length;
      const result = winner => !winner ? "Draw" : winner === self.team ? "Victory" : "Defeat";
      let label = "";
      if (roundPhase === "live") label = self.alive ? `${clock} · ${self.health} HP · ${remaining("A")}v${remaining("B")}` : `${clock} · Eliminated`;
      if (roundPhase === "countdown") label = `Round starts in ${time}`;
      if (roundPhase === "roundend") label = `${result(roundWinner)} · Next round in ${time}s`;
      if (roundPhase === "matchend") label = `Match ${result(matchWinner).toLowerCase()}`;
      if (roundPhase === "loading") label = "Waiting for players to load";
      const headline = `${scores.A} – ${scores.B}${round ? ` · Round ${round}` : ""}${label ? ` · ${label}` : ""}`;
      if (status.textContent !== headline) status.textContent = headline;
      rematch.hidden = roundPhase !== "matchend" || !self.host;
      const elimination = snapshot.events.at(-1);
      if (elimination?.id !== lastElimination) {
        lastElimination = elimination?.id;
        clearTimeout(hideFeed);
        feed.textContent = elimination ? `${elimination.attacker} eliminated ${elimination.victim}` : "";
        hideFeed = setTimeout(() => { feed.textContent = ""; }, 4500);
      }
    }
    if (!list.hidden) renderPlayerList(list, room.welcome, snapshot);
  };
  panel.paintPlayers = paint;
  paint();
  const held = event => {
    if (event.key !== "Tab" || event.target?.closest?.("input, textarea, [contenteditable]")) return;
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
.native-room-players button[hidden] { display: none; }
body.aim-native-match [data-role="hud-scoreboard"] { visibility: hidden; }
.native-player-list .is-local > strong { color: #90d8d1; }
`;
document.head.append(style);
