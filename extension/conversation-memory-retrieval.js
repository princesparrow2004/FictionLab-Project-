import { validateConversationMemory, applyMemoryErasureLedger } from "./conversation-memory.js";
import { MEMORY_MODEL_VERSION } from "./conversation-memory-structured.js";

function normalize(value) {
    return String(value || "").normalize("NFKC").toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}_]+/gu, " ").trim().replace(/\s+/g, " ");
}
function terms(value) { return [...new Set(normalize(value).split(" ").filter(Boolean))].sort(); }
function compareTuple(a, b) {
    for (let i = 0; i < Math.max(a.length,b.length); i++) {
        const left = a[i] ?? 0, right = b[i] ?? 0;
        if (left !== right) return left < right ? -1 : 1;
    }
    return 0;
}
function sourceRanges(claim) {
    const map = new Map();
    for (const group of claim.supportGroups || []) for (const ref of group || []) {
        const value = { messageId: ref.messageId, sourceHash: ref.sourceHash, chatId: ref.chatId,
            branchId: ref.branchId, start: ref.start, end: ref.end, sourceOrdinal: ref.sourceOrdinal };
        map.set(JSON.stringify(value), value);
    }
    return [...map.values()].sort((a,b) => a.sourceOrdinal-b.sourceOrdinal || a.start-b.start || a.end-b.end);
}
function relationGroups(claims) {
    const byId = new Map(claims.map(claim => [claim.id, claim]));
    const parent = new Map(claims.map(claim => [claim.id, claim.id]));
    const root = id => { let current=id; while(parent.get(current)!==current) current=parent.get(current); return current; };
    const join = (a,b) => { if (!parent.has(a)||!parent.has(b)) return; const ra=root(a), rb=root(b); if(ra!==rb) parent.set(ra,rb); };
    for (const claim of claims) if (claim.relation?.targetClaimId) join(claim.id,claim.relation.targetClaimId);
    const groups = new Map();
    for (const claim of claims) { const key=root(claim.id); const list=groups.get(key)||[]; list.push(claim); groups.set(key,list); }
    return [...groups.values()].map(list=>list.sort((a,b)=>a.id.localeCompare(b.id)));
}

/**
 * Deterministic, read-only world-claim retrieval. It deliberately does not
 * inspect or return the character-knowledge plane. POV requests fail closed.
 */
