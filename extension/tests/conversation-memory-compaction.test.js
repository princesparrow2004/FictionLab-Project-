import test from "node:test";
import assert from "node:assert/strict";
import { buildValidatedCompactionInput, validateCompactionProposal, AI_COMPACTED_SUMMARY_PREFIX } from "../conversation-memory-compaction.js";
import { resolveConversationMemoryIdentity, collectConversationSources } from "../conversation-memory.js";
import { validateStructuredMemoryClaims } from "../conversation-memory-structured.js";
import { sha256Hex } from "../runtime-contract.js";

const identity = { valid: true, chatId: "chat-a", branchId: "branch-a" };
const ref = { messageId: "m1", sourceHash: "a".repeat(64), chatId: "chat-a", branchId: "branch-a",
    start: 0, end: 8, sourceOrdinal: 1 };
const claim = { id: "c1", modelVersion: 2, groundingStatus: "verified", text: "Mira holds the silver key.",
    supportGroups: [[{ ...ref, evidenceQuote: "Mira key" }]], firstSourceOrdinal: 1, firstSourceOffset: 0,
    certainty: "explicit", polarity: "affirmative", eventTime: null, temporalQualifier: null, threadId: "thread-1", sourceContentStatus: "source-attested-truth-not-established",
    relation: { type: "none", targetClaimId: null }, attribution: { sourceSpeakers: ["Mira"], subject: null, subjectCharacterId: null, subjectAttributionStatus: null, reportedSpeakerCandidate: null, reportedSpeakerCharacterId: null, reportedSpeakerStatus: null, addresseeCharacterId: null },
    visibility: "private", visibilityLocation: "Study" };
const memory = { identity: { chatId: "chat-a", branchId: "branch-a" }, sourceFingerprint: "b".repeat(64), claims: [claim], summaries: [
    { id: "s1", sourceFingerprint: "b".repeat(64), claimIds: ["c1"], sourceRanges: [ref], revision: 1,
        kind: "scene", key: "scene-1", partIndex: 0, parentId: null, text: "Mira holds the silver key.",
        contentHash: JSON.stringify({ text: "Mira holds the silver key.", sourceRanges: [ref], parentId: null,
            kind: "scene", key: "scene-1", partIndex: 0 }) }
] };
const retrieved = { status: "ok", claims: [{ claimId: "c1", summaryIds: ["s1"] }], summaries: memory.summaries };

test("compaction input contains only verified claim summaries and stable source identities", () => {
    const input = buildValidatedCompactionInput(memory, retrieved, identity, memory.sourceFingerprint);
    assert.equal(input.status, "ok");
    assert.equal(input.segments[0].text, "Mira holds the silver key.");
    assert.equal(input.segments[0].claimText, claim.text);
    assert.equal(input.segments[0].summaryMaterial[0].summaryId, "s1");
    assert.deepEqual(input.segments[0].summaryMaterial[0].sourceRefs, [ref]);
    assert.deepEqual(input.segments[0].attribution, claim.attribution);
    assert.equal(input.segments[0].visibility, "private");
    assert.equal(input.segments[0].visibilityLocation, "Study");
    assert.equal(input.segments[0].sourceRefs[0].sourceHash, ref.sourceHash);
    assert.equal("evidenceQuote" in input.segments[0].sourceRefs[0], false);
    assert.equal(JSON.stringify(input).includes("Mira key"), false);
});

test("source-backed memories do not require manual grounding approval; stale summary ranges are still rejected", () => {
    const invalid = structuredClone(memory);
    invalid.claims[0].groundingStatus = "legacy-unverified";
    assert.equal(buildValidatedCompactionInput(invalid, retrieved, identity, invalid.sourceFingerprint).status, "ok");
    const stale = structuredClone(memory);
    stale.summaries[0].sourceFingerprint = "d".repeat(64);
    const staleProjection = { ...retrieved, summaries: stale.summaries };
    assert.equal(buildValidatedCompactionInput(stale, staleProjection, identity, stale.sourceFingerprint).status, "rejected");
});

