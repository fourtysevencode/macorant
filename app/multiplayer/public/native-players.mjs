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
  const health = document.createElement("div"); health.className = "native-health"; health.hidden = true;
  const hp = document.createElement("strong");
  const healthUnit = document.createElement("span"); healthUnit.textContent = "HP";
  const healthBar = document.createElement("div"); healthBar.className = "native-health-bar";
  const healthFill = document.createElement("div"); healthBar.append(healthFill);
  health.append(hp, healthUnit, healthBar);
  const countdown = document.createElement("div"); countdown.className = "native-countdown"; countdown.hidden = true;
  const roundLabel = document.createElement("span");
  const countdownBeat = document.createElement("div"); countdownBeat.className = "native-countdown-beat";
  countdown.append(roundLabel, countdownBeat);
  const roundWin = document.createElement("div"); roundWin.className = "native-round-win"; roundWin.hidden = true;
  roundWin.setAttribute("role", "status"); roundWin.textContent = "You won";
  const death = document.createElement("div"); death.className = "native-death"; death.hidden = true;
  death.setAttribute("role", "alert");
  const deathText = document.createElement("strong"); deathText.textContent = "You died";
  death.append(deathText);
  const feed = document.createElement("div"); feed.className = "native-match-feed"; feed.setAttribute("aria-live", "polite");
  const postgame = document.createElement("section"); postgame.className = "native-postgame"; postgame.hidden = true;
  postgame.setAttribute("role", "dialog"); postgame.setAttribute("aria-modal", "true"); postgame.setAttribute("aria-labelledby", "native-result-title");
  postgame.tabIndex = -1;
  const resultTitle = document.createElement("p"); resultTitle.className = "native-result-eyebrow"; resultTitle.textContent = "MATCH COMPLETE";
  const result = document.createElement("h1"); result.id = "native-result-title";
  const finalScore = document.createElement("strong"); finalScore.className = "native-final-score";
  const connection = document.createElement("p"); connection.className = "native-result-connection";
  const results = document.createElement("div"); results.className = "native-result-players";
  const end = document.createElement("button"); end.className = "al-pause-act native-end-match";
  end.type = "button"; end.textContent = "End match";
  end.addEventListener("click", () => room.returnToLobby());
  let canEnd = false;
  const mountEnd = () => {
    if (!canEnd) { if (end.isConnected) end.remove(); return; }
    if (end.isConnected) return;
    document.querySelector(".al-pause-acts, .al-pause-lite-acts")?.append(end);
  };
  const pauseObserver = new MutationObserver(mountEnd);
  pauseObserver.observe(parent, { childList: true, subtree: true });
  window.addEventListener("pagehide", () => pauseObserver.disconnect(), { once: true });
  postgame.append(resultTitle, result, finalScore, connection, results);
  panel.append(status, feed, tab, list, health, countdown, roundWin, death, postgame); parent.append(panel);
  tab.addEventListener("click", () => {
    list.hidden = !list.hidden;
    tab.setAttribute("aria-expanded", String(!list.hidden));
    paint();
  });
  let lastElimination = 0;
  const feedEntries = new Map();
  let wasPostgame = false;
  let feedSignature = "";
  let previousPhase, previousLife, previousPlayer, previousDeaths, countdownKey, countdownTimer, deathTimer;
  function renderBeat(key, label, text, go = false) {
    if (countdownKey === key) return;
    countdownKey = key;
    roundLabel.textContent = label;
    const number = document.createElement("strong");
    number.textContent = text;
    countdownBeat.replaceChildren(number);
    countdown.classList.toggle("is-live", go);
    countdown.hidden = false;
  }
  const paint = () => {
    const snapshot = room.snapshot;
    const self = snapshot?.players.find(player => player.id === room.welcome?.playerId);
    if (snapshot && self) {
      const { scores, round, roundPhase, timeLeft, roundWinner, matchWinner } = snapshot;
      const time = Math.ceil(timeLeft ?? 0);
      const clock = `${Math.floor(time / 60)}:${String(time % 60).padStart(2, "0")}`;
      const remaining = team => snapshot.players.filter(p => p.team === team && p.alive && p.connected).length;
      const outcome = winner => !winner ? "Draw" : winner === self.team ? "Victory" : "Defeat";
      const life = self.native?.lifeId ?? round;
      if (previousLife !== life || previousPlayer !== self.id || self.alive) {
        death.hidden = true;
        clearTimeout(deathTimer);
      }
      if (previousPlayer === self.id && previousLife === life && self.deaths > previousDeaths && !self.alive) {
        death.hidden = false;
        clearTimeout(deathTimer);
        deathTimer = setTimeout(() => { death.hidden = true; }, 1375);
      }
      previousLife = life;
      previousPlayer = self.id;
      previousDeaths = self.deaths;
      if (roundPhase === "countdown") {
        const digit = Math.max(1, time);
        renderBeat(`${life}:${digit}`, `Round ${round}`, String(digit));
      } else if (roundPhase === "live" && previousPhase === "countdown") {
        renderBeat(`${life}:live`, "", "Round live", true);
        clearTimeout(countdownTimer);
        countdownTimer = setTimeout(() => { countdown.hidden = true; }, 625);
      } else if (roundPhase !== "live") {
        countdown.hidden = true;
        countdownKey = null;
        clearTimeout(countdownTimer);
      }
      previousPhase = roundPhase;
      const isPostgame = roundPhase === "matchend";
      const betweenRounds = roundPhase === "roundend" && !matchWinner;
      const wonRound = betweenRounds && !!roundWinner && roundWinner === self.team;
      roundWin.hidden = !wonRound;
      const hostControls = self.host && !matchWinner && ["live", "countdown", "roundend"].includes(roundPhase);
      if (canEnd !== hostControls) { canEnd = hostControls; mountEnd(); }
      health.hidden = !["live", "countdown", "roundend"].includes(roundPhase);
      if (!health.hidden) {
        const value = Math.max(0, Math.ceil(self.health ?? 0));
        const max = self.maxHealth || 100;
        const fill = `scaleX(${Math.min(1, value / max)})`;
        if (hp.textContent !== String(value)) hp.textContent = String(value);
        if (healthFill.style.transform !== fill) healthFill.style.transform = fill;
        health.classList.toggle("is-low", value <= max * 0.25);
      }
      let label = "";
      if (roundPhase === "live") label = self.alive ? `${clock} · ${remaining("A")}v${remaining("B")}` : `${clock} · Eliminated`;
      if (betweenRounds) label = `${wonRound ? "" : `${outcome(roundWinner)} · `}Next round in ${time}s`;
      if (roundPhase === "matchend") label = `Match ${outcome(matchWinner).toLowerCase()}`;
      if (roundPhase === "loading") label = "Waiting for players to load";
      const limit = snapshot.roundsToWin === 0 ? " · Infinite rounds" : "";
      const headline = `${scores.A} – ${scores.B}${round ? ` · Round ${round}` : ""}${limit}${label ? ` · ${label}` : ""}`;
      if (status.textContent !== headline) status.textContent = headline;
      postgame.hidden = !isPostgame;
      panel.classList.toggle("is-postgame", isPostgame);
      if (isPostgame && !wasPostgame) {
        document.exitPointerLock?.();
        death.hidden = true;
        clearTimeout(deathTimer);
        list.hidden = true;
        postgame.focus();
      }
      wasPostgame = isPostgame;
      if (isPostgame) {
        const teamResult = matchWinner === "A" ? "Attackers win" : matchWinner === "B" ? "Defenders win" : "Match drawn";
        const won = matchWinner === self.team;
        postgame.classList.toggle("is-winner", won);
        const heading = won ? "You won" : teamResult;
        if (result.textContent !== heading) {
          resultTitle.textContent = won ? teamResult : "Match complete";
          result.textContent = heading;
        }
        finalScore.textContent = `${scores.A} — ${scores.B}`;
        const seconds = Math.max(1, time);
        const returning = `Returning to lobby in ${seconds}${seconds === 1 ? " second" : " seconds"}`;
        if (connection.textContent !== returning) connection.textContent = returning;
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
      const shown = [...feedEntries.keys()].slice(-4).reverse();
      const nextFeed = shown.join(",");
      if (nextFeed !== feedSignature) {
        feedSignature = nextFeed;
        feed.replaceChildren(...shown.map(id => {
          const { elimination } = feedEntries.get(id);
          const entry = document.createElement("div"); entry.className = "native-feed-entry";
          const attacker = document.createElement("strong"); attacker.textContent = elimination.attacker;
          const weapon = document.createElement("span"); weapon.textContent = elimination.melee || elimination.weapon === "melee" ? "KNIFE" : (elimination.weapon || "ELIMINATION").toUpperCase();
          const victim = document.createElement("strong"); victim.textContent = elimination.victim;
          entry.append(attacker, weapon, victim); return entry;
        }));
      }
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

const stylesheet = document.createElement("link");
stylesheet.rel = "stylesheet";
stylesheet.href = "/multiplayer/native-ui.css";
document.head.append(stylesheet);
