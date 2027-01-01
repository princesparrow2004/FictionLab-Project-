import { sha256Hex } from "./runtime-contract.js";
import { MEMORY_MODEL_VERSION } from "./conversation-memory-structured.js";
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const fail=m=>{throw Object.assign(new Error(m),{code:"invalid-response"});};
const rangeKey=r=>JSON.stringify([r.messageId,r.sourceHash,r.chatId,r.branchId,r.start,r.end]);
const strings=(v,max=120)=>Array.isArray(v)&&v.length<=max&&v.every(x=>typeof x==="string"&&x.length>0&&x.length<=300&&x.trim()===x);
function rangesOf(claims){const map=new Map();for(const c of claims)for(const g of c.supportGroups||[])for(const r of g||[])map.set(rangeKey(r),{messageId:r.messageId,sourceHash:r.sourceHash,chatId:r.chatId,branchId:r.branchId,start:r.start,end:r.end,sourceOrdinal:r.sourceOrdinal,sourceRole:r.sourceRole??"",sourceSpeaker:r.sourceSpeaker??"",sourceSpeakerId:r.sourceSpeakerId??null,sourceSpeakerStatus:r.sourceSpeakerStatus??"unknown"});return [...map.values()].sort((a,b)=>a.sourceOrdinal-b.sourceOrdinal||a.start-b.start||a.end-b.end);}
export function validateGeneratedHierarchyRecord(raw,expected,identity,claims,children,fingerprint){
 if(!raw||typeof raw!=="object"||Array.isArray(raw))fail("Hierarchy response must be an object.");
 const keys=["summary","claimIds","sourceRanges","childIds","chronology","unresolvedThreads","uncertainty","speakerAttribution","contradictions","dialogueReferences"];
 if(Object.keys(raw).some(k=>!keys.includes(k))||typeof raw.summary!=="string"||!raw.summary.trim()||raw.summary.length>6000||
 !strings(raw.claimIds)||!strings(raw.childIds)||!Array.isArray(raw.sourceRanges)||raw.sourceRanges.length>500||
 !strings(raw.unresolvedThreads,100)||!strings(raw.uncertainty,100)||!Array.isArray(raw.speakerAttribution)||raw.speakerAttribution.length>100||
 !Array.isArray(raw.contradictions)||raw.contradictions.length>100||!Array.isArray(raw.dialogueReferences)||raw.dialogueReferences.length>100||
 !raw.chronology||!Number.isSafeInteger(raw.chronology.startOrdinal)||!Number.isSafeInteger(raw.chronology.endOrdinal))fail("Malformed hierarchy response.");
 if(new Set(raw.claimIds).size!==raw.claimIds.length||new Set(raw.childIds).size!==raw.childIds.length||new Set(raw.sourceRanges.map(rangeKey)).size!==raw.sourceRanges.length)fail("Duplicate hierarchy reference.");
 if(raw.claimIds.length!==expected.claimIds.length||expected.claimIds.some(id=>!raw.claimIds.includes(id))||
 raw.childIds.length!==expected.childIds.length||expected.childIds.some(id=>!raw.childIds.includes(id)))fail("Hierarchy response omitted or fabricated an immediate reference.");
 if(raw.claimIds.some(id=>!claims.has(id))||raw.childIds.some(id=>!children.has(id)))fail("Unknown hierarchy reference.");
 const permitted=new Map(expected.sourceRanges.map(r=>[rangeKey(r),r]));
 if(raw.sourceRanges.length!==permitted.size||raw.sourceRanges.some(r=>!permitted.has(rangeKey(r))))fail("Non-owned source range.");
 const ord=expected.sourceRanges.map(r=>r.sourceOrdinal);
 if(!ord.length||raw.chronology.startOrdinal!==Math.min(...ord)||raw.chronology.endOrdinal!==Math.max(...ord))fail("Incorrect hierarchy chronology.");
 const normalizedSpeakerAttribution=[];
 for(const item of raw.speakerAttribution){
  // Speaker attribution is optional enrichment. A single unsupported model
  // attribution must not discard an otherwise structurally valid narrative.
  if(!item||typeof item!=="object"||Array.isArray(item)||!expected.claimIds.includes(item.claimId)||
      typeof item.speakerId!=="string"||!item.speakerId.trim()||
      typeof item.speakerLabel!=="string"||!item.speakerLabel.trim()||
      !item.sourceRange||typeof item.sourceRange!=="object"||Array.isArray(item.sourceRange))continue;
  const source=permitted.get(rangeKey(item.sourceRange)),claim=claims.get(item.claimId);
  if(!source||!["known","host-message-id","unique-host-name","host-active-character"].includes(source.sourceSpeakerStatus)||
      typeof source.sourceSpeakerId!=="string"||!source.sourceSpeakerId||
      typeof source.sourceSpeaker!=="string"||!source.sourceSpeaker||
      item.speakerId!==source.sourceSpeakerId||item.speakerLabel!==source.sourceSpeaker||
      !(claim?.supportGroups||[]).flat().some(r=>rangeKey(r)===rangeKey(source)))continue;
  normalizedSpeakerAttribution.push({claimId:item.claimId,speakerId:source.sourceSpeakerId,
      speakerLabel:source.sourceSpeaker,sourceRange:{...source}});
 }
 for(const item of raw.dialogueReferences){if(!item||!expected.claimIds.includes(item.claimId)||typeof item.quote!=="string"||!item.sourceRange||!permitted.has(rangeKey(item.sourceRange)))fail("Invalid dialogue provenance.");const c=claims.get(item.claimId);if(!(c.supportGroups||[]).flat().some(r=>rangeKey(r)===rangeKey(item.sourceRange)&&r.evidenceQuote===item.quote))fail("Dialogue reference is not an exact accepted quote.");}
 for(const item of raw.contradictions){if(!item||!strings(item.claimIds,20)||item.claimIds.length<2||item.claimIds.some(id=>!expected.claimIds.includes(id))||typeof item.description!=="string"||!item.description.trim()||item.description.length>1000)fail("Unsupported contradiction.");const supported=item.claimIds.some(id=>{const c=claims.get(id),target=c?.relation?.targetClaimId;return c?.relation?.type==="contradiction"&&item.claimIds.includes(target);});if(!supported)fail("Contradiction is not backed by an accepted contradiction relation.");}
 return {id:expected.id,kind:expected.kind,parentId:null,childIds:[...raw.childIds],claimIds:[...raw.claimIds],
 sourceRanges:raw.sourceRanges.map(r=>({...permitted.get(rangeKey(r))})),summary:raw.summary.trim(),chronology:{...raw.chronology},
 unresolvedThreads:[...raw.unresolvedThreads],uncertainty:[...raw.uncertainty],speakerAttribution:normalizedSpeakerAttribution,
 contradictions:raw.contradictions,dialogueReferences:raw.dialogueReferences,sourceFingerprint:fingerprint,
 chatId:identity.chatId,branchId:identity.branchId,pipelineVersion:expected.pipelineVersion,modelVersion:MEMORY_MODEL_VERSION,schemaVersion:1};
}
export async function buildModelGeneratedHierarchy({claims,identity,sourceFingerprint,profileAdapter,signal,previousSummaries=[],pipelineVersion="r4b-hierarchy-1"}={}){
 if(!identity?.valid||!Array.isArray(claims)||!profileAdapter?.requestHierarchy||typeof sourceFingerprint!=="string")return{status:"unavailable",summaries:[]};
 const accepted=new Map(claims.map(c=>[c.id,c]));if(accepted.size!==claims.length)return{status:"invalid-response",summaries:[]};
 const groups=new Map();for(const c of claims){const k=String(c.chapterKey||c.sceneKey||"unassigned").slice(0,120);const a=groups.get(k)||[];a.push(c);groups.set(k,a);}
 const ordered=[...groups].sort((a,b)=>Math.min(...a[1].map(c=>c.firstSourceOrdinal))-Math.min(...b[1].map(c=>c.firstSourceOrdinal))||a[0].localeCompare(b[0]));
 const summaries=[],chapters=[];
 const previousById=new Map((Array.isArray(previousSummaries)?previousSummaries:[]).map(item=>[item.id,item]));
 const partition=(items,maxItems,maxChars,sizeOf)=>{const out=[];let batch=[],size=0;for(const item of items){const n=sizeOf(item);if(batch.length&&(batch.length>=maxItems||size+n>maxChars)){out.push(batch);batch=[];size=0;}if(n>maxChars)fail("A hierarchy input item exceeds the bounded request size.");batch.push(item);size+=n;}if(batch.length)out.push(batch);return out;};
 async function make(kind,key,children,rows){
  const sourceRanges=rangesOf(rows),childIds=children.map(c=>c.id);
  const id="memory-summary:"+kind+":"+await sha256Hex(JSON.stringify([identity.chatId,identity.branchId,key,childIds,rows.map(c=>c.id),pipelineVersion]));
  const expected={id,kind,childIds,claimIds:rows.map(c=>c.id),sourceRanges,pipelineVersion};
  const storedRanges=sourceRanges.map(r=>({messageId:r.messageId,sourceHash:r.sourceHash,chatId:r.chatId,branchId:r.branchId,start:r.start,end:r.end,sourceOrdinal:r.sourceOrdinal}));
  const previous=previousById.get(id);
  if(previous&&previous.kind===kind&&previous.chatId===identity.chatId&&previous.branchId===identity.branchId&&
      previous.pipelineVersion===pipelineVersion&&JSON.stringify(previous.claimIds)===JSON.stringify(expected.claimIds)&&
      JSON.stringify(previous.childIds)===JSON.stringify(expected.childIds)&&
      JSON.stringify(previous.sourceRanges)===JSON.stringify(storedRanges)&&
      typeof previous.text==="string"&&previous.text.length>0&&previous.text.length<=6000){
      return {...previous,sourceFingerprint,parentId:null,updatedAt:new Date().toISOString()};
  }
  const input={schemaVersion:1,kind,key,identity:{chatId:identity.chatId,branchId:identity.branchId},sourceFingerprint,
   expectedClaimIds:expected.claimIds,expectedChildIds:childIds,
   claims:rows.map(c=>({id:c.id,kind:c.kind,text:c.text,subject:c.subject,reportedSpeaker:c.reportedSpeaker,certainty:c.certainty,polarity:c.polarity,relation:c.relation,firstSourceOrdinal:c.firstSourceOrdinal,firstSourceOffset:c.firstSourceOffset,supportGroups:c.supportGroups})),
   children:children.map(c=>({id:c.id,kind:c.kind,summary:c.summary,claimIds:c.claimIds,sourceRanges:c.sourceRanges,chronology:c.chronology,unresolvedThreads:c.unresolvedThreads,uncertainty:c.uncertainty,speakerAttribution:c.speakerAttribution,contradictions:c.contradictions,dialogueReferences:c.dialogueReferences})),sourceRanges};
  const response=await profileAdapter.requestHierarchy({kind,input,identity,sourceFingerprint,signal});
  if(response?.status!=="success")throw Object.assign(new Error("Hierarchy provider failed for "+kind+": "+String(response?.status||"missing-status")+(response?.error?": "+response.error:"")),{code:response?.status||"provider-error"});
  const validated=validateGeneratedHierarchyRecord(response.record,expected,identity,accepted,new Map(children.map(c=>[c.id,c])),sourceFingerprint);
  const present=[...new Map(sourceRanges.filter(r=>["known","host-message-id","unique-host-name","host-active-character"].includes(r.sourceSpeakerStatus)&&r.sourceSpeakerId&&r.sourceSpeaker).map(r=>[r.sourceSpeakerId,r.sourceSpeaker])).values()].slice(0,40);const participantLine=present.length?"Present in scene: "+present.join(", ")+".":"Scene participants are not identified by the available speaker metadata.";const narrativeText=validated.summary.slice(0,Math.max(0,6000-participantLine.length-1))+"\n"+participantLine;const record={...validated,summary:narrativeText,sourceRanges:storedRanges,text:narrativeText,key:undefined,part:undefined,
      revision:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),boundaryStatus:"model-proposed"};
  record.contentHash=JSON.stringify({text:record.text,sourceRanges:record.sourceRanges,parentId:record.parentId||null});
  return record;
 }
 try{
  const sceneGroups=new Map();for(const claim of claims){const key=String(claim.sceneKey||claim.chapterKey||"unassigned").slice(0,120);const rows=sceneGroups.get(key)||[];rows.push(claim);sceneGroups.set(key,rows);}
  const scenes=[];for(const [key,rows] of [...sceneGroups].sort((a,b)=>Math.min(...a[1].map(x=>x.firstSourceOrdinal))-Math.min(...b[1].map(x=>x.firstSourceOrdinal))||a[0].localeCompare(b[0]))){rows.sort((a,b)=>a.firstSourceOrdinal-b.firstSourceOrdinal||a.firstSourceOffset-b.firstSourceOffset||a.id.localeCompare(b.id));const parts=partition(rows,40,24000,c=>JSON.stringify(c).length);for(let i=0;i<parts.length;i++){const c=await make("scene",key+(parts.length>1?":part:"+i:""),[],parts[i]);scenes.push(c);summaries.push(c);}}
  const chapterGroups=new Map();for(const scene of scenes){const first=accepted.get(scene.claimIds[0]);const key=String(first?.chapterKey||first?.sceneKey||scene.id).slice(0,120);const rows=chapterGroups.get(key)||[];rows.push(scene);chapterGroups.set(key,rows);}
  for(const [key,children] of [...chapterGroups].sort((a,b)=>Math.min(...a[1].map(x=>x.chronology.startOrdinal))-Math.min(...b[1].map(x=>x.chronology.startOrdinal))||a[0].localeCompare(b[0]))){const parts=partition(children,8,24000,c=>JSON.stringify(c).length);for(let i=0;i<parts.length;i++){const part=parts[i],ids=[...new Set(part.flatMap(c=>c.claimIds))];const c=await make("chapter",key+(parts.length>1?":part:"+i:""),part,ids.map(id=>accepted.get(id)));for(const child of part)child.parentId=c.id;chapters.push(c);summaries.push(c);}}
  const arcGroups=new Map();for(const c of chapters){const rows=c.claimIds.map(id=>accepted.get(id));const keys=[...new Set(rows.map(x=>x?.arcKey).filter(x=>typeof x==="string"&&x))];if(keys.length!==1||rows.some(x=>x?.arcKey!==keys[0]))continue;const key=keys[0].slice(0,120);const a=arcGroups.get(key)||[];a.push(c);arcGroups.set(key,a);}
  const arcs=[];for(const [key,children] of [...arcGroups].sort((a,b)=>Math.min(...a[1].map(x=>x.chronology.startOrdinal))-Math.min(...b[1].map(x=>x.chronology.startOrdinal))||a[0].localeCompare(b[0]))){const parts=partition(children,8,24000,c=>JSON.stringify(c).length);for(let i=0;i<parts.length;i++){const part=parts[i],ids=[...new Set(part.flatMap(c=>c.claimIds))];const a=await make("arc",key+(parts.length>1?":part:"+i:""),part,ids.map(id=>accepted.get(id)));for(const c of part)c.parentId=a.id;arcs.push(a);summaries.push(a);}}
  const volumes=new Map();for(const a of arcs){const rows=a.claimIds.map(id=>accepted.get(id));const keys=[...new Set(rows.map(x=>x?.volumeKey).filter(x=>typeof x==="string"&&x))];if(keys.length!==1||rows.some(x=>x?.volumeKey!==keys[0]))continue;const key=keys[0].slice(0,120);const v=volumes.get(key)||[];v.push(a);volumes.set(key,v);}
  for(const [key,children] of [...volumes].sort((a,b)=>Math.min(...a[1].map(x=>x.chronology.startOrdinal))-Math.min(...b[1].map(x=>x.chronology.startOrdinal))||a[0].localeCompare(b[0]))){const parts=partition(children,8,24000,c=>JSON.stringify(c).length);for(let i=0;i<parts.length;i++){const part=parts[i],ids=[...new Set(part.flatMap(c=>c.claimIds))];const v=await make("volume",key+(parts.length>1?":part:"+i:""),part,ids.map(id=>accepted.get(id)));for(const c of part)c.parentId=v.id;summaries.push(v);}}
  for(const s of summaries){s.contentHash=JSON.stringify({text:s.text,sourceRanges:s.sourceRanges,parentId:s.parentId||null});if(previousById.has(s.id)){const old=previousById.get(s.id);s.revision=(old.revision||1)+(old.contentHash===s.contentHash&&old.parentId===s.parentId?0:1);s.createdAt=old.createdAt||s.createdAt;}}
  return{status:"success",summaries};
 }catch(error){console.warn("[FictionLab] Hierarchy generation rejected",error?.message||error?.code||"unknown");return{status:signal?.aborted?"cancelled":error?.code||"invalid-response",summaries:[],error:error?.message||error?.code||"unknown"};}
}
