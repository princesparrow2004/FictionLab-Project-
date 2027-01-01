import test from "node:test";
import assert from "node:assert/strict";
import {
    validateStructuredMemoryClaims, MEMORY_MODEL_VERSION
} from "../conversation-memory-structured.js";
import { validateProposedKnowledgeRecords } from "../conversation-memory-knowledge.js";
import { resolveConversationMemoryIdentity } from "../conversation-memory.js";
import { createMemoryProfileAdapter } from "../conversation-memory-profile.js";

const identity = resolveConversationMemoryIdentity({
    chatId: "simplification-chat", characterId: 0,
    characters: [{ avatar: "simp.png", name: "Mira" }],
    chatMetadata: { integrity: "simp-branch" }, chat: []
});

function source(messageId, text, sourceOrdinal, role = "assistant", speaker = "Mira") {
    return {
        messageId, text, sourceOrdinal, sourceHash: "hash-" + messageId,
        chatId: identity.chatId, branchId: identity.branchId, role, speaker,
        speakerId: role === "user" ? "host:user" : "character:simp.png",
        speakerStatus: "unique-host-name", recipientId: null,
        characterRegistry: [{ id: "character:simp.png", name: "Mira", aliases: ["Mira"] }],
        characterRegistryTrusted: true
    };
}
function owned(source, start = 0, end = source.text.length) {
    return { messageId: source.messageId, sourceHash: source.sourceHash,
        chatId: source.chatId, branchId: source.branchId, start, end };
}

test("claims without evidenceQuote are accepted with canonical message-level provenance", async () => {
    const src = source("m1", "Mira holds the silver key.", 0);
    const claim = {
        id: "claim-a", kind: "fact", text: "Mira holds the key.",
        subject: "Mira", certainty: "explicit", polarity: "affirmative",
        sceneKey: "scene-1", chapterKey: "chapter-1",
        relation: { type: "none", targetClaimId: null },
        supportGroups: undefined
    };
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 1, JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 0);
    const ref = result.accepted[0].supportGroups[0][0];
    assert.equal(ref.messageId, src.messageId);
    assert.equal(ref.start, 0);
    assert.equal(ref.end, src.text.length);
    assert.equal(ref.evidenceQuote, src.text);
});

test("claims with unrecognized messageId fall back to primary source provenance", async () => {
    const src = source("m2", "Julian holds the key.", 0);
    const claim = {
        id: "claim-b", kind: "fact", text: "Julian holds the key.",
        certainty: "explicit", polarity: "affirmative",
        sceneKey: "scene-2", chapterKey: "chapter-2",
        relation: { type: "none", targetClaimId: null },
        supportGroups: [[{ messageId: "unknown-message", sourceHash: src.sourceHash,
            chatId: identity.chatId, branchId: identity.branchId }]]
    };
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 1, JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 0);
    assert.equal(result.accepted[0].supportGroups[0][0].messageId, src.messageId);
});

test("missing optional metadata is normalized to defaults, not rejected", async () => {
    const src = source("m3", "Mira holds the key.", 0);
    const claim = {
        id: "claim-c", kind: "fact", text: "Mira holds the key.",
        certainty: undefined, polarity: undefined,
        sceneKey: undefined, chapterKey: undefined,
        subject: undefined, reportedSpeaker: undefined,
        relation: { type: "none", targetClaimId: null },
        supportGroups: undefined
    };
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 1, JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 0);
    assert.equal(result.accepted[0].certainty, "uncertain");
    assert.equal(result.accepted[0].polarity, "unknown");
});

