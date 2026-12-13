/*
 * Ascent WebGL renderer. Map geometry, textures and baked lighting come from the actual game
 * through studio/detailed-map.js; map-data.js supplies its playable-area mask first. If those
 * local collision/mask requests fail, detailed-map's {id:'ascent',mask:null} form still renders
 * the full game map rather than replacing it with a made-up arena.
 *
 * Local prediction reuses multiplayer/shared/sim.js's actual _move routine and Arena collision at
 * 60 Hz. Snapshots reconcile to lastProcessedSeq and replay unacknowledged 20 Hz input commands;
 * only movement is predicted, never shooting or damage. If shared code cannot initialize, the
 * local camera uses each authority position immediately. Mouse look is never server-smoothed.
 * Remote transforms alone use a 100 ms interpolation buffer.
 */
import * as THREE from "../../studio/vendor/three.module.js";
import { loadDetailedMap } from "../../studio/detailed-map.js";
import { loadAscentMap } from "./gltf-map.mjs";
import { loadMap } from "../../studio/map-data.js";

const EYE_HEIGHT = 1.62; // metres above the server's canonical feet position
const REMOTE_DELAY = 100;
const TEAM = { A: 0xff4655, B: 0x2fe0c8 };
const clamp = THREE.MathUtils.clamp;
const lerpAngle = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

function mesh(geometry, material, parent, x = 0, y = 0, z = 0) {
  const object = new THREE.Mesh(geometry, material);
  object.position.set(x, y, z);
  parent.add(object);
  return object;
}

function box(parent, material, size, position) {
  return mesh(new THREE.BoxGeometry(...size), material, parent, ...position);
}

function standard(color, options = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: .72, metalness: .08, ...options });
}

function makeNameplate(player) {
  const canvas = document.createElement("canvas");
  canvas.width = 256; canvas.height = 64;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, depthTest: true });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(1.65, .4125, 1);
  sprite.position.y = 2.12;
  sprite.userData = { canvas, texture, signature: "" };
  updateNameplate(sprite, player);
  return sprite;
}

function updateNameplate(sprite, player) {
  const color = player.team === "B" ? "#2fe0c8" : "#ff6b77";
  const health = player.health === null ? "" : Math.max(0, Math.ceil(player.health));
  const signature = `${player.name}|${health}|${color}`;
  if (sprite.userData.signature === signature) return;
  sprite.userData.signature = signature;
  const { canvas, texture } = sprite.userData;
  const context = canvas.getContext("2d");
  context.clearRect(0, 0, 256, 64);
  context.fillStyle = "rgba(8,11,15,.78)";
  context.fillRect(28, 4, 200, 47);
  context.fillStyle = color;
  context.fillRect(28, 51, 200, 3);
  if (health !== "") { context.fillStyle = "#272d39"; context.fillRect(28, 56, 200, 3); context.fillStyle = color; context.fillRect(28, 56, 200 * clamp(health / (player.maxHealth || 100), 0, 1), 3); }
  context.fillStyle = "#f4f5f7";
  context.font = "600 23px Bahnschrift, Segoe UI, sans-serif";
  context.textAlign = "center"; context.textBaseline = "middle";
  const name = player.name.length > 20 ? `${player.name.slice(0, 19)}…` : player.name;
  context.fillText(name, 128, 27, 182);
  texture.needsUpdate = true;
}

