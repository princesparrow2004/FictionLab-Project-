import { ensureFictionLabDatabaseSchema, FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION } from "./storage-schema.js";
import { validateConversationMemoryManifest } from "./conversation-memory-chunk-planner.js";
import { resolveCharacterRole } from "./conversation-memory-attribution.js";
import { validateConversationMemory } from "./conversation-memory.js";
import { MEMORY_MODEL_VERSION, MEMORY_CLAIM_KINDS, buildIncrementalMemorySummaries, mergeStructuredChunkClaims, reconcileStructuredClaimAttribution } from "./conversation-memory-structured.js";
import { createEmptyKnowledgePlane, validateKnowledgePlane, reconcileKnowledgePlane, resolveKnowledgeAcquisitionReferences, validateKnowledgeChunkRecords, KNOWLEDGE_LIMITS } from "./conversation-memory-knowledge.js";
import { SUMMARY_PIPELINE_VERSION, computeSummaryContentHash } from "./conversation-memory-shared.js";
import { createEmptyDialoguePlane } from "./conversation-memory-dialogue.js";

const ACTIVE_GENERATIONS = new Set(["planned", "running", "ready_to_publish"]);
const TERMINAL_GENERATIONS = new Set(["completed", "cancelled", "stale", "failed"]);
const TERMINAL_CHUNKS = new Set(["completed", "failed", "cancelled", "stale"]);
const SAFE_FAILURE_CODES = new Set([
    "timeout", "network-error", "rate-limited", "provider-error", "invalid-response",
    "source-changed", "storage-error", "cancelled", "unknown", "lease-expired",
    "parent-lease-lost", "generation-invalid", "superseded", "attempts-exhausted",
    "post-response-validation-error",
    "provider-aborted", "authentication-failed", "authorization-failed",
    "invalid-request", "unsupported-model", "missing-profile", "unsupported-profile",
    "manager-disabled", "profile-unavailable", "unsupported-host-api"
]);

function fail(code, message) {
    throw Object.assign(new Error(message), { code });
}
function validIdentity(identity) {
    return Boolean(identity?.valid && typeof identity.storageKey === "string" && identity.storageKey &&
        typeof identity.scopeKey === "string" && identity.scopeKey &&
        typeof identity.scopeKind === "string" && typeof identity.scopeId === "string" &&
        typeof identity.chatId === "string" && identity.chatId &&
        typeof identity.branchId === "string" && identity.branchId);
}
function identityFields(identity) {
    return {
        storageKey: identity.storageKey, scopeKey: identity.scopeKey,
        scopeKind: identity.scopeKind, scopeId: identity.scopeId,
        chatId: identity.chatId, branchId: identity.branchId
    };
}
function sameIdentity(record, identity) {
    return Boolean(record && record.storageKey === identity.storageKey &&
        record.scopeKey === identity.scopeKey && record.scopeKind === identity.scopeKind &&
        record.scopeId === identity.scopeId && record.chatId === identity.chatId &&
        record.branchId === identity.branchId);
}
function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
    });
}
function transactionDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error || new Error("Chunk-store transaction failed."));
    });
}
function randomToken(prefix) {
    const cryptoApi = globalThis.crypto;
    if (!cryptoApi?.getRandomValues) fail("crypto-unavailable", "Secure random lease tokens are unavailable.");
    const bytes = new Uint8Array(32);
    cryptoApi.getRandomValues(bytes);
    return prefix + [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
}
function timestampMs(now) {
    const value = Date.parse(now());
    if (!Number.isFinite(value)) fail("invalid-clock", "Store clock returned an invalid timestamp.");
    return value;
}
function safeFailureCode(value) {
    const code = typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 64) : "unknown";
    return SAFE_FAILURE_CODES.has(code) ? code : "unknown";
}
function validParentLease(job, identity, lease, currentTime) {
    return Boolean(sameIdentity(job, identity) && job.jobId === lease?.jobId &&
        job.status === "running" && typeof lease.leaseToken === "string" && lease.leaseToken &&
        job.leaseToken === lease.leaseToken && Number.isFinite(Date.parse(job.leaseUntil)) &&
        Date.parse(job.leaseUntil) > currentTime);
}
function canonical(value) {
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
    return JSON.stringify(value);
}
function sha256Sync(value) {
    const bytes = new TextEncoder().encode(value);
    const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const bits = bytes.length * 8, size = Math.ceil((bytes.length + 9) / 64) * 64;
    const data = new Uint8Array(size); data.set(bytes); data[bytes.length] = 128;
    const view = new DataView(data.buffer);
    view.setUint32(size - 8, Math.floor(bits / 0x100000000), false); view.setUint32(size - 4, bits >>> 0, false);
    const rotr = (x,n) => (x >>> n) | (x << (32-n));
    for (let offset=0; offset<size; offset+=64) {
        const w = new Uint32Array(64);
        for(let i=0;i<16;i++) w[i]=view.getUint32(offset+i*4,false);
        for(let i=16;i<64;i++){const x=w[i-15],y=w[i-2],p=rotr(x,7)^rotr(x,18)^(x>>>3),q=rotr(y,17)^rotr(y,19)^(y>>>10);w[i]=(w[i-16]+p+w[i-7]+q)>>>0;}
        let [a,b,c,d,e,f,g,h]=H;
        for(let i=0;i<64;i++){const s1=rotr(e,6)^rotr(e,11)^rotr(e,25),ch=(e&f)^(~e&g),t1=(h+s1+ch+K[i]+w[i])>>>0,s0=rotr(a,2)^rotr(a,13)^rotr(a,22),maj=(a&b)^(a&c)^(b&c),t2=(s0+maj)>>>0;h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;}
        H[0]=(H[0]+a)>>>0;H[1]=(H[1]+b)>>>0;H[2]=(H[2]+c)>>>0;H[3]=(H[3]+d)>>>0;H[4]=(H[4]+e)>>>0;H[5]=(H[5]+f)>>>0;H[6]=(H[6]+g)>>>0;H[7]=(H[7]+h)>>>0;
    }
    return H.map(x=>x.toString(16).padStart(8,"0")).join("");
}

function validManifestIntegrity(record) {
    try {
        const manifest = record?.manifest;
        if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
            !Array.isArray(manifest.sources) || !Array.isArray(manifest.chunks) ||
            !Number.isSafeInteger(manifest.expectedChunkCount) ||
            manifest.expectedChunkCount !== manifest.chunks.length ||
            typeof manifest.manifestHash !== "string" || !/^[a-f0-9]{64}$/.test(manifest.manifestHash) ||
            manifest.manifestHash !== record.manifestHash) return false;
        const { manifestHash, ...body } = manifest;
        return sha256Sync(canonical(body)) === manifestHash;
    } catch {
        return false;
    }
}
function validGeneration(record, identity) {
    return Boolean(sameIdentity(record, identity) &&
        typeof record.generationId === "string" && record.generationId &&
        typeof record.parentJobId === "string" && record.parentJobId &&
        typeof record.sourceFingerprint === "string" && record.sourceFingerprint &&
        typeof record.pipelineVersion === "string" && record.pipelineVersion &&
        typeof record.manifestHash === "string" && /^[a-f0-9]{64}$/.test(record.manifestHash) &&
        validManifestIntegrity(record) &&
        Number.isSafeInteger(record.expectedChunkCount) && record.expectedChunkCount >= 0 &&
        record.expectedChunkCount === record.manifest.expectedChunkCount &&
        (ACTIVE_GENERATIONS.has(record.status) || TERMINAL_GENERATIONS.has(record.status)));
}
function validChunk(record, generation) {
    return Boolean(record && record.generationId === generation.generationId &&
        Number.isSafeInteger(record.ordinal) && record.ordinal >= 0 &&
        record.ordinal < generation.expectedChunkCount &&
        typeof record.chunkId === "string" &&
        typeof record.planHash === "string" &&
        record.chunkId === generation.generationId + ":" + generation.manifest.chunks[record.ordinal]?.chunkId &&
        record.planHash === generation.manifest.chunks[record.ordinal]?.chunkId &&
        Array.isArray(record.ownedRanges) && record.ownedRanges.length > 0 &&
        JSON.stringify(record.ownedRanges) === JSON.stringify(generation.manifest.chunks[record.ordinal]?.ownedRanges) &&
        Array.isArray(record.contextRanges) && record.contextRanges.length === 0 &&
        JSON.stringify(record.contextRanges) === JSON.stringify(generation.manifest.chunks[record.ordinal]?.contextRanges) &&
        ["pending", "running", "retry_wait", "completed", "failed", "cancelled", "stale"].includes(record.status) &&
        Number.isSafeInteger(record.attempts) && record.attempts >= 0 &&
        Number.isSafeInteger(record.maxAttempts) && record.maxAttempts >= 1 &&
        (record.status !== "running" || (typeof record.leaseOwner === "string" &&
            typeof record.leaseToken === "string" && record.leaseToken &&
            Number.isFinite(Date.parse(record.leaseUntil)))) &&
        (record.status !== "retry_wait" || Number.isFinite(Date.parse(record.nextRunAt))));
}
function validChunkSet(records, generation) {
    if (!Array.isArray(records) || records.length !== generation.expectedChunkCount) return false;
    const ordinals = new Set();
    for (const record of records) {
        if (!validChunk(record, generation) || ordinals.has(record.ordinal)) return false;
        ordinals.add(record.ordinal);
    }
    return ordinals.size === generation.expectedChunkCount;
}

function hasCharacterMention(quote, alias) {
    if (typeof quote !== "string" || typeof alias !== "string" || !alias.trim()) return false;
    const normalize = value => " " + String(value).toLocaleLowerCase().normalize("NFKC")
        .replace(/[^\p{L}\p{N}_]+/gu, " ").trim() + " ";
    return normalize(quote).includes(normalize(alias));
}
function allPersistedCharacters(sourceTexts) {
    const values = sourceTexts instanceof Map ? [...sourceTexts.values()] : Object.values(sourceTexts || {});
    const registry = new Map();
    for (const supplied of values) for (const character of supplied?.characterRegistry || []) {
        if (character?.id) registry.set(character.id, character);
    }
    return [...registry.values()];
}
function resolvePersistedCharacter(candidate, groups, sourceTexts, requireReported = false, claimText = null) {
    if (typeof candidate !== "string" || !candidate.trim()) {
        return { id: null, name: null, status: "unresolved", evidence: [] };
    }
    // Use the same group-level resolver as extraction. This independently
    // re-derives attribution from persisted source records while avoiding a
    // second, subtly different interpretation of AND-groups.
    const sourceEntries = sourceTexts instanceof Map ? [...sourceTexts.entries()] : Object.entries(sourceTexts || {});
    const sourceMap = new Map(sourceEntries.map(([messageId, supplied]) =>
        [messageId, { ...supplied, messageId }]));
    const results = (Array.isArray(groups) ? groups : []).map(group =>
        resolveCharacterRole(candidate, group, sourceMap,
            requireReported ? "reported-speaker" : "subject", claimText));
    const resolved = results.filter(item => item.id);
    if (!resolved.length) {
        const statuses = results.map(item => item.status);
        const mentioned = (Array.isArray(groups) ? groups : []).flat().some(ref =>
            hasCharacterMention(ref.evidenceQuote, candidate));
        const inClaim = requireReported || (typeof claimText === "string" && hasCharacterMention(claimText, candidate));
        const status = statuses.includes("ambiguous") ? "ambiguous" :
            !mentioned ? "not-mentioned-in-evidence" :
            !inClaim ? "not-named-in-claim" :
            requireReported && statuses.includes("reported-speech-not-established") ? "reported-speech-not-established" :
            statuses.includes("role-not-established") ? "role-not-established" : "unresolved";
        return { id: null, name: null, status, evidence: [] };
    }
    if (new Set(resolved.map(item => item.id)).size !== 1) return { id: null, name: null, status: "ambiguous", evidence: [] };
    if (!requireReported && typeof claimText === "string" && !hasCharacterMention(claimText, candidate)) {
        return { id: null, name: null, status: "not-named-in-claim", evidence: [] };
    }
    return { ...resolved[0], evidence: resolved.flatMap(item => item.evidence) };
}
function validatePersistedAttribution(claim, groups, sourceTexts) {
    if (claim.attribution?.schemaVersion !== 2) return [];
    const refs = (Array.isArray(groups) ? groups : []).flat();
    const subject = resolvePersistedCharacter(claim.subjectCandidate, groups, sourceTexts, false, claim.text);
    const reported = resolvePersistedCharacter(claim.reportedSpeakerCandidate, groups, sourceTexts, true);
    const speakerIds = [...new Set(refs.map(ref => ref.sourceSpeakerId).filter(Boolean))].sort();
    const speakerStatuses = [...new Set(refs.map(ref => ref.sourceSpeakerStatus).filter(Boolean))].sort();
    const sourceSpeakers = [...new Set(refs.map(ref => ref.sourceSpeaker).filter(Boolean))].sort();
    const recipientIds = [...new Set(refs.map(ref => ref.recipientId).filter(Boolean))];
    const mentioned = new Set();
    for (const ref of refs) for (const character of allPersistedCharacters(sourceTexts)) {
        if ((character.aliases || []).some(alias => hasCharacterMention(ref.evidenceQuote, alias))) mentioned.add(character.id);
    }
    const mentionIds = [...mentioned].sort();
    const checks = {
        subjectId: subject.id === (claim.subjectCharacterId || null),
        subjectStatus: subject.status === claim.subjectAttributionStatus && subject.status === claim.attribution.subjectStatus,
        subjectName: subject.name === (claim.subject || null),
        reportedId: reported.id === (claim.reportedSpeakerCharacterId || null) &&
            reported.id === (claim.attribution.reportedSpeakerCharacterId || null),
        reportedStatus: reported.status === claim.reportedSpeakerStatus &&
            reported.status === claim.attribution.reportedSpeakerStatus,
        speakerIds: JSON.stringify(speakerIds) === JSON.stringify(claim.attribution.speakerCharacterIds),
        speakerStatuses: JSON.stringify(speakerStatuses) === JSON.stringify(claim.attribution.speakerIdentityStatuses),
        sourceSpeakers: JSON.stringify(sourceSpeakers) === JSON.stringify(claim.attribution.sourceSpeakers),
        mentioned: JSON.stringify(mentionIds) === JSON.stringify(claim.mentionedCharacterIds) &&
            JSON.stringify(mentionIds) === JSON.stringify(claim.attribution.mentionedCharacterIds),
        participants: Array.isArray(claim.participantCharacterIds) && claim.participantCharacterIds.length === 0 &&
            Array.isArray(claim.attribution.participantCharacterIds) && claim.attribution.participantCharacterIds.length === 0 &&
            claim.participantAttributionStatus === "unresolved" && claim.attribution.participantStatus === "unresolved",
        addressee: (recipientIds.length === 1 ? recipientIds[0] : null) === (claim.addresseeCharacterId || null) &&
            claim.attribution.addresseeCharacterId === (claim.addresseeCharacterId || null) &&
            claim.attribution.addresseeStatus === (recipientIds.length === 1 ? "host-recipient-metadata" : "unresolved"),
        witnesses: Array.isArray(claim.witnessCharacterIds) && claim.witnessCharacterIds.length === 0 &&
            Array.isArray(claim.attribution.witnessCharacterIds) && claim.attribution.witnessCharacterIds.length === 0,
        sourceContent: claim.sourceContentStatus === "source-attested-truth-not-established"
    };
    return Object.entries(checks).filter(([, valid]) => !valid).map(([key]) => {
        if (key === "subjectId") return key + "-" + Boolean(subject.id) + "-" + Boolean(claim.subjectCharacterId);
        if (key === "subjectStatus") return key + "-" + subject.status + "-" + claim.subjectAttributionStatus;
        if (key === "subjectName") return key + "-" + Boolean(subject.name) + "-" + Boolean(claim.subject);
        return key;
    });
}


