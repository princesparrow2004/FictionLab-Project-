import { sha256Hex } from "./runtime-contract.js";

export const DIALOGUE_ARCHIVE_SCHEMA_VERSION = 1;
export const DIALOGUE_CLASSIFIER_VERSION = 1;
export const DIALOGUE_TIERS = Object.freeze(["critical", "high", "contextual", "routine"]);
export const DIALOGUE_LIMITS = Object.freeze({ maxExcerptLength: 4000, maxCandidates: 2000, maxArchiveEntries: 500, maxHistory: 12 });
const KEYS = ["scopeKind", "scopeId", "chatId", "branchId"];
const rules = {
    promise: /\b(?:i promise(?: you)?|i swear(?: to you)?)\b/i,
    confession: /\b(?:i (?:did|have) (?:kill|murder|steal|betray|poison|frame)|i (?:killed|murdered|stole|betrayed|poisoned|framed)|i confess(?: that)?|i admit(?: that)?)\b/i,
    threat: /\b(?:i(?:'| wi)ll (?:kill|hurt|destroy|burn|expose|ruin)|you(?:'| wi)ll regret|do (?:this|that) or else)\b/i,
    refusal: /\b(?:i (?:will not|won't|refuse to) (?:sign|go|help|agree|marry|consent|hand over)|i do not consent|you do not have my consent|i consent to (?:the operation|the procedure|this marriage|the agreement))\b/i,
    instruction: /\b(?:get out now|run now|call the police|destroy (?:the|that|this) (?:evidence|file|letter)|lock (?:the|that) door)\b/i,
    secret: /\b(?:don't tell (?:anyone|them|him|her)|do not tell (?:anyone|them|him|her)|keep this between us|keep it secret|our secret)\b/i,
    correction: /\b(?:that's not true|that is not true|you were wrong|i was wrong|i lied earlier|i need to correct|actually,? (?:i|we|they))\b/i,
    relationship: /\b(?:i love you|i trust you|i forgive you|i can't trust you|we are (?:over|done)|i'm leaving you)\b/i,
    code: /\b(?:the code word is|our passphrase is|the password is|when i say .{1,50},? (?:you|we) (?:will|must))\b/i,
    callback: /\b(?:what you said (?:earlier|before)|your exact words|you promised me|remember when you said|that phrase you used)\b/i,
    context: /\b(?:we need to decide|i disagree|this changes everything|i don't believe you|i no longer trust|we have a problem|what happens if)\b/i
};
const reported = /\b(?:you said|she said|he said|they said|according to|the words were)\b/i;
const hypothetical = /\b(?:if i were|what if|suppose|imagine|hypothetically|would have|could have|might have)\b/i;
const casual = /\b(?:kill time|you killed it|that killed me|i swear (?:it's|it was) (?:funny|good))\b/i;
const routine = /^\s*(?:hello|hi|hey|good morning|good evening|okay|ok|sure|thanks|thank you|bye|yes|no|right|hmm|uh|um)[.!?\s]*$/i;
const credential = /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)\b/;

function sameIdentity(a, b) { return Boolean(a && b && KEYS.every(key => a[key] === b[key])); }
function sourceValid(source, ref, identity) {
    return Boolean(source && typeof source.text === "string" && source.chatId === identity.chatId &&
        source.branchId === identity.branchId && sameIdentity(ref, identity) &&
        ref.messageId === source.messageId && ref.sourceHash === source.sourceHash &&
        Number.isSafeInteger(ref.startOffset) && Number.isSafeInteger(ref.endOffset) &&
        ref.startOffset >= 0 && ref.endOffset > ref.startOffset && ref.endOffset <= source.text.length &&
        ref.sourceLength === source.text.length && ref.offsetUnit === "utf16-code-units" && ref.endBoundary === "exclusive");
}
function classify(text, context) {
    const clauses = text.split(/(?<=[.!?])\s+|[\r\n]+/u);
    const eligible = clauses.filter(clause => !reported.test(clause) &&
        !hypothetical.test(clause) && !casual.test(clause) &&
        !/\bi promise(?:,|\s+)?(?:it's|it is|this is) (?:fine|okay|nothing)\b/i.test(clause));
    const matched = [];
    for (const clause of eligible) {
        if (rules.promise.test(clause)) matched.push("critical.promise");
        if (rules.confession.test(clause)) matched.push("critical.confession");
        if (rules.threat.test(clause) && !/\b(?:won't|will not|never)\b/i.test(clause)) matched.push("critical.threat");
        if (rules.refusal.test(clause)) matched.push("critical.consequential-refusal");
        if (rules.instruction.test(clause)) matched.push("critical.decisive-instruction");
    }
    if (matched.some(id => id.startsWith("critical."))) return { tier: "critical", matchedRuleIds: [...new Set(matched)] };
    for (const clause of eligible) {
        if (rules.secret.test(clause)) matched.push("high.secrecy-directive");
        if (rules.correction.test(clause)) matched.push("high.factual-correction");
        if (rules.relationship.test(clause)) matched.push("high.relationship-declaration");
        if (rules.code.test(clause)) matched.push("high.code-phrase");
    }
    if (matched.some(id => id.startsWith("high."))) return { tier: "high", matchedRuleIds: [...new Set(matched)] };
    if (rules.callback.test(context || "")) return { tier: "high", matchedRuleIds: ["high.later-callback"] };
    if (rules.context.test(text + "\n" + (context || ""))) return { tier: "contextual", matchedRuleIds: ["contextual.active-decision-or-conflict"] };
    if (routine.test(text) || !text.trim()) return { tier: "routine", matchedRuleIds: ["routine.bare-acknowledgement"] };
    return { tier: "contextual", matchedRuleIds: ["contextual.uncertain-candidate"] };
}
export function createEmptyDialoguePlane(identity) {
    if (!identity?.valid) throw new Error("A valid chat and branch identity is required.");
    return { schemaVersion: 1, classifierVersion: 1, identity: Object.fromEntries(KEYS.map(k => [k, identity[k]])), candidates: [], archive: [], revision: 0 };
}
export function validateDialoguePlane(plane, identity) {
    if (!plane || plane.schemaVersion !== 1 || plane.classifierVersion !== 1 || !sameIdentity(plane.identity, identity) ||
        !Array.isArray(plane.candidates) || !Array.isArray(plane.archive) || !Number.isSafeInteger(plane.revision) || plane.revision < 0 ||
        plane.candidates.length > DIALOGUE_LIMITS.maxCandidates || plane.archive.length > DIALOGUE_LIMITS.maxArchiveEntries) {
        return { valid: false, errors: ["Dialogue preservation plane identity or schema is invalid."] };
    }
    const ids = new Set();
    for (const item of [...plane.candidates, ...plane.archive]) {
        if (!item || typeof item.entryId !== "string" || ids.has(item.entryId) ||
            !["critical", "high", "contextual", "routine"].includes(item.tier) ||
            !sameIdentity(item.source, identity) || typeof item.source.messageId !== "string" ||
            typeof item.source.sourceHash !== "string" || !Number.isSafeInteger(item.source.startOffset) ||
            !Number.isSafeInteger(item.source.endOffset) || !Number.isSafeInteger(item.source.sourceLength) ||
            item.source.startOffset < 0 || item.source.endOffset <= item.source.startOffset ||
            item.source.endOffset > item.source.sourceLength || item.source.offsetUnit !== "utf16-code-units" ||
            item.source.endBoundary !== "exclusive" || !item.classification ||
            !["deterministic", "model-assisted-verified", "conservative-fallback"].includes(item.classification.source) ||
            !Array.isArray(item.classification.matchedRuleIds) || typeof item.classification.rationale !== "string" ||
            item.classification.rationale.length > 320) return { valid: false, errors: ["Dialogue record is malformed."] };
        ids.add(item.entryId);
        if (["critical", "high"].includes(item.tier) &&
            (typeof item.verbatimText !== "string" || item.verbatimText.length > DIALOGUE_LIMITS.maxExcerptLength || item.isVerbatim !== true)) {
            return { valid: false, errors: ["Important dialogue lacks a bounded verbatim excerpt."] };
        }
        if (!["critical", "high"].includes(item.tier) && (item.verbatimText !== undefined || item.isVerbatim !== false)) {
            return { valid: false, errors: ["Non-archived dialogue must not duplicate source text."] };
        }
    }
    return { valid: true, errors: [] };
}
export async function classifyDialogueUnit({ identity, source, startOffset, endOffset, contextSources = [], modelProposal = null, evaluationRevision = 1 }) {
    if (!identity?.valid || !source || source.chatId !== identity.chatId || source.branchId !== identity.branchId ||
        typeof source.text !== "string" || typeof source.messageId !== "string" ||
        typeof source.sourceHash !== "string" || !Number.isSafeInteger(source.sourceOrdinal) ||
        !Number.isSafeInteger(startOffset) || !Number.isSafeInteger(endOffset) || startOffset < 0 ||
        endOffset <= startOffset || endOffset > source.text.length || endOffset - startOffset > DIALOGUE_LIMITS.maxExcerptLength) {
        return { status: "invalid-source", candidate: null };
    }
    const exact = source.text.slice(startOffset, endOffset);
    const groundedContext = contextSources.filter(item => item && item.chatId === identity.chatId &&
        item.branchId === identity.branchId && typeof item.messageId === "string" &&
        typeof item.sourceHash === "string" && Number.isSafeInteger(item.sourceOrdinal) &&
        typeof item.text === "string").sort((a, b) => a.sourceOrdinal - b.sourceOrdinal).slice(-6);
    const contextText = groundedContext.map(item => item.text.slice(0, 1200)).join("\n");
    const deterministic = classify(exact, contextText);
    const proposalValid = modelProposal && ["critical", "high", "contextual", "routine"].includes(modelProposal.tier);
    const uncertain = proposalValid && modelProposal.tier !== deterministic.tier;
    let tier = deterministic.tier, classificationSource = "deterministic";
    let rationale = "Deterministic rules: " + deterministic.matchedRuleIds.join(", ");
    if (uncertain) {
        if (tier === "routine") tier = "contextual";
        classificationSource = "conservative-fallback";
        rationale = "Uncorroborated model proposal retained as a source-linked candidate.";
    } else if (proposalValid) classificationSource = "model-assisted-verified";
    const sourceRef = {
        scopeKind: identity.scopeKind, scopeId: identity.scopeId, chatId: identity.chatId, branchId: identity.branchId,
        messageId: source.messageId, sourceHash: source.sourceHash, sourceOrdinal: source.sourceOrdinal,
        startOffset, endOffset, sourceLength: source.text.length,
        offsetUnit: "utf16-code-units", endBoundary: "exclusive",
        speakerCharacterId: source.speakerId || null, speakerStatus: source.speakerStatus || "unresolved",
        speakerLabel: source.speaker || null, addresseeCharacterId: source.recipientId || null,
        addresseeStatus: source.recipientId ? "host-recipient-metadata" : "unresolved",
        sceneId: source.sceneId || null
    };
    const entryId = "dialogue:" + await sha256Hex(JSON.stringify(sourceRef));
    const archive = tier === "critical" || tier === "high";
    if (archive && credential.test(exact)) return { status: "privacy-rejected", candidate: null };
    return { status: "classified", candidate: {
        entryId, source: sourceRef, tier, isVerbatim: archive,
        ...(archive ? { verbatimText: exact } : {}),
        classification: {
            version: 1, source: classificationSource, matchedRuleIds: deterministic.matchedRuleIds,
            contextualFeatures: groundedContext.map(item => ({
                messageId: item?.messageId || null, sourceHash: item?.sourceHash || null,
                feature: rules.callback.test(item?.text || "") ? "later-callback" : "adjacent-context"
            })),
            rationale: rationale.slice(0, 320), evaluationRevision,
            modelProposal: proposalValid ? { tier: modelProposal.tier, status: uncertain ? "uncorroborated" : "corroborated" } : null
        }
    } };
}
export async function addDialogueCandidate(plane, result) {
    if (result?.status !== "classified" || !result.candidate) return { status: result?.status || "invalid", plane };
    const old = [...plane.candidates, ...plane.archive].find(item => item.entryId === result.candidate.entryId);
    if (old && JSON.stringify(old) === JSON.stringify(result.candidate)) return { status: "unchanged", plane };
    if (plane.candidates.length >= DIALOGUE_LIMITS.maxCandidates ||
        (["critical", "high"].includes(result.candidate.tier) && plane.archive.length >= DIALOGUE_LIMITS.maxArchiveEntries)) {
        return { status: "capacity-review-required", plane };
    }
    const candidates = plane.candidates.filter(item => item.entryId !== result.candidate.entryId);
    const archive = plane.archive.filter(item => item.entryId !== result.candidate.entryId);
    (["critical", "high"].includes(result.candidate.tier) ? archive : candidates).push(result.candidate);
    return { status: "stored", plane: { ...plane, candidates, archive, revision: plane.revision + 1 } };
}
export async function reclassifyDialogueCandidate(plane, entryId, { identity, sources, contextSources = [], modelProposal = null } = {}) {
    const old = [...plane.candidates, ...plane.archive].find(item => item.entryId === entryId);
    if (!old || !sameIdentity(plane.identity, identity)) return { status: "candidate-not-found", plane };
    const source = sources instanceof Map ? sources.get(old.source.messageId) : sources?.find(item => item.messageId === old.source.messageId);
    if (!sourceValid(source, old.source, identity)) return { status: "stale-source", plane };
    const next = await classifyDialogueUnit({ identity, source, startOffset: old.source.startOffset, endOffset: old.source.endOffset,
        contextSources, modelProposal, evaluationRevision: (old.classification.evaluationRevision || 0) + 1 });
    if (next.status !== "classified") return { status: next.status, plane };
    const candidate = next.candidate;
    if (old.tier === candidate.tier && old.classification.source === candidate.classification.source &&
        JSON.stringify(old.classification.matchedRuleIds) === JSON.stringify(candidate.classification.matchedRuleIds)) return { status: "unchanged", plane };
    candidate.classification.history = [...(old.classification.history || []), {
        tier: old.tier, source: old.classification.source, matchedRuleIds: old.classification.matchedRuleIds,
        evaluationRevision: old.classification.evaluationRevision || 1
    }].slice(-DIALOGUE_LIMITS.maxHistory);
    const candidates = plane.candidates.filter(item => item.entryId !== entryId);
    const archive = plane.archive.filter(item => item.entryId !== entryId);
    (["critical", "high"].includes(candidate.tier) ? archive : candidates).push(candidate);
    return { status: "reclassified", plane: { ...plane, candidates, archive, revision: plane.revision + 1 } };
}
export function filterDialoguePlaneByErasureLedger(plane, ledger) {
    if (!plane) return plane;
    const hashes = new Set((ledger?.tombstones || []).flatMap(item => item.sourceHashes || []));
    return { ...plane, candidates: plane.candidates.filter(item => !hashes.has(item.source.sourceHash)),
        archive: plane.archive.filter(item => !hashes.has(item.source.sourceHash)) };
}
export async function persistDialogueCandidate(store, identity, result) {
    const current = await store.read(identity);
    if (!["valid", "missing"].includes(current.status)) return { status: current.status };
    const base = current.status === "valid" ? current.record.memory :
        (await import("./conversation-memory.js")).createEmptyConversationMemory(identity);
    const added = await addDialogueCandidate(base.dialoguePlane || createEmptyDialoguePlane(identity), result);
    if (added.status !== "stored") return added;
    return { status: "stored", record: await store.write(identity, { ...base, dialoguePlane: added.plane }, current.record?.revision || 0) };
}
export async function persistDialogueReclassification(store, identity, entryId, options = {}) {
    const current = await store.read(identity);
    if (current.status !== "valid") return { status: current.status };
    const changed = await reclassifyDialogueCandidate(current.record.memory.dialoguePlane, entryId, { ...options, identity });
    if (changed.status !== "reclassified") return changed;
    return { status: "reclassified", record: await store.write(identity, { ...current.record.memory, dialoguePlane: changed.plane }, current.record.revision) };
}

/** Drop stale/deleted source revisions during canonical memory reconciliation. */
export function reconcileDialoguePlaneSources(plane, currentSources, identity) {
    if (!plane) return plane;
    const sources = new Map((currentSources || []).map(source => [source.messageId, source]));
    const retain = item => {
        const source = sources.get(item.source.messageId);
        if (!source || source.sourceHash !== item.source.sourceHash ||
            source.chatId !== identity.chatId || source.branchId !== identity.branchId ||
            source.text.length !== item.source.sourceLength ||
            item.source.endOffset > source.text.length) return false;
        return item.verbatimText === undefined ||
            (item.isVerbatim === true &&
                source.text.slice(item.source.startOffset, item.source.endOffset) === item.verbatimText);
    };
    const candidates = plane.candidates.filter(retain);
    const archive = plane.archive.filter(retain);
    if (candidates.length === plane.candidates.length && archive.length === plane.archive.length) return plane;
    return { ...plane, candidates, archive, revision: plane.revision + 1 };
}

/** Permanent dialogue erasure delegates to the store's atomic ledger/backup scrub. */
export async function eraseDialogueEntries(store, identity, entryIds) {
    if (!store || typeof store.eraseClaims !== "function" || !Array.isArray(entryIds) || !entryIds.length) {
        return { status: "invalid-request", erased: 0 };
    }
    const selected = [...new Set(entryIds.filter(id => typeof id === "string" && id.length > 0))];
    if (!selected.length) return { status: "invalid-request", erased: 0 };
    return store.eraseClaims(identity, selected.map(id => "dialogue:" + id));
}
