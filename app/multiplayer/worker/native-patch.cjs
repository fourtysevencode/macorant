"use strict";

// Local source transforms only. worker-test-main.cjs can call these on the two
// known bundle inputs before compilation; network data never becomes source.
const { createNativePeerBridge } = require("./native-peer-bridge.cjs");

function replaceOnce(source, from, to, marker) {
  const count = source.split(from).length - 1;
  if (count !== 1) throw new Error(`native multiplayer patch ${marker}: expected one match, found ${count}`);
  return source.replace(from, to);
}

const SIMULATION_HOOK = `
,nativeBeforeStep(bridge){bridge.beforeStep({actors:iA});},nativeEnsurePeerActor(id,template,state){
 // The spawner uses the stable player ID. Presentation uses the current model ID.
 bA.set(template.id,template);
 if(!bA.has(id))bA.set(id,{...template,id});
 if(iA.some(c=>c.__nativePeerId===id||c.templateId===id))return true;
 const existing=pg.find(c=>c.id==='native-spawn-'+id);
 const node=existing||{id:'native-spawn-'+id,kind:'fixed',actorTemplateId:id,
  position:state?{x:state.position.x,y:state.position.y,z:state.position.z}:{x:0,y:0,z:0},
  size:{x:0,y:0,z:0},maxAlive:1,spawnDelay:[0,0],faceTarget:false,name:'Multiplayer peer'};
 const fork=sD.get(node.id)||Ug.fork(pg.length+1);
 if(!existing)pg.push(node);
 sD.set(node.id,fork);cD.set(node.id,uE(node,fork));
 // Run the native spawn path immediately for peers arriving after scene preparation.
 const spawned=jE({collision:t.pawn,node,runtime:cD.get(node.id),template:bA.get(id),actors:iA,ctx:aE(U),rng:fork,nextId:()=>++MD});
 iA.push(...spawned);
 return true;
},nativeApplyPeerState(id,templateId,state){
 const actor=iA.find(c=>c.__nativePeerId===id)||iA.find(c=>c.templateId===id);if(!actor)return false;
 actor.__nativePeerId=id;actor.templateId=templateId;
 if(actor.__nativeLifeId!==state.lifeId){actor.__nativeLifeId=state.lifeId;actor.bornTick=U;delete actor.killedTick;}
 actor.position={x:state.position.x,y:state.position.y,z:state.position.z};actor.offset={x:0,y:0,z:0};
 actor.velocity={x:state.velocity.x,y:state.velocity.z};actor.verticalVelocity=state.velocity.y;
 // Player camera points down local -Z. The humanoid faces local +Z.
 actor.facingYaw=Math.atan2(-Math.sin(state.yaw),-Math.cos(state.yaw));
 actor.facingPitch=Math.max(-Math.PI/3,Math.min(Math.PI/3,state.pitch));
 const speed=Math.hypot(state.velocity.x,state.velocity.z);
 actor.moving=speed>.05;actor.running=state.running;actor.grounded=state.grounded;
 if(actor.moving)actor.moveDir=g8(null,state.velocity.x,state.velocity.z,actor.facingYaw);
 else delete actor.moveDir;
 const air=actor.behavior?.airAnim;
 let phase=state.grounded?(air?.phase===1||air?.phase===2||air?.phase===3&&U-air.at<Math.ceil(.35/AA)?3:0)
  :(state.velocity.y>0?1:2);
 const at=air?.phase===phase?air.at:U;
 actor.behavior.airAnim={phase,at,t:(U-at)*AA};
 const action=actor.__nativeAction;
 if(action){
  const age=(U-action.at)*AA;
  if(action.kind==='native-shot'&&age<.14)actor.facingPitch-=.16*(1-age/.14);
  if(action.kind==='native-reload'&&age<.75)actor.facingPitch+=.20*Math.sin(Math.PI*age/.75);
 }
 actor.behavior=Object.assign({},actor.behavior,{studioCrouch:{amount:typeof state.crouch==='number'?state.crouch:state.crouch?1:0}});
 const wasAlive=actor.alive;actor.health=state.health;actor.alive=state.alive&&state.health>0;actor.visible=actor.alive;
 if(wasAlive&&!actor.alive)actor.killedTick=U;
 return true;
},nativeRemovePeerActor(id){const actor=iA.find(c=>c.__nativePeerId===id)||iA.find(c=>c.templateId===id);if(actor){actor.alive=false;actor.visible=false;}},
nativePeerAction(id,kind){const actor=iA.find(c=>c.__nativePeerId===id);if(actor)actor.__nativeAction={at:U,kind};},
nativeResetLocalSpawn(spawn){if(spawn){pE(n,spawn);n.yaw=spawn.yaw;n.pitch=0;}},
nativeAdvancePresentation(){U++;},nativeApplyLocalHealth(health){n.health=health;}`;