test("null, empty and unknown relationships are normalized", async () => {
    const src = source("m4", "Mira holds the key.", 0);
    const claims = [
        { id: "rel-null", kind: "fact", text: "Null relation claim.", certainty: "explicit", polarity: "affirmative",
          sceneKey: "s1", chapterKey: "c1", relation: null, supportGroups: undefined },
        { id: "rel-empty", kind: "fact", text: "Empty relation claim.", certainty: "explicit", polarity: "affirmative",
          sceneKey: "s2", chapterKey: "c2", relation: "   ", supportGroups: undefined },
        { id: "rel-assert", kind: "fact", text: "Assert relation claim.", certainty: "explicit", polarity: "affirmative",
          sceneKey: "s3", chapterKey: "c3",
          relation: { type: "assert", targetClaimId: null }, supportGroups: undefined },
        { id: "rel-unknown-target", kind: "fact", text: "Unknown target claim.", certainty: "explicit", polarity: "affirmative",
          sceneKey: "s4", chapterKey: "c4",
          relation: { type: "correction", targetClaimId: "nonexistent-claim" }, supportGroups: undefined }
    ];
    const result = await validateStructuredMemoryClaims(claims, [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 4, JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 0);
    for (const claim of result.accepted) {
        // Unknown correction targets drop the relationship but keep the claim
        assert.equal(claim.relation.type, "none");
        assert.equal(claim.relation.targetClaimId, null);
    }
});

test("claims with invalid message IDs use primary-source fallback provenance", async () => {
    const src = source("m5", "Mira holds the key.", 0);
    const claim = {
        id: "claim-d", kind: "fact", text: "Mira holds the key.",
        certainty: "explicit", polarity: "affirmative",
        sceneKey: "s5", chapterKey: "c5",
        relation: { type: "none", targetClaimId: null },
        supportGroups: [[{ messageId: "bad-id", sourceHash: src.sourceHash,
            chatId: identity.chatId, branchId: identity.branchId }]]
    };
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 1, JSON.stringify(result.rejected));
    assert.equal(result.accepted[0].supportGroups[0][0].messageId, src.messageId);
});

test("partial batch: malformed claim alongside valid claims", async () => {
    const src = source("m6", "Mira holds the key.", 0);
    const claims = [
        { id: "", kind: "fact", text: "", supportGroups: [] },
        { id: "valid-1", kind: "fact", text: "Valid claim one.", certainty: "explicit", polarity: "affirmative",
          sceneKey: "s6", chapterKey: "c6", relation: { type: "none", targetClaimId: null }, supportGroups: undefined },
        { id: "valid-2", kind: "fact", text: "Valid claim two.", certainty: "explicit", polarity: "affirmative",
          sceneKey: "s7", chapterKey: "c7", relation: { type: "none", targetClaimId: null }, supportGroups: undefined }
    ];
    const result = await validateStructuredMemoryClaims(claims, [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 2, JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 1);
    assert.ok(result.accepted.some(c => c.text === "Valid claim one."));
    assert.ok(result.accepted.some(c => c.text === "Valid claim two."));
});

test("full-message provenance does not establish unsupported character attribution", async () => {
    const src = source("m7", "Mira holds the key.", 0, "assistant", "Mira");
    const claim = {
        id: "claim-e", kind: "fact", text: "Mira holds the key.",
        subject: "Celeste", reportedSpeaker: "Celeste",
        certainty: "explicit", polarity: "affirmative",
        sceneKey: "s8", chapterKey: "c8",
        relation: { type: "none", targetClaimId: null },
        supportGroups: undefined
    };
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 1, JSON.stringify(result.rejected));
    // Subject attribution should remain unresolved (not inferred from full-message anchor)
    assert.equal(result.accepted[0].subjectCharacterId, null);
    // Celeste is not mentioned in the evidence or claim text, so attribution is unresolved
    assert.ok(["unresolved", "not-mentioned-in-evidence"].includes(result.accepted[0].subjectAttributionStatus));
    assert.equal(result.accepted[0].reportedSpeakerCharacterId, null);
});

