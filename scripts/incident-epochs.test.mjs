import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, initialState, authorizeResolution, episodeMarker } from "./incident-engine.mjs";
import { reconcile } from "./incident-reconcile.mjs";
import { publishMetrics } from "./incident-metrics.mjs";
const base=Date.parse("2026-12-08T12:00:00.000Z"), clock=(min)=>base+min*60000, iso=(min)=>new Date(clock(min)).toISOString();
const rows=(min,value="bad",probe="healthy")=>({portal:{probe:{at:iso(min),value:probe},server:{at:iso(min),activityAt:iso(min),value}}});
const config={sites:[{slug:"portal",name:"Portal"}]};
function transport(){
 const issues=[],comments=new Map(),creates=[],closes=[];let failClose=true;
 const github={
  listIssues:async()=>structuredClone(issues),
  createIssue:async(payload)=>{const issue={...payload,number:issues.length+1,state:"open",user:{login:"github-actions[bot]"}};issues.push(issue);creates.push(issue.number);return structuredClone(issue);},
  listComments:async(number)=>structuredClone(comments.get(number)||[]),
  createComment:async(number,body)=>{comments.set(number,[...(comments.get(number)||[]),{body}]);},
  closeIssue:async(number)=>{closes.push(number);if(failClose)throw new Error("injected closeIssue failure");issues.find(i=>i.number===number).state="closed";},
 };
 return {github,issues,comments,creates,closes,setFailClose:(v)=>{failClose=v;}};
}
test("actual pipeline keeps authorized recovery0 terminal through close failure, unknown/replay/stale/incomplete data and restart",async()=>{
 let state=initialState(), persisted=null;const t=transport(), wire=[];
 const save=async(s)=>{persisted=JSON.parse(JSON.stringify(s));};
 const deliver=async(batch)=>{for(const r of batch){assert.equal(persisted.services.portal.notification.episodeId,r.episodeId);assert.equal(persisted.metricOutbox[0].value,r.value);wire.push(r);}};
 const publish=async(min,observation)=>publishMetrics(state,observation,clock(min),["portal"],{save,deliver});
 for(const min of [0,5,10])state=evaluate(state,rows(min),clock(min));
 const a=state.services.portal.episode.id;
 await reconcile(state,{github:t.github,save,config,enabled:true});await publish(10,rows(10));assert.equal(wire.at(-1).value,1);
 for(const min of [15,20])state=evaluate(state,rows(min,"healthy"),clock(min));
 assert.equal(state.services.portal.episode,null);assert.equal(state.services.portal.pendingClosures[0].id,a);assert.equal(state.services.portal.notification.state,"resolved");
 await assert.rejects(reconcile(state,{github:t.github,save,config,enabled:true}),/closeIssue failure/);
 await publish(20,rows(20,"healthy"));assert.equal(wire.at(-1).value,0);
 const cases=[[25,rows(25,"unknown","unknown")],[26,rows(20,"healthy")],[30,rows(30,"unknown")],[35,rows(35)],[36,rows(35)],[45,rows(35)]];
 for(const [min,observation]of cases){
  state=evaluate(state,observation,clock(min));await save(state);
  await assert.rejects(reconcile(state,{github:t.github,save,config,enabled:true}),/closeIssue failure/);
  await publish(min,observation);assert.equal(wire.at(-1).value,0);assert.equal(state.services.portal.notification.episodeId,a);
  assert.equal(state.services.portal.episode,null);assert.equal(t.creates.length,1);
 }
 // An accepted-but-ambiguous zero remains a resolved intent after a JSON restart.
 await assert.rejects(publishMetrics(state,rows(46,"unknown"),clock(46),["portal"],{save,deliver:async(batch)=>{wire.push(...batch);throw new Error("zero response lost");}}),/zero response lost/);
 state=JSON.parse(JSON.stringify(persisted));
 state=evaluate(state,rows(47,"unknown"),clock(47));await publish(47,rows(47,"unknown"));
 assert.ok(wire.slice(1).every(r=>r.value===0));assert.equal(state.services.portal.pendingClosures.length,1);
 t.setFailClose(false);await reconcile(state,{github:t.github,save,config,enabled:true});await publish(48,rows(48,"unknown"));
 assert.equal(t.issues[0].state,"closed");assert.equal(state.services.portal.pendingClosures.length,0);assert.equal(wire.at(-1).value,0);assert.equal(t.creates.length,1);assert.equal(t.comments.get(1).length,1);
});
test("a genuinely sustained new epoch can open while old closure fails; late old closure/outbox cannot close or silence new outage",async()=>{
 let state=initialState(),persisted=null;const t=transport(),wire=[];
 const save=async(s)=>{persisted=JSON.parse(JSON.stringify(s));};const deliver=async(batch)=>wire.push(...batch);
 for(const min of [0,5,10])state=evaluate(state,rows(min),clock(min));
 const a=state.services.portal.episode.id;await reconcile(state,{github:t.github,save,config,enabled:true});await publishMetrics(state,rows(10),clock(10),["portal"],{save,deliver});
 for(const min of [15,20])state=evaluate(state,rows(min,"healthy"),clock(min));
 await assert.rejects(reconcile(state,{github:t.github,save,config,enabled:true}));await publishMetrics(state,rows(20,"healthy"),clock(20),["portal"],{save,deliver});
 const oldResolution=structuredClone(state.services.portal.notification);
 for(const min of [25,30]){state=evaluate(state,rows(min),clock(min));assert.equal(state.services.portal.episode,null);}
 state=evaluate(state,rows(35),clock(35));const b=state.services.portal.episode.id;assert.notEqual(a,b);
 await assert.rejects(reconcile(state,{github:t.github,save,config,enabled:true}),/closeIssue failure/);
 assert.deepEqual(t.creates,[1,2]);assert.ok(t.issues[0].body.includes(episodeMarker(a)));assert.ok(t.issues[1].body.includes(episodeMarker(b)));
 assert.equal(state.services.portal.episode.issue,2);assert.equal(state.services.portal.pendingClosures[0].issue,1);
 await publishMetrics(state,rows(35),clock(35),["portal"],{save,deliver});assert.equal(wire.at(-1).value,1);assert.equal(wire.at(-1).episodeId,b);
 // A delayed transport zero and an old resolution callback may only refer to A.
 state.metricOutbox=[{service:"portal",value:0,at:clock(20),episodeId:a}];
 authorizeResolution(state.services.portal,state.services.portal.pendingClosures[0],oldResolution.at);
 assert.equal(state.services.portal.notification.episodeId,b);
 state=JSON.parse(JSON.stringify(state));state=evaluate(state,rows(40,"unknown","unknown"),clock(40));
 t.setFailClose(false);await reconcile(state,{github:t.github,save,config,enabled:true});
 const from=wire.length;await publishMetrics(state,rows(40,"unknown","unknown"),clock(40),["portal"],{save,deliver});
 assert.ok(wire.slice(from).every(r=>r.value===1&&r.episodeId===b));assert.equal(t.issues[0].state,"closed");assert.equal(t.issues[1].state,"open");
 assert.ok(t.closes.every(n=>n===1));assert.equal(state.services.portal.pendingClosures.length,0);assert.equal(state.services.portal.episode.id,b);
 for(const min of [45,50])state=evaluate(state,rows(min,"healthy"),clock(min));
 await reconcile(state,{github:t.github,save,config,enabled:true});await publishMetrics(state,rows(50,"healthy"),clock(50),["portal"],{save,deliver});
 assert.equal(t.issues[1].state,"closed");assert.equal(wire.at(-1).value,0);assert.equal(wire.at(-1).episodeId,b);assert.deepEqual(t.creates,[1,2]);
});
test("a recovered epoch retires obsolete ambiguous1 intent before sending0, and cannot reactivate through retained records",async()=>{
 let state=initialState(),persisted;const t=transport();const save=async(s)=>{persisted=JSON.parse(JSON.stringify(s));};
 for(const min of [0,5,10])state=evaluate(state,rows(min),clock(min));
 const a=state.services.portal.episode.id;await reconcile(state,{github:t.github,save,config,enabled:true});
 await assert.rejects(publishMetrics(state,rows(10),clock(10),["portal"],{save,deliver:async()=>{throw new Error("one response lost");}}));
 state=JSON.parse(JSON.stringify(persisted));for(const min of [15,20])state=evaluate(state,rows(min,"healthy"),clock(min));
 const wire=[];await publishMetrics(state,rows(20,"healthy"),clock(20),["portal"],{save,deliver:async(batch)=>wire.push(...batch)});
 assert.ok(wire.every(r=>r.value===0&&r.episodeId===a));assert.equal(state.services.portal.notification.state,"resolved");
});
test("a lost CAS fences all later old/new episode side effects",async()=>{
 let state=initialState();for(const min of [0,5,10])state=evaluate(state,rows(min),clock(min));const t=transport();
 await assert.rejects(reconcile(state,{github:t.github,config,enabled:true,save:async()=>{throw new Error("CAS lost");}}),e=>e.incidentFenceLost===true);
 assert.equal(t.creates.length,0);assert.equal(t.closes.length,0);
});