function patchSimulation(source) {
  // nf(): small typed methods share the actual n/iA/bA simulation state.
  source = replaceOnce(source, "saveState(){aimLoadout.store(zg(),Cg);",
    SIMULATION_HOOK.slice(2) + ",saveState(){aimLoadout.store(zg(),Cg);", "simulation methods");
  // Remote actors remain in native collision and shot detection.
  source = replaceOnce(source, "for(const h of iA){const Z=bA.get(h.templateId);if(!Z)continue;const fA=",
    "for(const h of iA){if(h.__nativePeerId)continue;const Z=bA.get(h.templateId);if(!Z)continue;const fA=", "native locomotion");
  source = replaceOnce(source, "if(!lB.has(h.spawnerId))continue;",
    "if(h.__nativePeerId||!lB.has(h.spawnerId))continue;", "native facing");
  // Yf(): original _Q actor construction, with no replacement model factory.
  source = replaceOnce(source, "return{root:w,blocks:B,actorTemplates:I,fog:P,dispose(){w.clear(),B.clear(),I.clear(),D.dispose(),E?.dispose()}}",
    "return{root:w,blocks:B,actorTemplates:I,fog:P,nativeEnsureActor(template){if(!I.has(template.id))I.set(template.id,_Q(template,D,Q));return I.get(template.id)},dispose(){w.clear(),B.clear(),I.clear(),D.dispose(),E?.dispose()}}", "scenario actor template");
  return source;
}

function controllerPrelude() {
  return `let __aimNativeSpawnOverride=null,__aimNativeRoundBaseline=null;
  const __aimNativePeer=(${createNativePeerBridge.toString()})({
   spawnOverride(){return __aimNativeSpawnOverride;},
   localState(){if(!de)return null;const snap=hs(de),p=snap.player,v=p.velocity||{};
    // nf stores horizontal player velocity as x/y and jump speed separately.
    return{position:{x:p.position.x,y:p.position.y,z:p.position.z},velocity:{x:v.x||0,y:p.verticalVelocity||0,z:v.y||0},
     yaw:p.yaw,pitch:p.pitch,health:p.health??Cs,alive:(p.health??Cs)>0,grounded:p.grounded===true,
     crouch:typeof p.crouchAmount==='number'?Math.max(0,Math.min(1,p.crouchAmount)):false,
     running:Math.hypot(v.x||0,v.y||0)>3,weapon:Ye(),
     weaponSkin:globalThis[["__aimVandalSkin","__aimPhantomSkin","__aimSheriffSkin","__aimOperatorSkin","__aimGuardianSkin","__aimGhostSkin","__aimMeleeSkin"][["vandal","phantom","sheriff","operator","guardian","ghost","melee"].indexOf(Ye())]]||'default',
     look:localStorage.getItem('aim-agent')||'jett',ammo:Number.isSafeInteger(snap.ammo)?snap.ammo:null};},
   ensurePeer(peerId,actorId,templateId,template,state){if(!de||!Ke||typeof de.nativeEnsurePeerActor!=='function'||typeof Ke.nativeEnsureActor!=='function')return false;
    de.nativeEnsurePeerActor(actorId,template,state);Ke.nativeEnsureActor(template);return true;},
   applyPeerState(actorId,templateId,state){return de?.nativeApplyPeerState?.(actorId,templateId,state)===true;},
   removePeer(actorId){de?.nativeRemovePeerActor?.(actorId);},
   peerAction(actorId,kind){de?.nativePeerAction?.(actorId,kind);},
   applyLocalHealth(health){de?.nativeApplyLocalHealth?.(health);}
  });
  globalThis.__aimConfigureNativeMultiplayer=options=>{
   const spawn=options?.nativeSpawn,p=spawn?.position;
   __aimNativeSpawnOverride=p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&Number.isFinite(p.z)?{position:{x:p.x,y:p.y,z:p.z},yaw:Number.isFinite(spawn.yaw)?spawn.yaw:0}:null;
   __aimNativePeer.configure(options);
   if(de)__aimNativePeer.frame(hs(de));
  };
  globalThis.__aimInspectNativeMultiplayer=()=>({
   scope:__aimNativePeer.scope,peerCount:__aimNativePeer.peerCount,phase:t.phase.current,
   transport:__aimNativePeer.inspect(),
   hasScene:!!Ke,hasSimulation:!!de,
   ensureSimulation:typeof de?.nativeEnsurePeerActor,
   ensureStage:typeof Ke?.nativeEnsureActor,
   actors:(()=>{if(!de)return[];return hs(de).actors.filter(actor=>__aimNativePeer.scope||String(actor.id).startsWith('native-peer-')).map(actor=>{return{id:actor.id,peerId:actor.__nativePeerId||null,spawnerId:actor.spawnerId||null,templateId:actor.templateId,health:actor.health,alive:actor.alive,visible:actor.visible,position:actor.position,offset:actor.offset};});})()
  });`;
}