test("unsupported knowledge acquisition remains uncertain", async () => {
    const src = source("m8", "Mira holds the key.", 0);
    const grounded = await validateStructuredMemoryClaims([
        { id: "claim-f", kind: "event", text: "Mira holds the key.",
          certainty: "explicit", polarity: "affirmative",
          sceneKey: "s9", chapterKey: "c9",
          relation: { type: "none", targetClaimId: null },
          supportGroups: undefined }
    ], [src], identity, [owned(src)]);
    assert.equal(grounded.accepted.length, 1);
    const stableClaimId = grounded.accepted[0].id;

    // "knows" requires trusted deterministic acquisition and is rejected
    const knowledge = await validateProposedKnowledgeRecords({
        observations: [],
        disclosures: [],
        knowledgeTransitions: [{
            claimId: stableClaimId, characterCandidate: "Mira", state: "knows",
            acquisition: {
                kind: "observation", characterCandidate: "Mira",
                supportGroups: [[{ messageId: src.messageId, evidenceQuote: src.text }]]
            },
            supportGroups: [[{ messageId: src.messageId, evidenceQuote: src.text }]]
        }]
    }, grounded.accepted, identity, [src], [owned(src)]);
    assert.equal(knowledge.accepted.transitions.length, 0);
    assert.equal(knowledge.rejected.length, 1);
    assert.ok(knowledge.rejected[0].reason === "knows-requires-trusted-deterministic-acquisition" ||
        knowledge.rejected[0].reason === "transition-backdates-acquisition",
        "knows transition must be rejected: " + knowledge.rejected[0].reason);
});

