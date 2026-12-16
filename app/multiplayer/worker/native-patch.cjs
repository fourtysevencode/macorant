"use strict";

// Local source transforms only. worker-test-main.cjs can call these on the two
// known bundle inputs before compilation; network data never becomes source.
const { createNativePeerBridge } = require("./native-peer-bridge.cjs");
const createNativeKitCodec = require("../public/native-kit.js");

function replaceOnce(source, from, to, marker) {
  const count = source.split(from).length - 1;
  if (count !== 1) throw new Error(`native multiplayer patch ${marker}: expected one match, found ${count}`);
  return source.replace(from, to);
}

const SIMULATION_HOOK = `
,nativeBeforeStep(bridge){bridge.beforeStep({actors:iA},n.health??JB);},nativeEnsurePeerActor(id,template,state){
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
 const kit=state.kit,lag=Math.min(600,Math.floor((state.kitElapsed??0)/AA));
 if(kit){
  const rz=kit.raze,I=rz?.impact,R=rz?.rocket;
  const replay={ms:state.alive?kit.ms:0,mst:kit.mst+lag*AA,air:state.grounded?0:1,agent:state.look,native:true,
    rzGun:rz?.launcher,rzEv:rz?[]:undefined,nativeKnives:kit.knives===true,nativeCloud:lag<26?kit.cloud:null,
    nativeHeal:state.alive&&kit.heal&&kit.heal[3]>lag?{x:kit.heal[0],y:kit.heal[1],z:kit.heal[2],seconds:(kit.heal[3]-lag)*AA}:null,
    nativePack:lag<66?rz?.pack:null,nativeBlasts:rz?.blasts.map(b=>({x:b[0],y:b[1],z:b[2],tick:U-b[3]-lag,armed:!!b[4],id:b[5]}))};
  for(let i=0;i<kit.smokes.length;i++){
   const s=kit.smokes[i],left=s[3]-lag;if(left<=0)continue;
   const k=AIM_TAKE_SMOKE_KEYS[i];
   replay[k[0]]=s[0];replay[k[1]]=s[1];replay[k[2]]=s[2];replay[k[3]]=U-(CA.lifeTicks-left);
   replay.smkLife=CA.lifeTicks;replay.smkEnd=Math.max(replay.smkEnd??0,U+left);
  }
  actor.behavior.replay=replay;
  actor.isoShield=state.alive&&kit.shield!==null&&kit.shield!==undefined?1:0;
  actor.ccRocket=R&&lag<52?{born:R[0],position:{x:R[1],y:R[2],z:R[3]},direction:{x:R[4],y:R[5],z:R[6]}}:null;
  actor.ccRocketBoom=I?{x:I[0],y:I[1],z:I[2],tick:U-I[3]-lag,id:I[4]}:null;
 }
 const wasAlive=actor.alive;actor.health=state.health;actor.alive=state.alive&&state.health>0;actor.visible=true;
 if(wasAlive&&!actor.alive)actor.killedTick=U;
 return true;
},nativeRemovePeerActor(id){const actor=iA.find(c=>c.__nativePeerId===id)||iA.find(c=>c.templateId===id);if(actor){actor.alive=false;actor.visible=false;}},
nativePeerAction(id,kind){const actor=iA.find(c=>c.__nativePeerId===id);if(actor)actor.__nativeAction={at:U,kind};},
nativeResetLocalSpawn(spawn){if(spawn){pE(n,spawn);n.yaw=spawn.yaw;n.pitch=0;}},
nativeAdvancePresentation(){U++;},
nativeApplyLocalHealth(health,damaged){n.health=health;if(ry&&damaged)reynaDamage(n,damaged,U,AA);},
nativeAgent(){return __nativeAgent;},
nativeOwnSmokeZones(){return fP(n,{},U).cloudburst.zones;},
nativeSpotBlocked(from,to){
 if(ew(from,to)||IC(n,U,from,to))return true;
 for(const actor of iA){
  const replay=actor.__nativePeerId&&actor.behavior?.replay;
  if(!replay||replay.smkEnd<=U)continue;
  for(const [x,y,z,at] of AIM_TAKE_SMOKE_KEYS){
   if(!Number.isFinite(replay[at]))continue;
   const radius=CA.radius*YQ(U-replay[at]);
   if(radius>.01&&aQ(from,to,replay[x],replay[y],replay[z],radius))return true;
  }
 }
 return false;
},
nativeCanSwitchKit(){return n.cbPhase!==1&&!n.rzRocket&&!n.reHeal&&!reynaHandsBusy(n,U);},
nativeSwitchKit(agent,roundReset=false,infiniteAbilities=false){
 if(roundReset){__nativeSpent.clear();__nativeInfiniteAbilities=infiniteAbilities;}
 if(agent===__nativeAgent&&!roundReset)return;
 if(n.bsActive===1){n.bsActive=0;n.weapon=n.bsPrevWeapon;if(n.bsPrevKnife)n.knife=1;
  Cg=n.knife?0:n[weaponSlot(n.weapon)==="secondary"?"slotSecondaryAmmo":"slotPrimaryAmmo"];}
 __aimChOff();
 const meters=["upCharges","bsKnives","twCharges","twKills","cbCharges","reCharges","isoCharges","isoKills","isoOrbN","rzCharges","rzN",
  "chAmmo_headhunter","chAmmo_tourdeforce","neEnergy","neSlideCharges","neSlideKills","rzNativeUltUsed"];
 if(!roundReset)__nativeSpent.set(__nativeAgent,Object.fromEntries(meters.filter(key=>n[key]!==undefined).map(key=>[key,n[key]])));
 const smokeSlots=new Set(AIM_TAKE_SMOKE_KEYS.flat());
 for(const key of [...meters,...CP,...jettFields,...neonFields,...chamberFields,...reynaFields,...isoFields,...razeFields])
  if(!smokeSlots.has(key))delete n[key];
 Object.assign(n,__nativeSpent.get(agent));
 __nativeAgent=agent;globalThis.__aimScenarioAgent=agent;
 q=agent==="jett"?jettRules(A.rules):null;nq=agent==="neon"?neonRules(A.rules):null;
 __aimCh=agent==="chamber"?chamberRules(A.rules):null;
 if(q)q.unlimited=__nativeInfiniteAbilities;
 if(nq)nq.nativeLimited=!__nativeInfiniteAbilities;
 if(__aimCh)__aimCh.unlimited=__nativeInfiniteAbilities;
 ry=agent==="reyna";__aimIso=agent==="iso";__aimRz=agent==="raze";
 __aimRzRec=__aimRz?A.rules.razeRecord??null:null;globalThis.__aimMoveMods=null;
 DA={...lw};Yg=null;fw(zg());k();X();
},
nativeShieldAbsorbed(stamp){if(__aimIso&&n.isoShieldAt===stamp)isoAbsorb(n,U,1);},
nativeKitState(){
 const prev=__nativeTake.tick===U-1?__nativeTake:null;
 if(__nativeTake.tick!==U){
  const launch=prev?.launch??n.rzMods?.findLast(m=>m.kind==="q")?.at;
  const take={ticks:{[U-1]:prev?.row},rq:{[U-1]:launch},jts:{[U-1]:prev?.jett},rzs:{[U-1]:prev?.raze}};
  const row=[0,0,0,0,0,0];aimStudioMoveState(take,U,n,{walk:YB},row);
  __nativeTake={tick:U,row,launch:take.rq[U],jett:take.jts[U],raze:take.rzs[U]};
 }
 const row=__nativeTake.row,smokes=[];
 for(const i of Qw){const z=eB(n,i);if(z&&U-z.t<CA.lifeTicks)smokes.push([z.x,z.y,z.z,CA.lifeTicks-(U-z.t)]);}
 const S=n.rzSat,R=n.rzRocket,B=n.rzRocketBoom;
 const raze=__aimRz?{
  launcher:n.rzEquipAt!==undefined?n.rzFireAt!==undefined?["fire",(U-n.rzFireAt)*AA]:["equip",(U-n.rzEquipAt)*AA]:null,
  pack:S?[S.id,S.x,S.y,S.z,S.stuck?1:0,S.armed?1:0,S.nx??0,S.ny??1,S.nz??0]:null,
  rocket:R?[R.id,R.position.x,R.position.y,R.position.z,R.direction.x,R.direction.y,R.direction.z]:null,
  blasts:(n.rzBooms??[]).filter(z=>U-z.tick<40).slice(-3).map(z=>[z.x,z.y,z.z,U-z.tick,z.armed?1:0,z.tick]),
  impact:B&&U-B.tick<60?[B.x,B.y,B.z,U-B.tick,B.tick]:null
 }:null;
 return {ms:row[6],mst:Math.max(0,(U-row[7])*AA),smokes,
  cloud:n.cbPhase===1?[n.cbX,n.cbY,n.cbZ]:null,knives:n.bsActive===1,
  shield:n.isoShield===1?n.isoShieldAt:null,devour:n.reDevourAt??null,
  heal:n.reHeal?[n.reHeal.x,n.reHeal.y,n.reHeal.z,n.reHeal.until-U]:null,raze};
}`;