function patchController(source) {
  source = replaceOnce(source, "function Jy(e,t,n,s={}){", "function Jy(e,t,n,s={}){" + controllerPrelude(), "Jy bridge");
  source = replaceOnce(source, "function To(F,Z=null){__aimQueuedBuys.clear();",
    "function To(F,Z=null){F=__aimNativePeer.prepareScene(F);__aimNativeRoundBaseline=null;__aimQueuedBuys.clear();", "scene preparation");
  source = replaceOnce(source, "function Wu(){const F=Zs();",
    `function __aimSyncNativeRound(){
      if(!__aimNativePeer.scope||!de)return;
      __aimNativePeer.syncRound(()=>{
        __aimNativeRoundBaseline??=de.saveState();
        de.restoreState(__aimNativeRoundBaseline);
        de.nativeResetLocalSpawn(__aimNativeSpawnOverride);
        hn=null;previousPhysicsSnapshot=null;se.releaseZoom();__aimADS.reset();
        at=0;Dt=0;us=ht=Rn=1;en.length=0;Cn.length=0;
      });
    }function Wu(){const F=Zs();`, "native round reset");
  source = replaceOnce(source, "xt=[]}Zt=t.sensitivity.current,de.setSensitivity(Zt)",
    `xt=[];__aimNativePeer.invalidateRound()}__aimSyncNativeRound();
    if(!__aimNativePeer.canPlay()){se.drainForTick();de.nativeAdvancePresentation();return}
    Zt=t.sensitivity.current,de.setSensitivity(Zt)`, "native round input gate");
  source = replaceOnce(source, 'async function Gr(){if(Gr.__aimBusy)return;',
    'async function Gr(){if(__aimNativePeer.scope&&__aimNativePeer.started||Gr.__aimBusy)return;', "native restart ownership");
  source = replaceOnce(source, 'if(!St&&Ze.some(he=>he.kind==="playerFell"))',
    `if(__aimNativePeer.scope){
      if(Ze.some(he=>he.kind==="playerFell"))__aimNativePeer.reportFall();
      return
    }if(!St&&Ze.some(he=>he.kind==="playerFell"))`, "native timer and results");
  source = replaceOnce(source, "const Ze=__aimTime(\"step\",()=>de.step(je));",
    "if(__aimNativePeer.peerCount){__aimNativePeer.flush();de.nativeBeforeStep(__aimNativePeer);}const Ze=__aimTime(\"step\",()=>de.step(je));", "native pre-step health");
  source = replaceOnce(source, "const Ae=__aimTime(\"snapshot\",()=>hs(de));",
    "const Ae=__aimTime(\"snapshot\",()=>hs(de));__aimNativePeer.afterStep(Ae,Ze);", "native combat events");
  source = replaceOnce(source, "const ce=hs(de);if(__aimPerfCapture.enabled)",
    "__aimSyncNativeRound();__aimNativePeer.flush();const ce=hs(de);if(__aimPerfCapture.enabled)", "native pose before snapshot");
  source = replaceOnce(source, "$.apply(ce,Cn,fe,$u(ce),previousPhysicsSnapshot);",
    "__aimNativePeer.frame(ce,undefined,false);$.apply(ce,Cn,fe,__aimNativePeer.spectatorPose(ce.player)||$u(ce),previousPhysicsSnapshot);", "presentation frame");
  source = replaceOnce(source, "Yu=()=>{if(globalThis.__aimDrillPreparation?.engine===Xu)",
    "Yu=()=>{__aimNativePeer.dispose();if(globalThis.__aimDrillPreparation?.engine===Xu)", "controller dispose");
  return source;
}

module.exports = { patchSimulation, patchController };