test("conflicting claims remain available for normal reconciliation", async () => {
    const src = source("m9", "Mira holds the key.", 0);
    const claims = [
        { id: "conflict-1", kind: "fact", text: "Mira holds the key.", certainty: "explicit", polarity: "affirmative",
          sceneKey: "s10", chapterKey: "c10",
          relation: { type: "correction", targetClaimId: "prior-1" }, supportGroups: undefined },
        { id: "conflict-2", kind: "fact", text: "Mira does not hold the key.", certainty: "explicit", polarity: "affirmative",
          sceneKey: "s11", chapterKey: "c11",
          relation: { type: "correction", targetClaimId: "prior-1" }, supportGroups: undefined }
    ];
    const result = await validateStructuredMemoryClaims(claims, [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 2, JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 0);
    assert.ok(result.accepted.some(c => c.text === "Mira holds the key."));
    assert.ok(result.accepted.some(c => c.text === "Mira does not hold the key."));
});

test("cross-chat and cross-branch references fall back to primary source provenance", async () => {
    const src = source("m10", "Mira holds the key.", 0);
    const claim = {
        id: "claim-g", kind: "fact", text: "Mira holds the key.",
        certainty: "explicit", polarity: "affirmative",
        sceneKey: "s12", chapterKey: "c12",
        relation: { type: "none", targetClaimId: null },
        supportGroups: [[{ messageId: src.messageId, sourceHash: src.sourceHash,
            chatId: "other-chat", branchId: identity.branchId }]]
    };
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    // Cross-chat references fall back to primary source provenance (forgiving behavior)
    assert.equal(result.accepted.length, 1, JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 0);
    assert.equal(result.accepted[0].supportGroups[0][0].messageId, src.messageId);
    assert.equal(result.accepted[0].supportGroups[0][0].chatId, identity.chatId);
});

test("Custom provider reasoningMode forwarding", async () => {
    let capturedPayload = null;
    const context = {
        extensionSettings: {
            connectionManager: { selectedProfile: "active-chat-profile", profiles: [] },
            fictionlab: { memoryProfileId: "custom-profile" }
        },
        saveSettingsDebounced() {}
    };
    const profile = {
        id: "custom-profile", name: "Custom", api: "custom", model: "custom-model",
        apiMap: { selected: "openai", source: "custom" },
        "custom-connection": {
            version: 1, excluded: false,
            provider: { id: "third-party/test", label: "Test" },
            settings: { custom_url: "https://example.com/v1/chat/completions", custom_model: "test-model", custom_prompt_post_processing: "" },
            auth: { mode: "none", required: false },
            credential: { mode: "none" },
            models: { mode: "discover", suggestions: [] }
        }
    };
    const service = {
        getSupportedProfiles: () => [profile],
        getProfile: () => profile,
        validateProfile: () => profile.apiMap,
        sendRequest: (_id, _prompt, _tokens, custom, payload) => {
            capturedPayload = payload;
            return Promise.resolve({ content: JSON.stringify({ claims: [] }) });
        }
    };
    const adapter = createMemoryProfileAdapter({
        getContext: () => context,
        loadService: async () => ({ ConnectionManagerRequestService: service })
    });
    await adapter.selectProfile("custom-profile");
    const sources = [{ messageId: "m1", sourceHash: "h", text: "x", chatId: identity.chatId, branchId: identity.branchId }];

    await adapter.updateGenerationSettings({ reasoningMode: "none" });
    await adapter.requestMemory({ prompt: "x", identity, sources, sourceFingerprint: "fp" });
    assert.equal(capturedPayload.additional_parameters.reasoning_effort, "none");

    await adapter.updateGenerationSettings({ reasoningMode: "low" });
    capturedPayload = null;
    await adapter.requestMemory({ prompt: "x", identity, sources, sourceFingerprint: "fp2" });
    assert.equal(capturedPayload.additional_parameters.reasoning_effort, "low");

    await adapter.updateGenerationSettings({ reasoningMode: "auto" });
    capturedPayload = null;
    await adapter.requestMemory({ prompt: "x", identity, sources, sourceFingerprint: "fp3" });
    assert.equal(capturedPayload.additional_parameters.reasoning_effort, undefined);
});

test("existing persisted memory records remain readable", async () => {
    const src = source("m11", "Mira holds the key.", 0);
    const claim = {
        id: "memory-claim:old", kind: "fact", text: "Mira holds the key.",
        subject: "Mira", subjectCandidate: "mira",
        subjectCharacterId: null, subjectAttributionStatus: "unresolved",
        subjectAttributionEvidence: [],
        attribution: {
            schemaVersion: 2, sourceSpeakers: ["Mira"], speakerCharacterIds: [],
            speakerIdentityStatuses: [], subject: "Mira", subjectCharacterId: null,
            subjectStatus: "unresolved", subjectEvidence: [],
            reportedSpeakerCharacterId: null, reportedSpeakerStatus: "unresolved",
            reportedSpeakerEvidence: [], addresseeCharacterId: null,
            addresseeStatus: "unresolved", mentionedCharacterIds: [],
            participantCharacterIds: [], participantStatus: "unresolved",
            witnessCharacterIds: []
        },
        reportedSpeakerCandidate: null, reportedSpeakerCharacterId: null,
        reportedSpeakerStatus: "unresolved", reportedSpeakerAttributionEvidence: [],
        addresseeCharacterId: null, mentionedCharacterIds: [],
        participantCharacterIds: [], participantAttributionStatus: "unresolved",
        witnessCharacterIds: [],
        sourceContentStatus: "source-attested-truth-not-established",
        certainty: "explicit", polarity: "affirmative",
        sceneKey: "scene-1", chapterKey: "chapter-1",
        relation: { type: "none", targetClaimId: null },
        firstSourceOrdinal: 0, firstSourceOffset: 0,
        supportGroups: [[{
            messageId: src.messageId, sourceHash: src.sourceHash,
            chatId: identity.chatId, branchId: identity.branchId,
            start: 0, end: src.text.length, sourceOrdinal: 0,
            sourceRole: "assistant", sourceSpeaker: "Mira",
            sourceSpeakerId: "character:simp.png",
            sourceSpeakerStatus: "unique-host-name",
            recipientId: null, evidenceQuote: src.text,
            ownerChunkId: "old-chunk",
            evidenceHash: "a".repeat(64)
        }]],
        groundingStatus: "verified"
    };
    const memory = {
        schemaVersion: 1, modelVersion: MEMORY_MODEL_VERSION,
        identity: { scopeKind: identity.scopeKind, scopeId: identity.scopeId,
            chatId: identity.chatId, branchId: identity.branchId },
        sourceFingerprint: "fp", claims: [claim], summaries: [], updatedAt: null
    };
    const { validateConversationMemory } = await import("../conversation-memory.js");
    const validation = validateConversationMemory(memory, identity);
    assert.equal(validation.valid, true, validation.errors.join("; "));
});
