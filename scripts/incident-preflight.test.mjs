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
 const values={org:{id:1,name:"PRIVATE_ORG_SENTINEL"},datasource:{uid:ids.datasourceUid,type:"prometheus",orgId:1,url:"https://PRIVATE_DATA_SOURCE_SENTINEL.invalid",basicAuthUser:"PRIVATE_USER_SENTINEL"},folder:{uid:ids.folderUid,title:"PRIVATE_FOLDER_SENTINEL"},receivers:[{name:"nwplus-slack",type:"slack",disableResolveMessage:false,settings:{recipient:"#team-dev-alerts",url:"https://hooks.slack.com/PRIVATE_WEBHOOK_SENTINEL",token:"PRIVATE_TOKEN_SENTINEL"}}],rules:[],...patch};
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
 assert.equal(report.codePlanReady,true);assert.equal(report.activationReady,false);assert.equal(report.pausedRule.isPaused,true);assert.equal(report.pausedRule.notification_settings.receiver,"nwplus-slack");assert.equal(snapshot.rules.existing,"absent");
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
  const file=join(dir,"snapshot.json");await writeFile(file,JSON.stringify(snapshot));const before=await readFile("incident-automation.json","utf8");
  const r=spawnSync(process.execPath,["scripts/preflight-incidents.mjs","--offline",file],{encoding:"utf8",timeout:10000});assert.equal(r.status,0,r.stderr);
  const out=JSON.parse(r.stdout);assert.equal(out.report.evidenceMode,"offline");assert.equal(out.report.activationReady,false);assert.equal(out.report.pausedRule.isPaused,true);assert.ok(!r.stdout.includes("PRIVATE_OFFLINE_SENTINEL"));assert.equal(await readFile("incident-automation.json","utf8"),before);
  const bad=spawnSync(process.execPath,["scripts/preflight-incidents.mjs","--apply",file],{encoding:"utf8",timeout:10000});assert.equal(bad.status,1);assert.ok(!bad.stderr.includes("PRIVATE_OFFLINE_SENTINEL"));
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