test("a later probe-only episode cannot revive an earlier resolved server notification",async()=>{
 let state=initialState();const save=async()=>{};
 for(const min of [0,5,10])state=evaluate(state,rows(min),clock(min));const a=state.services.portal.episode.id;
 await assert.rejects(publishMetrics(state,rows(10),clock(10),["portal"],{save,deliver:async()=>{throw new Error("old one ambiguous");}}));
 for(const min of [15,20])state=evaluate(state,rows(min,"healthy"),clock(min));
 for(const min of [25,30,35])state=evaluate(state,rows(min,"unknown","bad"),clock(min));
 const b=state.services.portal.episode.id;assert.notEqual(a,b);assert.deepEqual(state.services.portal.episode.causes,["probe"]);
 const wire=[];await publishMetrics(state,rows(35,"unknown","bad"),clock(35),["portal"],{save,deliver:async(batch)=>wire.push(...batch)});
 assert.ok(wire.every(r=>r.value===0&&r.episodeId===a));
});

test("even a non-Error persistence rejection fences the invocation",async()=>{
 let state=initialState();for(const min of [0,5,10])state=evaluate(state,rows(min),clock(min));const t=transport();
 await assert.rejects(reconcile(state,{github:t.github,config,enabled:true,save:async()=>{throw "CAS unavailable";}}),e=>e.incidentFenceLost===true&&e.message==="CAS unavailable");
 assert.equal(t.creates.length,0);
});