function patchSimulation(source) {
  source = replaceOnce(source, "neonRules,pickedAgent,stepNeon", "neonRules,neonFields,pickedAgent,stepNeon", "native Neon kit fields");
  source = replaceOnce(source, "chamberRules,chamberSnapshot,chamberAmmoKey",
    "chamberRules,chamberFields,chamberSnapshot,chamberAmmoKey", "native Chamber kit fields");
  source = replaceOnce(source, 'J=g.terrain?.teleports??[],q=pickedAgent(g.agent)',
    'J=g.terrain?.teleports??[];let __nativeAgent=pickedAgent(g.agent),__nativeTake={tick:-1};const __nativeSpent=new Map();let __nativeInfiniteAbilities=null,q=pickedAgent(g.agent)', "native agent selection");
  source = replaceOnce(source, "aimCopycatGun(skin,!!exact&&exact.hideGun===true||H?.ccRzHide===1);",
    "aimCopycatGun(skin,!!exact&&exact.hideGun===true||H?.ccRzHide===1||H?.behavior?.replay?.native===true&&(!!H.behavior.replay.rzGun||H.behavior.replay.nativeKnives===true));", "native held ability models");
  // nf(): small typed methods share the actual n/iA/bA simulation state.
  source = replaceOnce(source, "saveState(){aimLoadout.store(zg(),Cg);",
    SIMULATION_HOOK.slice(2) + ",saveState(){aimLoadout.store(zg(),Cg);", "simulation methods");
  source = replaceOnce(source, "limited:__aimRzRec!==null,eye,ray,hurt",
    "limited:__aimRzRec!==null||__nativeInfiniteAbilities===false,nativeLimited:__nativeInfiniteAbilities===false,eye,ray,hurt", "native Raze uses");
  source = replaceOnce(source, "{activate:QA.isoE}",
    "{activate:QA.isoE,infinite:__nativeInfiniteAbilities===true}", "native Iso uses");
  source = replaceOnce(source, "{devour:QA.reQ,dismiss:QA.reE,empress:QA.reX,eye,sight}",
    "{devour:QA.reQ,dismiss:QA.reE,empress:QA.reX,eye,sight,nativeMode:__nativeInfiniteAbilities}", "native Reyna uses");
  source = replaceOnce(source, "Cg=n[chamberAmmoKey(want)]??e.magazineSize;",
    "Cg=n[chamberAmmoKey(want)]??(__nativeInfiniteAbilities===false&&want==='headhunter'?8:e.magazineSize);",
    "native Chamber uses");
  source = replaceOnce(source, "else{if(n.chActive===1)n[chamberAmmoKey(n.weapon)]=Cg;",
    "else if(__nativeInfiniteAbilities!==false||n[chamberAmmoKey(want)]!==0){if(n.chActive===1)n[chamberAmmoKey(n.weapon)]=Cg;",
    "keep depleted Chamber weapons holstered");
  source = replaceOnce(source, 'nD&&zg()==="tourdeforce"&&Cg<=0',
    '(nD&&zg()==="tourdeforce"||__nativeInfiniteAbilities===false&&n.chActive===1)&&Cg<=0',
    "native Chamber ammunition floor");
  source = replaceOnce(source, 'iE(c,G),nD&&(Cg-=1,Cg<=0&&zg()!=="tourdeforce"&&(LA=U))',
    'iE(c,G),n.chActive===1&&__nativeInfiniteAbilities!==null?(__nativeInfiniteAbilities||Cg--):nD&&(Cg-=1,Cg<=0&&zg()!=="tourdeforce"&&(LA=U))',
    "native Chamber ammunition consumption");
  source = replaceOnce(source, 'nD&&GD&&Cg<=0&&LA<0&&!zA',
    'nD&&GD&&Cg<=0&&LA<0&&!zA&&!(n.chActive===1&&__nativeInfiniteAbilities!==null)',
    "native Chamber automatic reload lock");
  source = replaceOnce(source, 'requestReload(){',
    'requestReload(){if(n.chActive===1&&__nativeInfiniteAbilities!==null)return false;',
    "native Chamber manual reload lock");
  source = replaceOnce(source, 'requestBuy(c){',
    'requestBuy(c){if(__nativeInfiniteAbilities!==null&&["headhunter","tourdeforce","bladestorm"].includes(c))return false;',
    "native ability weapon purchase lock");
  source = replaceOnce(source, "PP(n,q,h)}ccRazeRockets",
    "PP(n,q,h)}if(nq?.nativeLimited&&(n.neSlideCharges??1)===0){n.neSlideKills=(n.neSlideKills??0)+G.filter(event=>event.kind==='kill').length;if(n.neSlideKills>=2){n.neSlideCharges=1;n.neSlideKills=0;}}ccRazeRockets",
    "native Neon slide recharge");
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
  return `let __aimNativeSpawnOverride=null,__aimNativeRoundBaseline=null,__aimNativePendingAgent=null;
  const __aimNativeKit=(${createNativeKitCodec.toString()})();
  const __aimNativePeer=(${createNativePeerBridge.toString()})({
   spawnOverride(){return __aimNativeSpawnOverride;},
   localState(){if(!de)return null;const snap=hs(de),p=snap.player,v=p.velocity||{};
    // nf stores horizontal player velocity as x/y and jump speed separately.
    return{position:{x:p.position.x,y:p.position.y,z:p.position.z},velocity:{x:v.x||0,y:p.verticalVelocity||0,z:v.y||0},
     yaw:p.yaw,pitch:p.pitch,health:p.health??Cs,alive:(p.health??Cs)>0,grounded:p.grounded===true,
     crouch:typeof p.crouchAmount==='number'?Math.max(0,Math.min(1,p.crouchAmount)):false,
     running:Math.hypot(v.x||0,v.y||0)>3,weapon:Ye(),
     weaponSkin:globalThis[["__aimVandalSkin","__aimPhantomSkin","__aimSheriffSkin","__aimOperatorSkin","__aimGuardianSkin","__aimGhostSkin","__aimMeleeSkin"][["vandal","phantom","sheriff","operator","guardian","ghost","melee"].indexOf(Ye())]]||'default',
     look:de.nativeAgent(),kit:de.nativeKitState(),ammo:Number.isSafeInteger(snap.ammo)?snap.ammo:null};},
   ensurePeer(peerId,actorId,templateId,template,state){if(!de||!Ke||typeof de.nativeEnsurePeerActor!=='function'||typeof Ke.nativeEnsureActor!=='function')return false;
    de.nativeEnsurePeerActor(actorId,template,state);Ke.nativeEnsureActor(template);return true;},
   applyPeerState(actorId,templateId,state){return de?.nativeApplyPeerState?.(actorId,templateId,state)===true;},
   removePeer(actorId){de?.nativeRemovePeerActor?.(actorId);},
   stateChanged(){hn=null;},
   peerAction(actorId,kind){de?.nativePeerAction?.(actorId,kind);},
   currentWeapon(){return Ye();},
   canSeePeer(actor,snapshot){
    if(!de||t.phase.current!=="running"||snapshot.player?.nearsight===1)return false;
    const camera=r.camera, m=camera.matrixWorld.elements;
    const from={x:m[12],y:m[13],z:m[14]}, offset=actor.offset;
    const x=actor.position.x+(offset?.x??0), z=actor.position.z+(offset?.z??0);
    const y=actor.position.y+(offset?.y??0);
    for(const height of [.55,1.05,1.55]){
     const to=new ze(x,y+height,z);
     if((to.x-from.x)*m[8]+(to.y-from.y)*m[9]+(to.z-from.z)*m[10]>=0)continue;
     const ndc=to.clone().project(camera);
     if(Math.abs(ndc.x)<=1&&Math.abs(ndc.y)<=1&&Math.abs(ndc.z)<=1&&!de.nativeSpotBlocked(from,to))return true;
    }
    return false;
   },
   peerTracer(weapon,origin,dir,point,actorId){
    if(!de||["ghost","phantom","spectre","ares","melee"].includes(weapon))return;
    const special=weapon==="bladestorm"||weapon==="tourdeforce";
    const start=new ze(origin.x,origin.y,origin.z), direction=new ze(dir.x,dir.y,dir.z);
    if(direction.lengthSq()<1e-8)return;
    const hitPoint=point?new ze(point.x,point.y,point.z):null;
    const end=hitPoint??(special?null:start.clone().addScaledVector(direction.clone().normalize(),100));
    c.shoot?.({source:special?"peer":"native-peer",actorId,weapon,at:hs(de).tick*ve,
      origin:start,direction,hitPoint:end});
   },
   peerAudio(kind,origin,weapon,landing,sprint){
    if(t.phase.current!=="running")return;
    const m=r.camera.matrixWorld.elements,cam={p:[m[12],m[13],m[14]],f:[-m[8],-m[9],-m[10]],u:[m[4],m[5],m[6]]};
    if(kind==="native-shot"&&weapon==="bladestorm"){
     const d=Math.hypot(origin.x-cam.p[0],origin.y-cam.p[1],origin.z-cam.p[2]);
     if(d<45)re.playBotSounds?.([{...origin,s:"jett/throw",g:Math.pow(1-d/45,1.3)}],cam);
    }else if((kind==="native-shot"||kind==="native-reload")&&weapon)re.playNativePeerFire?.(origin,weapon,cam,kind==="native-reload");
    if(kind==="native-footstep"){
     const d=Math.hypot(origin.x-cam.p[0],origin.y-cam.p[1],origin.z-cam.p[2]);
     if(d>=24)return;
     const g=Math.min(1,1.1*(1-d/24));re.playBotSteps?.([{...origin,g,landing}],cam);
     if(sprint&&!landing)re.playBotSounds?.([{...origin,s:"neon/sprint-"+(1+Math.floor(Math.random()*4)),g}],cam);
    }
   },
   applyLocalHealth(health,damaged){de?.nativeApplyLocalHealth?.(health,damaged);hn=null;},
   absorbShield(stamp){de?.nativeShieldAbsorbed?.(stamp);}
  },__aimNativeKit);
  globalThis.__aimSelectNativeAgent=agent=>{
   if(!__aimNativePeer.scope||!["jett","neon","chamber","reyna","iso","raze"].includes(agent))return false;
   __aimNativePendingAgent=agent;return true;
  };
  globalThis.__aimConfigureNativeMultiplayer=options=>{
   const spawn=options?.nativeSpawn,p=spawn?.position;
   __aimNativeSpawnOverride=p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&Number.isFinite(p.z)?{position:{x:p.x,y:p.y,z:p.z},yaw:Number.isFinite(spawn.yaw)?spawn.yaw:0}:null;
   __aimNativePeer.configure(options);
   if(de){globalThis.__aimScenarioAgent=de.nativeAgent();__aimNativePeer.frame(hs(de));}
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
  source = replaceOnce(source, 'shoot(x){if(x.weapon==="bladestorm"',
    'shoot(x){if(x.source==="native-peer"){__aimBot3p.shoot({...x,source:"enemy"});return;}if(x.weapon==="bladestorm"', "remote bullet tracer");
  source = replaceOnce(source, 'function v(){const w=r.value,O=o.value,U=a.value,k=t.pose;',
    `function __aimDrawSpots(ctx,project,scale,limit){
      const spots=globalThis.__aimNativeMinimapSpots?.();if(!spots?.length)return;
      ctx.save();ctx.fillStyle="#ff4655";
      for(const spot of spots){
       const [x,z]=project(spot.x,spot.z);
       if(limit&&Math.hypot(x-limit,z-limit)>limit-4*scale)continue;
       ctx.beginPath();ctx.arc(x,z,3.5*scale,0,Math.PI*2);ctx.fill();
      }
      ctx.restore();
    }function v(){const w=r.value,O=o.value,U=a.value,k=t.pose;`, "minimap spotting overlay");
  source = replaceOnce(source, 'f(L,t.bots,k,J,H/2,D);return!0}',
    'f(L,t.bots,k,J,H/2,D);__aimDrawSpots(L,J,D,H/2);return!0}', "fixed minimap spotting");
  source = replaceOnce(source, 'f(L,t.bots,k,N,H/2,D)}return!0}',
    'f(L,t.bots,k,N,H/2,D);__aimDrawSpots(L,N,D,H/2)}return!0}', "centered minimap spotting");
  source = replaceOnce(source, '/* minimap-bots-switch-v1 */if(H)',
    '/* minimap-bots-switch-v1 */__aimDrawSpots(k,(x,z)=>{const p=Hn(U,x,z);return[p.u*D,p.v*D]},L);if(H)', "large map spotting");
  source = replaceOnce(source, 'const O=performance.now(),U=g(O),k={x:w.x',
    'const O=performance.now(),U=g(O)+(globalThis.__aimNativeMinimapSpots?.()??[]).map(spot=>spot.x+","+spot.z).join(";"),k={x:w.x', "minimap spotting redraw");
  source = replaceOnce(source, 'playEnemyFire(t,n=null){',
    `playNativePeerFire(origin,weapon,cam,reload=false){
      const a=this.ensure();if(!a)return;const {context:c,master}=a;
      const d=Math.hypot(origin.x-cam.p[0],origin.y-cam.p[1],origin.z-cam.p[2]);if(d>(reload?24:100))return;
      if(reload&&!["vandal","phantom","operator"].includes(weapon))return;
      const L=c.listener,set=(p,v)=>p.setTargetAtTime(v,c.currentTime,.005);
      if(L.positionX){for(const [a,v] of [["position",cam.p],["forward",cam.f],["up",cam.u]])
        for(const [i,k] of ["X","Y","Z"].entries())set(L[a+k],v[i]);}
      else {L.setPosition(...cam.p);L.setOrientation(...cam.f,...cam.u);}
      const output=c.createGain(),pan=c.createPanner();output.gain.value=jp(d);
      pan.panningModel="HRTF";pan.rolloffFactor=0;
      if(pan.positionX){pan.positionX.value=origin.x;pan.positionY.value=origin.y;pan.positionZ.value=origin.z;}
      else pan.setPosition(origin.x,origin.y,origin.z);
      output.connect(pan).connect(master);
      if(reload){
       const cache=this.nativeReloadSamples??=new Map();
       if(!cache.has(weapon))cache.set(weapon,fetch("/media/default-"+weapon+"/reload.wav")
        .then(r=>r.ok?r.arrayBuffer():null).then(b=>b?c.decodeAudioData(b):null).catch(()=>null));
       cache.get(weapon).then(buffer=>{
        if(!buffer||c.state==="closed"){output.disconnect();pan.disconnect();return;}
        const s=c.createBufferSource();s.buffer=buffer;s.connect(output);s.onended=()=>{output.disconnect();pan.disconnect();};s.start();
       });return;
      }
      __aimWarmBotWeapon(weapon,c);
      if(!__aimPlayBotWeapon(c,output,weapon,c.currentTime))xl(c,output,z0(weapon),c.currentTime);
      __aimRecordingClock.setTimeout(()=>{output.disconnect();pan.disconnect()},2000);
    }playEnemyFire(t,n=null){`, "spatial multiplayer weapon sound");
  source = replaceOnce(source, 'const bufs=cr.step;if(!bufs||!bufs.length)return;',
    'const stepBufs=cr.step;if(!stepBufs||!stepBufs.length)return;', "multiplayer landing samples");
  source = replaceOnce(source, 'for(const s of list){let i=Math.floor(Math.random()*bufs.length);',
    'for(const s of list){const bufs=s.landing&&cr.land?.length?cr.land:stepBufs;let i=Math.floor(Math.random()*bufs.length);', "multiplayer landing playback");
  source = replaceOnce(source, "function Jy(e,t,n,s={}){", "function Jy(e,t,n,s={}){" + controllerPrelude(), "Jy bridge");
  // The server releases the loading gate without a browser user gesture.
  // Keep the match running while the player waits to click the viewport.
  source = replaceOnce(source,
    'X>0||q>0||(N+=1,N>=Wy&&(N=0,n.onPhaseChange("paused")))',
    '__aimNativePeer.scope?(N=0):X>0||q>0||(N+=1,N>=Wy&&(N=0,n.onPhaseChange("paused")))',
    "native start without pointer lock");
  source = replaceOnce(source, "buy(F){return!de||!de.requestBuy(F)",
    "buy(F){if(__aimNativePeer.scope&&oo(F))return __aimNativePeer.equipArmor(F);return!de||!de.requestBuy(F)",
    "native armor buy");
  source = replaceOnce(source, "const xe=zt??{},$e=Vd(ce.player,xe);t.vitals.current.armor=",
    "const xe=zt??{},$e=__aimNativePeer.scope?__aimNativePeer.armor():Vd(ce.player,xe);t.vitals.current.armor=",
    "native armor HUD");
  source = replaceOnce(source, "t.vitals.current.armorRegen=Gd(ce.player,xe,ce.tick)",
    "t.vitals.current.armorRegen=__aimNativePeer.scope?$e.regenerating:Gd(ce.player,xe,ce.tick)",
    "native armor regeneration HUD");
  source = replaceOnce(source, "function To(F,Z=null){__aimQueuedBuys.clear();",
    "function To(F,Z=null){F=__aimNativePeer.prepareScene(F);__aimNativeRoundBaseline=null;__aimQueuedBuys.clear();", "scene preparation");
  source = replaceOnce(source, "__aimReynaDisplay.render(F,Z),__aimIsoDisplay.render(F,Z)",
    "__aimReynaDisplay.render(F,Z),__aimCopycatVfxDisplay.renderPeerDevour(F,Z),__aimIsoDisplay.render(F,Z)", "native peer Devour render");
  source = replaceOnce(source, "__aimCopycatZones(ce.jett?.cloudburst.zones,ce.actors,ce.tick)",
    "__aimCopycatZones(ce.jett?.cloudburst.zones??(__aimNativePeer.scope?de.nativeOwnSmokeZones():null),ce.actors,ce.tick)", "keep deployed Cloudbursts after a kit switch");
  source = replaceOnce(source, "function Wu(){const F=Zs();",
    `function __aimSyncNativeRound(){
      if(!__aimNativePeer.scope||!de)return;
      __aimNativePeer.syncRound(()=>{
        __aimNativeRoundBaseline??=de.saveState();
        de.restoreState(__aimNativeRoundBaseline);
        de.nativeSwitchKit(__aimNativePendingAgent??de.nativeAgent(),true,__aimNativePeer.infiniteAbilities());__aimNativePendingAgent=null;
        de.nativeResetLocalSpawn(__aimNativeSpawnOverride);
        hn=null;previousPhysicsSnapshot=null;se.releaseZoom();__aimADS.reset();
        at=0;Dt=0;us=ht=Rn=1;en.length=0;Cn.length=0;
      });
    }function Wu(){const F=Zs();`, "native round reset");
  source = replaceOnce(source, "xt=[]}Zt=t.sensitivity.current,de.setSensitivity(Zt)",
    `xt=[];__aimNativePeer.invalidateRound()}__aimSyncNativeRound();
    if(!__aimNativePeer.canPlay()){se.drainForTick();de.nativeAdvancePresentation();return}
    if(__aimNativePeer.scope&&__aimNativePendingAgent&&de.nativeCanSwitchKit()){
     se.drainForTick();de.nativeSwitchKit(__aimNativePendingAgent);__aimNativePendingAgent=null;
     hn=null;previousPhysicsSnapshot=null;se.releaseZoom();__aimADS.reset();In();
    }
    Zt=t.sensitivity.current,de.setSensitivity(Zt)`, "native round input gate");
  source = replaceOnce(source, 'async function Gr(){if(Gr.__aimBusy)return;',
    'async function Gr(){if(__aimNativePeer.scope&&__aimNativePeer.started||Gr.__aimBusy)return;', "native restart ownership");
  source = replaceOnce(source, 'if(!St&&Ze.some(he=>he.kind==="playerFell"))',
    `if(__aimNativePeer.scope){
      if(Ze.some(he=>he.kind==="playerFell"))__aimNativePeer.reportFall();
      return
    }if(!St&&Ze.some(he=>he.kind==="playerFell"))`, "native timer and results");
  source = replaceOnce(source, "const Ze=__aimTime(\"step\",()=>de.step(je));",
    "if(__aimNativePeer.scope){__aimNativePeer.flush();de.nativeBeforeStep(__aimNativePeer);}const Ze=__aimTime(\"step\",()=>de.step(je));", "native pre-step health");
  source = replaceOnce(source, "const Ae=__aimTime(\"snapshot\",()=>hs(de));",
    "const Ae=__aimTime(\"snapshot\",()=>hs(de));__aimNativePeer.afterStep(Ae,Ze);", "native combat events");
  source = replaceOnce(source, "const ce=hs(de);if(__aimPerfCapture.enabled)",
    "__aimSyncNativeRound();__aimNativePeer.flush();const ce=hs(de);if(__aimPerfCapture.enabled)", "native pose before snapshot");
  source = replaceOnce(source, 'Kr==="land"?re.playLanding?.():re.playFootstep?.(),t.soundRings',
    'Kr==="land"?re.playLanding?.():re.playFootstep?.(),__aimNativePeer.reportFootstep(Dn.position,Kr==="land"),t.soundRings', "native footstep relay");
  source = replaceOnce(source, "$.apply(ce,Cn,fe,$u(ce),previousPhysicsSnapshot);",
    "__aimNativePeer.frame(ce,undefined,false);$.apply(ce,Cn,fe,__aimNativePeer.spectatorPose(ce.player)||$u(ce),previousPhysicsSnapshot);", "presentation frame");
  source = replaceOnce(source, "Yu=()=>{if(globalThis.__aimDrillPreparation?.engine===Xu)",
    "Yu=()=>{__aimNativePeer.dispose();if(globalThis.__aimDrillPreparation?.engine===Xu)", "controller dispose");
  return source;
}

module.exports = { patchSimulation, patchController };