function makeCharacter(player) {
  const group = new THREE.Group();
  group.name = `player-${player.id}`;
  const color = TEAM[player.team] ?? 0xb9c2cb;
  const armor = standard(0x252d37, { roughness: .82 });
  const fabric = standard(0x12171e, { roughness: 1 });
  const skin = standard(0xb98670, { roughness: .9 });
  const accent = standard(color, { emissive: color, emissiveIntensity: .12 });
  const dark = standard(0x10141a, { metalness: .35, roughness: .55 });

  // Feet sit at group origin. The readable silhouette is deliberately simple, not a fake agent.
  for (const side of [-1, 1]) {
    mesh(new THREE.CapsuleGeometry(.115, .45, 3, 7), fabric, group, side * .14, .48, 0);
    const boot = box(group, dark, [.23, .18, .35], [side * .14, .10, -.045]);
    boot.rotation.y = side * .035;
  }
  mesh(new THREE.CapsuleGeometry(.255, .43, 4, 10), armor, group, 0, 1.08, 0);
  box(group, accent, [.54, .08, .34], [0, 1.19, 0]);
  box(group, fabric, [.34, .33, .10], [0, .99, -.235]);
  for (const side of [-1, 1]) {
    const arm = mesh(new THREE.CapsuleGeometry(.085, .42, 3, 7), armor, group, side * .33, 1.12, -.13);
    arm.rotation.x = -.72; arm.rotation.z = side * -.12;
    mesh(new THREE.SphereGeometry(.088, 8, 6), fabric, group, side * .33, .94, -.33);
  }
  mesh(new THREE.SphereGeometry(.205, 14, 10), skin, group, 0, 1.68, 0);
  mesh(new THREE.SphereGeometry(.209, 14, 8, 0, Math.PI * 2, 0, Math.PI * .48), fabric, group, 0, 1.70, 0);
  box(group, accent, [.27, .035, .025], [0, 1.70, -.184]);
  const rifle = box(group, dark, [.105, .12, .53], [.14, 1.06, -.46]);
  rifle.rotation.x = -.08;
  box(group, dark, [.06, .17, .11], [.14, .94, -.39]).rotation.x = -.2;
  const plate = makeNameplate(player);
  group.add(plate);
  group.userData.plate = plate;
  group.userData.characterSignature = "";
  return group;
}

function disposeObject(root) {
  const geometries = new Set(), materials = new Set(), textures = new Set();
  root.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    const list = object.material ? (Array.isArray(object.material) ? object.material : [object.material]) : [];
    for (const material of list) { materials.add(material); if (material.map) textures.add(material.map); }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const texture of textures) texture.dispose();
  for (const material of materials) material.dispose();
}

function makeWeapon() {
  const root = new THREE.Group();
  const body = standard(0x252b32, { metalness: .72, roughness: .31 });
  const dark = standard(0x0c1015, { metalness: .42, roughness: .5 });
  const red = standard(0xaa2532, { metalness: .42, roughness: .38 });
  const grip = standard(0x17191e, { roughness: .94 });
  box(root, body, [.14, .15, .49], [0, 0, -.04]);
  box(root, red, [.147, .048, .32], [0, .046, -.06]);
  box(root, dark, [.117, .115, .28], [0, -.003, -.405]);
  const barrel = mesh(new THREE.CylinderGeometry(.021, .025, .42, 10), body, root, 0, .015, -.70);
  barrel.rotation.x = Math.PI / 2;
  const muzzle = mesh(new THREE.CylinderGeometry(.032, .032, .09, 10), dark, root, 0, .015, -.91);
  muzzle.rotation.x = Math.PI / 2;
  box(root, dark, [.105, .13, .23], [0, -.015, .31]).rotation.x = -.12;
  const handGrip = box(root, grip, [.10, .25, .12], [0, -.17, .065]);
  handGrip.rotation.x = -.25;
  const mag = box(root, dark, [.095, .26, .15], [0, -.17, -.16]);
  mag.rotation.x = .15;
  box(root, dark, [.043, .045, .17], [0, .118, -.08]);
  box(root, body, [.018, .075, .035], [0, .113, -.46]);
  const flashMaterial = new THREE.MeshBasicMaterial({ color: 0xffc177, transparent: true, opacity: .9, depthWrite: false });
  const flash = mesh(new THREE.SphereGeometry(.055, 7, 5), flashMaterial, root, 0, .015, -.98);
  flash.visible = false;
  root.userData.flash = flash;
  root.position.set(.28, -.245, -.49);
  root.rotation.set(-.035, -.035, 0);
  return root;
}

