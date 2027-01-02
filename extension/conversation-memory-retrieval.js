import { validateConversationMemory, preserveModelGeneratedSummaries, isModelGeneratedSummary } from "./conversation-memory.js";
import { MEMORY_MODEL_VERSION, buildIncrementalMemorySummaries } from "./conversation-memory-structured.js";
import { sha256Hex } from "./runtime-contract.js";
import {
    readAuthoritativeErasureLedger, verifyAuthoritativeErasureLedgerRevision
} from "./conversation-memory-store.js";

const HASH = /^[a-f0-9]{64}$/i;
const WORLD_RETRIEVAL_MODES = new Set(["world"]);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
function normalize(value) {
    return value.normalize("NFKC").toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}_]+/gu, " ").trim().replace(/\s+/g, " ");
}
function terms(value) { return [...new Set(normalize(value).split(" ").filter(Boolean))].sort(); }
function compareTuple(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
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
    return [...map.values()].sort((a, b) => a.sourceOrdinal - b.sourceOrdinal || a.start - b.start || a.end - b.end);
}
function relationGroups(claims) {
    const parent = new Map(claims.map(claim => [claim.id, claim.id]));
    const root = id => {
        let current = id;
        while (parent.get(current) !== current) current = parent.get(current);
        return current;
    };
    const join = (a, b) => {
        if (!parent.has(a) || !parent.has(b)) return;
        const ra = root(a), rb = root(b);
        if (ra !== rb) parent.set(ra, rb);
    };
    for (const claim of claims) if (claim.relation?.targetClaimId) join(claim.id, claim.relation.targetClaimId);
    const groups = new Map();
    for (const claim of claims) {
        const key = root(claim.id), list = groups.get(key) || [];
        list.push(claim);
        groups.set(key, list);
    }
    return [...groups.values()].map(list => list.sort((a, b) => a.id.localeCompare(b.id)));
}
function plainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) &&
        (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function validStringList(value, { optional = true, maxLength = 300 } = {}) {
    return (optional && value === undefined) || (Array.isArray(value) &&
        value.every(item => typeof item === "string" && item.length > 0 && item.length <= maxLength && item.trim() === item));
}
function validIdentity(identity) {
    return plainObject(identity) && identity.valid === true &&
        ["character", "group"].includes(identity.scopeKind) &&
        ["scopeId", "chatId", "branchId", "scopeKey", "storageKey"].every(key =>
            typeof identity[key] === "string" && identity[key].length > 0);
}
function validLedger(ledger, identity) {
    if (!plainObject(ledger) || ledger.storageKey !== identity.storageKey ||
        ledger.scopeKey !== identity.scopeKey || ledger.scopeKind !== identity.scopeKind ||
        ledger.scopeId !== identity.scopeId || ledger.chatId !== identity.chatId ||
        ledger.branchId !== identity.branchId || ledger.schemaVersion !== 1 ||
        !Number.isSafeInteger(ledger.revision) || ledger.revision < 0 ||
        !(ledger.updatedAt === null || (typeof ledger.updatedAt === "string" && ledger.updatedAt.length > 0)) ||
        !Array.isArray(ledger.tombstones)) return false;
    return ledger.tombstones.every(item => {
        if (!plainObject(item) || typeof item.claimHash !== "string" ||
            !(HASH.test(item.claimHash) || /^dialogue-entry:.{1,300}$/.test(item.claimHash) ||
                /^knowledge-(record|source|evidence):[a-f0-9]{64}$/i.test(item.claimHash)) ||
            !Array.isArray(item.sourceHashes) || !item.sourceHashes.every(hash => typeof hash === "string" && HASH.test(hash)) ||
            (item.evidenceHashes !== undefined &&
                (!Array.isArray(item.evidenceHashes) || !item.evidenceHashes.every(hash => typeof hash === "string" && HASH.test(hash))))) return false;
        if (item.knowledgeScope !== undefined) {
            if (!["source", "evidence"].includes(item.knowledgeScope)) return false;
            if (item.knowledgeScope === "source" && !item.claimHash.startsWith("knowledge-source:")) return false;
            if (item.knowledgeScope === "evidence" && !item.claimHash.startsWith("knowledge-evidence:")) return false;
        }
        return true;
    });
}
function normalizeErasureText(value) {
    return String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}
async function worldClaimHash(claim) {
    return sha256Hex(JSON.stringify({ text: normalizeErasureText(claim?.text) }));
}
async function worldEvidenceHash(quote) {
    return sha256Hex(normalizeErasureText(quote));
}

/** Explicit claims-and-summaries projection; never touch knowledgePlane. */
async function projectWorldMemory(memory, ledger) {
    const erasedClaims = new Set(ledger.tombstones.map(item => item.claimHash));
    const erasedEvidence = new Set(ledger.tombstones.flatMap(item => item.evidenceHashes || []));
    const claimHashes = await Promise.all(memory.claims.map(worldClaimHash));
    const evidenceHashes = await Promise.all(memory.claims.map(async claim => {
        const hashes = [];
        for (const group of claim.supportGroups) for (const ref of group) {
            if (ref.evidenceAnchor === "message-fallback") continue;
            if (typeof ref.evidenceQuote === "string" && ref.evidenceQuote.trim()) {
                hashes.push(await worldEvidenceHash(ref.evidenceQuote));
            }
        }
        return hashes;
    }));
    const claims = memory.claims.filter((claim, index) =>
        !erasedClaims.has(claimHashes[index]) && !evidenceHashes[index].some(hash => erasedEvidence.has(hash)));
    const retainedIds = new Set(claims.map(claim => claim.id));
    const deterministicPrevious = memory.modelVersion === MEMORY_MODEL_VERSION
        ? memory.summaries.filter(summary => !isModelGeneratedSummary(summary))
        : memory.summaries;
    const legacySummaries = deterministicPrevious.filter(summary => summary.modelVersion !== MEMORY_MODEL_VERSION);
    const modelGeneratedPrevious = memory.modelVersion === MEMORY_MODEL_VERSION
        ? memory.summaries.filter(isModelGeneratedSummary) : [];
    const summaries = memory.modelVersion === MEMORY_MODEL_VERSION
        ? [
            ...legacySummaries.map(summary => ({
                ...summary, claimIds: summary.claimIds.filter(id => retainedIds.has(id))
            })).filter(summary => summary.claimIds.length),
            ...buildIncrementalMemorySummaries(deterministicPrevious, claims, {
                sourceFingerprint: memory.sourceFingerprint
            }).summaries,
            ...preserveModelGeneratedSummaries(modelGeneratedPrevious, claims, memory.identity)
        ]
        : memory.summaries.map(summary => ({
            ...summary, claimIds: summary.claimIds.filter(id => retainedIds.has(id))
        })).filter(summary => summary.claimIds.length);
    // Construct a new plain object from selected fields only. Do not spread,
    // clone, enumerate, serialize, or pass the original memory to a validator.
    const projection = {
        schemaVersion: memory.schemaVersion,
        modelVersion: memory.modelVersion,
        identity: {
            scopeKind: memory.identity.scopeKind, scopeId: memory.identity.scopeId,
            chatId: memory.identity.chatId, branchId: memory.identity.branchId
        },
        sourceFingerprint: memory.sourceFingerprint,
        claims,
        summaries
    };
    if (Object.prototype.hasOwnProperty.call(memory, "extractionCoverage")) {
        projection.extractionCoverage = memory.extractionCoverage;
    }
    let currentClaims = projection.claims;
    let currentIds = new Set(currentClaims.map(claim => claim.id));
    while (true) {
        const next = currentClaims.filter(claim =>
            !claim.relation?.targetClaimId || currentIds.has(claim.relation.targetClaimId));
        if (next.length === currentClaims.length) break;
        currentClaims = next;
        currentIds = new Set(currentClaims.map(claim => claim.id));
    }
    projection.claims = currentClaims;
    let keptSummaries = projection.summaries.filter(summary =>
        summary.claimIds.every(id => currentIds.has(id)));
    while (true) {
        const keptIds = new Set(keptSummaries.map(summary => summary.id));
        const next = keptSummaries.filter(summary => !summary.parentId || keptIds.has(summary.parentId));
        if (next.length === keptSummaries.length) break;
        keptSummaries = next;
    }
    projection.summaries = keptSummaries;
    return projection;
}

function validateRequest(query, options) {
    if (!plainObject(query) || !plainObject(options)) return false;
    const lists = ["claimIds", "threadIds", "entityIds", "activeEntityIds", "activeCharacterIds",
        "povCharacterIds", "recentChapterKeys", "arcKeys", "volumeKeys"];
    if (lists.some(key => !validStringList(query[key]))) return false;
    if (query.references !== undefined && (!plainObject(query.references) ||
        !validStringList(query.references.claimIds) || !validStringList(query.references.threadIds))) return false;
    for (const key of ["text", "phrase", "currentChapterKey"]) {
        if (query[key] !== undefined && typeof query[key] !== "string") return false;
    }
    if (query.terms !== undefined && typeof query.terms !== "string" && !validStringList(query.terms, { optional: false })) return false;
    if (query.mode !== undefined && typeof query.mode !== "string") return false;
    if (options.sourceFingerprint !== undefined &&
        (typeof options.sourceFingerprint !== "string" || !HASH.test(options.sourceFingerprint))) return false;
    if (options.countTokens !== undefined && typeof options.countTokens !== "function") return false;
    if (options.excludeSourceOrdinalsAtOrAfter !== undefined &&
        (!Number.isSafeInteger(options.excludeSourceOrdinalsAtOrAfter) || options.excludeSourceOrdinalsAtOrAfter < 0)) return false;
    if (options.budget !== undefined) {
        if (!plainObject(options.budget)) return false;
        for (const key of ["maxItems", "maxCharacters", "maxTokens"]) {
            if (own(options.budget, key) &&
                (!Number.isSafeInteger(options.budget[key]) || options.budget[key] < 0)) return false;
        }
    }
    return true;
}

/**
 * Deterministic, read-only world-claim retrieval. It deliberately does not
 * inspect or return the character-knowledge plane. POV requests fail closed.
 *
 * The persisted memory fingerprint identifies the source snapshot used when
 * that memory was produced. sourceFingerprint is a separate, mandatory value
 * supplied by the caller from the trusted current canonical source-snapshot
 * boundary. Equality detects a stale persisted snapshot; it cannot prevent
 * the host transcript changing immediately after the caller obtains its
 * snapshot. The caller owns that snapshot lifecycle and must supply its
 * current fingerprint on every retrieval.
 */
export async function retrieveConversationMemory(memory, query = {}, options = {}) {
    const empty = (status, reason) => ({ status, reason, claims: [], summaries: [], excluded: [], budget: null });
    if (!validateRequest(query, options) || !validIdentity(options.identity) ||
        typeof options.sourceFingerprint !== "string" || !HASH.test(options.sourceFingerprint)) {
        return empty("invalid-request", "malformed-or-incomplete-retrieval-request");
    }
    const identity = options.identity;
    if (!plainObject(memory) || typeof memory.sourceFingerprint !== "string" ||
        !HASH.test(memory.sourceFingerprint) || options.sourceFingerprint !== memory.sourceFingerprint) {
        return empty("invalid-snapshot", "current-source-fingerprint-missing-invalid-or-mismatched");
    }
    // Omitted mode is the legacy spelling of the single supported world mode.
    // Every supplied value must match the allow-list exactly; no aliases or
    // case folding are performed at this security boundary.
    if ((query.mode !== undefined && !WORLD_RETRIEVAL_MODES.has(query.mode)) ||
        (Array.isArray(query.povCharacterIds) && query.povCharacterIds.length) ||
        (Array.isArray(query.activeCharacterIds) && query.activeCharacterIds.length)) {
        return empty("blocked", "unsupported-retrieval-mode");
    }
    // Caller-provided store objects are never accepted as authority. The
    // canonical store module owns the only production retrieval ledger reader.
    if (own(options, "erasureLedgerStore")) {
        return empty("erasure-ledger-unavailable", "caller-supplied-ledger-store-is-not-authoritative");
    }
    let ledgerRead;
    try {
        ledgerRead = await readAuthoritativeErasureLedger(identity);
    } catch {
        return empty("erasure-ledger-unavailable", "current-erasure-ledger-read-failed");
    }
    if (!ledgerRead || !["valid", "missing"].includes(ledgerRead.status) ||
        !validLedger(ledgerRead.record, identity)) {
        return empty("erasure-ledger-unavailable", "authoritative-current-erasure-ledger-missing-invalid-or-mismatched");
    }
    // A legacy caller-supplied ledger may only act as a consistency assertion.
    // It is never used as the source of truth and cannot rescue a failed read.
    if (own(options, "erasureLedger") &&
        JSON.stringify(options.erasureLedger) !== JSON.stringify(ledgerRead.record)) {
        return empty("erasure-ledger-unavailable", "caller-ledger-does-not-match-current-authoritative-ledger");
    }
    let snapshot;
    try {
        snapshot = await projectWorldMemory(memory, ledgerRead.record);
    } catch {
        return empty("erasure-ledger-unavailable", "world-erasure-projection-failed");
    }
    // Only the explicit world projection reaches the full schema validator.
    const checked = validateConversationMemory(snapshot, identity);
    if (!checked.valid) return empty("invalid-snapshot", "memory-validation-failed");

    // Optional non-duplication boundary: claims and summaries whose turns lie
    // at or after this ordinal are already present verbatim in the recent
    // window of the host prompt and must not be re-injected additively.
    const excludeSourceOrdinalsAtOrAfter = Number.isSafeInteger(options.excludeSourceOrdinalsAtOrAfter) &&
        options.excludeSourceOrdinalsAtOrAfter >= 0 ? options.excludeSourceOrdinalsAtOrAfter : null;
    if (excludeSourceOrdinalsAtOrAfter !== null) {
        snapshot.summaries = (snapshot.summaries || []).filter(summary => {
            const endOrdinal = Math.max(...(summary.sourceRanges || []).map(range =>
                Number.isSafeInteger(range.sourceOrdinal) ? range.sourceOrdinal : -1));
            return endOrdinal < excludeSourceOrdinalsAtOrAfter;
        });
    }

    const claims = (snapshot.claims || []).filter(claim => claim?.modelVersion === MEMORY_MODEL_VERSION &&
        Array.isArray(claim.supportGroups) && claim.supportGroups.length > 0 &&
        (excludeSourceOrdinalsAtOrAfter === null ||
            (Number.isSafeInteger(claim.firstSourceOrdinal) && claim.firstSourceOrdinal < excludeSourceOrdinalsAtOrAfter)));
    const explicitClaims = new Set([...(query.claimIds || []), ...(query.references?.claimIds || [])]);
    const explicitThreads = new Set([...(query.threadIds || []), ...(query.references?.threadIds || [])]);
    const explicitEntities = new Set([...(query.entityIds || []), ...(query.activeEntityIds || []),
        ...(query.activeCharacterIds || [])]);
    const exactTerms = terms(Array.isArray(query.terms) ? query.terms.join(" ") : query.terms ?? query.text ?? "");
    const exactPhrase = normalize(query.phrase ?? query.text ?? "");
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
            tier = 0; reasons.push("explicit-claim-reference");
        }
        if (explicitThreads.has(claim.threadId) || explicitThreads.has(claim.id) ||
            (claim.relation?.targetClaimId && explicitThreads.has(claim.relation.targetClaimId))) {
            tier = Math.min(tier, 0); reasons.push("explicit-thread-reference");
        }
        const entityMatch = [...explicitEntities].some(id => claim.subjectCharacterId === id ||
            (claim.entityIds || []).includes(id));
        if (entityMatch) { tier = Math.min(tier, 1); reasons.push("exact-entity-identity"); }
        const haystack = normalize([claim.text, claim.subject, claim.sceneKey, claim.chapterKey, claim.arcKey, claim.volumeKey]
            .filter(value => typeof value === "string").join(" "));
        const matched = exactTerms.filter(term => haystack.split(" ").includes(term));
        const phraseMatch = Boolean(exactPhrase && (" " + haystack + " ").includes(" " + exactPhrase + " "));
        if (matched.length || phraseMatch) {
            tier = Math.min(tier, 2);
            reasons.push(phraseMatch ? "exact-normalized-phrase" : "exact-normalized-terms:" + matched.join(","));
        }
        if (currentChapter && claim.chapterKey === currentChapter) { tier = Math.min(tier, 3); reasons.push("current-chapter"); }
        else if (recentChapters.has(claim.chapterKey)) { tier = Math.min(tier, 3); reasons.push("recent-chapter"); }
        if (claim.arcKey && relevantArcs.has(claim.arcKey)) { tier = Math.min(tier, 4); reasons.push("relevant-arc"); }
        if (claim.volumeKey && relevantVolumes.has(claim.volumeKey)) { tier = Math.min(tier, 5); reasons.push("relevant-volume"); }
        if (claim.pinned === true && claim.pinStatus === "trusted") { tier = Math.min(tier, 0); reasons.push("trusted-explicit-pin"); }
        if (tier !== 99) candidates.push({ claim, tier, reasons,
            chronology: Number.isSafeInteger(claim.firstSourceOrdinal) ? claim.firstSourceOrdinal : -1,
            offset: Number.isSafeInteger(claim.firstSourceOffset) ? claim.firstSourceOffset : -1 });
    }
    candidates.sort((a, b) => compareTuple(
        [a.tier, -a.chronology, -a.offset, a.claim.id],
        [b.tier, -b.chronology, -b.offset, b.claim.id]
    ));
    const groups = relationGroups(claims);
    const groupById = new Map();
    for (const group of groups) for (const claim of group) groupById.set(claim.id, group);

    const selected = [], excluded = [], seen = new Set();
    const budget = options.budget || {};
    const count = typeof options.countTokens === "function" ? options.countTokens : null;
    const tokenBudgetRequested = own(budget, "maxTokens");
    if (tokenBudgetRequested && !count) {
        return { status: "budget-unavailable", reason: "tokenizer-required-for-token-budget", claims: [], summaries: [],
            excluded: candidates.map(item => ({ claimId: item.claim.id, reason: "token-budget-cannot-be-measured" })),
            budget: { maxTokens: budget.maxTokens, tokenCountExact: false, unit: "unavailable" } };
    }
    const maxItems = own(budget, "maxItems") ? budget.maxItems : Infinity;
    const maxCharacters = own(budget, "maxCharacters") ? budget.maxCharacters : Infinity;
    const maxTokens = tokenBudgetRequested ? budget.maxTokens : Infinity;
    let usedCharacters = 0, usedTokens = 0;
    for (const candidate of candidates) {
        if (seen.has(candidate.claim.id)) continue;
        const group = groupById.get(candidate.claim.id) || [candidate.claim];
        const fresh = group.filter(item => !seen.has(item.id));
        if (!fresh.length) continue;
        const groupText = fresh.map(item => item.text).join("\n");
        const chars = groupText.length;
        let tokens = null;
        if (count) {
            try {
                tokens = await count(groupText);
            } catch {
                return empty("budget-unavailable", "tokenizer-failed");
            }
            if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
                return empty("budget-unavailable", "tokenizer-returned-invalid-count");
            }
        }
        const groupIds = group.map(item => item.id);
        const overItems = selected.length + fresh.length > maxItems;
        const overCharacters = usedCharacters + chars > maxCharacters;
        const overTokens = tokenBudgetRequested && usedTokens + tokens > maxTokens;
        if (overItems || overCharacters || overTokens) {
            for (const item of fresh) {
                seen.add(item.id);
                excluded.push({ claimId: item.id, reason: "atomic-conflict-group-exceeds-budget", groupClaimIds: groupIds });
            }
            continue;
        }
        for (const item of fresh) {
            seen.add(item.id);
            const candidateMatch = candidates.find(entry => entry.claim.id === item.id);
            selected.push({
                claimId: item.id,
                summaryIds: (snapshot.summaries || []).filter(summary => summary.claimIds?.includes(item.id)).map(summary => summary.id),
                sourceRanges: sourceRanges(item),
                chronology: { sourceOrdinal: item.firstSourceOrdinal, sourceOffset: item.firstSourceOffset },
                provenance: {
                    groundingStatus: item.groundingStatus,
                    sourceContentStatus: item.sourceContentStatus || "source-attested-truth-not-established",
                    visibility: item.visibility ?? null, circulationOrigin: item.circulationOrigin ?? null,
                    visibilityLocation: item.visibilityLocation ?? null,
                    supportGroups: (item.supportGroups || []).map(group => group.map(ref => ({
                        messageId: ref.messageId, sourceHash: ref.sourceHash, chatId: ref.chatId,
                        branchId: ref.branchId, start: ref.start, end: ref.end, sourceOrdinal: ref.sourceOrdinal,
                        sourceRole: ref.sourceRole, sourceSpeaker: ref.sourceSpeaker,
                        sourceSpeakerId: ref.sourceSpeakerId, sourceSpeakerStatus: ref.sourceSpeakerStatus,
                        recipientId: ref.recipientId
                    })))
                },
                reasons: candidateMatch?.reasons || ["included-as-competing-claim"]
            });
        }
        usedCharacters += chars;
        if (count) usedTokens += tokens;
    }
    // A selected descendant is not a self-contained hierarchy node. Close
    // the selected summary set over parent links in the already validated,
    // erasure-filtered projection. Walking only parentId edges adds ancestors,
    // never siblings or descendants; using the filtered snapshot means an
    // erased/invalid ancestor cannot be resurrected here.
    const summariesById = new Map((snapshot.summaries || []).map(item => [item.id, item]));
    const includedSummaryIds = new Set();
    const pendingSummaryIds = selected.flatMap(item => item.summaryIds);
    while (pendingSummaryIds.length) {
        const id = pendingSummaryIds.pop();
        if (includedSummaryIds.has(id)) continue;
        const summary = summariesById.get(id);
        if (!summary) continue;
        includedSummaryIds.add(id);
        if (summary.parentId) pendingSummaryIds.push(summary.parentId);
    }
    const result = {
        status: "ok",
        claims: selected,
        summaries: (snapshot.summaries || []).filter(item => includedSummaryIds.has(item.id))
            .map(item => ({
                id: item.id, kind: item.kind, parentId: item.parentId, claimIds: item.claimIds,
                sourceRanges: item.sourceRanges, revision: item.revision, boundaryStatus: item.boundaryStatus,
                sourceFingerprint: item.sourceFingerprint, text: item.text, contentHash: item.contentHash
            })),
        excluded,
        budget: {
            maxItems: Number.isFinite(maxItems) ? maxItems : null,
            maxCharacters: Number.isFinite(maxCharacters) ? maxCharacters : null,
            maxTokens: tokenBudgetRequested ? maxTokens : null,
            usedItems: selected.length, usedCharacters,
            tokenCountExact: Boolean(count), usedTokens: count ? usedTokens : null,
            unit: count ? "tokens" : "characters-estimate"
        }
    };
    // The initial read transaction supplies the exact ledger state used for
    // filtering. The final authoritative read transaction is the linearization
    // point: if its monotonic revision differs, discard every computed result.
    // An erasure committed after that transaction is ordered after this read.
    let revisionCheck;
    try {
        revisionCheck = await verifyAuthoritativeErasureLedgerRevision(identity, ledgerRead.record);
    } catch {
        return empty("erasure-ledger-unavailable", "final-erasure-ledger-verification-failed");
    }
    if (revisionCheck.status !== "stable") {
        return empty("erasure-ledger-changed", "erasure-ledger-advanced-during-retrieval");
    }
    return result;
}