test("legacy resolved transport state cannot replay an obsolete active intent without a new qualified epoch",async()=>{
 let state=initialState();for(const min of [0,5,10])state=evaluate(state,rows(min),clock(min));const id=state.services.portal.episode.id;
 for(const min of [15,20])state=evaluate(state,rows(min,"healthy"),clock(min));
 state.notificationSeries={portal:{active:false,episodeId:id,resolvedEpisodeId:id}};
 state.metricOutbox=[{service:"portal",value:1,at:clock(10),episodeId:id}];
 delete state.services.portal.notification;delete state.services.portal.lastResolution;
 state=evaluate(state,rows(25,"unknown","unknown"),clock(25));
 const wire=[];await publishMetrics(state,rows(25,"unknown","unknown"),clock(25),["portal"],{save:async()=>{},deliver:async(batch)=>wire.push(...batch)});
 assert.ok(wire.every(r=>r.value===0));
});


test("server errors spanning probe recovery qualify a distinct epoch after fresh post-resolution observations",async(t)=>{
 for(const serverStart of [15,20])for(const failClose of [false,true])await t.test(`serverStart=${serverStart}, pendingClose=${failClose}`,async()=>{
  let state=initialState();const transportState=transport(),wire=[];transportState.setFailClose(failClose);
  const save=async()=>{},deliver=async(batch)=>wire.push(...batch);let probeEpoch,serverEpoch,activatedAt;
  for(const minute of [0,5,10,15,20,25,30,35,40,45,50,55,60]){
   const observation=rows(minute,minute>=serverStart?"bad":"healthy",minute<15?"bad":"healthy");
   state=evaluate(state,observation,clock(minute));
   if(minute===10){probeEpoch=state.services.portal.episode.id;assert.deepEqual(state.services.portal.episode.causes,["probe"]);}
   if(minute===20){assert.equal(state.services.portal.episode,null);assert.equal(state.services.portal.lastResolution.episodeId,probeEpoch);}
   if(state.services.portal.episode?.causes.includes("server")){
    serverEpoch??=state.services.portal.episode.id;activatedAt??=minute;
    assert.equal(state.services.portal.episode.id,serverEpoch);assert.notEqual(serverEpoch,probeEpoch);
   }
   try{await reconcile(state,{github:transportState.github,save,config,enabled:true});}
   catch(error){assert.equal(failClose,true);assert.match(error.message,/injected closeIssue failure/);}
   await publishMetrics(state,observation,clock(minute),["portal"],{save,deliver});
   // JSON persistence must not lose rebased qualification or revive the resolved probe epoch.
   state=JSON.parse(JSON.stringify(state));
  }
  assert.equal(activatedAt,35);assert.equal(state.services.portal.episode.id,serverEpoch);
  assert.deepEqual(transportState.creates,[1,2]);assert.equal(transportState.issues[1].state,"open");
  assert.equal(transportState.issues[0].state,failClose?"open":"closed");
  assert.equal(wire.at(-1).value,1);assert.equal(wire.at(-1).episodeId,serverEpoch);
  assert.ok(transportState.closes.every(number=>number===1));
 });
});


test("cross-cause requalification still requires a complete fresh streak after an unknown gap",async()=>{
 let state=initialState();const transportState=transport(),wire=[];transportState.setFailClose(false);
 const save=async()=>{},deliver=async(batch)=>wire.push(...batch);let priorEpoch;
 const sequence=[
  [0,rows(0,"healthy","bad")],[5,rows(5,"healthy","bad")],[10,rows(10,"healthy","bad")],
  [15,rows(15)],[20,rows(20)],[25,rows(25)],[26,rows(25)],
  [30,rows(30,"unknown")],[35,rows(35)],[40,rows(40)],[45,rows(45)],
 ];
 for(const [minute,observation]of sequence){
  state=evaluate(state,observation,clock(minute));
  if(minute===10)priorEpoch=state.services.portal.episode.id;
  if(minute>=20&&minute<45)assert.equal(state.services.portal.episode,null);
  await reconcile(state,{github:transportState.github,save,config,enabled:true});
  await publishMetrics(state,observation,clock(minute),["portal"],{save,deliver});
  if(minute>=20&&minute<45)assert.ok(wire.every(sample=>sample.value===0));
 }
 assert.notEqual(state.services.portal.episode.id,priorEpoch);
 assert.equal(state.services.portal.episode.startedAt,iso(35));
 assert.deepEqual(transportState.creates,[1,2]);assert.equal(wire.at(-1).value,1);
});
