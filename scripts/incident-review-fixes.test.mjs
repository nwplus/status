import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, initialState, authorizeResolution } from "./incident-engine.mjs";
import { publishMetrics, metricRows } from "./incident-metrics.mjs";
import { createIncidentClient, publicIssue, publicComment, incidentPhase, phaseAuthority } from "./incident-data.mjs";
const start=Date.parse("2026-12-08T12:00:00.000Z"), iso=(minutes)=>new Date(start+minutes*60000).toISOString();
const human=(id=7,login="maintainer")=>({id,login,type:"User"});
const bot={id:41898282,login:"github-actions[bot]",type:"Bot"};
const issue=(patch={})=>({number:1,title:"Portal investigation",body:"Status: Investigating\n\nOriginal report",state:"open",user:bot,author_association:"NONE",labels:[{name:"status"},{name:"incident-automation"}],created_at:iso(0),updated_at:iso(0),closed_at:null,comments:0,...patch});
const comment=(patch={})=>({id:12,body:"Status: Monitoring",user:human(),author_association:"MEMBER",created_at:iso(5),updated_at:iso(5),...patch});
const observations=(probe="bad", server="unknown")=>({portal:{probe:{value:probe},server:{value:server}},website:{probe:{value:"healthy"},server:{value:"healthy"}}});
const sourceRows=(at,probe="healthy",server="bad")=>Object.fromEntries(Object.entries(observations(probe,server)).map(([slug,r])=>[slug,{probe:{...r.probe,at:new Date(at).toISOString()},server:{...r.server,at:new Date(at).toISOString(),activityAt:new Date(at).toISOString()}}]));
const notificationState=()=>{let state=initialState();for(const min of [-10,-5,0])state=evaluate(state,sourceRows(start+min*60000),start+min*60000);return state;};
const slugs=["portal","website"];
class AlertModel {
  samples=new Map(); firing=new Set(); missing=new Map(); unexpectedResolutions=[];
  ingest(rows){for(const row of rows)this.samples.set(row.service,row);}
  evaluate(now){
    const present=new Set([...this.samples].filter(([,r])=>now-r.at<=1200000).map(([s])=>s));
    for(const service of ["portal","website"]){
      if(present.has(service)){this.missing.set(service,0);if(this.samples.get(service).value===1)this.firing.add(service);else this.firing.delete(service);}
      else if(present.size && this.firing.has(service)){const n=(this.missing.get(service)||0)+1;this.missing.set(service,n);if(n>=2){this.firing.delete(service);this.unexpectedResolutions.push(service);}}
    }
  }
}
test("partial-series model reproduces eviction despite KeepLast when another service continues",()=>{
 const model=new AlertModel();model.ingest([{service:"portal",value:1,at:start}]);model.evaluate(start);
 for(let min=1;min<=30;min++){if(min%5===0)model.ingest([{service:"website",value:0,at:start+min*60000}]);model.evaluate(start+min*60000);}
 assert.deepEqual(model.unexpectedResolutions,["portal"]);
});
test("attempted active series keeps refreshing through >25m probe failure, missing/error telemetry and restarts",async()=>{
 let state=notificationState();const model=new AlertModel(), saved=[];
 const save=async(s)=>saved.push(structuredClone(s));
 const deliver=async(rows)=>{for(const r of rows)assert.equal(saved.at(-1).notificationSeries[r.service].active,r.value===1);model.ingest(rows);};
 await publishMetrics(state,observations("healthy","bad"),start,slugs,{save,deliver});model.evaluate(start);
 assert.equal(state.notificationSeries.portal.active,true);
 for(let min=1;min<=40;min++){
  if(min%5===0){
   state=JSON.parse(JSON.stringify(state)); // Real durable JSON shape, not a retained local binding.
   const rows=observations(min%10===0?"unknown":"bad");
   if(min===20)rows.portal={probe:{value:"unknown"},server:{value:"unknown"}};
   state=evaluate(state,sourceRows(start+min*60000,rows.portal.probe.value,rows.portal.server.value),start+min*60000);
   await publishMetrics(state,rows,start+min*60000,slugs,{save,deliver});
  }
  model.evaluate(start+min*60000); // Grafana evaluates each minute, independently of five-minute publication.
  assert.equal(model.firing.has("portal"),true);assert.equal(model.samples.get("portal").value,1);
 }
 assert.deepEqual(model.unexpectedResolutions,[]);
 for(const min of [45,50])state=evaluate(state,sourceRows(start+min*60000,"healthy","healthy"),start+min*60000);
 await publishMetrics(state,observations("healthy","healthy"),start+50*60000,slugs,{save,deliver});model.evaluate(start+50*60000);
 assert.equal(model.samples.get("portal").value,0);assert.equal(model.firing.has("portal"),false);assert.equal(state.notificationSeries.portal.active,false);
});
test("ambiguous published1 is durable before sending and survives rejected old outbox replay",async()=>{
 let state=notificationState(), persisted=null;const send=[];
 const save=async(s)=>{persisted=JSON.parse(JSON.stringify(s));};
 await assert.rejects(publishMetrics(state,observations("healthy","bad"),start,slugs,{save,deliver:async(rows)=>{send.push(rows);throw new Error("response lost");}}),/response lost/);
 assert.equal(persisted.notificationSeries.portal.active,true);assert.equal(persisted.metricOutbox.find(r=>r.service==="portal").value,1);
 state=JSON.parse(JSON.stringify(persisted));delete state.notificationSeries; // Old persisted outbox migration also retains attempted active state.
 let attempt=0;
 await publishMetrics(state,observations(),start+30*60000,slugs,{save,deliver:async(rows)=>{attempt++;if(attempt===1)throw new Error("old sample rejected");send.push(rows);}});
 assert.equal(send.at(-1).find(r=>r.service==="portal").value,1);assert.equal(state.notificationSeries.portal.active,true);assert.deepEqual(state.metricOutbox,[]);
});
test("new alerts remain suppressed under an existing probe failure; human closure authorizes0",async()=>{
 const state=notificationState();assert.equal(metricRows(state,observations(),start,slugs).some(r=>r.service==="portal"),false);
 state.notificationSeries={portal:{active:true,episodeId:state.services.portal.episode.id}};assert.equal(metricRows(state,observations(),start,slugs).find(r=>r.service==="portal").value,1);
 state.services.portal.episode.humanClosed=true;authorizeResolution(state.services.portal,state.services.portal.episode,iso(10),"human-closure");assert.equal(metricRows(state,observations(),start,slugs).find(r=>r.service==="portal").value,0);
});
test("only validated maintainer associations and the exact explicit automation can direct phase",()=>{
 const i=publicIssue(issue());
 for(const association of ["OWNER","MEMBER","COLLABORATOR"]){const c=publicComment(comment({author_association:association}));assert.equal(incidentPhase(i,[c]),"Monitoring");assert.equal(phaseAuthority(c,i),"Maintainer update");}
 for(const association of ["NONE","CONTRIBUTOR","FIRST_TIMER","FIRST_TIME_CONTRIBUTOR","MANNEQUIN","UNKNOWN",undefined]){
  const c=publicComment(comment({author_association:association}));assert.equal(incidentPhase(i,[c]),"Investigating");assert.equal(c.author.association,association===undefined||association==="UNKNOWN"?"UNKNOWN":association);
 }
 for(const user of [undefined,{id:7,login:"maintainer\nStatus: Monitoring",type:"User"},{id:7,login:"https://github.com/maintainer",type:"User"},{id:7,login:"maintainer",type:"Bot"},{id:41898282,login:"other[bot]",type:"Bot"},{id:1,login:"github-actions[bot]",type:"Bot"}]){
  assert.equal(incidentPhase(i,[publicComment(comment({user,author_association:"OWNER"}))]),"Investigating");
 }
 const automation=publicComment(comment({user:bot,author_association:"NONE"}));assert.equal(incidentPhase(i,[automation]),"Monitoring");
 assert.equal(incidentPhase(publicIssue(issue({labels:[{name:"status"}]})),[automation]),"Investigating");
});
test("community body does not gain phase authority merely by receiving a status label",()=>{
 const i=publicIssue(issue({user:human(8,"community"),author_association:"NONE",body:"Status: Monitoring"}));
 assert.equal(incidentPhase(i),"Investigating");assert.equal(phaseAuthority(i,i),"Discussion");
 assert.equal(incidentPhase(publicIssue(issue({user:human(8,"community"),author_association:"NONE",body:"Status: Identified",labels:[{name:"status"},{name:"monitoring"}]}))),"Monitoring");
});
test("Home/detail agree on canonical comment precedence, ties, outsiders and body baseline edits",async()=>{
 let current=issue(),comments=[];
 const client=createIncidentClient({owner:"nwplus",repo:"status"},async(url)=>Response.json(url.includes("/comments?")?comments:url.includes("/issues/1")?current:[current]),()=>start);
 const both=async(expected)=>{assert.equal((await client.list()).issues[0].phase,expected);assert.equal((await client.detail(1)).phase,expected);};
 await both("Investigating");
 current={...current,comments:1,updated_at:iso(5)};comments=[comment({body:"Status: Identified",created_at:iso(5),updated_at:iso(5)})];await both("Identified");
 current={...current,updated_at:iso(10)};comments[0]={...comments[0],body:"Status: Monitoring",updated_at:iso(10)};await both("Monitoring");
 assert.equal(current.body,issue().body,"initial body remains untouched during comment-only tests");
 current={...current,updated_at:iso(15),body:current.body+"\nCopy correction."};await both("Monitoring");
 current={...current,updated_at:iso(20),body:"Status: Identified\nA genuine body directive edit."};await both("Monitoring");
 current={...current,updated_at:iso(25)};comments[0]={...comments[0],updated_at:iso(25)};await both("Monitoring");
 current={...current,updated_at:iso(30),body:"Status: Investigating"};comments[0]={...comments[0],body:"Status: Identified",updated_at:iso(30)};await both("Identified");
 current={...current,comments:2,updated_at:iso(35)};comments.push(comment({id:13,user:human(9,"outsider"),author_association:"NONE",body:"Status: Monitoring",created_at:iso(35),updated_at:iso(35)}));await both("Identified");
 current={...current,state:"closed",closed_at:iso(40),updated_at:iso(40)};await both("Resolved");
});
test("closed/history and explicit labels avoid Home comment requests; comments fail closed and back off",async()=>{
 let paths=[];const client=createIncidentClient({owner:"nwplus",repo:"status"},async(url)=>{paths.push(url);return Response.json([issue({state:"closed",closed_at:iso(20),comments:100}),issue({number:2,labels:[{name:"status"},{name:"identified"}],comments:100})]);});
 const list=await client.list();assert.equal(paths.length,1);assert.deepEqual(list.issues.map(i=>i.phase),["Resolved","Identified"]);
 let calls=0;const failing=createIncidentClient({owner:"nwplus",repo:"status"},async(url)=>{calls++;return url.includes("/comments?")?new Response("{}",{status:429}):Response.json([issue({comments:1})]);},()=>start);
 await assert.rejects(failing.list(),/rate limited/);await assert.rejects(failing.list(),/rate limited/);assert.equal(calls,2);
});