test("compaction rejects missing, duplicate, reordered or epistemically altered claims atomically", async () => {
    const input = buildValidatedCompactionInput(memory, retrieved, identity, memory.sourceFingerprint);
    const base = { claimId: "c1", text: "Mira keeps the key.", summaryIds: ["s1"], summaryMaterial: input.segments[0].summaryMaterial, sourceRefs: input.segments[0].sourceRefs,
        chronology: input.segments[0].chronology, certainty: "explicit", polarity: "affirmative",
        eventTime: input.segments[0].eventTime, temporalQualifier: input.segments[0].temporalQualifier,
        threadId: input.segments[0].threadId, sourceContentStatus: input.segments[0].sourceContentStatus, relation: input.segments[0].relation,
        attribution: input.segments[0].attribution, visibility: "private", circulationOrigin: null,
        visibilityLocation: "Study" };
    const accepted = await validateCompactionProposal(input, { segments: [base] }, { countTokens: async value => Math.ceil(value.length / 5), maxTokens: 100 });
    assert.equal(accepted.status, "ok");
    assert.deepEqual(accepted.segments[0].summaryMaterial, input.segments[0].summaryMaterial);
    assert.ok(accepted.content.startsWith(AI_COMPACTED_SUMMARY_PREFIX));
    const changed = await validateCompactionProposal(input, { segments: [{ ...base, polarity: "negative" }] },
        { countTokens: async value => Math.ceil(value.length / 5), maxTokens: 100 });
    assert.equal(changed.status, "rejected");
    const expanded = await validateCompactionProposal(input, { segments: [{ ...base, text: "Mira holds the silver key, and the vault is open." }] },
        { countTokens: async () => 4, maxTokens: 20 });
    assert.equal(expanded.status, "rejected");
});

test("compaction contraction and token budgets fail closed", async () => {
    const input = buildValidatedCompactionInput(memory, retrieved, identity, memory.sourceFingerprint);
    const candidate = { claimId: "c1", text: "Mira holds the key.", summaryIds: ["s1"], summaryMaterial: input.segments[0].summaryMaterial,
        sourceRefs: input.segments[0].sourceRefs, chronology: input.segments[0].chronology,
        certainty: "explicit", polarity: "affirmative", sourceContentStatus: input.segments[0].sourceContentStatus,
        eventTime: input.segments[0].eventTime, temporalQualifier: input.segments[0].temporalQualifier,
        threadId: input.segments[0].threadId, relation: input.segments[0].relation, attribution: input.segments[0].attribution,
        visibility: "private", circulationOrigin: null, visibilityLocation: "Study" };
    const over = await validateCompactionProposal(input, { segments: [candidate] },
        { countTokens: async value => Math.ceil(value.length / 5), maxTokens: 2 });
    assert.equal(over.reason, "compacted-context-over-budget");
    const noContraction = await validateCompactionProposal(input, { segments: [{ ...candidate, text: claim.text }] },
        { countTokens: async value => Math.ceil(value.length / 5), maxTokens: 10 });
    assert.equal(noContraction.reason, "deterministic-contraction-not-achieved");
});

test("multi-claim compaction rejects reordered, duplicate, missing and fabricated provenance atomically", async () => {
    const secondRef = { ...ref, messageId: "m2", start: 10, end: 22, sourceOrdinal: 2 };
    const secondClaim = { ...claim, id: "c2", text: "Celeste sees the folded map.",
        supportGroups: [[{ ...secondRef, evidenceQuote: "Celeste map" }]],
        firstSourceOrdinal: 2, firstSourceOffset: 10, threadId: "thread-2" };
    const snapshot = structuredClone(memory);
    snapshot.claims.push(secondClaim);
    snapshot.summaries[0].claimIds.push("c2");
    snapshot.summaries[0].sourceRanges.push(secondRef);
    snapshot.summaries[0].text += "\\nCeleste sees the folded map.";
    snapshot.summaries[0].contentHash = JSON.stringify({ text: snapshot.summaries[0].text,
        sourceRanges: snapshot.summaries[0].sourceRanges, parentId: null, kind: "scene", key: "scene-1", partIndex: 0 });
    const selection = { status: "ok", claims: [
        { claimId: "c1", summaryIds: ["s1"] }, { claimId: "c2", summaryIds: ["s1"] }
    ], summaries: snapshot.summaries };
    const input = buildValidatedCompactionInput(snapshot, selection, identity, snapshot.sourceFingerprint);
    assert.equal(input.status, "ok", input.reason);
    const compacted = input.segments.map((segment, index) => ({
        ...segment, text: index === 0 ? "Mira keeps the key." : "Celeste sees the map."
    }));
    const options = { countTokens: async value => Math.ceil(value.length / 5), maxTokens: 100 };
    assert.equal((await validateCompactionProposal(input, { segments: compacted }, options)).status, "ok");
    assert.equal((await validateCompactionProposal(input, { segments: compacted.slice(0, 1) }, options)).status, "rejected");
    assert.equal((await validateCompactionProposal(input, { segments: [compacted[0], compacted[0]] }, options)).status, "rejected");
    assert.equal((await validateCompactionProposal(input, { segments: [...compacted].reverse() }, options)).status, "rejected");
    const fabricated = structuredClone(compacted);
    fabricated[0].sourceRefs[0].sourceHash = "f".repeat(64);
    assert.equal((await validateCompactionProposal(input, { segments: fabricated }, options)).status, "rejected");
    const altered = structuredClone(compacted);
    altered[1].certainty = "certain";
    assert.equal((await validateCompactionProposal(input, { segments: altered }, options)).status, "rejected");
    const wrongRelation = structuredClone(compacted);
    wrongRelation[0].relation = { type: "contradiction", targetClaimId: "c2" };
    assert.equal((await validateCompactionProposal(input, { segments: wrongRelation }, options)).status, "rejected");
});