function validateClaims(claims, generation, chunk, sourceTexts, persisted = false) {
    if (!Array.isArray(claims) || claims.length > 2000) fail("invalid-chunk-result", "Chunk result claims are invalid.");
    if (!(sourceTexts instanceof Map) && (!sourceTexts || typeof sourceTexts !== "object" || Array.isArray(sourceTexts))) {
        fail("missing-source-snapshot", "A transient source-text map is required to verify chunk evidence.");
    }
    const structuredPipeline = generation.structuredSchemaVersion === 2;
    const allowedClaimKeys = new Set(["id", "kind", "text", "supportGroups", "groundingStatus", "modelVersion",
        "subject", "subjectCandidate", "subjectCharacterId", "subjectAttributionStatus", "subjectAttributionEvidence", "reportedSpeakerCandidate",
        "reportedSpeakerCharacterId", "reportedSpeakerStatus", "reportedSpeakerAttributionEvidence", "addresseeCharacterId", "mentionedCharacterIds",
        "participantCharacterIds", "participantAttributionStatus", "witnessCharacterIds", "sourceContentStatus", "attribution", "certainty", "polarity", "eventTime", "temporalQualifier", "sceneKey",
        "chapterKey", "arcKey", "volumeKey", "groupingStatus", "visibility", "circulationOrigin", "visibilityLocation", "relation", "firstSourceOrdinal", "firstSourceOffset", "legacyUnstructured",
        "location", "namedCharacters", "isStaticProfile"]);
    const allowedRefKeys = new Set(["messageId", "sourceHash", "chatId", "branchId", "evidenceQuote", "evidenceAnchor", "evidenceHash",
        "start", "end", "sourceOrdinal", "sourceRole", "sourceSpeaker", "sourceSpeakerId", "sourceSpeakerStatus", "recipientId", "ownerChunkId"]);
    const sourceMetadata = new Map(generation.manifest.sources.map(source => [source.messageId, source]));
    const ownedByMessage = new Map();
    for (const range of chunk.ownedRanges) {
        const list = ownedByMessage.get(range.messageId) || [];
        list.push(range);
        ownedByMessage.set(range.messageId, list);
    }
    for (const claim of claims) {
        if (!claim || typeof claim !== "object" || Array.isArray(claim) ||
            Object.keys(claim).some(key => !allowedClaimKeys.has(key)) ||
            typeof claim.id !== "string" || !claim.id || claim.id.length > 160 ||
            typeof claim.kind !== "string" || !claim.kind || claim.kind.length > 80 ||
            typeof claim.text !== "string" || !claim.text.trim() || claim.text.length > (structuredPipeline ? 2000 : 12000) ||
            (claim.groundingStatus !== undefined && claim.groundingStatus !== "verified") ||
            !Array.isArray(claim.supportGroups) || !claim.supportGroups.length || claim.supportGroups.length > 40 ||
            (structuredPipeline && (claim.modelVersion !== MEMORY_MODEL_VERSION || !MEMORY_CLAIM_KINDS.includes(claim.kind) ||
                !["explicit", "reported", "inferred", "uncertain"].includes(claim.certainty) ||
                !["affirmative", "negative", "mixed", "unknown"].includes(claim.polarity) ||
                typeof claim.sceneKey !== "string" || !claim.sceneKey || claim.sceneKey.length > 120 ||
                typeof claim.chapterKey !== "string" || !claim.chapterKey || claim.chapterKey.length > 120 ||
                (claim.arcKey != null && (typeof claim.arcKey !== "string" || !claim.arcKey || claim.arcKey.length > 120)) ||
                (claim.volumeKey != null && (typeof claim.volumeKey !== "string" || !claim.volumeKey || claim.volumeKey.length > 120)) ||
                (claim.volumeKey && !claim.arcKey) ||
                (claim.groupingStatus !== undefined && !["model-proposed", "not-proposed"].includes(claim.groupingStatus)) ||
                !claim.attribution || !Array.isArray(claim.attribution.sourceSpeakers) ||
                claim.attribution.sourceSpeakers.some(value => typeof value !== "string") ||
                claim.attribution.subject !== (claim.subject == null ? null : claim.subject) ||
                (claim.attribution.schemaVersion !== undefined && (claim.attribution.schemaVersion !== 2 ||
                    !["resolved-from-host-registry-and-evidence", "resolved-from-host-registry-and-role-evidence", "unresolved", "ambiguous", "not-mentioned-in-evidence", "not-named-in-claim", "role-not-established"].includes(claim.subjectAttributionStatus) ||
                    claim.attribution.subjectCharacterId !== (claim.subjectCharacterId || null) ||
                    !Array.isArray(claim.attribution.speakerCharacterIds) ||
                    claim.attribution.speakerCharacterIds.some(value => typeof value !== "string") ||
                    !Array.isArray(claim.attribution.mentionedCharacterIds) ||
                    claim.attribution.mentionedCharacterIds.some(value => typeof value !== "string") ||
                    !Array.isArray(claim.participantCharacterIds) || claim.participantCharacterIds.length !== 0 ||
                    claim.participantAttributionStatus !== "unresolved" ||
                    !Array.isArray(claim.attribution.witnessCharacterIds) || claim.attribution.witnessCharacterIds.length !== 0 ||
                    !Array.isArray(claim.witnessCharacterIds) || claim.witnessCharacterIds.length !== 0 ||
                    claim.sourceContentStatus !== "source-attested-truth-not-established")) ||
                (claim.subject != null && (typeof claim.subject !== "string" || claim.subject.length > 240)) ||
                (claim.subjectCandidate != null && (typeof claim.subjectCandidate !== "string" || claim.subjectCandidate.length > 240)) ||
                (claim.reportedSpeakerCandidate != null && (typeof claim.reportedSpeakerCandidate !== "string" || claim.reportedSpeakerCandidate.length > 240)) ||
                (claim.subjectCharacterId != null && typeof claim.subjectCharacterId !== "string") ||
                (claim.reportedSpeakerCharacterId != null && typeof claim.reportedSpeakerCharacterId !== "string") ||
                (claim.addresseeCharacterId != null && typeof claim.addresseeCharacterId !== "string") ||
                (claim.mentionedCharacterIds !== undefined && (!Array.isArray(claim.mentionedCharacterIds) ||
                    claim.mentionedCharacterIds.some(value => typeof value !== "string"))) ||
                (claim.reportedSpeakerStatus !== undefined && typeof claim.reportedSpeakerStatus !== "string") ||
                (claim.eventTime != null && (typeof claim.eventTime !== "string" || claim.eventTime.length > 80)) ||
                (claim.temporalQualifier != null && (typeof claim.temporalQualifier !== "string" || claim.temporalQualifier.length > 120)) ||
                !claim.relation || !["none", "correction", "contradiction", "update"].includes(claim.relation.type) ||
                (claim.relation.targetClaimId != null && (typeof claim.relation.targetClaimId !== "string" || claim.relation.targetClaimId.length > 160)) ||
                !Number.isSafeInteger(claim.firstSourceOrdinal) || !Number.isSafeInteger(claim.firstSourceOffset)))) {
            fail("invalid-chunk-result", "Chunk result contains an invalid claim shape.");
        }
        if (claim.visibility != null && !["public", "private", "rumor"].includes(claim.visibility)) {
            fail("invalid-chunk-result", "Claim visibility classification is invalid.");
        }
        for (const key of ["circulationOrigin", "visibilityLocation"]) {
            const value = claim[key];
            if (value != null && (typeof value !== "string" || !value.trim() || value.length > 240 ||
                claim.supportGroups.flat().reduce((count, ref) => {
                    if (typeof ref.evidenceQuote !== "string") return count;
                    let offset = 0;
                    while ((offset = ref.evidenceQuote.indexOf(value, offset)) !== -1) {
                        count++; offset += Math.max(1, value.length);
                    }
                    return count;
                }, 0) !== 1)) {
                fail("invalid-chunk-result", "Claim visibility metadata is not uniquely quote-grounded.");
            }
        }
        for (const group of claim.supportGroups) {
            if (!Array.isArray(group) || !group.length || group.length > 40) fail("invalid-chunk-result", "Chunk evidence groups are invalid.");
            for (const ref of group) {
                if (!ref || typeof ref !== "object" || Array.isArray(ref) ||
                    Object.keys(ref).some(key => !allowedRefKeys.has(key)) ||
                    typeof ref.messageId !== "string" || typeof ref.sourceHash !== "string" ||
                    ref.chatId !== generation.chatId || ref.branchId !== generation.branchId ||
                    typeof ref.evidenceQuote !== "string" || !ref.evidenceQuote.trim() || ref.evidenceQuote.length > 12000 ||
                    (ref.ownerChunkId !== undefined && (!persisted || ref.ownerChunkId !== chunk.chunkId)) ||
                    (structuredPipeline && (!Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end) ||
                        ref.start < 0 || ref.end <= ref.start || !Number.isSafeInteger(ref.sourceOrdinal) ||
                        typeof ref.sourceRole !== "string" || typeof ref.sourceSpeaker !== "string")) ||
                    (ref.evidenceHash !== undefined && (typeof ref.evidenceHash !== "string" || !/^[a-f0-9]{64}$/.test(ref.evidenceHash)))) {
                    fail("invalid-chunk-result", "Chunk evidence attribution is invalid.");
                }
                const ranges = ownedByMessage.get(ref.messageId) || [];
                const source = sourceMetadata.get(ref.messageId);
                const supplied = sourceTexts instanceof Map ? sourceTexts.get(ref.messageId) :
                    (Object.hasOwn(sourceTexts, ref.messageId) ? sourceTexts[ref.messageId] : undefined);
                const sourceText = supplied && typeof supplied === "object" && !Array.isArray(supplied) ? supplied.text : undefined;
                const role = supplied && typeof supplied === "object" && !Array.isArray(supplied) ? supplied.role : undefined;
                const speaker = supplied && typeof supplied === "object" && !Array.isArray(supplied) ? supplied.speaker : undefined;
                if (!source || !ranges.some(range => range.sourceHash === ref.sourceHash &&
                    range.chatId === ref.chatId && range.branchId === ref.branchId) ||
                    typeof sourceText !== "string" || sourceText.length !== source.length ||
                    typeof role !== "string" || typeof speaker !== "string" ||
                    (supplied.speakerId != null && typeof supplied.speakerId !== "string") ||
                    !Array.isArray(supplied.characterRegistry) ||
                    sha256Sync(JSON.stringify({ role, speaker, speakerId: supplied.speakerId ?? null,
                        recipientId: supplied.recipientId ?? null, text: sourceText })) !== source.sourceHash) {
                    fail("evidence-source-integrity", "Transient evidence source does not match the manifest source hash.");
                }
                const contained = structuredPipeline
                    ? ranges.some(range => range.sourceHash === ref.sourceHash && ref.start >= range.start && ref.end <= range.end &&
                        sourceText.slice(ref.start, ref.end) === ref.evidenceQuote &&
                        ref.sourceOrdinal === generation.manifest.sources.findIndex(item => item.messageId === ref.messageId) &&
                        ref.sourceRole === role && ref.sourceSpeaker === (speaker || (role === "user" ? "user" : role === "assistant" ? "assistant" : "system")) &&
                        (claim.attribution?.schemaVersion !== 2 || (ref.sourceSpeakerId === (supplied.speakerId || (role === "user" ? "host:user" : role === "system" ? "host:system" : null)) &&
                            ref.sourceSpeakerStatus === (supplied.speakerStatus || "unresolved-host-identity") &&
                            ref.recipientId === (supplied.recipientId || null))))
                    : ranges.some(range => {
                    if (range.sourceHash !== ref.sourceHash) return false;
                    let offset = sourceText.indexOf(ref.evidenceQuote, range.start);
                    while (offset !== -1 && offset < range.end) {
                        if (offset + ref.evidenceQuote.length <= range.end) return true;
                        offset = sourceText.indexOf(ref.evidenceQuote, offset + 1);
                    }
                    return false;
                });
                if (!contained) fail("evidence-outside-owned-range", "Evidence quote is not wholly contained in an owned source range.");
                const normalizedQuote = ref.evidenceQuote.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
                const expectedEvidenceHash = sha256Sync(normalizedQuote);
                if (ref.evidenceHash !== undefined && ref.evidenceHash !== expectedEvidenceHash) {
                    fail("evidence-hash-mismatch", "Evidence hash does not match the normalized quote.");
                }
            }
        }
        if (structuredPipeline) {
            if (claim.visibility != null) {
                const cue = {
                    public: /\b(public(?:ly)?|common knowledge|open to (?:the )?public|everyone can access|publicly accessible)\b/i,
                    private: /\b(private|secret|confidential|restricted|only (?:between|within|for)|not for public)\b/i,
                    rumor: /\b(rumou?r|gossip|word is spreading|people are saying|heard that|unconfirmed report)\b/i
                }[claim.visibility];
                if (!cue || !claim.supportGroups.flat().some(ref => {
                    const quote = ref.evidenceQuote || "", match = cue.exec(quote);
                    const before = match ? quote.slice(Math.max(0, match.index - 32), match.index) : "";
                return Boolean(match) && !/(?:\bnot\b|\bnever\b|\bis not\b|\bno longer\b)[^.!?]{0,24}$/i.test(before);
                })) {
                    fail("invalid-chunk-result", "Claim visibility classification is not explicit in its owned evidence.");
                }
                if ((claim.visibility !== "rumor" && claim.circulationOrigin != null) ||
                    (claim.visibility !== "private" && claim.visibilityLocation != null)) {
                    fail("invalid-chunk-result", "Visibility metadata field does not match its classification.");
                }
            }
            const groups = claim.supportGroups.map(group => group.slice().sort((a, b) =>
                a.sourceOrdinal - b.sourceOrdinal || a.start - b.start));
            const refs = groups.flat().slice().sort((a, b) =>
                a.sourceOrdinal - b.sourceOrdinal || a.start - b.start);
            const first = refs[0];
            // Revalidate in the same provider group order used during extraction;
            // the separately sorted groups above are only for chronology and storage.
            const attributionFailures = validatePersistedAttribution(claim, claim.supportGroups, sourceTexts);
            if (attributionFailures.length) {
                fail("invalid-chunk-result", "Structured claim attribution mismatch: " + attributionFailures.join(",") + ".");
            }
            const speakers = [...new Set(refs.map(ref => ref.sourceSpeaker))].sort();
            const attributedSpeakers = [...claim.attribution.sourceSpeakers].sort();
            const speakerIds = [...new Set(refs.map(ref => ref.sourceSpeakerId).filter(Boolean))].sort();
            if (!first || claim.firstSourceOrdinal !== first.sourceOrdinal ||
                claim.firstSourceOffset !== first.start ||
                JSON.stringify(attributedSpeakers) !== JSON.stringify(speakers) ||
                (claim.attribution?.schemaVersion === 2 && JSON.stringify(claim.attribution.speakerCharacterIds) !== JSON.stringify(speakerIds)) ||
                (claim.relation.type === "none" && claim.relation.targetClaimId != null)) {
                fail("invalid-chunk-result", "Structured claim chronology or speaker attribution does not match its evidence.");
            }
        }
    }
    const normalizedClaims = structuredClone(claims);
    for (const claim of normalizedClaims) {
        claim.groundingStatus = "verified";
        for (const group of claim.supportGroups) {
            for (const ref of group) {
                const normalizedQuote = ref.evidenceQuote.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
                ref.evidenceHash = sha256Sync(normalizedQuote);
                ref.ownerChunkId = chunk.chunkId;
            }
        }
    }
    return normalizedClaims;
}

