import test from "node:test";
import assert from "node:assert/strict";
import { createIncidentClient } from "./incident-data.mjs";
const at="2026-12-08T12:00:00.000Z", iso=(min)=>new Date(Date.parse(at)+min*60000).toISOString();
const config={owner:"nwplus",repo:"status"},bot={id:41898282,login:"github-actions[bot]",type:"Bot"};
const original=()=>({number:1,title:"Portal",body:"Status: Investigating",state:"open",user:bot,author_association:"NONE",labels:[{name:"status"},{name:"incident-automation"}],created_at:at,updated_at:at,closed_at:null,comments:0});
const update=(patch={})=>({id:12,body:"Status: Monitoring",user:{id:7,login:"maintainer",type:"User"},author_association:"MEMBER",created_at:iso(5),updated_at:iso(5),...patch});
test("warm Home/detail, reload-equivalent and fresh clients use only identical canonical records",async()=>{
 let issue=original(),comments=[];
 const make=()=>createIncidentClient(config,async(url)=>Response.json(url.includes('/comments?')?comments:url.includes('/issues/1')?issue:[issue]),()=>Date.parse(issue.updated_at));
 const warm=make();const check=async(expected)=>{
  const snapshot=JSON.stringify([issue,comments]);
  assert.equal((await warm.list()).issues[0].phase,expected);assert.equal((await warm.detail(1)).phase,expected);
  assert.equal((await make().list()).issues[0].phase,expected);assert.equal((await make().detail(1)).phase,expected);
  assert.equal(JSON.stringify([issue,comments]),snapshot); // Production projection never mutates canonical fixtures.
 };
 await check("Investigating");
 issue={...issue,comments:1,updated_at:iso(5)};comments=[update()];await check("Monitoring");
 issue={...issue,body:"Status: Identified\nBody-only edit at12:20.",updated_at:iso(20)};await check("Monitoring");
 assert.equal(comments[0].updated_at,iso(5));
 issue={...issue,labels:[...issue.labels,{name:"identified"}],updated_at:iso(25)};await check("Identified");
 issue={...issue,labels:issue.labels.filter(l=>l.name!=="identified"),updated_at:iso(30)};await check("Monitoring");
 issue={...issue,updated_at:iso(35)};comments[0]={...comments[0],body:"Status: Investigating",updated_at:iso(35)};await check("Investigating");
 issue={...issue,comments:0,updated_at:iso(40)};comments=[];await check("Identified");
 issue={...issue,comments:1,updated_at:iso(45)};comments=[update({author_association:"NONE",body:"Status: Monitoring",updated_at:iso(45)})];await check("Identified");
 issue={...issue,updated_at:iso(50)};comments[0]={...comments[0],author_association:undefined};await check("Identified");
 issue={...issue,comments:3,updated_at:iso(55)};comments.push(update({id:20,body:"Status: Identified",updated_at:iso(55)}),update({id:21,body:"Status: Monitoring",updated_at:iso(55)}));await check("Monitoring");
 issue={...issue,state:"closed",closed_at:iso(60),updated_at:iso(60)};await check("Resolved");
});