test("compaction input rejects foreign branch references and never includes raw evidence quotes", () => {
    const foreign = structuredClone(memory);
    foreign.claims[0].supportGroups[0][0].branchId = "branch-other";
    assert.equal(buildValidatedCompactionInput(foreign, retrieved, identity, foreign.sourceFingerprint).status, "rejected");
    const input = buildValidatedCompactionInput(memory, retrieved, identity, memory.sourceFingerprint);
    assert.equal(JSON.stringify(input).includes("Mira key"), false);
});


test("rendered compaction budget counts prefix, visibility labels and separators", async () => {
    const input = buildValidatedCompactionInput(memory, retrieved, identity, memory.sourceFingerprint);
    const candidate = { claimId: "c1", text: "Mira keeps the key.", summaryIds: ["s1"],
        summaryMaterial: input.segments[0].summaryMaterial,
        sourceRefs: input.segments[0].sourceRefs, chronology: input.segments[0].chronology,
        certainty: "explicit", polarity: "affirmative", sourceContentStatus: input.segments[0].sourceContentStatus,
        eventTime: input.segments[0].eventTime, temporalQualifier: input.segments[0].temporalQualifier,
        threadId: input.segments[0].threadId, relation: input.segments[0].relation, attribution: input.segments[0].attribution,
        visibility: "private", circulationOrigin: null, visibilityLocation: "Study" };
    const countTokens = async value => Math.ceil(value.length / 5);
    const accepted = await validateCompactionProposal(input, { segments: [candidate] },
        { countTokens, maxTokens: 100 });
    assert.equal(accepted.status, "ok");
    assert.equal(accepted.budget.renderedTokens, await countTokens(accepted.content));
    const contentOnlyWouldFit = await countTokens(candidate.text) <= 8;
    assert.equal(contentOnlyWouldFit, true);
    const renderedRejected = await validateCompactionProposal(input, { segments: [candidate] },
        { countTokens, maxTokens: accepted.budget.renderedTokens - 1 });
    assert.equal(renderedRejected.reason, "rendered-compacted-context-over-budget");
});


test("compaction input rejects duplicate summary and claim identities and preserves correction links", () => {
    const duplicateClaim = structuredClone(memory);
    duplicateClaim.claims.push(structuredClone(duplicateClaim.claims[0]));
    assert.equal(buildValidatedCompactionInput(duplicateClaim, retrieved, identity,
        duplicateClaim.sourceFingerprint).status, "rejected");
    const duplicateSummary = structuredClone(memory);
    duplicateSummary.summaries.push(structuredClone(duplicateSummary.summaries[0]));
    assert.equal(buildValidatedCompactionInput(duplicateSummary, retrieved, identity,
        duplicateSummary.sourceFingerprint).status, "rejected");
    const correction = structuredClone(memory);
    correction.claims[0].relation = { type: "correction", targetClaimId: "c0" };
    const input = buildValidatedCompactionInput(correction, retrieved, identity, correction.sourceFingerprint);
    assert.equal(input.status, "ok");
    assert.deepEqual(input.segments[0].relation, { type: "correction", targetClaimId: "c0" });
});