import { spawnSync } from "node:child_process";
test("actual runner refreshes durable active notifications even when Git telemetry reads fail",()=>{
 const runnerUrl=new URL("./run-incidents.mjs",import.meta.url).href;
 const source=`
 import fs from 'node:fs/promises';import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
 const state=${JSON.stringify({...notificationState(),notificationSeries:{portal:{active:true,firstAttemptAt:start,lastAttemptAt:start}}})};
 const config={owner:'nwplus',repo:'status',sites:[{slug:'portal'},{slug:'website'}]};
 const settings={version:1,enabled:true,serverSiteSlugs:['portal','website'],notifications:{enabled:true}};
 const originalRead=fs.readFile;fs.readFile=async(path,...args)=>path==='incident-automation.json'?JSON.stringify(settings):path==='.upptimerc.yml'?JSON.stringify(config):originalRead(path,...args);
 cp.execFileSync=()=>{throw new Error('fixture telemetry failure');};syncBuiltinESMExports();
 Object.assign(process.env,{INCIDENT_AUTOMATION_ENABLED:'true',INCIDENT_METRICS_ENABLED:'true',GITHUB_REPOSITORY:'nwplus/status',GH_TOKEN:'fixture',GRAFANA_REMOTE_WRITE_URL:'https://prometheus-test.grafana.net/api/prom/push',GRAFANA_REMOTE_WRITE_HOST:'prometheus-test.grafana.net',GRAFANA_METRICS_USER:'fixture',GRAFANA_METRICS_WRITE_TOKEN:'fixture'});
 let saved=structuredClone(state), metricCalls=0, seq=0;
 globalThis.fetch=async(url,options={})=>{
  const u=new URL(url),path=u.pathname;
  if(u.hostname==='prometheus-test.grafana.net'){if(!saved.notificationSeries.portal.active||!saved.metricOutbox.some(r=>r.service==='portal'&&r.value===1))throw new Error('intent not saved');metricCalls++;return new Response('',{status:200});}
  if(u.hostname!=='api.github.com')throw new Error('unexpected host');
  if(path.endsWith('/issues')&&(!options.method||options.method==='GET'))return Response.json([]);
  if(path.endsWith('/labels'))return Response.json(['status','incident-automation','portal','website'].map(name=>({name})));
  if(path.includes('/git/ref/'))return Response.json({object:{sha:'base'}});
  if(path.endsWith('/contents/state.json'))return Response.json({encoding:'base64',size:JSON.stringify(state).length,content:Buffer.from(JSON.stringify(state)).toString('base64')});
  if(path.endsWith('/git/trees')){saved=JSON.parse(JSON.parse(options.body).tree[0].content);return Response.json({sha:'tree'});}
  if(path.endsWith('/git/commits'))return Response.json({sha:'commit-'+(++seq)});
  if(path.includes('/git/refs/'))return Response.json({object:{sha:'updated'}});
  throw new Error('unexpected fixture request');
 };
 let sourceFailure=false;try{await import(${JSON.stringify(runnerUrl)});}catch(e){if(!e.message.includes('source unavailable'))throw e;sourceFailure=true;}
 console.log(JSON.stringify({metricCalls,active:saved.notificationSeries.portal.active,outboxCleared:saved.metricOutbox.length===0,sourceFailure}));
 `;
 const result=spawnSync(process.execPath,["--input-type=module","--eval",source],{encoding:"utf8",timeout:20000});
 assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout.trim()),{metricCalls:1,active:true,outboxCleared:true,sourceFailure:true});
});
test("Home comment pagination and adaptive polling stay bounded and do not silently omit phase updates",async()=>{
 const paths=[];const client=createIncidentClient({owner:"nwplus",repo:"status"},async(url)=>{
  paths.push(url);
  if(url.includes('/comments?'))return Response.json([comment({id:12+paths.length,body:"Status: Identified"})]);
  return Response.json(Array.from({length:5},(_,n)=>issue({number:n+1,comments:1})));
 });
 const result=await client.list();assert.equal(paths.length,6);assert.equal(result.pollMs,600000);assert.ok(result.issues.every(i=>i.phase==="Identified"));
 let page=0;const paged=createIncidentClient({owner:"nwplus",repo:"status"},async(url)=>{
  if(!url.includes('/comments?'))return Response.json([issue({comments:2})]);
  page++;return Response.json([comment({id:page,body:page===1?"Status: Identified":"Status: Monitoring",updated_at:iso(page*5)})],{headers:page===1?{link:'<https://api.github.com/page2>; rel="next"'}:{}});
 });
 assert.equal((await paged.list()).issues[0].phase,"Monitoring");assert.equal(page,2);
});