function bufferSample(buffer, now) {
  const newest = buffer[buffer.length - 1];
  if (!newest) return null;
  if (buffer.length === 1) return newest;
  const target = now - REMOTE_DELAY;
  let older = buffer[0], newer = newest;
  for (let index = 0; index < buffer.length - 1; index++) {
    if (buffer[index].time <= target && buffer[index + 1].time >= target) {
      older = buffer[index]; newer = buffer[index + 1]; break;
    }
    if (target < buffer[0].time) { older = newer = buffer[0]; break; }
    if (target > newest.time) { older = newer = newest; break; }
  }
  const span = newer.time - older.time;
  const t = older === newer || span <= 0 ? 1 : clamp((target - older.time) / span, 0, 1);
  return {
    time: target,
    position: {
      x: THREE.MathUtils.lerp(older.position.x, newer.position.x, t),
      y: THREE.MathUtils.lerp(older.position.y, newer.position.y, t),
      z: THREE.MathUtils.lerp(older.position.z, newer.position.z, t),
    },
    yaw: lerpAngle(older.yaw, newer.yaw, t),
    pitch: lerpAngle(older.pitch, newer.pitch, t),
  };
}

async function loadMapForStandalonePage(studioMap) {
  const href = location.href;
  const state = history.state;
  const originalPush = history.pushState, originalReplace = history.replaceState;
  const guard = original => function (data, title, url) {
    // The game's embedded router redirects unknown paths to /aim while its map
    // module is imported. This page has no Vue router; retain its own URL only.
    if (new URL(url || href, href).href === href) return original.call(history, data, title, url);
  };
  history.pushState = guard(originalPush);
  history.replaceState = guard(originalReplace);
  try { return await loadDetailedMap(studioMap); }
  finally {
    history.pushState = originalPush;
    history.replaceState = originalReplace;
    if (location.href !== href) originalReplace.call(history, state, "", href);
  }
}

