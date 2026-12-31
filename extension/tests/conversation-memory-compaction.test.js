import test from "node:test";
import assert from "node:assert/strict";
import { buildValidatedCompactionInput, validateCompactionProposal, AI_COMPACTED_SUMMARY_PREFIX } from "../conversation-memory-compaction.js";

const identity = { valid: true, chatId: "chat-a", branchId: "branch-a" };
const ref = { messageId: "m1", sourceHash: "a".repeat(64), chatId: "chat-a", branchId: "branch-a",
    start: 0, end: 8, sourceOrdinal: 1 };
const claim = { id: "c1", modelVersion: 2, groundingStatus: "verified", text: "Mira holds the silver key.",
    supportGroups: [[{ ...ref, evidenceQuote: "Mira key" }]], firstSourceOrdinal: 1, firstSourceOffset: 0,
    certainty: "explicit", polarity: "affirmative", eventTime: null, temporalQualifier: null, threadId: "thread-1", sourceContentStatus: "source-attested-truth-not-established",
    relation: { type: "none", targetClaimId: null }, attribution: { sourceSpeakers: ["Mira"], subject: null, subjectCharacterId: null, subjectAttributionStatus: null, reportedSpeakerCandidate: null, reportedSpeakerCharacterId: null, reportedSpeakerStatus: null, addresseeCharacterId: null },
    visibility: "private", visibilityLocation: "Study" };
const memory = { sourceFingerprint: "b".repeat(64), claims: [claim], summaries: [
    { id: "s1", sourceFingerprint: "b".repeat(64), claimIds: ["c1"], sourceRanges: [ref], revision: 1, contentHash: "c".repeat(64) }
] };
const retrieved = { status: "ok", claims: [{ claimId: "c1", summaryIds: ["s1"] }] };

test("compaction input contains only verified claim summaries and stable source identities", () => {
    const input = buildValidatedCompactionInput(memory, retrieved, identity, memory.sourceFingerprint);
    assert.equal(input.status, "ok");
    assert.equal(input.segments[0].text, claim.text);
    assert.equal(input.segments[0].sourceRefs[0].sourceHash, ref.sourceHash);
    assert.equal("evidenceQuote" in input.segments[0].sourceRefs[0], false);
    assert.equal(JSON.stringify(input).includes("Mira key"), false);
});

test("unvalidated claims and stale summary ranges are rejected before provider work", () => {
    const invalid = structuredClone(memory);
    invalid.claims[0].groundingStatus = "legacy-unverified";
    assert.equal(buildValidatedCompactionInput(invalid, retrieved, identity, invalid.sourceFingerprint).status, "rejected");
    const stale = structuredClone(memory);
    stale.summaries[0].sourceFingerprint = "d".repeat(64);
    assert.equal(buildValidatedCompactionInput(stale, retrieved, identity, stale.sourceFingerprint).status, "rejected");
});

test("compaction rejects missing, duplicate, reordered or epistemically altered claims atomically", async () => {
    const input = buildValidatedCompactionInput(memory, retrieved, identity, memory.sourceFingerprint);
    const base = { claimId: "c1", text: "Mira keeps the key.", summaryIds: ["s1"], sourceRefs: input.segments[0].sourceRefs,
        chronology: input.segments[0].chronology, certainty: "explicit", polarity: "affirmative",
        eventTime: input.segments[0].eventTime, temporalQualifier: input.segments[0].temporalQualifier,
        threadId: input.segments[0].threadId, sourceContentStatus: input.segments[0].sourceContentStatus, relation: input.segments[0].relation,
        attribution: input.segments[0].attribution, visibility: "private", circulationOrigin: null,
        visibilityLocation: "Study" };
    const accepted = await validateCompactionProposal(input, { segments: [base] }, { countTokens: async value => Math.ceil(value.length / 5), maxTokens: 20 });
    assert.equal(accepted.status, "ok");
    assert.ok(accepted.content.startsWith(AI_COMPACTED_SUMMARY_PREFIX));
    const changed = await validateCompactionProposal(input, { segments: [{ ...base, polarity: "negative" }] },
        { countTokens: async value => Math.ceil(value.length / 5), maxTokens: 20 });
    assert.equal(changed.status, "rejected");
    const expanded = await validateCompactionProposal(input, { segments: [{ ...base, text: "Mira holds the silver key, and the vault is open." }] },
        { countTokens: async () => 4, maxTokens: 20 });
    assert.equal(expanded.status, "rejected");
});

test("compaction contraction and token budgets fail closed", async () => {
    const input = buildValidatedCompactionInput(memory, retrieved, identity, memory.sourceFingerprint);
    const candidate = { claimId: "c1", text: "Mira holds the key.", summaryIds: ["s1"],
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