export async function retrieveConversationMemory(memory, query = {}, options = {}) {
    const identity = options.identity;
    const empty = (status, reason) => ({ status, reason, claims: [], summaries: [], excluded: [], budget: null });
    if (!identity?.valid || !memory || typeof memory.sourceFingerprint !== "string" ||
        (options.sourceFingerprint && options.sourceFingerprint !== memory.sourceFingerprint)) {
        return empty("invalid-snapshot", "identity-or-source-fingerprint-mismatch");
    }
    if (query?.mode === "character" || query?.mode === "group" ||
        (Array.isArray(query?.povCharacterIds) && query.povCharacterIds.length)) {
        return empty("blocked", "character-knowledge-acquisition-not-authorized");
    }
    let snapshot = memory;
    if (options.erasureLedger) snapshot = await applyMemoryErasureLedger(snapshot, options.erasureLedger);
    const checked = validateConversationMemory(snapshot, identity);
    if (!checked.valid) return empty("invalid-snapshot", "memory-validation-failed");
    const claims = (snapshot.claims || []).filter(claim => claim?.modelVersion === MEMORY_MODEL_VERSION &&
        ["verified","manual"].includes(claim.groundingStatus));
    const explicitClaims = new Set([...(query.claimIds || []), ...(query.references?.claimIds || [])]);
    const explicitThreads = new Set([...(query.threadIds || []), ...(query.references?.threadIds || [])]);
    const explicitEntities = new Set([...(query.entityIds || []), ...(query.activeEntityIds || []),
        ...(query.activeCharacterIds || [])]);
    const exactTerms = terms(query.terms || query.text || "");
    const exactPhrase = normalize(query.phrase || query.text || "");
    const currentChapter = query.currentChapterKey || null;
    const recentChapters = new Set(query.recentChapterKeys || []);
    const relevantArcs = new Set(query.arcKeys || []);
    const relevantVolumes = new Set(query.volumeKeys || []);
    // Lexicographic relevance tiers: explicit IDs, exact identity, exact phrase/terms, chapter, arc, volume.
    const candidates = [];
    for (const claim of claims) {
        const reasons = [];
        let tier = 99;
        if (explicitClaims.has(claim.id) || (claim.relation?.targetClaimId && explicitClaims.has(claim.relation.targetClaimId))) {
            tier=0; reasons.push("explicit-claim-reference");
        }
        if (explicitThreads.has(claim.threadId) || explicitThreads.has(claim.id) ||
            (claim.relation?.targetClaimId && explicitThreads.has(claim.relation.targetClaimId))) {
            tier=Math.min(tier,0); reasons.push("explicit-thread-reference");
        }
        const entityMatch = [...explicitEntities].some(id => id && (claim.subjectCharacterId===id ||
            (claim.entityIds || []).includes(id)));
        if (entityMatch) { tier=Math.min(tier,1); reasons.push("exact-entity-identity"); }
        const haystack = normalize([claim.text,claim.subject,claim.sceneKey,claim.chapterKey,claim.arcKey,claim.volumeKey].join(" "));
        const matched = exactTerms.filter(term => haystack.split(" ").includes(term));
        const phraseMatch = Boolean(exactPhrase && (" " + haystack + " ").includes(" " + exactPhrase + " "));
        if (matched.length || phraseMatch) { tier=Math.min(tier,2); reasons.push(phraseMatch ? "exact-normalized-phrase" : "exact-normalized-terms:"+matched.join(",")); }
        if (currentChapter && claim.chapterKey===currentChapter) { tier=Math.min(tier,3); reasons.push("current-chapter"); }
        else if (recentChapters.has(claim.chapterKey)) { tier=Math.min(tier,3); reasons.push("recent-chapter"); }
        if (claim.arcKey && relevantArcs.has(claim.arcKey)) { tier=Math.min(tier,4); reasons.push("relevant-arc"); }
        if (claim.volumeKey && relevantVolumes.has(claim.volumeKey)) { tier=Math.min(tier,5); reasons.push("relevant-volume"); }
        if (claim.pinned === true && claim.pinStatus === "trusted") { tier=Math.min(tier,0); reasons.push("trusted-explicit-pin"); }
        if (tier===99) continue;
        candidates.push({ claim, tier, reasons, chronology: Number.isSafeInteger(claim.firstSourceOrdinal)?claim.firstSourceOrdinal:-1,
            offset: Number.isSafeInteger(claim.firstSourceOffset)?claim.firstSourceOffset:-1 });
    }
    const cmp=(a,b)=>compareTuple([a.tier,-a.chronology,-a.offset,a.claim.id],[b.tier,-b.chronology,-b.offset,b.claim.id]);
    candidates.sort(cmp);
    const groups=relationGroups(claims);
    const groupById=new Map();
    for(const group of groups) for(const claim of group) groupById.set(claim.id,group);
    const selected=[], excluded=[], seen=new Set();
    const budget=options.budget || {};
    if (Number.isSafeInteger(budget.maxTokens) && budget.maxTokens >= 0 && !count) {
        return { status: "budget-unavailable", reason: "tokenizer-required-for-token-budget", claims: [], summaries: [],
            excluded: candidates.map(item => ({ claimId: item.claim.id, reason: "token-budget-cannot-be-measured" })),
            budget: { maxTokens: budget.maxTokens, tokenCountExact: false, unit: "unavailable" } };
    }
    const maxItems=Number.isSafeInteger(budget.maxItems)&&budget.maxItems>=0?budget.maxItems:Infinity;
    const maxCharacters=Number.isSafeInteger(budget.maxCharacters)&&budget.maxCharacters>=0?budget.maxCharacters:Infinity;
    const count=typeof options.countTokens==="function"?options.countTokens:null;
    const maxTokens=Number.isSafeInteger(budget.maxTokens)&&budget.maxTokens>=0?budget.maxTokens:Infinity;
    let usedCharacters=0, usedTokens=0;
    for(const candidate of candidates){
        if(seen.has(candidate.claim.id)) continue;
        const group=groupById.get(candidate.claim.id)||[candidate.claim];
        const fresh=group.filter(item=>!seen.has(item.id));
        const text=fresh.map(item=>item.text).join("\n");
        const chars=text.length;
        let tokens=null;
        if(count){ try{tokens=await count(text);}catch{tokens=null;} }
        const countFailed = Boolean(count && !Number.isFinite(tokens));
        const overItems=selected.length+fresh.length>maxItems;
        const overCharacters=usedCharacters+chars>maxCharacters;
        const overTokens=count && Number.isFinite(tokens)?usedTokens+tokens>maxTokens:false;
        if(countFailed || overItems||overCharacters||overTokens){
            for(const item of fresh){seen.add(item.id);excluded.push({claimId:item.id,reason:countFailed?"token-count-failed":"atomic-conflict-group-exceeds-budget",groupClaimIds:group.map(x=>x.id)});}
            continue;
        }
        for(const item of fresh){
            seen.add(item.id);
            const candidateMatch=candidates.find(entry=>entry.claim.id===item.id);
            selected.push({claimId:item.id,summaryIds:(snapshot.summaries||[]).filter(summary=>summary.claimIds?.includes(item.id)).map(summary=>summary.id),
                sourceRanges:sourceRanges(item),chronology:{sourceOrdinal:item.firstSourceOrdinal,sourceOffset:item.firstSourceOffset},
                provenance:{groundingStatus:item.groundingStatus,sourceContentStatus:item.sourceContentStatus||"source-attested-truth-not-established",
                    supportGroups:(item.supportGroups||[]).map(group=>group.map(ref=>({messageId:ref.messageId,sourceHash:ref.sourceHash,
                        chatId:ref.chatId,branchId:ref.branchId,start:ref.start,end:ref.end,sourceOrdinal:ref.sourceOrdinal,
                        sourceRole:ref.sourceRole,sourceSpeaker:ref.sourceSpeaker,sourceSpeakerId:ref.sourceSpeakerId,
                        sourceSpeakerStatus:ref.sourceSpeakerStatus,recipientId:ref.recipientId})))},
                reasons:candidateMatch?.reasons||["included-as-competing-claim"]});
        }
        usedCharacters+=chars;
        if(count&&Number.isFinite(tokens)) usedTokens+=tokens;
    }
    const summaryIds=[...new Set(selected.flatMap(item=>item.summaryIds))];
    return {status:"ok",claims:selected,summaries:summaryIds.map(id=>(snapshot.summaries||[]).find(item=>item.id===id))
        .filter(Boolean).map(item=>({id:item.id,kind:item.kind,parentId:item.parentId,claimIds:item.claimIds,
            sourceRanges:item.sourceRanges,revision:item.revision,boundaryStatus:item.boundaryStatus})),
        excluded,budget:{maxItems:Number.isFinite(maxItems)?maxItems:null,maxCharacters:Number.isFinite(maxCharacters)?maxCharacters:null,
            maxTokens:Number.isFinite(maxTokens)?maxTokens:null,usedItems:selected.length,usedCharacters,
            tokenCountExact:Boolean(count),usedTokens:count?usedTokens:null,unit:count?"tokens":"characters-estimate"}};
}