export function createRenderer(canvas, { onProgress = () => {} } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setClearColor(0x07090c);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.autoClear = false;

  const scene = new THREE.Scene();
  scene.fog = null; // the game map's own materials already include its lighting/fog setup
  const camera = new THREE.PerspectiveCamera(76, 1, .035, 600);
  camera.rotation.order = "YXZ";
  camera.position.set(0, 18, 35);
  camera.lookAt(0, 0, 0);
  scene.add(new THREE.HemisphereLight(0xdfe6ee, 0x354254, 1.8));
  scene.add(new THREE.AmbientLight(0xffffff, .55));
  const sun = new THREE.DirectionalLight(0xffffff, 1.35);
  sun.position.set(30, 60, 20);
  scene.add(sun);

  const mapRoot = new THREE.Group();
  const actors = new THREE.Group();
  scene.add(mapRoot, actors);
  const remotes = new Map();
  const buffers = new Map();

  const weaponScene = new THREE.Scene();
  const weaponCamera = new THREE.PerspectiveCamera(62, 1, .01, 8);
  const spectatePosition = new THREE.Vector3();
  const spectateTarget = new THREE.Vector3();
  weaponScene.add(new THREE.HemisphereLight(0xe8edf4, 0x15181e, 2.1));
  const weaponLight = new THREE.DirectionalLight(0xffffff, 2.25);
  weaponLight.position.set(-2, 3, 4);
  weaponScene.add(weaponLight);
  const weapon = makeWeapon();
  weaponScene.add(weapon);

  let loaded = false;
  let loading = null;
  let movementSim = null;
  let predicted = null;
  let predictionAccumulator = 0;
  let previousTick = null;
  let currentInput = { yaw: 0, pitch: 0, buttons: 0 };
  let inputHistory = [];
  const jsonCache = new Map();
  let disposed = false;
  let snapshot = null;
  let localId = "";
  let localPlayer = null;
  let view = { yaw: 0, pitch: 0 };
  let lastFrame = performance.now();
  let recoil = 0;
  let flashTime = 0;

  function resize() {
    if (disposed) return;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    renderer.setSize(width, height, false);
    camera.aspect = width / height; camera.updateProjectionMatrix();
    weaponCamera.aspect = width / height; weaponCamera.updateProjectionMatrix();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  function fetchJson(url) {
    if (!jsonCache.has(url)) jsonCache.set(url, fetch(url).then(response => {
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      return response.json();
    }));
    return jsonCache.get(url);
  }

  async function initializePrediction() {
    const shared = globalThis.OpenAimMultiplayer;
    if (!shared?.arena || !shared?.sim) throw new Error("Shared arena/sim UMD modules are unavailable");
    const collision = await fetchJson("/aim-maps/ascent.collision.json");
    // Movement collision must match the server exactly; shots use a separate server-side grid.
    const movementSets = collision.walkSets || ["pawn"];
    const triangles = shared.arena.extractTriangles(collision, movementSets, () => true);
    const navTriangles = shared.arena.extractTriangles(collision, ["gameplay"], primitive => /navmesh/i.test(primitive.name));
    if (!triangles.length || !navTriangles.length) throw new Error("Ascent has no prediction collision");
    const arena = new shared.arena.Arena({ map: shared.arena.ASCENT_MAP, triangles, navTriangles });
    movementSim = new shared.sim.Simulation({ arena });
    movementSim.addPlayer({ id: "local-prediction", name: "Prediction" });
    predicted = movementSim.getPlayer("local-prediction");
  }

  function copyAuthority(player) {
    if (!predicted || !player?.position) return;
    predicted.position = { ...player.position };
    predicted.velocity = player.velocity ? { ...player.velocity } : { x: 0, y: 0, z: 0 };
    predicted.yaw = player.yaw;
    predicted.pitch = player.pitch;
    predicted.grounded = player.grounded;
    predicted.buttons = 0;
    predicted.connected = true;
    predicted.alive = player.alive;
    predicted.health = player.health;
    predictionAccumulator = 0;
  }

  function applyPredictionInput(input, ticks = 1) {
    if (!predicted || !movementSim) return;
    predicted.yaw = input.yaw;
    predicted.pitch = input.pitch;
    predicted.buttons = input.buttons;
    for (let tick = 0; tick < ticks; tick++) movementSim._move(predicted, 1 / 60);
  }

  function reconcilePrediction(player) {
    if (!predicted || !player?.position) return;
    if (!player.alive || player.ack === null || player.ack < 0) {
      inputHistory = [];
      copyAuthority(player);
      return;
    }
    const pending = inputHistory.filter(command => command.seq > player.ack);
    copyAuthority(player);
    const now = performance.now();
    for (let index = 0; index < pending.length; index++) {
      const command = pending[index];
      const end = pending[index + 1]?.time ?? now;
      const ticks = clamp(Math.round((end - command.time) / (1000 / 60)), 1, 6);
      applyPredictionInput(command, ticks);
    }
    inputHistory = pending;
  }

  async function load() {
    if (loaded) return;
    if (loading) return loading;
    loading = (async () => {
      onProgress("Loading Ascent geometry and raw PBR materials…");
      let group;
      try {
        group = await loadAscentMap(renderer, { onProgress });
      } catch (error) {
        console.warn("Direct Ascent GLB path failed; trying the game's map path:", error);
        let studioMap;
        try { studioMap = await loadMap("ascent", fetchJson); }
        catch (maskError) {
          console.warn("Multiplayer map mask unavailable; using the full game map:", maskError);
          studioMap = { id: "ascent", mask: null };
        }
        group = await loadMapForStandalonePage(studioMap);
      }
      if (disposed) return;
      try { await initializePrediction(); }
      catch (error) { console.warn("Exact shared movement prediction unavailable; using immediate authority positions:", error); }
      mapRoot.add(group);
      onProgress("Preparing map shaders…");
      let start = performance.now();
      for (const child of group.children) {
        if (disposed) return;
        try { renderer.compile(child, camera, scene); } catch (error) { console.warn("Map shader compile:", error); break; }
        if (performance.now() - start > 8) { await new Promise(requestAnimationFrame); start = performance.now(); }
      }
      try { await renderer.compileAsync(group, camera, scene); } catch (error) { console.warn("Async map shader compile:", error); }
      // Upload each map mesh/texture behind the loading screen, in frame-sized batches.
      onProgress("Uploading textures to the GPU…");
      const target = new THREE.WebGLRenderTarget(1, 1);
      target.texture.colorSpace = renderer.outputColorSpace;
      const pieces = [...group.children];
      for (const piece of pieces) piece.visible = false;
      start = performance.now();
      try {
        for (const piece of pieces) {
          if (disposed) return;
          const culled = piece.frustumCulled;
          piece.visible = true; piece.frustumCulled = false;
          renderer.setRenderTarget(target);
          renderer.clear();
          renderer.render(scene, camera);
          renderer.setRenderTarget(null);
          piece.visible = false; piece.frustumCulled = culled;
          if (performance.now() - start > 8) { await new Promise(requestAnimationFrame); start = performance.now(); }
        }
      } finally {
        renderer.setRenderTarget(null);
        target.dispose();
        for (const piece of pieces) piece.visible = true;
      }
      loaded = true;
      onProgress("Ascent ready.");
    })().catch(error => {
      loading = null;
      mapRoot.clear();
      throw error;
    });
    return loading;
  }

  function setSnapshot(next, you, receivedAt = performance.now()) {
    const restarted = !!next && next.tick !== null && previousTick !== null && next.tick < previousTick;
    if (restarted) { buffers.clear(); inputHistory = []; }
    previousTick = next?.tick ?? previousTick;
    snapshot = next;
    localId = you || localId;
    localPlayer = next?.players.find(player => player.id === localId) || null;
    if (localPlayer?.position) {
      if (restarted) copyAuthority(localPlayer);
      else reconcilePrediction(localPlayer);
    }
    if (!next) return;
    const seen = new Set();
    for (const player of next.players) {
      if (!player.id || player.id === localId || !player.position) continue;
      seen.add(player.id);
      let remote = remotes.get(player.id);
      if (!remote) {
        remote = makeCharacter(player);
        remotes.set(player.id, remote);
        actors.add(remote);
      }
      remote.visible = player.alive;
      updateNameplate(remote.userData.plate, player);
      const entry = { time: receivedAt, position: player.position, yaw: player.yaw, pitch: player.pitch };
      const history = buffers.get(player.id) || [];
      history.push(entry);
      while (history.length > 30 || (history.length > 2 && history[0].time < receivedAt - 1500)) history.shift();
      buffers.set(player.id, history);
      if (history.length === 1) {
        remote.position.set(player.position.x, player.position.y, player.position.z);
        remote.rotation.y = -player.yaw;
      }
    }
    for (const [id, remote] of remotes) if (!seen.has(id)) {
      actors.remove(remote); remotes.delete(id); buffers.delete(id); disposeObject(remote);
    }
  }

  function clear() {
    snapshot = null; localPlayer = null; localId = "";
    inputHistory = []; predictionAccumulator = 0; previousTick = null;
    if (predicted) predicted.alive = false;
    buffers.clear();
    for (const remote of remotes.values()) { actors.remove(remote); disposeObject(remote); }
    remotes.clear();
    weapon.visible = false;
  }

  function render(now = performance.now()) {
    if (disposed || !loaded) return;
    const delta = Math.min(.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    localPlayer = snapshot?.players.find(player => player.id === localId) || null;
    const liveRound = snapshot?.phase === "playing" && ["live", "playing", "play", "game", ""].includes(snapshot?.roundPhase || "");
    if (predicted?.alive && localPlayer?.alive && liveRound) {
      predictionAccumulator += Math.min(delta, .1);
      let steps = 0;
      while (predictionAccumulator >= 1 / 60 && steps++ < 6) {
        applyPredictionInput(currentInput);
        predictionAccumulator -= 1 / 60;
      }
    }
    const cameraFeet = predicted && localPlayer?.alive ? predicted.position : localPlayer?.position;
    const spectating = localPlayer?.position && !localPlayer.alive && ["live", "roundend"].includes(snapshot?.roundPhase);
    if (spectating) {
      const teammate = snapshot.players.find(player => player.id !== localId && player.team === localPlayer.team && player.connected && player.alive && player.position);
      const anchor = teammate?.position || localPlayer.position;
      const yaw = teammate?.yaw ?? localPlayer.yaw;
      const distance = teammate ? 4.5 : 0;
      spectatePosition.set(anchor.x - Math.sin(yaw) * distance, anchor.y + (teammate ? 2.8 : 3.8), anchor.z + Math.cos(yaw) * distance);
      spectateTarget.set(anchor.x, anchor.y + 1.15, anchor.z);
      camera.position.lerp(spectatePosition, 1 - Math.exp(-delta * 4.5));
      camera.lookAt(spectateTarget);
    } else if (cameraFeet) {
      camera.position.set(cameraFeet.x, cameraFeet.y + EYE_HEIGHT, cameraFeet.z);
      // Server yaw +π/2 faces +x; Three's positive Y rotation would face -x, hence the sign flip.
      camera.rotation.set(view.pitch, -view.yaw, 0, "YXZ");
    }
    for (const [id, remote] of remotes) {
      const player = snapshot?.players.find(item => item.id === id);
      if (player) remote.visible = player.alive;
      const sample = bufferSample(buffers.get(id) || [], now);
      if (!sample) continue;
      remote.position.set(sample.position.x, sample.position.y, sample.position.z);
      remote.rotation.y = -sample.yaw;
    }

    recoil = Math.max(0, recoil - delta * 9.5);
    flashTime = Math.max(0, flashTime - delta);
    const movingBob = localPlayer?.alive ? Math.sin(now * .0016) * .0018 : 0;
    weapon.position.set(.28 + movingBob, -.245 - recoil * .026, -.49 + recoil * .075);
    weapon.rotation.set(-.035 + recoil * .11, -.035, recoil * -.025);
    weapon.userData.flash.visible = flashTime > 0;
    weapon.visible = liveRound && !!localPlayer?.position && localPlayer.alive;

    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(scene, camera);
    if (weapon.visible) {
      renderer.clearDepth();
      renderer.render(weaponScene, weaponCamera);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    clear();
    // detailed-map.js owns cached game geometry/materials; intentionally do not dispose that group.
    disposeObject(weapon);
    renderer.dispose();
  }

  return {
    load,
    render,
    resize,
    clear,
    setSnapshot,
    dispose,
    setInput(input, sentSeq = 0) {
      currentInput = { yaw: input.yaw, pitch: input.pitch, buttons: input.buttons | 0 };
      if (sentSeq > 0) {
        inputHistory.push({ ...currentInput, seq: sentSeq, time: performance.now() });
        if (inputHistory.length > 120) inputHistory.shift();
      }
    },
    setLocalView(yaw, pitch) { view = { yaw, pitch }; },
    firePulse() { recoil = 1; flashTime = .045; },
    get loaded() { return loaded; },
    get hasLocalSpawn() { return !!localPlayer?.position; },
    get localPlayer() { return localPlayer; },
    get canvas() { return canvas; },
  };
}
