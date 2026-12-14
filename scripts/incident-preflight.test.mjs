import test from "node:test";
import assert from "node:assert/strict";
import { collectGrafanaReadiness, readinessReport, ruleContractMatches } from "./incident-preflight.mjs";
import { grafanaIncidentRule } from "./incident-grafana-rule.mjs";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const now=Date.parse("2026-12-09T22:00:00.000Z"), ids={folderUid:"operations",datasourceUid:"grafanacloud-prom",orgID:1};
const held={enabled:false,notifications:{enabled:false},serverSiteSlugs:[]};
function fixture(patch={}) {
 const rule=grafanaIncidentRule(ids);
 const values={org:{id:1,name:"PRIVATE_ORG_SENTINEL"},datasource:{uid:ids.datasourceUid,type:"prometheus",orgId:1,url:"https://PRIVATE_DATA_SOURCE_SENTINEL.invalid",basicAuthUser:"PRIVATE_USER_SENTINEL"},folder:{uid:ids.folderUid,title:"PRIVATE_FOLDER_SENTINEL"},receivers:[{uid:"nwplus-slack",name:"nwPlus dev alerts",type:"slack",disableResolveMessage:false,settings:{recipient:"#team-dev-alerts",url:"https://hooks.slack.com/PRIVATE_WEBHOOK_SENTINEL",token:"PRIVATE_TOKEN_SENTINEL"}}],rules:[],...patch};
 const calls=[];
 const fetchImpl=async(url,options)=>{
  calls.push({url,options});const p=new URL(url).pathname;
  const key=p==="/api/org"?"org":p.startsWith("/api/datasources/")?"datasource":p.startsWith("/api/folders/")?"folder":p.endsWith("contact-points")?"receivers":"rules";
  return Response.json(values[key]);
 };
 return {values,calls,fetchImpl,rule};
}
const collect=async(f)=>collectGrafanaReadiness({origin:"https://nwplus.grafana.net",token:"PRIVATE_READ_TOKEN_SENTINEL",orgID:ids.orgID,folderUid:ids.folderUid,datasourceUid:ids.datasourceUid,fetchImpl:f.fetchImpl,now:()=>now});
test("collector is exactly five fixed GETs, no redirects, no secret/private provider fields",async()=>{
 const f=fixture(),snapshot=await collect(f),report=readinessReport(snapshot,held,{now,mode:"read-only"});
 assert.equal(f.calls.length,5);for(const c of f.calls){assert.equal(c.options.method,"GET");assert.equal(c.options.redirect,"error");assert.equal(new URL(c.url).origin,"https://nwplus.grafana.net");}
 const text=JSON.stringify({snapshot,report});for(const marker of ["PRIVATE_ORG_SENTINEL","PRIVATE_DATA_SOURCE_SENTINEL","PRIVATE_USER_SENTINEL","PRIVATE_FOLDER_SENTINEL","PRIVATE_WEBHOOK_SENTINEL","PRIVATE_TOKEN_SENTINEL","PRIVATE_READ_TOKEN_SENTINEL"])assert.ok(!text.includes(marker));
 assert.equal(report.codePlanReady,true);assert.equal(report.activationReady,false);assert.equal(report.pausedRule.isPaused,true);assert.equal(report.pausedRule.notification_settings.receiver,"nwPlus dev alerts");assert.equal(snapshot.rules.existing,"absent");
});
test("paused matching rule is accepted but live, drifted, ambiguous and duplicate rules never get an overwrite plan",async()=>{
 for(const kind of ["paused","active","drift","duplicate","ambiguous"]){const f=fixture();let r=structuredClone(f.rule);if(kind==="active")r.isPaused=false;if(kind==="drift")r.noDataState="OK";
 f.values.rules=[r];if(kind==="duplicate")f.values.rules.push({...structuredClone(f.rule),uid:"other-rule"});if(kind==="ambiguous")f.values.rules.push(structuredClone(r));
 const report=readinessReport(await collect(f),held,{now});assert.equal(report.codePlanReady,kind==="paused");assert.equal(report.pausedRule!==null,kind==="paused");assert.equal(report.activationReady,false);
 }
});
test("receiver name alone is not verified routing, and resolved delivery must be explicit",async()=>{
 for(const change of ["wrong-channel","channel-id","missing-destination","missing-resolved-setting","resolved-disabled","wrong-type","multiple","absent"]){
  const f=fixture(),r=f.values.receivers[0];
  if(change==="wrong-channel")r.settings.recipient="#other";if(change==="channel-id")r.settings.recipient="C123ABC";if(change==="missing-destination")delete r.settings.recipient;
  if(change==="missing-resolved-setting")delete r.disableResolveMessage;if(change==="resolved-disabled")r.disableResolveMessage=true;if(change==="wrong-type")r.type="email";
  if(change==="multiple")f.values.receivers.push(structuredClone(r));if(change==="absent")f.values.receivers=[];
  const report=readinessReport(await collect(f),held,{now});assert.equal(report.codePlanReady,false,change);assert.equal(report.pausedRule,null,change);
 }
});
test("403/404/429, malformed JSON and broken lists remain unknown, never healthy or absent",async()=>{
 for(const status of [403,404,429]){
  const f=fixture();f.fetchImpl=async()=>new Response("PRIVATE_FAILURE_BODY_SENTINEL",{status});const snapshot=await collect(f),r=readinessReport(snapshot,held,{now});
  assert.equal(r.codePlanReady,false);assert.equal(snapshot.rules.existing,"unknown");assert.ok(!JSON.stringify(snapshot).includes("PRIVATE_FAILURE_BODY_SENTINEL"));
 }
 const f=fixture({rules:[{uid:"missing-query-shape"}]});assert.equal((await collect(f)).rules.enumerationComplete,false);
 const malformed=fixture();malformed.fetchImpl=async()=>new Response("{PRIVATE_PARSE_SENTINEL");assert.equal(readinessReport(await collect(malformed),held,{now}).codePlanReady,false);
});
test("credential absence makes zero calls, unsupported origins/identifiers fail before networking",async()=>{
 let count=0;const fetchImpl=async()=>{count++;return Response.json({});};
 const snapshot=await collectGrafanaReadiness({origin:"https://nwplus.grafana.net",orgID:ids.orgID,folderUid:ids.folderUid,datasourceUid:ids.datasourceUid,fetchImpl,now:()=>now});assert.equal(snapshot.requests,0);assert.equal(count,0);
 for(const origin of ["http://nwplus.grafana.net","https://nwplus.grafana.net/","https://evil.invalid","https://nwplus.grafana.net?token=PRIVATE"]){await assert.rejects(collectGrafanaReadiness({origin,token:"fixture",...ids,fetchImpl}),/origin/);}
 await assert.rejects(collectGrafanaReadiness({origin:"https://nwplus.grafana.net",token:"fixture",folderUid:"../other",datasourceUid:ids.datasourceUid,fetchImpl}));assert.equal(count,0);
});
test("deadline bounds a fetch or response body that ignores abort, with no extra retries",async()=>{
 for(const phase of ["headers","body"]){let calls=0;const start=performance.now();
  const snapshot=await collectGrafanaReadiness({origin:"https://nwplus.grafana.net",token:"fixture",...ids,timeoutMs:30,fetchImpl:async()=>{calls++;return phase==="headers"?new Promise(()=>{}):new Response(new ReadableStream({pull(){return new Promise(()=>{});}}));}});
  assert.ok(performance.now()-start<500);assert.equal(calls,1);assert.equal(snapshot.requests,1);assert.equal(snapshot.readStates.org.state,"deadline-exceeded");
 }
});
test("oversized body and response exceptions cannot leak secret-shaped error text",async()=>{
 const f=fixture();let signal;f.fetchImpl=async(u,o)=>{signal=o.signal;return new Response("x",{headers:{"content-length":"524289"}});};assert.equal(readinessReport(await collect(f),held,{now}).codePlanReady,false);assert.equal(signal.aborted,true);
 const g=fixture();g.fetchImpl=async()=>{throw new Error("PRIVATE_EXCEPTION_SENTINEL");};assert.ok(!JSON.stringify(await collect(g)).includes("PRIVATE_EXCEPTION_SENTINEL"));
});
test("offline plan remains review-only, stale/future evidence and active local flags fail closed",async()=>{
 const snapshot=await collect(fixture());
 for(const observedAt of [new Date(now-3600001).toISOString(),new Date(now+1).toISOString(),"invalid"]){assert.equal(readinessReport({...snapshot,observedAt},held,{now}).codePlanReady,false);}
 for(const settings of [{...held,enabled:true},{...held,notifications:{enabled:true}},{...held,serverSiteSlugs:["portal"]}])assert.equal(readinessReport(snapshot,settings,{now}).codePlanReady,false);
 const report=readinessReport({...snapshot,token:"PRIVATE_EXTRA_SENTINEL",activationApproved:true,activationReady:true},held,{now});assert.equal(report.activationReady,false);assert.ok(!JSON.stringify(report).includes("PRIVATE_EXTRA_SENTINEL"));
});
test("rule contract checks preserve hysteresis ownership, KeepLast, stable grouping and exact query",()=>{
 const expected=grafanaIncidentRule(ids);assert.equal(ruleContractMatches(expected,expected),true);
 for(const key of ["isPaused","noDataState","execErrState","condition","ruleGroup"]){const changed=structuredClone(expected);changed[key]=key==="isPaused"?false:"wrong";assert.equal(ruleContractMatches(changed,expected),false,key);}
 const changed=structuredClone(expected);changed.data.push(structuredClone(changed.data[0]));assert.equal(ruleContractMatches(changed,expected),false);
});
test("offline CLI uses the same projection, never echoes arbitrary input and leaves files/settings untouched",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"incident-preflight-"));
 try{
  const snapshot=await collect(fixture());snapshot.observedAt=new Date().toISOString();snapshot.private="PRIVATE_OFFLINE_SENTINEL";
  const file=join(dir,"snapshot.json");await writeFile(file,JSON.stringify(snapshot));await writeFile(join(dir,"incident-automation.json"),JSON.stringify(held));const before=await readFile(join(dir,"incident-automation.json"),"utf8");
  const cli=join(process.cwd(),"scripts/preflight-incidents.mjs");
  const r=spawnSync(process.execPath,[cli,"--offline",file],{cwd:dir,encoding:"utf8",timeout:10000});assert.equal(r.status,0,r.stderr);
  const out=JSON.parse(r.stdout);assert.equal(out.report.evidenceMode,"offline");assert.equal(out.report.activationReady,false);assert.equal(out.report.pausedRule.isPaused,true);assert.ok(!r.stdout.includes("PRIVATE_OFFLINE_SENTINEL"));assert.equal(await readFile(join(dir,"incident-automation.json"),"utf8"),before);
  const bad=spawnSync(process.execPath,[cli,"--apply",file],{cwd:dir,encoding:"utf8",timeout:10000});assert.equal(bad.status,1);assert.ok(!bad.stderr.includes("PRIVATE_OFFLINE_SENTINEL"));
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("an unexpected organization cannot drive a plan or further provider reads",async()=>{
 const f=fixture({org:{id:2}}),snapshot=await collect(f);assert.equal(f.calls.length,1);assert.equal(snapshot.orgID,null);assert.equal(snapshot.readStates.datasource.state,"scope-unverified");assert.equal(readinessReport(snapshot,held,{now}).codePlanReady,false);
});

test("malformed receiver/query inventories never prove absence, and extra rule metadata requires review",async()=>{
 for(const patch of [{receivers:[null]},{receivers:[{name:"nwplus-slack"}]},{rules:[{uid:"bad",data:[{model:[]}]}]}]){
  const report=readinessReport(await collect(fixture(patch)),held,{now});assert.equal(report.codePlanReady,false);
 }
 const expected=grafanaIncidentRule(ids);
 for(const key of ["labels","annotations"]){const r=structuredClone(expected);r[key].unexpected="PRIVATE_EXTRA_METADATA";assert.equal(ruleContractMatches(r,expected),false);}
});

test("behavior-bearing rule mutations are drift, never a paused proposal",async(t)=>{
 const mutations={
  mute_time_intervals:r=>{r.notification_settings.mute_time_intervals=["always"];},
  active_time_intervals:r=>{r.notification_settings.active_time_intervals=["office-hours"];},
  keepFiringFor:r=>{r.keepFiringFor="10m";},
  prometheusRange:r=>{r.data[0].relativeTimeRange={from:60,to:0};},
  expressionRange:r=>{r.data[1].relativeTimeRange={from:60,to:0};},
  unknownRootBehavior:r=>{r.futureBehavior=true;},
  unknownRoutingBehavior:r=>{r.notification_settings.futureBehavior=true;},
  unknownQueryBehavior:r=>{r.data[0].futureBehavior=true;},
 };
 for(const [name,mutate] of Object.entries(mutations))await t.test(name,async()=>{
  const f=fixture();const r=structuredClone(f.rule);mutate(r);f.values.rules=[r];
  assert.equal(ruleContractMatches(r,f.rule),false);
  const snapshot=await collect(f),report=readinessReport(snapshot,held,{now});
  assert.equal(snapshot.rules.existing,"paused-drift");assert.equal(report.codePlanReady,false);assert.equal(report.pausedRule,null);assert.equal(report.activationReady,false);
 });
});
test("non-inspectable other rules make direct-reference coverage unknown",async(t)=>{
 const queries={
  numericExpr:[{refId:"A",datasourceUid:ids.datasourceUid,model:{expr:123}}],
  emptyModel:[{refId:"A",datasourceUid:ids.datasourceUid,model:{}}],
  emptyData:[],
  numericExpression:[{refId:"B",datasourceUid:"__expr__",model:{type:"math",expression:123}}],
  missingExpression:[{refId:"B",datasourceUid:"__expr__",model:{type:"math"}}],
 };
 for(const [name,data] of Object.entries(queries))await t.test(name,async()=>{
  const snapshot=await collect(fixture({rules:[{uid:"another-rule",data}]})),report=readinessReport(snapshot,held,{now});
  assert.equal(snapshot.rules.enumerationComplete,false);assert.equal(snapshot.rules.otherDirectMetricReferences,null);assert.equal(snapshot.rules.existing,"unknown");
  assert.equal(report.codePlanReady,false);assert.equal(report.pausedRule,null);assert.equal(report.activationReady,false);
 });
});
test("report normalizes parseable timestamps instead of echoing trailing private text",async()=>{
 const snapshot=await collect(fixture());const observedAt=new Date(now).toUTCString()+" (PRIVATE_OFFLINE_SENTINEL)";
 assert.equal(Date.parse(observedAt),now);
 const report=readinessReport({...snapshot,observedAt},held,{now});
 assert.equal(report.observedAt,new Date(now).toISOString());assert.equal(report.activationReady,false);assert.ok(!JSON.stringify(report).includes("PRIVATE_OFFLINE_SENTINEL"));
});
test("actual offline CLI never prints private text attached to a parseable date",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"incident-preflight-date-"));
 try{
  const snapshot=await collect(fixture());snapshot.observedAt=new Date().toUTCString()+" (PRIVATE_OFFLINE_SENTINEL)";
  const file=join(dir,"snapshot.json");await writeFile(file,JSON.stringify(snapshot));await writeFile(join(dir,"incident-automation.json"),JSON.stringify(held));
  const cli=join(process.cwd(),"scripts/preflight-incidents.mjs");
  const r=spawnSync(process.execPath,[cli,"--offline",file],{cwd:dir,encoding:"utf8",timeout:10000});
  assert.equal(r.status,0,r.stderr);assert.ok(!(r.stdout+r.stderr).includes("PRIVATE_OFFLINE_SENTINEL"));
  assert.equal(JSON.parse(r.stdout).report.observedAt,new Date(Date.parse(snapshot.observedAt)).toISOString());
  assert.equal(JSON.parse(r.stdout).report.activationReady,false);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("only explicit harmless provider metadata and known omitted defaults are normalized",async()=>{
 const f=fixture(),r=structuredClone(f.rule);
 Object.assign(r,{id:42,updated:"2026-12-09T22:00:00Z",provenance:"api",keepFiringFor:"0s"});
 Object.assign(r.notification_settings,{mute_time_intervals:[],active_time_intervals:[]});
 r.notification_settings.group_by.reverse();r.data.reverse();for(const q of r.data)q.queryType="";
 assert.equal(ruleContractMatches(r,f.rule),true);f.values.rules=[r];
 const report=readinessReport(await collect(f),held,{now});assert.equal(report.codePlanReady,true);assert.equal(report.pausedRule.isPaused,true);assert.equal(report.activationReady,false);
 for(const bad of [null,0,"0m"]){const x=structuredClone(f.rule);x.keepFiringFor=bad;assert.equal(ruleContractMatches(x,f.rule),false);}
 const missing=structuredClone(f.rule);delete missing.data[1].relativeTimeRange;assert.equal(ruleContractMatches(missing,f.rule),false);
 const unknown=structuredClone(f.rule);unknown.data[0].model.futureBehavior=true;assert.equal(ruleContractMatches(unknown,f.rule),false);
 const metadata=structuredClone(f.rule);metadata.providerMetadata={anything:true};assert.equal(ruleContractMatches(metadata,f.rule),false);
});
test("valid direct/expression queries are inspected while unsupported datasources/types remain incomplete",async()=>{
 const f=fixture(),other=structuredClone(f.rule);other.uid="other-rule";other.data[0].model.expr="probe_success";
 f.values.rules=[other];let snapshot=await collect(f);assert.equal(snapshot.rules.enumerationComplete,true);assert.equal(snapshot.rules.otherDirectMetricReferences,0);
 for(const type of ["math","reduce","threshold","resample"]){other.data[1].model.type=type;snapshot=await collect(f);assert.equal(snapshot.rules.enumerationComplete,true,type);}
 other.data[0].model.expr=f.rule.data[0].model.expr;snapshot=await collect(f);assert.equal(snapshot.rules.otherDirectMetricReferences,1);assert.equal(readinessReport(snapshot,held,{now}).pausedRule,null);
 other.data[0].datasourceUid="unverified-source";snapshot=await collect(f);assert.equal(snapshot.rules.enumerationComplete,false);assert.equal(snapshot.rules.otherDirectMetricReferences,null);
 other.data[0].datasourceUid=ids.datasourceUid;other.data[1].model.type="unknown-expression-type";snapshot=await collect(f);assert.equal(snapshot.rules.enumerationComplete,false);
});


test("contact-point UID and routing name are distinct pinned identities",async()=>{
 const f=fixture(),snapshot=await collect(f),report=readinessReport(snapshot,held,{now});
 assert.equal(snapshot.receiver.identityVerified,true);
 assert.equal(snapshot.receiver.count,1);
 assert.equal(report.codePlanReady,true);
 assert.equal(report.pausedRule.notification_settings.receiver,"nwPlus dev alerts");
 assert.notEqual(report.pausedRule.notification_settings.receiver,f.values.receivers[0].uid);
 assert.equal(report.activationReady,false);
 // An old snapshot cannot acquire identity evidence merely by being re-read.
 delete snapshot.receiver.identityVerified;
 const old=readinessReport(snapshot,held,{now});
 assert.equal(old.codePlanReady,false);assert.equal(old.pausedRule,null);
 assert.equal(old.checks.find(c=>c.id==="receiver-identity-and-name").state,"unknown");
});

test("renamed, replaced, duplicate and ambiguous contact points never produce a rule",async(t)=>{
 const mutations={
  renamed:r=>{r[0].name="renamed alerts";},
  uidAsName:r=>{r[0].name="nwplus-slack";},
  replacedUid:r=>{r[0].uid="replacement";},
  missingUid:r=>{delete r[0].uid;},
  missingName:r=>{delete r[0].name;},
  duplicateUid:r=>{r.push({...structuredClone(r[0]),name:"other alerts"});},
  sharedName:r=>{r.push({...structuredClone(r[0]),uid:"other-slack"});},
  sharedNameNonSlack:r=>{r.push({...structuredClone(r[0]),uid:"other-email",type:"email"});},
  splitIdentity:r=>{const other={...structuredClone(r[0]),uid:"replacement"};r[0].name="renamed alerts";r.push(other);},
  absent:r=>{r.length=0;},
  malformedUnrelated:r=>{r.push({uid:"other",name:"uninspectable"});},
  oversized:r=>{for(let i=1;i<=200;i++)r.push({...structuredClone(r[0]),uid:"other-"+i,name:"other "+i});},
 };
 for(const [name,mutate] of Object.entries(mutations))await t.test(name,async()=>{
  const f=fixture();mutate(f.values.receivers);
  const snapshot=await collect(f),report=readinessReport(snapshot,held,{now});
  assert.notEqual(snapshot.receiver.identityVerified,true);
  assert.equal(report.codePlanReady,false);assert.equal(report.pausedRule,null);assert.equal(report.activationReady,false);
 });
});

test("unrelated valid contact points do not alias the pinned routing name",async()=>{
 const f=fixture();f.values.receivers.push({uid:"unrelated",name:"other alerts",type:"email"});
 assert.equal(readinessReport(await collect(f),held,{now}).codePlanReady,true);
});

test("legacy UID receiver and renamed or unknown rule routing remain drift",async(t)=>{
 for(const receiver of ["nwplus-slack","renamed alerts","unknown alerts"])await t.test(receiver,async()=>{
  const f=fixture(),rule=structuredClone(f.rule);rule.notification_settings.receiver=receiver;f.values.rules=[rule];
  assert.equal(ruleContractMatches(rule,f.rule),false);
  const snapshot=await collect(f),report=readinessReport(snapshot,held,{now});
  assert.equal(snapshot.rules.existing,"paused-drift");assert.equal(report.codePlanReady,false);
  assert.equal(report.pausedRule,null);assert.equal(report.activationReady,false);
 });
});


test("observed null record, zero snake-case recovery and one-day reminder are exact equivalents",async()=>{
 const expected=grafanaIncidentRule(ids);
 for(const variant of ["record","keep_firing_for","reminder","combined","both-zero-aliases"]){
  const r=structuredClone(expected);
  if(["record","combined"].includes(variant))r.record=null;
  if(["keep_firing_for","combined","both-zero-aliases"].includes(variant))r.keep_firing_for="0s";
  if(variant==="both-zero-aliases")r.keepFiringFor="0s";
  if(["reminder","combined"].includes(variant))r.notification_settings.repeat_interval="1d";
  const before=structuredClone(r);assert.equal(ruleContractMatches(r,expected),true,variant);assert.deepEqual(r,before);
  const f=fixture({rules:[r]}),snapshot=await collect(f),report=readinessReport(snapshot,held,{now});
  assert.equal(snapshot.rules.existing,"paused-match",variant);assert.equal(report.codePlanReady,true,variant);
  assert.equal(report.activationReady,false);assert.equal(report.pausedRule.isPaused,true);assert.equal(f.calls.length,5);
 }
});

test("provider compatibility never hides recording, recovery, reminder or other behavioral drift",async(t)=>{
 const mutations={
  ...Object.fromEntries([false,0,"",[],{},true].map((v,i)=>["record-"+i,r=>{r.record=v;}])),
  ...Object.fromEntries(["1s","10m","0m",0,null,false,{}].map((v,i)=>["recovery-"+i,r=>{r.keep_firing_for=v;}])),
  ...Object.fromEntries(["1h","23h","25h","1d1s","0d","1D",1,null].map((v,i)=>["reminder-"+i,r=>{r.notification_settings.repeat_interval=v;}])),
  conflictingAliases:r=>{r.keepFiringFor="10m";r.keep_firing_for="0s";},
  reverseConflict:r=>{r.keepFiringFor="0s";r.keep_firing_for="10m";},
  active:r=>{r.isPaused=false;},
  unknownRoot:r=>{r.futureBehavior=true;},
  unknownRouting:r=>{r.notification_settings.futureBehavior=true;},
  unknownQuery:r=>{r.data[0].futureBehavior=true;},
  changedQuery:r=>{r.data[0].model.expr="probe_success";},
  changedReceiver:r=>{r.notification_settings.receiver="nwplus-slack";},
 };
 for(const [name,mutate] of Object.entries(mutations))await t.test(name,async()=>{
  const f=fixture(),r=structuredClone(f.rule);r.record=null;r.keep_firing_for="0s";r.notification_settings.repeat_interval="1d";
  mutate(r);assert.equal(ruleContractMatches(r,f.rule),false,name);f.values.rules=[r];
  const report=readinessReport(await collect(f),held,{now});assert.equal(report.codePlanReady,false,name);
  assert.equal(report.pausedRule,null,name);assert.equal(report.activationReady,false,name);
 });
});


test("undefined own-properties remain invalid for the direct matcher, not invented provider JSON",()=>{
 const expected=grafanaIncidentRule(ids);
 for(const key of ["record","keep_firing_for"]){
  const actual=structuredClone(expected);actual[key]=undefined;
  assert.equal(ruleContractMatches(actual,expected),false,key);
  assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(actual)),key),false);
 }
});