test("unknown or single healthy observations cannot resolve a previously active series",()=>{
 const s=notificationState();s.notificationSeries={portal:{active:true}};s.services.portal.episode=null;
 s.services.portal.signals.server={valid:true,healthy:1};s.services.portal.signals.probe={valid:true,healthy:2};
 assert.equal(metricRows(s,observations("healthy","healthy"),start,slugs).find(r=>r.service==="portal").value,1);
 s.services.portal.signals.server.healthy=2;
 assert.equal(metricRows(s,observations("unknown","healthy"),start,slugs).find(r=>r.service==="portal").value,1);
});
test("a malformed persisted outbox cannot be interpreted as a recovery zero",async()=>{
 const s=notificationState();s.metricOutbox=[{service:"portal",at:start,value:2}];let writes=0,sends=0;
 await assert.rejects(publishMetrics(s,observations(),start,slugs,{save:async()=>{writes++;},deliver:async()=>{sends++;}}),/Invalid metric sample/);
 assert.equal(writes,0);assert.equal(sends,0);
});
test("missing comment count fetches authoritative comments instead of claiming zero",async()=>{
 let reads=0;const client=createIncidentClient({owner:"nwplus",repo:"status"},async(url)=>{reads++;return Response.json(url.includes('/comments?')?[comment()]:[issue({comments:undefined})]);});
 const result=await client.list();assert.equal(reads,2);assert.equal(result.issues[0].comments,null);assert.equal(result.issues[0].phase,"Monitoring");
});
test("rolling anonymous request cap fails closed before an extra outbound call",async()=>{
 let calls=0;const client=createIncidentClient({owner:"nwplus",repo:"status"},async()=>{calls++;return Response.json([issue()]);},()=>start);
 for(let n=0;n<48;n++)await client.list();
 await assert.rejects(client.list(),/request budget/);assert.equal(calls,48);
});