test("compaction consumes erasure-projected summary prose rather than stale persisted prose", () => {
    const projected = { ...memory.summaries[0], text: "Mira retains the key." };
    projected.contentHash = JSON.stringify({ text: projected.text, sourceRanges: projected.sourceRanges,
        parentId: null, kind: "scene", key: "scene-1", partIndex: 0 });
    const projection = { ...retrieved, summaries: [projected] };
    const input = buildValidatedCompactionInput(memory, projection, identity, memory.sourceFingerprint);
    assert.equal(input.status, "ok", input.reason);
    assert.equal(input.segments[0].text, "Mira retains the key.");
    assert.notEqual(input.segments[0].text, memory.summaries[0].text);
});

test("compaction accepts model-generated hierarchy summaries with undefined key and partIndex", async () => {
    // Model-generated hierarchy summaries carry key: undefined and partIndex:
    // undefined; they must be consumable by compaction without throwing on the
    // prompt fence serialization.
    const context = { chatId: "compact-test", characterId: 0, characters: [{ avatar: "a.png" }], chatMetadata: { integrity: "b" }, chat: [{ mes: "Mira holds the silver key.", is_user: true, extra: { fictionlabMemorySourceId: "compact-source" } }] };
    const ident = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(context.chat, ident, context);
    const source = collected.sources[0];
    const grounded = await validateStructuredMemoryClaims([{
        id: "claim-1", kind: "event", text: "Mira holds the silver key.", subject: null, reportedSpeaker: null,
        certainty: "explicit", polarity: "affirmative", sceneKey: "scene-1", chapterKey: "chapter-1",
        relation: { type: "none", targetClaimId: null },
        supportGroups: [[{ messageId: source.messageId, evidenceQuote: source.text }]]
    }], collected.sources, ident, collected.sources.map(s => ({
        messageId: s.messageId, sourceHash: s.sourceHash, chatId: s.chatId, branchId: s.branchId, start: 0, end: s.text.length
    })));
    assert.equal(grounded.rejected.length, 0, JSON.stringify(grounded.rejected));
    const claim = { ...grounded.accepted[0], groundingStatus: "verified" };
    for (const group of claim.supportGroups) for (const ref of group) {
        ref.ownerChunkId = "compact-chunk";
        ref.evidenceHash = await sha256Hex(ref.evidenceQuote.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase());
    }
    const sourceRange = { messageId: source.messageId, sourceHash: source.sourceHash, chatId: ident.chatId, branchId: ident.branchId, start: 0, end: source.text.length, sourceOrdinal: 0 };
    const modelSummary = {
        id: "memory-summary:scene:" + claim.id, sourceFingerprint: collected.sourceFingerprint,
        claimIds: [claim.id], sourceRanges: [sourceRange], revision: 1,
        kind: "scene", key: undefined, partIndex: undefined, parentId: null,
        text: "Mira holds the silver key.",
        contentHash: JSON.stringify({ text: "Mira holds the silver key.", sourceRanges: [sourceRange], parentId: null }),
        createdAt: "2026-12-30T00:00:00.000Z", updatedAt: "2026-12-30T00:00:00.000Z",
        modelVersion: 2, schemaVersion: 1
    };
    const modelMemory = { ...memory, identity: ident, claims: [claim], summaries: [modelSummary], sourceFingerprint: collected.sourceFingerprint, modelVersion: 2 };
    const modelRetrieved = { ...retrieved, claims: [{ claimId: claim.id, summaryIds: [modelSummary.id] }], summaries: [modelSummary] };
    const input = buildValidatedCompactionInput(modelMemory, modelRetrieved, ident, collected.sourceFingerprint);
    assert.equal(input.status, "ok", input.reason);
    assert.equal(input.segments[0].summaryMaterial[0].key, null);
    assert.equal(input.segments[0].summaryMaterial[0].partIndex, null);
    assert.equal(input.segments[0].summaryMaterial[0].summaryId, modelSummary.id);
    assert.equal(input.segments[0].summaryMaterial[0].text, "Mira holds the silver key.");
});
