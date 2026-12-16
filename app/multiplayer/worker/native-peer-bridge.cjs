"use strict";

// Runs inside the game worker after patch.cjs injects this exact function source.
// Data only: no transport sockets, network evaluation, or arbitrary method dispatch.
function createNativePeerBridge(hooks, codec = require("../public/native-kit.js")()) {
  const VERSION = 1, CHANNEL = "aim-native-peer-v1", ACTOR_PREFIX = "native-peer-";
  const STATE_INTERVAL_MS = 1000 / 30;
  let channel = null, scope = "", playerId = "", disposed = false;
  let outgoingStateSeq = 0, outgoingEventSeq = 0, lastStateAt = -Infinity;
  let lastSpotAt = -Infinity;
  let match = null, appliedRound = 0, reloading = false;
  let recentLocalHealth = 100, healing = 0, lastHealingTick = 0, deathUntil = 0;
  const peers = new Map(), actorPeers = new Map();
  const recentHealth = new Map();
  let rejectedConfigurations = 0, rejectedPeerStates = 0, preparedScenes = 0;
  const finite = (value, limit) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;
  const vector = value => value && finite(value.x, 2048) && finite(value.y, 2048) && finite(value.z, 2048)
    ? { x: value.x, y: value.y, z: value.z } : null;
  const label = (value, max, nonempty) => typeof value === "string" && value.length <= max && (!nonempty || value.length > 0) && /^[A-Za-z0-9_+:.@/-]*$/.test(value);
  const validScope = value => label(value, 64, true) && /^[A-Za-z0-9_-]+$/.test(value);
  const safePlayer = value => label(value, 64, true) && /^[A-Za-z0-9_-]+$/.test(value);
  const copyVec = value => ({ x: value.x, y: value.y, z: value.z });

  function nativeState(value) {
    if (!value) return null;
    const position = vector(value.position), velocity = value.velocity && finite(value.velocity.x, 256) && finite(value.velocity.y, 256) && finite(value.velocity.z, 256) ? copyVec(value.velocity) : null;
    if (!position || !velocity || !finite(value.yaw, Math.PI * 32) || !finite(value.pitch, 1.6) ||
      typeof value.alive !== "boolean" || !finite(value.health, 1000) || value.health < 0 ||
      typeof value.grounded !== "boolean" || typeof value.running !== "boolean" ||
      !(typeof value.crouch === "boolean" || finite(value.crouch, 1) && value.crouch >= 0) ||
      !label(value.weapon, 64, true) || !label(value.weaponSkin, 96, false) || !label(value.look, 64, true) ||
      !(value.ammo === null || Number.isSafeInteger(value.ammo) && value.ammo >= 0 && value.ammo <= 10000) ||
      !(value.lifeId === undefined || Number.isSafeInteger(value.lifeId) && value.lifeId >= 0)) return null;
    return { position, velocity, yaw: value.yaw, pitch: value.pitch, alive: value.alive, health: value.health,
      grounded: value.grounded, crouch: value.crouch, running: value.running,
      weapon: value.weapon, weaponSkin: value.weaponSkin, look: value.look, ammo: value.ammo, lifeId: value.lifeId,
      ...(value.kit && { kit: codec.read(value.kit, value.look) }) };
  }

  function modelKey(peerId, state) {
    // Changing templateId also makes Uf recycle the original agent/weapon model.
    return `${ACTOR_PREFIX}${peerId}:${state.look}:${state.weapon}`;
  }

  function descriptor(peerId, state) {
    return {
      id: modelKey(peerId, state), name: `Multiplayer ${peerId}`,
      body: { shape: "humanoid", headSize: 1, bodyWidth: .44, bodyHeight: 0, look: state.look, weapon: state.weapon },
      health: state.health,
      // No shooter/path/AI behavior: transport poses remain authoritative while
      // every collision volume, rig and weapon is created by the original factories.
      behaviors: [{ kind: "respawn", mode: "never", delay: [0, 0] }]
    };
  }

  function post(message) {
    if (!disposed && channel && scope) channel.postMessage({ ...message, v: VERSION, scope });
  }

  function prepareScene(scene) {
    const additions = [], spawners = [];
    // A rebuilt stage owns a new template registry. Reinstall each live peer once.
    for (const peer of peers.values()) peer.templateId = "";
    for (const peer of peers.values()) if (peer.lastState) {
      const template = { ...descriptor(peer.id, peer.lastState), id: peer.actorId };
      additions.push(template);
      spawners.push({ id: `native-spawn-${peer.actorId}`, kind: "fixed", actorTemplateId: peer.actorId,
        position: { ...peer.lastState.position }, size: { x: 0, y: 0, z: 0 },
        faceTarget: false, maxAlive: 1, spawnDelay: [0, 0], name: "Multiplayer peer"
      });
    }
    // Ordinary trainer scenes are unchanged. A configured multiplayer room creates
    // its real peer actors through the native spawner, model and collider pipeline.
    if (scope) {
      invalidateRound();
      preparedScenes++;
      return {
      ...scene,
      playerSpawn: hooks.spawnOverride?.() || scene.playerSpawn,
      actors: additions, spawners, dispatchers: []
      };
    }
    return scene;
  }

  function configure(value) {
    if (!validScope(value?.scope) || !safePlayer(value?.playerId)) { rejectedConfigurations++; return; }
    if (scope === value.scope && playerId === value.playerId) {
      post({ type: "worker-ready", playerId });
      return;
    }
    scope = value.scope; playerId = value.playerId;
    if (!channel) {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = event => receive(event.data);
    }
    post({ type: "worker-ready", playerId });
    flush();
  }

  function ensurePeer(peerId, state) {
    let peer = peers.get(peerId);
    if (!peer) {
      peer = { id: peerId, actorId: `${ACTOR_PREFIX}${peerId}`, templateId: "", lastState: null };
      peers.set(peerId, peer); actorPeers.set(peer.actorId, peerId);
    }
    if (peer.templateId && peer.look === state.look && peer.weapon === state.weapon) return true;
    peer.ensureAttempts = (peer.ensureAttempts || 0) + 1;
    const templateId = modelKey(peerId, state);
    if (!hooks.ensurePeer(peerId, peer.actorId, templateId, descriptor(peerId, state), state)) return false;
    peer.look = state.look; peer.weapon = state.weapon;
    peer.templateId = templateId;
    return true;
  }

  function peerPose(peer) {
    const state = peer.lastState, previous = peer.previousState;
    if (!previous || previous.lifeId !== state.lifeId ||
        Math.hypot(state.position.x - previous.position.x, state.position.y - previous.position.y,
          state.position.z - previous.position.z) > 3) return state;
    const t = Math.max(0, Math.min(1, (performance.now() - peer.receivedAt) / STATE_INTERVAL_MS));
    if (t === 1) return state;
    const lerp = (a, b) => a + (b - a) * t;
    const turn = state.yaw - previous.yaw;
    return { ...state, position: {
      x: lerp(previous.position.x, state.position.x),
      y: lerp(previous.position.y, state.position.y),
      z: lerp(previous.position.z, state.position.z)
    }, yaw: previous.yaw + Math.atan2(Math.sin(turn), Math.cos(turn)) * t,
    pitch: lerp(previous.pitch, state.pitch) };
  }

  function applyPeer(peer) {
    if (!ensurePeer(peer.id, peer.lastState)) return;
    const state = { ...peerPose(peer), kitElapsed: Math.max(0, performance.now() - (peer.kitAt ?? performance.now())) / 1000 };
    peer.lastApplied = hooks.applyPeerState(peer.actorId, peer.templateId, state, peer.lastTick) !== false;
    // Simulation replacement can race scene preparation. Retry on the next frame.
    if (!peer.lastApplied) peer.templateId = "";
  }

  function flush() {
    if (disposed || !peers.size) return;
    for (const peer of peers.values()) if (peer.lastState) applyPeer(peer);
  }

  function receive(message) {
    if (disposed || message?.v !== VERSION) return;
    if (message.type === "configure") { configure(message); return; }
    if (!scope || message.scope !== scope) return;
    if (message.type === "peer-state") {
      if (!safePlayer(message.peerId) || message.peerId === playerId || !Number.isSafeInteger(message.seq) || message.seq < 1) { rejectedPeerStates++; return; }
      const previous = peers.get(message.peerId);
      if (previous && (message.seq < previous.seq || message.seq === previous.seq && !message.authoritative)) return;
      const state = nativeState(message.state);
      if (!state) { rejectedPeerStates++; return; }
      const peer = previous || { id: message.peerId, actorId: `${ACTOR_PREFIX}${message.peerId}`, templateId: "", seq: 0 };
      peers.set(message.peerId, peer); actorPeers.set(peer.actorId, message.peerId);
      if (message.authoritative && message.seq !== peer.seq) {
        peer.previousState = peer.lastState;
        peer.receivedAt = performance.now();
      }
      if (message.seq !== peer.seq) peer.kitAt = performance.now();
      peer.seq = message.seq; peer.lastState = state; peer.lastTick = message.tick; peer.team = message.team;
      applyPeer(peer);
      hooks.stateChanged?.();
      return;
    }
    if (message.type === "peer-remove") {
      if (!safePlayer(message.peerId)) return;
      const peer = peers.get(message.peerId);
      if (peer) { hooks.removePeer(peer.actorId); peers.delete(peer.id); actorPeers.delete(peer.actorId); }
      hooks.stateChanged?.();
      return;
    }
    if (message.type === "match-state" && Number.isSafeInteger(message.round) &&
        finite(message.health, 1000) && Number.isFinite(message.seconds)) {
      const sameLife = match?.round === message.round;
      const lost = sameLife ? Math.max(0, match.health - message.health) : 0;
      const damage = sameLife && message.damageSeq !== match.damageSeq ? lost : 0;
      if (lost > 0 && message.health === 0) deathUntil = performance.now() + 280;
      if (sameLife && message.shieldSpent != null && message.shieldSpent !== match.shieldSpent) hooks.absorbShield?.(message.shieldSpent);
      const changed = !sameLife || match.health !== message.health;
      match = message;
      if (changed && match.round === appliedRound && match.round > 0) hooks.applyLocalHealth(match.health, damage);
      return;
    }
    if (message.type === "peer-action" && message.round === match?.round) {
      const peer = peers.get(message.peerId);
      if (!peer || !Number.isSafeInteger(message.eventSeq) || message.eventSeq <= (peer.eventSeq ?? 0)) return;
      peer.eventSeq = message.eventSeq;
      if (["native-shot", "native-melee", "native-reload"].includes(message.kind)) hooks.peerAction?.(peer.actorId, message.kind);
      const from = vector(message.origin);
      const gun = codec.gun(message.weapon);
      if (from && ["native-shot", "native-footstep", "native-reload"].includes(message.kind)) {
        hooks.peerAudio?.(message.kind, from, gun, message.landing === true, peer.lastState?.kit?.ms === 1);
      }
      const direction = vector(message.direction);
      if (message.kind === "native-shot" && gun && from && direction) {
        const pellets = Array.isArray(message.pellets) ? message.pellets.slice(0, 16) : [];
        for (const trace of pellets.length ? pellets : [message]) {
          const heading = vector(trace?.direction);
          if (heading) hooks.peerTracer?.(gun, from, heading, vector(trace.hitPoint), peer.actorId);
        }
      }
    }
  }

  function actorPlayerId(actor) {
    const id = actor?.__nativePeerId;
    if (id && actorPeers.has(id)) return actorPeers.get(id);
    return safePlayer(id) && peers.has(id) ? id : actorPeers.get(actor?.id);
  }

  function rememberHealth(snapshot) {
    for (const actor of snapshot?.actors || []) {
      const peerId = actorPlayerId(actor);
      if (!peerId) continue;
      actorPeers.set(actor.id, peerId);
      recentHealth.set(actor.id, actor.health);
    }
  }

  function beforeStep(snapshot, health) {
    recentHealth.clear(); rememberHealth(snapshot);
    if (finite(health, 1000)) recentLocalHealth = health;
  }

  function report(kind, fields = {}) {
    if (!match || !canPlay()) return;
    const shotSeq = ++outgoingEventSeq;
    post({ type: "combat-event", playerId, eventSeq: shotSeq, event: { kind, round: match.round, shotSeq, ...fields } });
  }

  function afterStep(snapshot, events) {
    if (!channel || !match || !canPlay()) return;
    const reloadStarted = snapshot.reloadSince != null && !reloading;
    reloading = snapshot.reloadSince != null;
    if (reloadStarted) {
      const weapon = codec.gun(hooks.currentWeapon?.());
      report("native-reload", weapon ? { weapon } : {});
    }
    const affected = new Set();
    for (const event of Array.isArray(events) ? events : []) {
      if (!["shot", "melee"].includes(event?.kind)) continue;
      const shot = { kind: event.kind === "melee" ? "native-melee" : "native-shot",
        round: match.round, shotSeq: ++outgoingEventSeq };
      const actor = (snapshot.actors || []).find(item => item.id === event.hitActorId);
      const peerId = actorPlayerId(actor) || actorPeers.get(event.hitActorId);
      const before = recentHealth.get(event.hitActorId), after = actor?.health;
      if (peerId && finite(before, 1000) && finite(after, 1000)) {
        affected.add(peerId);
        shot.targetId = peerId;
        shot.damage = Math.max(0, before - after);
        if (shot.damage === 0 && (event.isoShieldHit || peers.get(peerId)?.lastState?.kit?.shield != null)) shot.shieldHit = true;
        // Aim simulation can process another hit before the room snapshot returns.
        const peer = peers.get(peerId);
        if (peer?.lastState) peer.lastState = { ...peer.lastState, health: Math.max(0, after), alive: after > 0 };
      }
      if (event.origin) shot.origin = copyVec(event.origin);
      if (event.direction || event.dir) shot.direction = copyVec(event.direction || event.dir);
      if (event.hitPoint) shot.hitPoint = copyVec(event.hitPoint);
      if (Array.isArray(event.pellets)) {
        shot.pellets = event.pellets.slice(0, 16).flatMap(pellet => {
          const direction = vector(pellet.direction);
          return direction ? [{ direction, hitPoint: vector(pellet.hitPoint) }] : [];
        });
      }
      if (event.hitPart) shot.hitPart = event.hitPart;
      const weapon = codec.gun(event.weapon ?? hooks.currentWeapon?.() ?? snapshot.player?.weapon);
      if (weapon) shot.weapon = weapon;
      if (event.heavy) shot.heavy = true;
      if (event.backstab) shot.backstab = true;
      post({ type: "combat-event", playerId, eventSeq: shot.shotSeq, event: shot });
    }
    const blast = (events || []).find(event => ["razeRocketBoom", "razeSatchelBoom"].includes(event.kind));
    if (blast) for (const actor of snapshot.actors || []) {
      const peerId = actorPlayerId(actor), before = recentHealth.get(actor.id);
      if (!peerId || affected.has(peerId) || !finite(before, 1000)) continue;
      const shieldHit = events.some(event => event.kind === "isoBotShieldBreak" && event.actorId === actor.id);
      const damage = Math.max(0, before - actor.health);
      if (!damage && !shieldHit) continue;
      report("native-kit-hit", { targetId: peerId, damage,
        ability: blast.kind, origin: copyVec(blast.position), ...(shieldHit && { shieldHit }) });
      const peer = peers.get(peerId);
      peer.lastState = { ...peer.lastState, health: actor.health, alive: actor.alive };
    }
    const health = snapshot.player?.health;
    if (snapshot.reyna && finite(health, 150) && health > 0) {
      healing += health - recentLocalHealth;
      if (Math.abs(healing) > .01 && snapshot.tick - lastHealingTick >= 13) {
        report("native-reyna-health", { delta: Math.max(-8, Math.min(8, healing)) });
        healing = 0;
        lastHealingTick = snapshot.tick;
      }
    } else healing = 0;
  }

  function reportFall() {
    if (!match || !canPlay()) return;
    const shotSeq = ++outgoingEventSeq;
    post({ type: "combat-event", playerId, eventSeq: shotSeq,
      event: { kind: "native-fall", round: match.round, shotSeq } });
  }

  function invalidateRound() { appliedRound = 0; }

  function syncRound(reset) {
    if (!match?.round || appliedRound === match.round) return;
    reset();
    reloading = false;
    healing = lastHealingTick = deathUntil = 0;
    appliedRound = match.round;
    hooks.applyLocalHealth(match.health);
    flush();
  }

  function spectatorPose(player) {
    if (match?.phase !== "live" || match.health > 0 || performance.now() < deathUntil) return null;
    const peer = [...peers.values()].find(peer => peer.team === match.team && peer.lastState?.alive);
    if (!peer) return null;
    const pose = peerPose(peer), crouchAmount = Number(pose.crouch) || 0;
    return { ...player, position: { ...pose.position,
      x: pose.position.x + .35 * Math.sin(pose.yaw),
      z: pose.position.z + .35 * Math.cos(pose.yaw),
      y: pose.position.y + .5 }, yaw: pose.yaw, pitch: pose.pitch, crouchAmount };
  }

  function canPlay() { return !scope || match?.phase === "live" && match.health > 0; }

  function frame(snapshot, now = performance.now(), applyPeers = true) {
    if (applyPeers) flush();
    if (!channel || !playerId || now - lastStateAt < STATE_INTERVAL_MS) return;
    if (match?.round && match.round !== appliedRound) return;
    const state = nativeState(hooks.localState());
    if (!state) return;
    lastStateAt = now;
    const tick = snapshot?.tick ?? null;
    state.lifeId = match?.round ?? 0;
    post({ type: "local-state", playerId, seq: ++outgoingStateSeq, tick, state });
    if (!canPlay() || !hooks.canSeePeer || now - lastSpotAt < 100) return;
    lastSpotAt = now;
    for (const actor of snapshot?.actors || []) {
      const peer = peers.get(actorPlayerId(actor));
      if (peer?.team && peer.team !== match.team && peer.lastState?.lifeId === match.round &&
          actor.alive && actor.visible && hooks.canSeePeer(actor, snapshot)) {
        report("native-spot", { targetId: peer.id });
      }
    }
  }

  function disposeChannel() {
    if (channel) { channel.onmessage = null; channel.close(); }
    channel = null; scope = ""; playerId = "";
  }

  function dispose() {
    if (disposed) return;
    for (const peer of peers.values()) hooks.removePeer(peer.actorId);
    peers.clear(); actorPeers.clear(); recentHealth.clear();
    disposed = true; disposeChannel();
  }

  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = event => receive(event.data);

  return { configure, prepareScene, receive, flush, beforeStep, afterStep, frame, dispose, syncRound, invalidateRound, canPlay, spectatorPose, reportFall,
    armor() { return match?.armor ?? { kind: null, points: 0, regenerating: false }; },
    infiniteAbilities() { return match?.infiniteAbilities === true; },
    equipArmor(armor) {
      if (!match || match.health <= 0 || !["countdown", "live"].includes(match.phase) || match.damageSeq > 0) return false;
      post({ type: "equip-armor", playerId, armor, round: match.round });
      return true;
    },
    reportFootstep(position, landing) { report("native-footstep", { origin: copyVec(position), landing }); },
    get started() { return match?.phase === "live" && appliedRound > 0; },
    get seconds() { return match?.seconds; },
    // Bounded diagnostics only: no native engine objects or payload retention.
    inspect() { return { disposed, rejectedConfigurations, rejectedPeerStates, preparedScenes,
      peers: [...peers.values()].map(peer => ({ peerId: peer.id,
        seq: peer.seq || 0, tick: peer.lastTick ?? null, ensureAttempts: peer.ensureAttempts || 0,
        templateReady: !!peer.templateId, actorId: peer.actorId,
        health: peer.lastState?.health ?? null, alive: peer.lastState?.alive ?? null,
        applied: peer.lastApplied === true })) }; },
    get scope() { return scope; }, get peerCount() { return peers.size; },
    _actorPrefix: ACTOR_PREFIX };
}

module.exports = { createNativePeerBridge };
