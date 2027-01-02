import test from "node:test";
import assert from "node:assert/strict";
import {buildModelGeneratedHierarchy,validateGeneratedHierarchyRecord} from "../conversation-memory-hierarchy.js";
const identity={valid:true,chatId:"chat-a",branchId:"branch-a"};
const claim=(id,ordinal=0,quote="Mara opens the door.")=>({id,kind:"event",text:quote,chapterKey:"Chapter 1",arcKey:"Arc 1",volumeKey:"Campaign",groundingStatus:"verified",firstSourceOrdinal:ordinal,firstSourceOffset:0,supportGroups:[[{messageId:"m"+ordinal,sourceHash:"a".repeat(64),chatId:"chat-a",branchId:"branch-a",start:0,end:quote.length,sourceOrdinal:ordinal,evidenceQuote:quote,sourceRole:"assistant",sourceSpeaker:"Mara",sourceSpeakerId:"character:mara",sourceSpeakerStatus:"known"}]]});
const response=input=>({summary:"A source-grounded event.",claimIds:input.expectedClaimIds,sourceRanges:input.sourceRanges,childIds:input.expectedChildIds,chronology:{startOrdinal:Math.min(...input.sourceRanges.map(x=>x.sourceOrdinal)),endOrdinal:Math.max(...input.sourceRanges.map(x=>x.sourceOrdinal))},unresolvedThreads:["Visitor identity unresolved."],uncertainty:["Intent is uncertain."],speakerAttribution:[],contradictions:[],dialogueReferences:[]});
test("generates chapter, arc and volume summaries with complete immediate-child mappings",async()=>{const calls=[];const result=await buildModelGeneratedHierarchy({claims:[claim("c1"),claim("c2",1)],identity,sourceFingerprint:"b".repeat(64),profileAdapter:{requestHierarchy:async x=>(calls.push(x),{status:"success",record:response(x.input)})}});assert.equal(result.status,"success");const scene=result.summaries.find(x=>x.kind==="scene"),chapter=result.summaries.find(x=>x.kind==="chapter"),arc=result.summaries.find(x=>x.kind==="arc"),volume=result.summaries.find(x=>x.kind==="volume");assert.equal(scene.parentId,chapter.id);assert.equal(chapter.parentId,arc.id);assert.equal(arc.parentId,volume.id);assert.deepEqual(chapter.childIds,[scene.id]);assert.deepEqual(arc.childIds,[chapter.id]);assert.deepEqual(volume.childIds,[arc.id]);assert.equal(calls.length,4);assert.doesNotMatch(scene.text,/Present in scene:|Other explicitly present:|Scene participants are not identified/);assert.match(scene.text,/A source-grounded event\./);});
test("rejects fabricated, duplicate, cross-chat, cross-branch and non-owned references",()=>{const c=claim("c1"),r=c.supportGroups[0][0],expected={id:"id",kind:"chapter",childIds:[],claimIds:["c1"],sourceRanges:[r],pipelineVersion:"p"},base=response({expectedClaimIds:["c1"],expectedChildIds:[],sourceRanges:[r]}),map=new Map([["c1",c]]);for(const raw of [{...base,claimIds:["fake"]},{...base,claimIds:["c1","c1"]},{...base,sourceRanges:[{...r,chatId:"chat-b"}]},{...base,sourceRanges:[{...r,branchId:"branch-b"}]},{...base,sourceRanges:[{...r,start:1}]}])assert.throws(()=>validateGeneratedHierarchyRecord(raw,expected,identity,map,new Map(),"b".repeat(64)));});
test("rejects incorrect chronology and fabricated dialogue provenance",()=>{const c=claim("c1"),r=c.supportGroups[0][0],expected={id:"id",kind:"chapter",childIds:[],claimIds:["c1"],sourceRanges:[r],pipelineVersion:"p"},base=response({expectedClaimIds:["c1"],expectedChildIds:[],sourceRanges:[r]}),map=new Map([["c1",c]]);assert.throws(()=>validateGeneratedHierarchyRecord({...base,chronology:{startOrdinal:8,endOrdinal:9}},expected,identity,map,new Map(),"b".repeat(64)));assert.throws(()=>validateGeneratedHierarchyRecord({...base,dialogueReferences:[{claimId:"c1",quote:"fabricated",sourceRange:r}]},expected,identity,map,new Map(),"b".repeat(64)));});
test("partial provider failure returns no publishable hierarchy",async()=>{let n=0;const result=await buildModelGeneratedHierarchy({claims:[claim("c1"),claim("c2",1)],identity,sourceFingerprint:"b".repeat(64),profileAdapter:{requestHierarchy:async x=>++n===2?{status:"timeout"}:{status:"success",record:response(x.input)}}});assert.equal(result.status,"timeout");assert.deepEqual(result.summaries,[]);});
test("duplicate accepted claim IDs fail closed before provider dispatch",async()=>{const result=await buildModelGeneratedHierarchy({claims:[claim("same"),claim("same",1)],identity,sourceFingerprint:"b".repeat(64),profileAdapter:{requestHierarchy:async()=>{throw Error("must not run");}}});assert.equal(result.status,"invalid-response");});