/**
 * Gate 2 durable generation/chunk store. Only planner metadata and normalized
 * claim/evidence results are persisted. Prompts, raw source text, provider
 * response envelopes, credentials, endpoints and raw provider errors are never
 * accepted by this API or written to IndexedDB.
 */
export function createConversationMemoryChunkStore(options = {}) {
    const indexedDb = Object.hasOwn(options, "indexedDB") ? options.indexedDB : globalThis.indexedDB;
    const now = options.now || (() => new Date().toISOString());
    const defaultMaxAttempts = Number.isSafeInteger(options.maxChunkAttempts)
        ? Math.max(1, Math.min(20, options.maxChunkAttempts)) : 5;
    let databasePromise;

    function openDatabase() {
        if (!indexedDb) return Promise.reject(Object.assign(new Error("IndexedDB is unavailable."), { code: "unavailable" }));
        if (!databasePromise) {
            databasePromise = new Promise((resolve, reject) => {
                let request, blocked = false;
                try { request = indexedDb.open(FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION); }
                catch (error) { reject(error); return; }
                request.onupgradeneeded = () => ensureFictionLabDatabaseSchema(request.result, request.transaction);
                request.onerror = () => reject(request.error || new Error("Could not open chunk storage."));
                request.onblocked = () => {
                    blocked = true;
                    reject(Object.assign(new Error("Chunk-store database upgrade is blocked."), { code: "blocked" }));
                };
                request.onsuccess = () => {
                    if (blocked) { request.result.close(); return; }
                    request.result.onversionchange = () => { request.result.close(); databasePromise = null; };
                    resolve(request.result);
                };
            }).catch(error => { databasePromise = null; throw error; });
        }
        return databasePromise;
    }

    async function createGeneration(identity, parentLease, manifest, {
        baseMemoryRevision = 0, baseErasureLedgerRevision = 0, baseMemorySnapshot, baseErasureLedgerSnapshot, maxChunkAttempts = defaultMaxAttempts,
        structuredSchemaVersion = null
    } = {}) {
        if (!validIdentity(identity)) fail("identity-unavailable", "A valid chat identity is required.");
        if (!parentLease || typeof parentLease.jobId !== "string" || !parentLease.jobId ||
            typeof parentLease.leaseToken !== "string" || !parentLease.leaseToken) fail("invalid-parent-lease", "A parent-job lease is required.");
        if (!Number.isSafeInteger(baseMemoryRevision) || baseMemoryRevision < 0 ||
            !Number.isSafeInteger(baseErasureLedgerRevision) || baseErasureLedgerRevision < 0 ||
            !Number.isSafeInteger(maxChunkAttempts) || maxChunkAttempts < 1 || maxChunkAttempts > 20 ||
            ![null, 2].includes(structuredSchemaVersion)) {
            fail("invalid-generation-options", "Generation revision or attempt limits are invalid.");
        }
        if (!await validateConversationMemoryManifest(manifest)) fail("invalid-manifest", "The immutable chunk manifest failed validation.");
        if (manifest.identity.chatId !== identity.chatId || manifest.identity.branchId !== identity.branchId) {
            fail("identity-mismatch", "Manifest identity differs from the requested chat and branch.");
        }
        const db = await openDatabase();
        const tx = db.transaction(["conversationMemoryJobs", "conversationMemoryGenerations", "conversationMemoryChunks", "conversationMemories"], "readwrite");
        const done = transactionDone(tx);
        const jobs = tx.objectStore("conversationMemoryJobs");
        const generations = tx.objectStore("conversationMemoryGenerations");
        const chunks = tx.objectStore("conversationMemoryChunks");
        const memories = tx.objectStore("conversationMemories");
        const parentRequest = jobs.get(parentLease.jobId);
        const generationsRequest = generations.index("byStorageKey").getAll(identity.storageKey);
        const memoryRequest = memories.get(identity.storageKey);
        let created = null, failure = null, received = 0, parent = null, existing = [], memoryEnvelope = null;
        const supersededIds = [];
        const abort = error => { failure = error; try { tx.abort(); } catch {} };
        const finish = () => {
            if (++received !== 3 || failure) return;
            const currentTime = timestampMs(now);
            if (!validParentLease(parent, identity, parentLease, currentTime) ||
                parent.sourceFingerprint !== manifest.sourceFingerprint) {
                abort(Object.assign(new Error("Parent job lease or source fingerprint is no longer valid."), { code: "parent-lease-lost" }));
                return;
            }
            if ((memoryEnvelope?.revision || 0) !== baseMemoryRevision ||
                (memoryEnvelope && !(sameIdentity(memoryEnvelope, identity) && memoryEnvelope.schemaVersion === 1 &&
                    validateConversationMemory(memoryEnvelope.memory, identity).valid))) {
                abort(Object.assign(new Error("Memory changed or is invalid during generation initialization."), { code: "memory-revision-conflict" }));
                return;
            }
            const existingCoverage = memoryEnvelope?.memory?.extractionCoverage || [];
            for (const range of manifest.reusedRanges || []) {
                const covered = existingCoverage.some(item => item.messageId === range.messageId &&
                    item.sourceHash === range.sourceHash && item.chatId === range.chatId &&
                    item.branchId === range.branchId && item.start === range.start && item.end === range.end &&
                    item.schemaHash === manifest.schemaHash && item.plannerVersion === manifest.plannerVersion);
                if (!covered) {
                    abort(Object.assign(new Error("Manifest attempts to reuse an uncommitted extraction range."), { code: "stale-extraction-coverage" }));
                    return;
                }
            }
            if (existing.some(item => !validGeneration(item, identity))) {
                abort(Object.assign(new Error("An existing generation record is corrupt."), { code: "corrupt-generation" }));
                return;
            }
            const duplicate = existing.find(item => item.parentJobId === parent.jobId && item.manifestHash === manifest.manifestHash &&
                item.structuredSchemaVersion === structuredSchemaVersion && ACTIVE_GENERATIONS.has(item.status));
            if (duplicate) {
                created = { status: "deduplicated", generation: structuredClone(duplicate) };
                return;
            }
            if (existing.some(item => ACTIVE_GENERATIONS.has(item.status) &&
                item.sourceFingerprint === manifest.sourceFingerprint && item.pipelineVersion === parent.pipelineVersion &&
                item.manifest.plannerVersion === manifest.plannerVersion &&
                item.manifest.schemaHash === manifest.schemaHash &&
                item.structuredSchemaVersion === structuredSchemaVersion)) {
                abort(Object.assign(new Error("An active generation already exists for this source and pipeline."), { code: "generation-conflict" }));
                return;
            }
            const timestamp = now();
            const generationId = randomToken("cmg-");
            const generation = {
                ...identityFields(identity), generationId, parentJobId: parent.jobId,
                sourceFingerprint: manifest.sourceFingerprint, pipelineVersion: parent.pipelineVersion,
                structuredSchemaVersion, baseMemoryRevision, baseErasureLedgerRevision,
                baseMemoryHash: baseMemorySnapshot === undefined ? null : sha256Sync(canonical(baseMemorySnapshot)),
                baseErasureLedgerHash: baseErasureLedgerSnapshot === undefined ? null : sha256Sync(canonical(baseErasureLedgerSnapshot)),
                manifest: structuredClone(manifest), manifestHash: manifest.manifestHash,
                expectedChunkCount: manifest.expectedChunkCount, status: "planned",
                createdAt: timestamp, updatedAt: timestamp, completedAt: null,
                terminalReasonCode: null, cleanedAt: null
            };
            // Supersede all older active generations for this storage identity in
            // the same transaction that installs the replacement generation.
            for (const old of existing) {
                if (!ACTIVE_GENERATIONS.has(old.status)) continue;
                const stale = { ...old, status: "stale", terminalReasonCode: "superseded",
                    updatedAt: timestamp, completedAt: timestamp };
                generations.put(stale);
                supersededIds.push(old.generationId);
                const childRequest = chunks.index("byGeneration").getAll(old.generationId);
                childRequest.onsuccess = () => {
                    if (!validChunkSet(childRequest.result || [], old)) { abort(Object.assign(new Error("Existing chunk set is corrupt."), { code: "corrupt-chunk-set" })); return; }
                    for (const child of childRequest.result || []) {
                        chunks.put({ ...child, status: "stale", leaseOwner: null, leaseToken: null,
                            leaseUntil: null, nextRunAt: null, lastErrorCode: "superseded", updatedAt: timestamp });
                    }
                };
                childRequest.onerror = () => abort(Object.assign(new Error("Could not fence superseded chunks."), { code: "storage-error" }));
            }
            for (const item of manifest.chunks) {
                const chunk = {
                    generationId, chunkId: generationId + ":" + item.chunkId, ordinal: item.ordinal,
                    planHash: item.chunkId,
                    ownedRanges: structuredClone(item.ownedRanges),
                    contextRanges: structuredClone(item.contextRanges),
                    status: "pending", attempts: 0, maxAttempts: maxChunkAttempts,
                    leaseOwner: null, leaseToken: null, leaseUntil: null, nextRunAt: null,
                    resultClaims: null, resultKnowledge: null, lastErrorCode: null, createdAt: timestamp, updatedAt: timestamp
                };
                chunks.add(chunk);
            }
            generations.add(generation);
            created = { status: "created", generation: structuredClone(generation) };
        };
        parentRequest.onsuccess = () => { parent = parentRequest.result; finish(); };
        generationsRequest.onsuccess = () => { existing = generationsRequest.result || []; finish(); };
        memoryRequest.onsuccess = () => { memoryEnvelope = memoryRequest.result || null; finish(); };
        parentRequest.onerror = generationsRequest.onerror = memoryRequest.onerror = () => abort(Object.assign(new Error("Generation initialization read failed."), { code: "storage-error" }));
        try { await done; } catch (error) { if (failure) throw failure; throw error; }
        if (failure) throw failure;
        for (const generationId of supersededIds) await cleanupGeneration(identity, generationId);
        if (!created) fail("generation-initialization-failed", "Generation initialization did not complete.");
        return created;
    }

    async function getGeneration(identity, generationId) {
        if (!validIdentity(identity) || typeof generationId !== "string") return { status: "invalid-request", generation: null };
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryGenerations", "readonly");
        const done = transactionDone(tx);
        const request = tx.objectStore("conversationMemoryGenerations").get(generationId);
        const [record] = await Promise.all([requestResult(request), done]);
        if (!record) return { status: "missing", generation: null };
        if (!validGeneration(record, identity)) return { status: "corrupt", generation: null };
        return { status: "valid", generation: structuredClone(record) };
    }

    async function listChunks(identity, generationId) {
        if (!validIdentity(identity) || typeof generationId !== "string") return { status: "invalid-request", chunks: [] };
        const db = await openDatabase();
        const tx = db.transaction(["conversationMemoryGenerations", "conversationMemoryChunks"], "readonly");
        const done = transactionDone(tx);
        const generationRequest = tx.objectStore("conversationMemoryGenerations").get(generationId);
        const chunkRequest = tx.objectStore("conversationMemoryChunks").index("byGeneration").getAll(generationId);
        const [generation, records] = await Promise.all([requestResult(generationRequest), requestResult(chunkRequest), done]);
        if (!generation) return { status: "missing", chunks: [] };
        if (!validGeneration(generation, identity) || !validChunkSet(records, generation)) {
            return { status: "corrupt", chunks: [] };
        }
        return { status: "valid", chunks: records.sort((a, b) => a.ordinal - b.ordinal).map(item => structuredClone(item)) };
    }

    async function claimChunk(identity, parentLease, generationId, { owner = "chunk-worker", leaseMs = 90000 } = {}) {
        if (!validIdentity(identity)) return { status: "identity-unavailable", chunk: null };
        if (!parentLease || typeof parentLease.jobId !== "string" || typeof parentLease.leaseToken !== "string" ||
            typeof owner !== "string" || !owner.trim() || owner.length > 80 || /[\r\n]/.test(owner) ||
            !Number.isFinite(leaseMs) || leaseMs < 1000 || leaseMs > 3600000) {
            fail("invalid-lease", "Parent and chunk lease parameters are invalid.");
        }
        const db = await openDatabase();
        const tx = db.transaction(["conversationMemoryJobs", "conversationMemoryGenerations", "conversationMemoryChunks"], "readwrite");
        const done = transactionDone(tx);
        const parentRequest = tx.objectStore("conversationMemoryJobs").get(parentLease.jobId);
        const generationRequest = tx.objectStore("conversationMemoryGenerations").get(generationId);
        const chunks = tx.objectStore("conversationMemoryChunks");
        const chunkRequest = chunks.index("byGeneration").getAll(generationId);
        let parent, generation, records, received = 0, result = { status: "empty", chunk: null }, failure = null;
        const abort = error => { failure = error; try { tx.abort(); } catch {} };
        const check = () => {
            if (++received !== 3 || failure) return;
            const currentTime = timestampMs(now);
            if (!validParentLease(parent, identity, parentLease, currentTime)) {
                abort(Object.assign(new Error("Parent lease was lost before chunk claim."), { code: "parent-lease-lost" })); return;
            }
            if (!validGeneration(generation, identity) || generation.parentJobId !== parent.jobId ||
                !ACTIVE_GENERATIONS.has(generation.status) || generation.sourceFingerprint !== parent.sourceFingerprint ||
                generation.pipelineVersion !== parent.pipelineVersion) {
                abort(Object.assign(new Error("Generation is stale or does not belong to the active parent job."), { code: "generation-invalid" })); return;
            }
            if (!validChunkSet(records, generation)) {
                abort(Object.assign(new Error("Generation chunk set is incomplete or corrupt."), { code: "corrupt-chunk-set" })); return;
            }
            const eligible = records.filter(item =>
                item.status === "pending" ||
                (item.status === "retry_wait" && Date.parse(item.nextRunAt) <= currentTime) ||
                (item.status === "running" && Date.parse(item.leaseUntil) <= currentTime)
            ).sort((a, b) => a.ordinal - b.ordinal);
            if (!eligible.length) return;
            const current = eligible[0];
            if (current.attempts >= current.maxAttempts) {
                chunks.put({ ...current, status: "failed", leaseOwner: null, leaseToken: null,
                    leaseUntil: null, lastErrorCode: "attempts-exhausted", updatedAt: now() });
                result = { status: "exhausted", chunk: null };
                return;
            }
            const token = randomToken("cml-");
            const claimed = { ...current, status: "running", attempts: current.attempts + 1,
                leaseOwner: owner, leaseToken: token, leaseUntil: new Date(currentTime + leaseMs).toISOString(),
                nextRunAt: null, lastErrorCode: null, updatedAt: now() };
            chunks.put(claimed);
            if (generation.status === "planned") tx.objectStore("conversationMemoryGenerations").put({
                ...generation, status: "running", updatedAt: now()
            });
            result = { status: "claimed", chunk: structuredClone(claimed) };
        };
        const runCheck = () => { try { check(); } catch (error) { abort(error); } };
        parentRequest.onsuccess = () => { parent = parentRequest.result; runCheck(); };
        generationRequest.onsuccess = () => { generation = generationRequest.result; runCheck(); };
        chunkRequest.onsuccess = () => { records = chunkRequest.result || []; runCheck(); };
        parentRequest.onerror = generationRequest.onerror = chunkRequest.onerror =
            () => abort(Object.assign(new Error("Chunk claim read failed."), { code: "storage-error" }));
        try { await done; } catch (error) { if (!failure) throw error; }
        if (failure) throw failure;
        return result;
    }

    async function updateOwnedChunk(identity, parentLease, generationId, chunkId, chunkLeaseToken, update) {
        if (!validIdentity(identity) || typeof chunkId !== "string" || typeof chunkLeaseToken !== "string" || !chunkLeaseToken) {
            return { status: "invalid-request", chunk: null };
        }
        const db = await openDatabase();
        const tx = db.transaction(["conversationMemoryJobs", "conversationMemoryGenerations", "conversationMemoryChunks"], "readwrite");
        const done = transactionDone(tx);
        const parentRequest = tx.objectStore("conversationMemoryJobs").get(parentLease?.jobId);
        const generationRequest = tx.objectStore("conversationMemoryGenerations").get(generationId);
        const chunkRequest = tx.objectStore("conversationMemoryChunks").index("byGeneration").getAll(generationId);
        let parent, generation, records, received = 0, result = { status: "missing-or-stale", chunk: null }, failure = null;
        const abort = error => { failure = error; try { tx.abort(); } catch {} };
        const check = () => {
            if (++received !== 3 || failure) return;
            const currentTime = timestampMs(now);
            if (!validParentLease(parent, identity, parentLease, currentTime)) {
                result = { status: "parent-lease-lost", chunk: null }; return;
            }
            if (!validGeneration(generation, identity) || generation.parentJobId !== parent.jobId ||
                !ACTIVE_GENERATIONS.has(generation.status) || generation.sourceFingerprint !== parent.sourceFingerprint ||
                generation.pipelineVersion !== parent.pipelineVersion) {
                result = { status: "generation-invalid", chunk: null }; return;
            }
            if (!validChunkSet(records, generation)) {
                abort(Object.assign(new Error("Generation chunk set is incomplete or corrupt."), { code: "corrupt-chunk-set" })); return;
            }
            const chunk = records.find(item => item.chunkId === chunkId);
            if (!chunk || chunk.status !== "running" || chunk.leaseToken !== chunkLeaseToken ||
                !Number.isFinite(Date.parse(chunk.leaseUntil)) || Date.parse(chunk.leaseUntil) <= currentTime) return;
            let next;
            try { next = update(structuredClone(chunk), generation); }
            catch (error) { abort(error); return; }
            tx.objectStore("conversationMemoryChunks").put(next);
            result = { status: "updated", chunk: structuredClone(next) };
        };
        const runCheck = () => { try { check(); } catch (error) { abort(error); } };
        parentRequest.onsuccess = () => { parent = parentRequest.result; runCheck(); };
        generationRequest.onsuccess = () => { generation = generationRequest.result; runCheck(); };
        chunkRequest.onsuccess = () => { records = chunkRequest.result || []; runCheck(); };
        parentRequest.onerror = generationRequest.onerror = chunkRequest.onerror =
            () => abort(Object.assign(new Error("Chunk lease validation read failed."), { code: "storage-error" }));
        try { await done; } catch (error) { if (!failure) throw error; }
        if (failure) throw failure;
        return result;
    }

    async function writeChunkResult(identity, parentLease, generationId, chunkId, chunkLeaseToken, validatedClaims, sourceTexts, validatedKnowledge) {
        return updateOwnedChunk(identity, parentLease, generationId, chunkId, chunkLeaseToken, (chunk, generation) => {
            const resultClaims = validateClaims(validatedClaims, generation, chunk, sourceTexts);
            if (!validatedKnowledge || !Array.isArray(validatedKnowledge.observations) ||
                !Array.isArray(validatedKnowledge.disclosures) || !Array.isArray(validatedKnowledge.transitions) ||
                validatedKnowledge.observations.length > KNOWLEDGE_LIMITS.maxObservations ||
                validatedKnowledge.disclosures.length > KNOWLEDGE_LIMITS.maxDisclosures ||
                validatedKnowledge.transitions.length > KNOWLEDGE_LIMITS.maxTransitions ||
                JSON.stringify(validatedKnowledge).length > 2_000_000) {
                fail("invalid-chunk-result", "Chunk knowledge result is malformed or exceeds its durable bound.");
            }
            const knowledgeSources = generation.manifest.sources.map((source, index) => {
                const supplied = sourceTexts instanceof Map ? sourceTexts.get(source.messageId) : sourceTexts[source.messageId];
                return { ...source, ...(supplied || {}), messageId: source.messageId,
                    sourceOrdinal: index, text: supplied?.text ?? source.text };
            });
            const knowledgeValidation = validateKnowledgeChunkRecords(validatedKnowledge, resultClaims,
                identity, knowledgeSources, chunk.ownedRanges);
            if (!knowledgeValidation.valid) {
                fail("invalid-chunk-result", "Chunk knowledge records failed durable evidence validation.");
            }
            const resultKnowledge = structuredClone(validatedKnowledge);
            return { ...chunk, status: "completed", resultClaims, resultKnowledge,
                leaseOwner: null, leaseToken: null, leaseUntil: null, nextRunAt: null,
                lastErrorCode: null, updatedAt: now() };
        });
    }

    async function renewChunkLease(identity, parentLease, generationId, chunkId, chunkLeaseToken, leaseMs = 90000) {
        if (!Number.isFinite(leaseMs) || leaseMs < 1000 || leaseMs > 3600000) fail("invalid-lease", "Chunk lease duration is invalid.");
        return updateOwnedChunk(identity, parentLease, generationId, chunkId, chunkLeaseToken, chunk => ({
            ...chunk, leaseUntil: new Date(timestampMs(now) + leaseMs).toISOString(), updatedAt: now()
        }));
    }

    async function failChunk(identity, parentLease, generationId, chunkId, chunkLeaseToken, errorCode, {
        retryAt = null, retryable = true
    } = {}) {
        if (retryAt !== null && !Number.isFinite(Date.parse(retryAt))) fail("invalid-retry-time", "Chunk retry time is invalid.");
        return updateOwnedChunk(identity, parentLease, generationId, chunkId, chunkLeaseToken, current => {
            const code = safeFailureCode(errorCode);
            const canRetry = retryable === true && current.attempts < current.maxAttempts && code !== "cancelled";
            return { ...current, status: canRetry ? "retry_wait" : (code === "cancelled" ? "cancelled" : "failed"),
                nextRunAt: canRetry ? (retryAt || now()) : null,
                leaseOwner: null, leaseToken: null, leaseUntil: null,
                lastErrorCode: code, updatedAt: now() };
        });
    }

    async function invalidateGenerations(identity, currentFingerprint) {
        if (!validIdentity(identity) || typeof currentFingerprint !== "string") return { status: "invalid-request", invalidated: 0 };
        const db = await openDatabase();
        const tx = db.transaction(["conversationMemoryGenerations", "conversationMemoryChunks"], "readwrite");
        const done = transactionDone(tx);
        const request = tx.objectStore("conversationMemoryGenerations").index("byStorageKey").getAll(identity.storageKey);
        let invalidated = 0, failure = null, pending = 0;
        const invalidatedIds = [];
        const abort = error => { failure = error; try { tx.abort(); } catch {} };
        request.onsuccess = () => {
            const generations = tx.objectStore("conversationMemoryGenerations");
            const chunks = tx.objectStore("conversationMemoryChunks");
            const records = request.result || [];
            for (const generation of records) {
                if (!validGeneration(generation, identity)) {
                    abort(Object.assign(new Error("Generation record is corrupt during invalidation."), { code: "corrupt-generation" })); return;
                }
                if (!ACTIVE_GENERATIONS.has(generation.status) || generation.sourceFingerprint === currentFingerprint) continue;
                pending++;
                const childRequest = chunks.index("byGeneration").getAll(generation.generationId);
                childRequest.onsuccess = () => {
                    if (!validChunkSet(childRequest.result || [], generation)) {
                        abort(Object.assign(new Error("Generation chunk set is corrupt during invalidation."), { code: "corrupt-chunk-set" })); return;
                    }
                    const timestamp = now();
                    generations.put({ ...generation, status: "stale", terminalReasonCode: "source-changed",
                        completedAt: timestamp, updatedAt: timestamp });
                    for (const child of childRequest.result || []) {
                        if (TERMINAL_CHUNKS.has(child.status)) continue;
                        chunks.put({ ...child, status: "stale", leaseOwner: null, leaseToken: null,
                            leaseUntil: null, nextRunAt: null, lastErrorCode: "source-changed", updatedAt: timestamp });
                    }
                    invalidated++;
                    invalidatedIds.push(generation.generationId);
                    pending--;
                };
                childRequest.onerror = () => abort(Object.assign(new Error("Chunk invalidation failed."), { code: "storage-error" }));
            }
        };
        request.onerror = () => abort(Object.assign(new Error("Generation invalidation read failed."), { code: "storage-error" }));
        await done;
        if (failure) throw failure;
        for (const generationId of invalidatedIds) await cleanupGeneration(identity, generationId);
        return { status: "invalidated", invalidated };
    }

    async function recoverExpiredChunks(identity) {
        if (!validIdentity(identity)) return { status: "identity-unavailable", recovered: 0, fenced: 0 };
        const db = await openDatabase();
        const tx = db.transaction(["conversationMemoryJobs", "conversationMemoryGenerations", "conversationMemoryChunks"], "readwrite");
        const done = transactionDone(tx);
        const jobsRequest = tx.objectStore("conversationMemoryJobs").index("byStorageKey").getAll(identity.storageKey);
        const generationsRequest = tx.objectStore("conversationMemoryGenerations").index("byStorageKey").getAll(identity.storageKey);
        let jobs = [], generations = [], received = 0, recovered = 0, fenced = 0, failure = null;
        const fencedIds = [], terminalCleanupIds = [];
        const abort = error => { failure = error; try { tx.abort(); } catch {} };
        const process = () => {
            if (++received !== 2 || failure) return;
            const currentTime = timestampMs(now);
            const byId = new Map(jobs.map(job => [job.jobId, job]));
            for (const generation of generations) {
                if (sameIdentity(generation, identity) && typeof generation.generationId === "string" &&
                    TERMINAL_GENERATIONS.has(generation.status)) {
                    terminalCleanupIds.push(generation.generationId);
                    continue;
                }
                if (!validGeneration(generation, identity)) { abort(Object.assign(new Error("Generation record is corrupt during recovery."), { code: "corrupt-generation" })); return; }
                if (!ACTIVE_GENERATIONS.has(generation.status)) continue;
                const parent = byId.get(generation.parentJobId);
                const parentResumable = parent && ["pending", "retry_wait", "ready_to_publish"].includes(parent.status);
                const parentLeaseLive = parent?.status === "running" && parent.leaseToken &&
                    Number.isFinite(Date.parse(parent.leaseUntil)) && Date.parse(parent.leaseUntil) > currentTime;
                const parentLive = parent && sameIdentity(parent, identity) && (parentResumable || parentLeaseLive) &&
                    parent.sourceFingerprint === generation.sourceFingerprint && parent.pipelineVersion === generation.pipelineVersion;
                const childRequest = tx.objectStore("conversationMemoryChunks").index("byGeneration").getAll(generation.generationId);
                childRequest.onsuccess = () => {
                    const children = childRequest.result || [];
                    if (!validChunkSet(children, generation)) {
                        abort(Object.assign(new Error("Generation chunk set is corrupt during recovery."), { code: "corrupt-chunk-set" })); return;
                    }
                    const timestamp = now();
                    if (!parentLive) {
                        tx.objectStore("conversationMemoryGenerations").put({ ...generation,
                            status: parent?.status === "cancelled" ? "cancelled" : "stale",
                            terminalReasonCode: parent?.status === "cancelled" ? "cancelled" : "parent-lease-lost",
                            completedAt: timestamp, updatedAt: timestamp });
                        for (const child of children) {
                            if (!TERMINAL_CHUNKS.has(child.status)) tx.objectStore("conversationMemoryChunks").put({
                                ...child, status: parent?.status === "cancelled" ? "cancelled" : "stale",
                                leaseOwner: null, leaseToken: null, leaseUntil: null, nextRunAt: null,
                                lastErrorCode: parent?.status === "cancelled" ? "cancelled" : "parent-lease-lost",
                                updatedAt: timestamp
                            });
                        }
                        fenced++;
                        fencedIds.push(generation.generationId);
                        return;
                    }
                    for (const child of children) {
                        if (child.status !== "running" || Date.parse(child.leaseUntil) > currentTime) continue;
                        const exhausted = child.attempts >= child.maxAttempts;
                        tx.objectStore("conversationMemoryChunks").put({ ...child,
                            status: exhausted ? "failed" : "retry_wait",
                            nextRunAt: exhausted ? null : timestamp,
                            leaseOwner: null, leaseToken: null, leaseUntil: null,
                            lastErrorCode: exhausted ? "attempts-exhausted" : "lease-expired",
                            updatedAt: timestamp
                        });
                        recovered++;
                    }
                };
                childRequest.onerror = () => abort(Object.assign(new Error("Expired chunk recovery read failed."), { code: "storage-error" }));
            }
        };
        jobsRequest.onsuccess = () => { jobs = jobsRequest.result || []; process(); };
        generationsRequest.onsuccess = () => { generations = generationsRequest.result || []; process(); };
        jobsRequest.onerror = generationsRequest.onerror =
            () => abort(Object.assign(new Error("Generation recovery read failed."), { code: "storage-error" }));
        await done;
        if (failure) throw failure;
        for (const generationId of new Set([...fencedIds, ...terminalCleanupIds])) await cleanupGeneration(identity, generationId);
        return { status: "recovered", recovered, fenced };
    }

    async function fenceGeneration(identity, generationId, status, reasonCode = status) {
        if (!validIdentity(identity) || !["cancelled", "stale", "failed"].includes(status)) {
            return { status: "invalid-request", generation: null };
        }
        const db = await openDatabase();
        const tx = db.transaction(["conversationMemoryGenerations", "conversationMemoryChunks"], "readwrite");
        const done = transactionDone(tx);
        const generationStore = tx.objectStore("conversationMemoryGenerations");
        const chunkStore = tx.objectStore("conversationMemoryChunks");
        const request = generationStore.get(generationId);
        let result = { status: "missing", generation: null }, failure = null;
        request.onsuccess = () => {
            const generation = request.result;
            if (!generation) return;
            if (!validGeneration(generation, identity)) {
                failure = Object.assign(new Error("Generation identity or manifest integrity validation failed."), { code: "corrupt-generation" });
                try { tx.abort(); } catch {} return;
            }
            const children = chunkStore.index("byGeneration").getAll(generationId);
            children.onsuccess = () => {
                if (!validChunkSet(children.result || [], generation)) {
                    failure = Object.assign(new Error("Generation chunk set is corrupt."), { code: "corrupt-chunk-set" });
                    try { tx.abort(); } catch {} return;
                }
                if (TERMINAL_GENERATIONS.has(generation.status)) {
                    result = { status: "already-terminal", generation: structuredClone(generation) }; return;
                }
                const timestamp = now();
                const next = { ...generation, status, terminalReasonCode: safeFailureCode(reasonCode),
                    completedAt: timestamp, updatedAt: timestamp };
                generationStore.put(next);
                for (const child of children.result || []) {
                    if (TERMINAL_CHUNKS.has(child.status)) continue;
                    chunkStore.put({ ...child, status, leaseOwner: null, leaseToken: null,
                        leaseUntil: null, nextRunAt: null, lastErrorCode: safeFailureCode(reasonCode), updatedAt: timestamp });
                }
                result = { status: "fenced", generation: structuredClone(next) };
            };
            children.onerror = () => {
                failure = Object.assign(new Error("Generation fencing read failed."), { code: "storage-error" });
                try { tx.abort(); } catch {}
            };
        };
        request.onerror = () => {
            failure = Object.assign(new Error("Generation fencing read failed."), { code: "storage-error" });
            try { tx.abort(); } catch {}
        };
        await done;
        if (failure) throw failure;
        return result;
    }


    /**
     * Gate 4 publication barrier. The complete source/manifest preflight happens
     * before opening the transaction; every mutable authority and revision is
     * re-read in the single transaction that writes memory and completes the
     * parent/generation. Chunk result payloads are scrubbed in that same commit.
     */
    async function publishGeneration(identity, parentLease, generationId, {
        pipelineVersion, sourceFingerprint, sourceTexts, generatedHierarchy = []
    } = {}) {
        if (!validIdentity(identity) || typeof generationId !== "string" ||
            !parentLease || typeof parentLease.jobId !== "string" ||
            typeof parentLease.leaseToken !== "string" || !parentLease.leaseToken ||
            typeof pipelineVersion !== "string" || !pipelineVersion ||
            typeof sourceFingerprint !== "string" || !sourceFingerprint ||
            !(sourceTexts instanceof Map) || !Array.isArray(generatedHierarchy)) {
            return { status: "invalid-request", memory: null };
        }

        // Validate immutable manifest semantics outside the transaction. Its
        // canonical hash is checked again against the transaction's generation.
        const before = await getGeneration(identity, generationId);
        if (before.status !== "valid") return { status: before.status, memory: null };
        if (!await validateConversationMemoryManifest(before.generation.manifest)) {
            fail("invalid-manifest", "Generation manifest failed semantic validation.");
        }
        const db = await openDatabase();
        const tx = db.transaction([
            "conversationMemoryJobs", "conversationMemoryGenerations",
            "conversationMemoryChunks", "conversationMemories", "memoryErasureLedger"
        ], "readwrite");
        const done = transactionDone(tx);
        const jobStore = tx.objectStore("conversationMemoryJobs");
        const generationStore = tx.objectStore("conversationMemoryGenerations");
        const chunkStore = tx.objectStore("conversationMemoryChunks");
        const memoryStore = tx.objectStore("conversationMemories");
        const ledgerStore = tx.objectStore("memoryErasureLedger");
        const requests = [
            jobStore.get(parentLease.jobId),
            generationStore.get(generationId),
            chunkStore.index("byGeneration").getAll(generationId),
            memoryStore.get(identity.storageKey),
            ledgerStore.get(identity.storageKey)
        ];
        let received = 0, failure = null;
        let result = { status: "publication-rejected", memory: null };
        const abort = error => {
            if (failure) return;
            failure = error;
            try { tx.abort(); } catch {}
        };
        let parent, generation, chunks, memoryEnvelope, ledger;
        const check = () => {
            if (++received !== requests.length || failure) return;
            try {
                const currentTime = timestampMs(now);
                if (!validGeneration(generation, identity) ||
                    generation.manifestHash !== before.generation.manifestHash) {
                    result = { status: "generation-invalid", memory: null };
                    return;
                }
                if (generation.status === "completed" && parent?.status === "completed" &&
                    parent.jobId === generation.parentJobId && sameIdentity(parent, identity) &&
                    memoryEnvelope && sameIdentity(memoryEnvelope, identity) &&
                    memoryEnvelope.memory?.sourceFingerprint === generation.sourceFingerprint) {
                    result = { status: "already-published", memory: structuredClone(memoryEnvelope) };
                    return;
                }
                if (
                    generation.parentJobId !== parentLease.jobId ||
                    generation.sourceFingerprint !== sourceFingerprint ||
                    generation.manifest.sourceFingerprint !== sourceFingerprint ||
                    generation.manifest.identity?.chatId !== identity.chatId ||
                    generation.manifest.identity?.branchId !== identity.branchId ||
                    generation.pipelineVersion !== pipelineVersion ||
                    generation.expectedChunkCount !== generation.manifest.chunks.length ||
                    !["planned", "running", "ready_to_publish"].includes(generation.status)) {
                    result = { status: "generation-invalid", memory: null };
                    return;
                }
                if (!validParentLease(parent, identity, parentLease, currentTime) ||
                    parent.sourceFingerprint !== sourceFingerprint ||
                    parent.pipelineVersion !== pipelineVersion ||
                    parent.kind !== "extract") {
                    result = { status: "parent-lease-lost", memory: null };
                    return;
                }
                if (!validChunkSet(chunks, generation)) {
                    result = { status: "corrupt-chunk-set", memory: null };
                    return;
                }
                const ordered = [...chunks].sort((a, b) => a.ordinal - b.ordinal);
                if (ordered.length !== generation.expectedChunkCount ||
                    ordered.some((chunk, ordinal) => chunk.ordinal !== ordinal || chunk.status !== "completed" ||
                        chunk.leaseOwner !== null || chunk.leaseToken !== null || chunk.leaseUntil !== null ||
                        chunk.nextRunAt !== null || !Array.isArray(chunk.resultClaims) || !chunk.resultKnowledge ||
                        !Array.isArray(chunk.resultKnowledge.observations) || !Array.isArray(chunk.resultKnowledge.disclosures) ||
                        !Array.isArray(chunk.resultKnowledge.transitions))) {
                    result = { status: "completion-barrier-failed", memory: null };
                    return;
                }
                if (memoryEnvelope && !(
                    sameIdentity(memoryEnvelope, identity) && memoryEnvelope.schemaVersion === 1 &&
                    Number.isSafeInteger(memoryEnvelope.revision) && memoryEnvelope.revision > 0 &&
                    validateConversationMemory(memoryEnvelope.memory, identity).valid
                )) {
                    abort(Object.assign(new Error("Existing memory record is corrupt; publication was aborted."), { code: "corrupt-memory" }));
                    return;
                }
                if (ledger && !(sameIdentity(ledger, identity) && ledger.schemaVersion === 1 &&
                    Number.isSafeInteger(ledger.revision) && ledger.revision > 0 &&
                    Array.isArray(ledger.tombstones) && ledger.tombstones.every(item =>
                        item && typeof item.claimHash === "string" && item.claimHash &&
                        Array.isArray(item.sourceHashes) && item.sourceHashes.every(hash => typeof hash === "string") &&
                        (item.evidenceHashes === undefined || (Array.isArray(item.evidenceHashes) &&
                            item.evidenceHashes.every(hash => typeof hash === "string")))))) {
                    abort(Object.assign(new Error("Existing erasure ledger is corrupt; publication was aborted."), { code: "corrupt-ledger" }));
                    return;
                }
                const memoryRevision = memoryEnvelope?.revision || 0;
                const ledgerRevision = ledger?.revision || 0;
                if (memoryRevision !== generation.baseMemoryRevision ||
                    (generation.baseMemoryHash && generation.baseMemoryHash !== sha256Sync(canonical(memoryEnvelope || null)))) {
                    result = { status: "memory-revision-conflict", memory: null };
                    return;
                }
                if (ledgerRevision !== generation.baseErasureLedgerRevision ||
                    (generation.baseErasureLedgerHash && generation.baseErasureLedgerHash !== sha256Sync(canonical(ledger || null)))) {
                    result = { status: "erasure-ledger-conflict", memory: null };
                    return;
                }

                const tombstones = ledger?.tombstones || [];
                const erasedClaims = new Set(tombstones.map(item => item.claimHash));
                const erasedEvidence = new Set(tombstones.flatMap(item => item.evidenceHashes || []));
                const isErased = claim => {
                    const normalized = String(claim?.text || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
                    if (erasedClaims.has(sha256Sync(JSON.stringify({ text: normalized })))) return true;
                    return (claim?.supportGroups || []).flat().some(ref => {
                        const quote = typeof ref?.evidenceQuote === "string" ? ref.evidenceQuote : "";
                        const normalizedQuote = quote.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
                        return erasedEvidence.has(sha256Sync(normalizedQuote));
                    });
                };

                const validatedChunkSets = [];
                const knowledgeSources = generation.manifest.sources.map((source, index) => {
                    const supplied = sourceTexts instanceof Map ? sourceTexts.get(source.messageId) : sourceTexts[source.messageId];
                    return { ...source, ...(supplied || {}), messageId: source.messageId,
                        sourceOrdinal: index, text: supplied?.text ?? source.text };
                });
                for (const chunk of ordered) {
                    const validated = validateClaims(chunk.resultClaims, generation, chunk, sourceTexts, true);
                    const knowledgeValidation = validateKnowledgeChunkRecords(chunk.resultKnowledge, validated,
                        identity, knowledgeSources, chunk.ownedRanges);
                    if (!knowledgeValidation.valid) {
                        result = { status: "invalid-chunk-knowledge", memory: null };
                        return;
                    }
                    validatedChunkSets.push(validated.filter(claim => !isErased(claim)));
                }
                const crossChunkMerge = mergeStructuredChunkClaims(validatedChunkSets);
                if (crossChunkMerge.conflicts.length) {
                    result = { status: "cross-chunk-claim-conflict", memory: null };
                    return;
                }
                const chunkClaims = crossChunkMerge.claims;

                const previous = memoryEnvelope?.memory || {
                    schemaVersion: 1, modelVersion: MEMORY_MODEL_VERSION, extractionCoverage: [],
                    identity: {
                        scopeKind: identity.scopeKind, scopeId: identity.scopeId,
                        chatId: identity.chatId, branchId: identity.branchId
                    },
                    sourceFingerprint: "", claims: [], summaries: [], updatedAt: null, pendingGeneration: null
                };
                // Manual claims survive source revisions. Automatically grounded
                // claims survive only when they were grounded against this exact
                // source snapshot. Contradictions remain separate claim records.
                const currentSources = new Map(generation.manifest.sources.map((source, index) =>
                    [source.messageId, { ...source, sourceOrdinal: index }]));
                const retained = [];
                for (const claim of previous.claims || []) {
                    if (isErased(claim)) continue;
                    if (claim.groundingStatus === "manual") { retained.push(claim); continue; }
                    if (claim.modelVersion !== MEMORY_MODEL_VERSION) {
                        if (previous.sourceFingerprint === sourceFingerprint) retained.push({ ...claim, legacyUnstructured: true });
                        continue;
                    }
                    const retainedGroups = [];
                    for (const group of claim.supportGroups || []) {
                        const nextGroup = [];
                        for (const ref of group) {
                            const source = currentSources.get(ref.messageId);
                            if (!source || source.sourceHash !== ref.sourceHash ||
                                ref.chatId !== identity.chatId || ref.branchId !== identity.branchId ||
                                !Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end) ||
                                ref.start < 0 || ref.end <= ref.start || ref.end > source.length) break;
                            nextGroup.push({ ...ref, sourceOrdinal: source.sourceOrdinal });
                        }
                        if (nextGroup.length === group.length && nextGroup.length) retainedGroups.push(nextGroup);
                    }
                    if (!retainedGroups.length) continue;
                    const ordered = retainedGroups.flat().sort((a, b) =>
                        a.sourceOrdinal - b.sourceOrdinal || a.start - b.start);
                    const refreshed = reconcileStructuredClaimAttribution({ ...claim, supportGroups: retainedGroups },
                        generation.manifest.sources.map(source => ({
                            ...source, ...(sourceTexts instanceof Map ? sourceTexts.get(source.messageId) : sourceTexts[source.messageId])
                        })));
                    if (validatePersistedAttribution(refreshed, retainedGroups, sourceTexts).length) continue;
                    retained.push({ ...refreshed, firstSourceOrdinal: ordered[0].sourceOrdinal,
                        firstSourceOffset: ordered[0].start });
                }
                const byId = new Map(retained.map(claim => [claim.id, claim]));
                for (const claim of chunkClaims) {
                    const existing = byId.get(claim.id);
                    if (!existing) {
                        byId.set(claim.id, claim);
                        continue;
                    }
                    if (existing.groundingStatus === "manual") continue;
                    const merged = mergeStructuredChunkClaims([[existing], [claim]]);
                    if (merged.conflicts.length || merged.claims.length !== 1) {
                        result = { status: "cross-chunk-claim-conflict", memory: null };
                        return;
                    }
                    byId.set(claim.id, merged.claims[0]);
                }
                const claims = [...byId.values()];
                console.error("DEBUG claims.length:", claims.length);
                const sourceSnapshot = generation.manifest.sources.map((source, index) => {
                    const supplied = sourceTexts instanceof Map ? sourceTexts.get(source.messageId) : sourceTexts[source.messageId];
                    return { ...source, ...(supplied || {}), messageId: source.messageId,
                        sourceOrdinal: index, text: supplied?.text ?? source.text };
                });
                const previousKnowledge = previous.knowledgePlane || createEmptyKnowledgePlane(identity);
                const priorKnowledgeCheck = validateKnowledgePlane(previousKnowledge, previous.claims || [], identity);
                if (!priorKnowledgeCheck.valid) {
                    result = { status: "corrupt-knowledge-plane", memory: null };
                    return;
                }
                const reconciledKnowledge = reconcileKnowledgePlane(previousKnowledge, previous.claims || [],
                    sourceSnapshot, identity);
                if (reconciledKnowledge.invalid) {
                    result = { status: "corrupt-knowledge-plane", memory: null };
                    return;
                }
                const availableAfterMerge = new Set(claims.map(claim => claim.id));
                const chunkKnowledge = ordered.map(chunk => chunk.resultKnowledge);
                const chunkTotals = chunkKnowledge.reduce((total, item) => ({
                    observations: total.observations + item.observations.length,
                    disclosures: total.disclosures + item.disclosures.length,
                    transitions: total.transitions + item.transitions.length,
                    bytes: total.bytes + JSON.stringify(item).length
                }), { observations: 0, disclosures: 0, transitions: 0, bytes: 0 });
                if (chunkTotals.observations + reconciledKnowledge.plane.observations.length > KNOWLEDGE_LIMITS.maxObservations ||
                    chunkTotals.disclosures + reconciledKnowledge.plane.disclosures.length > KNOWLEDGE_LIMITS.maxDisclosures ||
                    chunkTotals.transitions + reconciledKnowledge.plane.transitions.length > KNOWLEDGE_LIMITS.maxTransitions ||
                    chunkTotals.bytes + JSON.stringify(reconciledKnowledge.plane).length > KNOWLEDGE_LIMITS.maxGenerationBytes) {
                    result = { status: "knowledge-generation-bound-exceeded", memory: null };
                    return;
                }
                const rawObservations = [...reconciledKnowledge.plane.observations,
                    ...chunkKnowledge.flatMap(item => item.observations)];
                const rawDisclosures = [...reconciledKnowledge.plane.disclosures,
                    ...chunkKnowledge.flatMap(item => item.disclosures)];
                const rawTransitions = [...reconciledKnowledge.plane.transitions.map(item => {
                    const acquired = item.acquisition.kind === "observation"
                        ? rawObservations.find(record => record.id === item.acquisition.recordId)
                        : rawDisclosures.find(record => record.id === item.acquisition.recordId);
                    if (!acquired) return null;
                    return { ...item, acquisitionDescriptor: {
                        kind: item.acquisition.kind, claimId: item.claimId, characterId: item.characterId,
                        supportGroups: acquired.supportGroups
                    }};
                }).filter(Boolean), ...chunkKnowledge.flatMap(item => item.transitions)];
                const uniqueRecords = (records, kind) => {
                    const byId = new Map();
                    for (const record of records) {
                        if (!record || !availableAfterMerge.has(record.claimId)) continue;
                        const existing = byId.get(record.id);
                        if (existing && JSON.stringify(existing) !== JSON.stringify(record)) return null;
                        byId.set(record.id, record);
                    }
                    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
                };
                const observations = uniqueRecords(rawObservations, "observation");
                const disclosures = uniqueRecords(rawDisclosures, "disclosure");
                const transitions = uniqueRecords(rawTransitions, "transition");
                if (transitions) transitions.sort((a, b) =>
                    a.effectivePosition.ordinal - b.effectivePosition.ordinal ||
                    a.effectivePosition.offset - b.effectivePosition.offset || a.id.localeCompare(b.id));
                if (!observations || !disclosures || !transitions ||
                    observations.length > KNOWLEDGE_LIMITS.maxObservations ||
                    disclosures.length > KNOWLEDGE_LIMITS.maxDisclosures ||
                    transitions.length > KNOWLEDGE_LIMITS.maxTransitions) {
                    result = { status: "knowledge-merge-conflict", memory: null };
                    return;
                }
                // Apply the captured erasure ledger to the complete candidate set.
                const erasedRecordHashes = new Set(tombstones.map(item => item.claimHash)
                    .filter(value => typeof value === "string" && value.startsWith("knowledge-record:")));
                const knowledgeErasedSources = new Set(), knowledgeErasedEvidence = new Set();
                for (const tombstone of tombstones) {
                    if (!tombstone || typeof tombstone !== "object") continue;
                    const sources = Array.isArray(tombstone.sourceHashes) ? tombstone.sourceHashes : [];
                    const evidence = Array.isArray(tombstone.evidenceHashes) ? tombstone.evidenceHashes : [];
                    if (tombstone.knowledgeScope === "source") {
                        for (const hash of sources) if (typeof hash === "string" &&
                            tombstone.claimHash === "knowledge-source:" + sha256Sync(hash)) knowledgeErasedSources.add(hash);
                    }
                    if (tombstone.knowledgeScope === "evidence") {
                        for (const hash of evidence) if (typeof hash === "string" &&
                            tombstone.claimHash === "knowledge-evidence:" + sha256Sync(hash)) knowledgeErasedEvidence.add(hash);
                    }
                }
                const erasedKnowledge = record => erasedRecordHashes.has("knowledge-record:" + sha256Sync(record.id)) ||
                    record.supportGroups.flat().some(ref => knowledgeErasedSources.has(ref.sourceHash) ||
                        knowledgeErasedEvidence.has(sha256Sync(String(ref.evidenceQuote || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase())));
                const keptObservations = observations.filter(record => !erasedKnowledge(record));
                const keptDisclosures = disclosures.filter(record => !erasedKnowledge(record));
                const keptIds = new Set([...keptObservations, ...keptDisclosures].map(record => record.id));
                const keptTransitions = transitions.filter(record => {
                    if (!availableAfterMerge.has(record.claimId)) return false;
                    if (record.acquisition) return keptIds.has(record.acquisition.recordId);
                    const descriptor = record.acquisitionDescriptor;
                    if (!descriptor) return true; // Resolver rejects malformed descriptors atomically.
                    if (descriptor.supportGroups.flat().some(ref => knowledgeErasedSources.has(ref.sourceHash) ||
                        knowledgeErasedEvidence.has(sha256Sync(String(ref.evidenceQuote || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase())))) return false;
                    const candidates = descriptor.kind === "observation" ? observations : disclosures;
                    const matches = candidates.filter(candidate => {
                        const characterId = descriptor.kind === "observation" ? candidate.characterId :
                            (candidate.recipientCharacterIds?.length === 1 ? candidate.recipientCharacterIds[0] : null);
                        return candidate.claimId === descriptor.claimId && characterId === descriptor.characterId &&
                            JSON.stringify(candidate.supportGroups) === JSON.stringify(descriptor.supportGroups);
                    });
                    return !(matches.length && matches.every(erasedKnowledge));
                });
                const resolved = resolveKnowledgeAcquisitionReferences(keptObservations, keptDisclosures,
                    keptTransitions.map(item => {
                        if (item.acquisitionDescriptor) return item;
                        const acquired = item.acquisition.kind === "observation"
                            ? keptObservations.find(record => record.id === item.acquisition.recordId)
                            : keptDisclosures.find(record => record.id === item.acquisition.recordId);
                        return acquired ? { ...item, acquisitionDescriptor: {
                            kind: item.acquisition.kind, claimId: item.claimId, characterId: item.characterId,
                            supportGroups: acquired.supportGroups
                        }} : item;
                    }));
                if (!resolved.valid) {
                    result = { status: "knowledge-reference-" + resolved.reason, memory: null };
                    return;
                }
                const canonicalRecords = records => JSON.stringify([...records].sort((a, b) => a.id.localeCompare(b.id)));
                const knowledgeUnchanged = canonicalRecords(reconciledKnowledge.plane.observations) === canonicalRecords(keptObservations) &&
                    canonicalRecords(reconciledKnowledge.plane.disclosures) === canonicalRecords(keptDisclosures) &&
                    canonicalRecords(reconciledKnowledge.plane.transitions) === canonicalRecords(resolved.transitions);
                const knowledgePlane = {
                    ...reconciledKnowledge.plane,
                    revision: reconciledKnowledge.plane.revision + (knowledgeUnchanged ? 0 : 1),
                    observations: keptObservations,
                    disclosures: keptDisclosures,
                    transitions: resolved.transitions
                };
                const fullSourceRanges = sourceSnapshot.filter(source => source.text.length > 0).map(source => ({
                    messageId: source.messageId, chatId: identity.chatId, branchId: identity.branchId,
                    sourceHash: source.sourceHash, start: 0, end: source.text.length
                }));
                const knowledgeValidation = validateKnowledgePlane(knowledgePlane, claims, identity,
                    sourceSnapshot, fullSourceRanges);
                if (!knowledgeValidation.valid) {
                    result = { status: "invalid-knowledge-plane", memory: null };
                    return;
                }

                const availableClaimIds = new Set(claims.map(claim => claim.id));
                if (chunkClaims.some(claim => claim.relation?.targetClaimId && !availableClaimIds.has(claim.relation.targetClaimId))) {
                    result = { status: "invalid-claim-relationship", memory: null };
                    return;
                }
                const summaryBuild = buildIncrementalMemorySummaries(previous.summaries || [], claims, {
                    sourceFingerprint, now
                });
                const retainedLegacySummaries = (previous.summaries || []).filter(summary =>
                    summary.modelVersion !== MEMORY_MODEL_VERSION).map(summary => ({
                    ...summary, claimIds: summary.claimIds.filter(id => availableClaimIds.has(id))
                })).filter(summary => summary.claimIds.length);
                const generatedIds = new Set(generatedHierarchy.map(item=>item?.id)), generatedParents = new Map();
                const availableRanges = new Map(claims.flatMap(c=>(c.supportGroups||[]).flat()).map(r=>[JSON.stringify([r.messageId,r.sourceHash,r.chatId,r.branchId,r.start,r.end]),r]));
                const hierarchyValid = generatedHierarchy.length<=1000 && generatedHierarchy.every(item =>
                    item && typeof item.id==="string" && item.id.startsWith("memory-summary:") &&
                    ["scene","chapter","arc","volume"].includes(item.kind) && item.chatId===identity.chatId && item.branchId===identity.branchId &&
                    item.sourceFingerprint===sourceFingerprint && item.pipelineVersion===SUMMARY_PIPELINE_VERSION &&
                    (item.origin==="model"||item.origin==="deterministic") &&
                    typeof item.groupingKey==="string" && item.groupingKey.trim() && item.groupingKey.length<=120 &&
                    Number.isSafeInteger(item.partIndex) && item.partIndex>=0 &&
                    (item.title===null||(typeof item.title==="string"&&item.title.length<=160)) &&
                    (item.location===null||(typeof item.location==="string"&&item.location.length<=120)) &&
                    (item.namedCharacters===null||(Array.isArray(item.namedCharacters)&&item.namedCharacters.length<=30&&item.namedCharacters.every(v=>typeof v==="string"&&v.length<=100))) &&
                    (item.compressionWarning===null||item.compressionWarning===undefined||typeof item.compressionWarning==="boolean") &&
                    typeof item.summary==="string" && item.summary.length>0 && item.summary.length<=6000 &&
                    typeof item.text==="string" && item.text===item.summary && item.modelVersion===MEMORY_MODEL_VERSION &&
                    Array.isArray(item.claimIds) && item.claimIds.length>0 && item.claimIds.every(id=>availableClaimIds.has(id)) &&
                    Array.isArray(item.childIds) && item.childIds.every(id=>generatedIds.has(id)) &&
                    Array.isArray(item.sourceRanges) && item.sourceRanges.length>0 && item.sourceRanges.every(r=>availableRanges.has(JSON.stringify([r.messageId,r.sourceHash,r.chatId,r.branchId,r.start,r.end]))) &&
                    item.sourceRanges.every(r=>r.chatId===identity.chatId&&r.branchId===identity.branchId&&r.sourceHash===currentSources.get(r.messageId)?.sourceHash) &&
                    item.chronology && Number.isSafeInteger(item.chronology.startOrdinal)&&Number.isSafeInteger(item.chronology.endOrdinal)&&
                    item.chronology.startOrdinal===Math.min(...item.sourceRanges.map(r=>r.sourceOrdinal))&&
                    item.chronology.endOrdinal===Math.max(...item.sourceRanges.map(r=>r.sourceOrdinal))&&
                    Array.isArray(item.unresolvedThreads)&&item.unresolvedThreads.length<=100&&item.unresolvedThreads.every(x=>typeof x==="string"&&x.length<=1000)&&
                    Array.isArray(item.uncertainty)&&item.uncertainty.length<=100&&item.uncertainty.every(x=>typeof x==="string"&&x.length<=1000)&&
                    Array.isArray(item.speakerAttribution)&&item.speakerAttribution.length<=100&&item.speakerAttribution.every(a=>{
                        const ref=a?.sourceRange,source=ref&&availableRanges.get(JSON.stringify([ref.messageId,ref.sourceHash,ref.chatId,ref.branchId,ref.start,ref.end]));
                        const claim=byId.get(a?.claimId);
                        return item.claimIds.includes(a?.claimId)&&claim&&source&&
                            (claim.supportGroups||[]).flat().some(r=>JSON.stringify([r.messageId,r.sourceHash,r.chatId,r.branchId,r.start,r.end])===
                                JSON.stringify([ref.messageId,ref.sourceHash,ref.chatId,ref.branchId,ref.start,ref.end]))&&
                            ["known","host-message-id","unique-host-name","host-active-character"].includes(source.sourceSpeakerStatus)&&
                            typeof source.sourceSpeakerId==="string"&&source.sourceSpeakerId.length>0&&
                            typeof source.sourceSpeaker==="string"&&source.sourceSpeaker.length>0&&
                            a.speakerId===source.sourceSpeakerId&&a.speakerLabel===source.sourceSpeaker;
                    })&&
                    Array.isArray(item.dialogueReferences)&&item.dialogueReferences.length<=100&&item.dialogueReferences.every(d=>{
                        const ref=d?.sourceRange,source=ref&&availableRanges.get(JSON.stringify([ref.messageId,ref.sourceHash,ref.chatId,ref.branchId,ref.start,ref.end]));
                        const claim=byId.get(d?.claimId);
                        return item.claimIds.includes(d?.claimId)&&source&&typeof d.quote==="string"&&
                            (claim?.supportGroups||[]).flat().some(r=>r.messageId===source.messageId&&r.sourceHash===source.sourceHash&&
                                r.start===source.start&&r.end===source.end&&r.evidenceQuote===d.quote);
                    })&&
                    Array.isArray(item.contradictions)&&item.contradictions.length<=100&&item.contradictions.every(c=>
                        Array.isArray(c?.claimIds)&&c.claimIds.length>=2&&c.claimIds.every(id=>item.claimIds.includes(id))&&
                        typeof c.description==="string"&&c.description.length<=1000&&c.claimIds.some(id=>{
                            const claim=byId.get(id);return claim?.relation?.type==="contradiction"&&c.claimIds.includes(claim.relation.targetClaimId);
                        }))&&
                    typeof item.contentHash==="string"&&
                    computeSummaryContentHash(item)===item.contentHash&&
                    JSON.stringify({text:item.text,sourceRanges:item.sourceRanges,parentId:item.parentId||null})===item.contentHash&&
                    item.childIds.every(id=>{if(generatedParents.has(id))return false;generatedParents.set(id,item.id);return true;}));
                if(generatedHierarchy.length&&(!hierarchyValid||generatedHierarchy.some(item=>item.parentId&&generatedParents.get(item.id)!==item.parentId)||
                    generatedHierarchy.some(item=>item.kind==="scene"&&item.childIds.length||
                        item.kind==="chapter"&&item.childIds.some(id=>generatedHierarchy.find(x=>x.id===id)?.kind!=="scene")||
                        item.kind==="arc"&&item.childIds.some(id=>generatedHierarchy.find(x=>x.id===id)?.kind!=="chapter")||
                        item.kind==="volume"&&item.childIds.some(id=>generatedHierarchy.find(x=>x.id===id)?.kind!=="arc")))){
                    result={status:"invalid-hierarchy",memory:null};return;
                }
                const summaries=generatedHierarchy.length?[...retainedLegacySummaries,...generatedHierarchy]:[...retainedLegacySummaries,...summaryBuild.summaries];
                const coverage = new Map();
                for (const item of previous.extractionCoverage || []) {
                    const source = currentSources.get(item.messageId);
                    if (!source || source.sourceHash !== item.sourceHash || item.chatId !== identity.chatId ||
                        item.branchId !== identity.branchId || item.end > source.length ||
                        item.schemaHash !== generation.manifest.schemaHash ||
                        item.plannerVersion !== generation.manifest.plannerVersion) continue;
                    const key = [item.messageId, item.sourceHash, item.start, item.end,
                        item.schemaHash, item.plannerVersion].join(":");
                    coverage.set(key, { ...item });
                }
                const generatedRanges = [
                    ...(generation.manifest.reusedRanges || []),
                    ...generation.manifest.chunks.flatMap(item => item.ownedRanges)
                ];
                for (const range of generatedRanges) {
                    const item = { ...range, schemaHash: generation.manifest.schemaHash,
                        plannerVersion: generation.manifest.plannerVersion };
                    const key = [item.messageId, item.sourceHash, item.start, item.end,
                        item.schemaHash, item.plannerVersion].join(":");
                    coverage.set(key, item);
                }
                const extractionCoverage = [...coverage.values()].sort((a, b) =>
                    currentSources.get(a.messageId).sourceOrdinal - currentSources.get(b.messageId).sourceOrdinal ||
                    a.start - b.start);
                const nextMemory = {
                    ...previous, schemaVersion: 1, modelVersion: MEMORY_MODEL_VERSION,
                    identity: {
                        scopeKind: identity.scopeKind, scopeId: identity.scopeId,
                        chatId: identity.chatId, branchId: identity.branchId
                    },
                    sourceFingerprint, claims, summaries, extractionCoverage, knowledgePlane,
                    dialoguePlane: previous.dialoguePlane ?? createEmptyDialoguePlane(identity),
                    pendingGeneration: null, updatedAt: now()
                };
                const validation = validateConversationMemory(nextMemory, identity);
                if (!validation.valid) {
                    abort(Object.assign(new Error("Merged memory failed schema validation."), { code: "invalid-memory" }));
                    return;
                }
                const committed = {
                    ...identityFields(identity), schemaVersion: 1,
                    revision: memoryRevision + 1, memory: structuredClone(nextMemory), updatedAt: now()
                };
                const timestamp = now();
                memoryStore.put(committed);
                generationStore.put({
                    ...generation, status: "completed", completedAt: timestamp,
                    updatedAt: timestamp, terminalReasonCode: null
                });
                jobStore.put({
                    ...parent, status: "completed", leaseToken: null, leaseUntil: null,
                    leaseOwner: null, nextRunAt: null, lastErrorCode: null, lastErrorMessage: null,
                    completedAt: timestamp, updatedAt: timestamp
                });
                for (const chunk of ordered) {
                    chunkStore.put({
                        generationId: chunk.generationId, chunkId: chunk.chunkId,
                        ordinal: chunk.ordinal, planHash: chunk.planHash,
                        ownedRanges: structuredClone(chunk.ownedRanges),
                        contextRanges: structuredClone(chunk.contextRanges),
                        status: "completed", attempts: chunk.attempts, maxAttempts: chunk.maxAttempts,
                        leaseOwner: null, leaseToken: null, leaseUntil: null, nextRunAt: null,
                        resultClaims: null, resultKnowledge: null, lastErrorCode: null,
                        createdAt: chunk.createdAt, updatedAt: timestamp
                    });
                }
                result = { status: "published", memory: structuredClone(committed) };
            } catch (error) {
                abort(error);
            }
        };
        requests.forEach(request => {
            request.onsuccess = () => {
                const index = requests.indexOf(request);
                if (index === 0) parent = request.result;
                else if (index === 1) generation = request.result;
                else if (index === 2) chunks = request.result || [];
                else if (index === 3) memoryEnvelope = request.result || null;
                else ledger = request.result || null;
                check();
            };
            request.onerror = event => abort(event.target?.error || new Error("Publication barrier read failed."));
        });
        try { await done; }
        catch (error) { throw failure || error; }
        return result;
    }

    async function markReadyToPublish(identity, parentLease, generationId) {
        if (!validIdentity(identity) || typeof generationId !== "string" || !parentLease) {
            return { status: "invalid-request", generation: null };
        }
        const db = await openDatabase();
        const tx = db.transaction(["conversationMemoryJobs", "conversationMemoryGenerations", "conversationMemoryChunks"], "readwrite");
        const done = transactionDone(tx);
        const parentRequest = tx.objectStore("conversationMemoryJobs").get(parentLease.jobId);
        const generationRequest = tx.objectStore("conversationMemoryGenerations").get(generationId);
        const chunkRequest = tx.objectStore("conversationMemoryChunks").index("byGeneration").getAll(generationId);
        let parent, generation, chunks, received = 0, result = { status: "not-ready", generation: null }, failure = null;
        const abort = error => { failure = error; try { tx.abort(); } catch {} };
        const finish = () => {
            if (++received !== 3 || failure) return;
            const currentTime = timestampMs(now);
            if (!validParentLease(parent, identity, parentLease, currentTime)) {
                result = { status: "parent-lease-lost", generation: null }; return;
            }
            if (!validGeneration(generation, identity) || generation.parentJobId !== parent.jobId ||
                !ACTIVE_GENERATIONS.has(generation.status) || generation.sourceFingerprint !== parent.sourceFingerprint ||
                generation.pipelineVersion !== parent.pipelineVersion) {
                result = { status: "generation-invalid", generation: null }; return;
            }
            if (!validChunkSet(chunks, generation) || chunks.some(chunk => chunk.status !== "completed")) return;
            const timestamp = now();
            const readyGeneration = { ...generation, status: "ready_to_publish", updatedAt: timestamp };
            const readyParent = { ...parent, status: "ready_to_publish", leaseToken: null, leaseUntil: null,
                leaseOwner: null, nextRunAt: null, updatedAt: timestamp };
            tx.objectStore("conversationMemoryGenerations").put(readyGeneration);
            tx.objectStore("conversationMemoryJobs").put(readyParent);
            result = { status: "ready_to_publish", generation: structuredClone(readyGeneration) };
        };
        const check = () => { try { finish(); } catch (error) { abort(error); } };
        parentRequest.onsuccess = () => { parent = parentRequest.result; check(); };
        generationRequest.onsuccess = () => { generation = generationRequest.result; check(); };
        chunkRequest.onsuccess = () => { chunks = chunkRequest.result || []; check(); };
        parentRequest.onerror = generationRequest.onerror = chunkRequest.onerror =
            () => abort(Object.assign(new Error("Generation readiness read failed."), { code: "storage-error" }));
        await done;
        if (failure) throw failure;
        return result;
    }

    async function fenceParentGenerations(identity, parentJobId, status = "cancelled", reasonCode = status) {
        if (!validIdentity(identity) || typeof parentJobId !== "string" || !["cancelled", "stale", "failed"].includes(status)) {
            return { status: "invalid-request", fenced: 0 };
        }
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryGenerations", "readonly");
        const done = transactionDone(tx);
        const request = tx.objectStore("conversationMemoryGenerations").index("byStorageKey").getAll(identity.storageKey);
        const [records] = await Promise.all([requestResult(request), done]);
        const targets = (records || []).filter(generation => sameIdentity(generation, identity) &&
            generation.parentJobId === parentJobId &&
            (ACTIVE_GENERATIONS.has(generation.status) || TERMINAL_GENERATIONS.has(generation.status)));
        let fenced = 0;
        for (const generation of targets) {
            if (TERMINAL_GENERATIONS.has(generation.status)) {
                await cleanupGeneration(identity, generation.generationId);
                fenced++;
                continue;
            }
            const result = await fenceGeneration(identity, generation.generationId, status, reasonCode);
            if (result.status === "fenced" || result.status === "already-terminal") {
                await cleanupGeneration(identity, generation.generationId);
                fenced++;
            }
        }
        return { status: "fenced", fenced };
    }

    async function cleanupGeneration(identity, generationId) {
        if (!validIdentity(identity) || typeof generationId !== "string") return { status: "invalid-request", deletedResults: 0 };
        const db = await openDatabase();
        const tx = db.transaction(["conversationMemoryGenerations", "conversationMemoryChunks"], "readwrite");
        const done = transactionDone(tx);
        const generationRequest = tx.objectStore("conversationMemoryGenerations").get(generationId);
        const chunkStore = tx.objectStore("conversationMemoryChunks");
        let deletedResults = 0, result = { status: "missing", deletedResults: 0 }, failure = null;
        generationRequest.onsuccess = () => {
            const generation = generationRequest.result;
            if (!generation) return;
            // Cleanup authority is deliberately narrower than generation validity:
            // only the requested terminal record with the exact stored identity may
            // be scrubbed. A corrupt manifest must never authorize execution or
            // publication, but it must not strand sensitive terminal chunk payloads.
            if (!sameIdentity(generation, identity) || generation.generationId !== generationId) {
                failure = Object.assign(new Error("Generation identity validation failed."), { code: "corrupt-generation" });
                try { tx.abort(); } catch {} return;
            }
            if (!TERMINAL_GENERATIONS.has(generation.status)) {
                result = { status: "not-terminal", deletedResults: 0 }; return;
            }

            // Cleanup is deliberately more tolerant than execution validation:
            // an incomplete/corrupt chunk set must not strand sensitive results.
            // The byGeneration cursor is the isolation boundary; never scan or
            // mutate records from another generation.
            const request = chunkStore.index("byGeneration").openCursor(generationId);
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) {
                    const timestamp = now();
                    tx.objectStore("conversationMemoryGenerations").put({
                        storageKey: generation.storageKey, scopeKey: generation.scopeKey,
                        scopeKind: generation.scopeKind, scopeId: generation.scopeId,
                        chatId: generation.chatId, branchId: generation.branchId,
                        generationId: generation.generationId, parentJobId: generation.parentJobId,
                        sourceFingerprint: generation.sourceFingerprint, pipelineVersion: generation.pipelineVersion,
                        baseMemoryRevision: generation.baseMemoryRevision,
                        baseErasureLedgerRevision: generation.baseErasureLedgerRevision,
                        manifest: structuredClone(generation.manifest), manifestHash: generation.manifestHash,
                        expectedChunkCount: generation.expectedChunkCount, status: generation.status,
                        createdAt: generation.createdAt, updatedAt: timestamp,
                        completedAt: generation.completedAt, terminalReasonCode: generation.terminalReasonCode,
                        cleanedAt: generation.cleanedAt || timestamp
                    });
                    result = { status: "cleaned", deletedResults };
                    return;
                }

                const chunk = cursor.value;
                if ((chunk?.resultClaims !== null && chunk?.resultClaims !== undefined) ||
                    (chunk?.resultKnowledge !== null && chunk?.resultKnowledge !== undefined)) deletedResults++;
                // If a damaged record no longer has a usable primary key, delete
                // it through the scoped cursor. Otherwise update it from an
                // explicit allowlist, dropping every unexpected/sensitive field.
                if (!chunk || typeof chunk.chunkId !== "string" || cursor.primaryKey !== chunk.chunkId ||
                    chunk.generationId !== generationId) {
                    cursor.delete();
                } else {
                    cursor.update({
                        generationId,
                        chunkId: chunk.chunkId,
                        ordinal: Number.isSafeInteger(chunk.ordinal) && chunk.ordinal >= 0 ? chunk.ordinal : null,
                        planHash: typeof chunk.planHash === "string" ? chunk.planHash : "",
                        ownedRanges: Array.isArray(chunk.ownedRanges) ? structuredClone(chunk.ownedRanges) : [],
                        contextRanges: Array.isArray(chunk.contextRanges) ? structuredClone(chunk.contextRanges) : [],
                        status: ["pending", "running", "retry_wait", "completed", "failed", "cancelled", "stale"].includes(chunk.status)
                            ? chunk.status : "failed",
                        attempts: 0,
                        maxAttempts: Number.isSafeInteger(chunk.maxAttempts) && chunk.maxAttempts >= 1 ? chunk.maxAttempts : 1,
                        leaseOwner: null, leaseToken: null, leaseUntil: null, nextRunAt: null,
                        resultClaims: null, resultKnowledge: null,
                        lastErrorCode: null,
                        createdAt: typeof chunk.createdAt === "string" ? chunk.createdAt : now(),
                        updatedAt: now()
                    });
                }
                cursor.continue();
            };
            request.onerror = () => {
                failure = Object.assign(new Error("Generation cleanup failed."), { code: "storage-error" });
                try { tx.abort(); } catch {}
            };
        };
        generationRequest.onerror = () => {
            failure = Object.assign(new Error("Generation cleanup read failed."), { code: "storage-error" });
            try { tx.abort(); } catch {}
        };
        await done;
        if (failure) throw failure;
        return result;
    }

    return Object.freeze({
        openDatabase, createGeneration, getGeneration, listChunks, claimChunk,
        writeChunkResult, renewChunkLease, failChunk, invalidateGenerations,
        recoverExpiredChunks, fenceGeneration, fenceParentGenerations, publishGeneration,
        markReadyToPublish, cleanupGeneration
    });
}
