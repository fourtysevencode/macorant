"use strict";

// Runs inside the game worker after patch.cjs injects this exact function source.
// Data only: no transport sockets, network evaluation, or arbitrary method dispatch.
function createNativePeerBridge(hooks) {
  const VERSION = 1, CHANNEL = "aim-native-peer-v1", ACTOR_PREFIX = "native-peer-";
  const STATE_INTERVAL_MS = 1000 / 30;
  let channel = null, scope = "", playerId = "", disposed = false;
  let outgoingStateSeq = 0, outgoingEventSeq = 0, lastStateAt = -Infinity, lastLocalTick = null, lifeId = 1, previousLocalAlive = null;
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
      weapon: value.weapon, weaponSkin: value.weaponSkin, look: value.look, ammo: value.ammo, lifeId: value.lifeId };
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
      preparedScenes++;
      return {
      ...scene,
      meta: { ...(scene.meta || {}), name: "Private Ascent · Multiplayer" },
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

  function applyPeer(peer) {
    if (!ensurePeer(peer.id, peer.lastState)) return;
    peer.lastApplied = hooks.applyPeerState(peer.actorId, peer.templateId, peer.lastState, peer.lastTick) !== false;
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
      if (previous && message.seq <= previous.seq) return;
      const state = nativeState(message.state);
      if (!state) { rejectedPeerStates++; return; }
      const peer = previous || { id: message.peerId, actorId: `${ACTOR_PREFIX}${message.peerId}`, templateId: "", seq: 0 };
      peers.set(message.peerId, peer); actorPeers.set(peer.actorId, message.peerId);
      peer.seq = message.seq; peer.lastState = state; peer.lastTick = message.tick;
      applyPeer(peer);
      return;
    }
    if (message.type === "peer-remove") {
      if (!safePlayer(message.peerId)) return;
      const peer = peers.get(message.peerId);
      if (peer) { hooks.removePeer(peer.actorId); peers.delete(peer.id); actorPeers.delete(peer.actorId); }
      return;
    }
    if (message.type === "local-combat" && message.playerId === playerId) {
      // Accepted claim from trusted native transport. Apply reported resulting
      // health only; this adapter never computes a new damage rule.
      if (finite(message.healthAfter, 1000) && message.healthAfter >= 0) hooks.applyLocalHealth(message.healthAfter);
    }
  }

  function rememberHealth(snapshot) {
    for (const actor of snapshot?.actors || []) {
      const peerId = actor.__nativePeerId || actorPeers.get(actor.id);
      if (!peerId) continue;
      actorPeers.set(actor.id, peerId); // Native runtime ids stay mapped across model recycling.
      recentHealth.set(actor.id, actor.health);
    }
  }

  function beforeStep(snapshot) { recentHealth.clear(); rememberHealth(snapshot); }

  function afterStep(snapshot, events) {
    if (!channel || !peers.size) return;
    for (const event of Array.isArray(events) ? events : []) {
      if (event?.kind !== "shot") continue;
      const actor = (snapshot.actors || []).find(item => item.id === event.hitActorId);
      const peerId = actor?.__nativePeerId || actorPeers.get(event.hitActorId);
      if (!peerId) continue;
      const before = recentHealth.get(event.hitActorId), after = actor?.health;
      if (!finite(after, 1000)) continue;
      const peer = peers.get(peerId);
      // Keep this original post-hit outcome until the victim's next native state,
      // rather than resurrecting it from the cached pre-shot pose on the next frame.
      if (peer?.lastState) peer.lastState = { ...peer.lastState, health: after, alive: actor.alive && after > 0 };
      post({ type: "combat-event", playerId, eventSeq: ++outgoingEventSeq, event: {
        kind: "native-shot", targetId: peerId,
        origin: copyVec(event.origin), direction: copyVec(event.direction),
        hitPart: event.hitPart ?? null, hitPoint: event.hitPoint ? copyVec(event.hitPoint) : null,
        healthAfter: after, damage: finite(before, 1000) && finite(after, 1000) ? Math.max(0, before - after) : null
      } });
    }
  }

  function frame(snapshot, now = performance.now()) {
    flush();
    if (!channel || !playerId || now - lastStateAt < STATE_INTERVAL_MS) return;
    const state = nativeState(hooks.localState());
    if (!state) return;
    lastStateAt = now;
    const tick = snapshot?.tick ?? null;
    if (lastLocalTick !== null && tick !== null && tick < lastLocalTick) lifeId++;
    if (previousLocalAlive === false && state.alive) lifeId++;
    lastLocalTick = tick; previousLocalAlive = state.alive; state.lifeId = lifeId;
    post({ type: "local-state", playerId, seq: ++outgoingStateSeq, tick, state });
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

  return { configure, prepareScene, receive, flush, beforeStep, afterStep, frame, dispose,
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