test("oversized chapter groups split deterministically into bounded parent-linked nodes",async()=>{
 const claims=Array.from({length:85},(_,i)=>claim("c"+i,i,"Evidence "+i));
 const result=await buildModelGeneratedHierarchy({claims,identity,sourceFingerprint:"c".repeat(64),profileAdapter:{requestHierarchy:async x=>({status:"success",record:response(x.input)})}});
 assert.equal(result.status,"success");
 const scenes=result.summaries.filter(x=>x.kind==="scene");
 const chapters=result.summaries.filter(x=>x.kind==="chapter");
 assert.ok(scenes.length>=2,"oversized scene input must split into multiple bounded nodes");
 assert.ok(chapters.length>=1,"oversized chapter input must remain represented by bounded chapter nodes");
 assert.ok(scenes.every(x=>x.claimIds.length<=40&&x.summary.length<=6000));
 assert.ok(scenes.every(x=>result.summaries.some(p=>p.id===x.parentId)));
 assert.equal(new Set(scenes.flatMap(x=>x.claimIds)).size,85);
});

test("incremental append reuses unchanged scene summaries and rebuilds affected ancestors",async()=>{
 const firstClaims=[{...claim("a1",0),sceneKey:"scene-a",chapterKey:"chapter-a",arcKey:"arc-a",volumeKey:"volume-a"},
  {...claim("b1",1),sceneKey:"scene-b",chapterKey:"chapter-a",arcKey:"arc-a",volumeKey:"volume-a"}];
 let firstCalls=0;
 const adapter={requestHierarchy:async x=>(firstCalls++,{status:"success",record:response(x.input)})};
 const first=await buildModelGeneratedHierarchy({claims:firstClaims,identity,sourceFingerprint:"d".repeat(64),profileAdapter:adapter});
 assert.equal(first.status,"success");
 const reusedIds=first.summaries.filter(x=>x.kind==="scene").map(x=>x.id);
 let secondCalls=0;
 const nextClaims=[...firstClaims,{...claim("c1",2),sceneKey:"scene-c",chapterKey:"chapter-a",arcKey:"arc-a",volumeKey:"volume-a"}];
 const second=await buildModelGeneratedHierarchy({claims:nextClaims,identity,sourceFingerprint:"e".repeat(64),profileAdapter:{requestHierarchy:async x=>(secondCalls++,{status:"success",record:response(x.input)})},previousSummaries:first.summaries});
 assert.equal(second.status,"success");
 assert.ok(reusedIds.every(id=>second.summaries.some(x=>x.id===id)));
 assert.equal(secondCalls,4,"only the new scene and affected chapter/arc/volume ancestors are regenerated");
 assert.ok(firstCalls>0);
});

test("does not append speaker-derived participant inventories to any hierarchy level",async()=>{const result=await buildModelGeneratedHierarchy({claims:[claim("c1")],identity,sourceFingerprint:"f".repeat(64),profileAdapter:{requestHierarchy:async x=>({status:"success",record:{...response(x.input),summary:"Mara opens the door while Julian waits nearby."}})}});assert.equal(result.status,"success");for(const summary of result.summaries){assert.doesNotMatch(summary.text,/Present in scene:|Other explicitly present:|Scene participants are not identified/);assert.match(summary.text,/Mara opens the door/);}});
