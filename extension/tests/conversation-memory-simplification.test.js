import test from "node:test";
import assert from "node:assert/strict";
import {
    validateStructuredMemoryClaims, MEMORY_MODEL_VERSION
} from "../conversation-memory-structured.js";
import { IDBFactory } from "fake-indexeddb";
import { createConversationMemoryChunkWorker, MEMORY_CHUNK_PIPELINE_VERSION } from "../conversation-memory-chunk-worker.js";
import { createConversationMemoryJobStore } from "../conversation-memory-jobs.js";
import { createConversationMemoryChunkStore } from "../conversation-memory-chunk-store.js";
import { FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION } from "../storage-schema.js";
import { renderConversationMemoryMarkup } from "../conversation-memory-ui.js";
import { validateProposedKnowledgeRecords } from "../conversation-memory-knowledge.js";
import { resolveConversationMemoryIdentity, collectConversationSources, createEmptyConversationMemory } from "../conversation-memory.js";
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


test("R6 Gemini STOP response shape publishes five claims, an Attendant-unresolved claim, knowledge and summaries end-to-end", async t => {
    const indexedDB = new IDBFactory();
    const profile = {
        id: "r6-live-gemini-profile", name: "Gemini regression profile",
        api: "openai", model: "gemini-2.5-flash",
        "secret-id": "host-secret-reference",
        apiMap: { selected: "openai", source: "makersuite" }
    };
    const context = {
        chatId: "r6-live-gemini-chat", characterId: 0,
        characters: [
            { avatar: "r6-live-mira.png", name: "Mira" },
            { avatar: "r6-live-celeste.png", name: "Celeste" },
            { avatar: "r6-live-ama.png", name: "Ama" }
        ],
        chatMetadata: { integrity: "r6-live-gemini-branch" },
        extensionSettings: {
            connectionManager: { selectedProfile: "active-chat-profile", profiles: [profile] },
            fictionlab: {}
        },
        chat: [
            { mes: "Mira keeps the brass key in her coat.", is_user: false, name: "Celeste",
                extra: { fictionlabMemorySourceId: "r6-live-m1" } },
            { mes: "Mira promises to return the key before dawn.", is_user: false, name: "Ama",
                extra: { fictionlabMemorySourceId: "r6-live-m2" } },
            { mes: "Mira tells the guard that the key is hidden in the garden. " + "The guard nods. ".repeat(180), is_user: false, name: "Mira",
                extra: { fictionlabMemorySourceId: "r6-live-m3" } },
            { mes: "The Attendant carries a tray into the room.", is_user: false, name: "Mira",
                extra: { fictionlabMemorySourceId: "r6-live-m4" } },
            { mes: "Mira places the brass key beneath the blue book.", is_user: false, name: "Mira",
                extra: { fictionlabMemorySourceId: "r6-live-m5" } }
        ]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const captured = await collectConversationSources(context.chat, identity, context);
    const byId = id => ({ messageId: id });
    const providerPayload = {
        claims: [
            { id: "c1", kind: "fact", text: "Mira keeps the brass key in her coat.", subject: "Mira",
                supportGroups: [byId("r6-live-m1")] },
            { id: "c2", kind: "promise", text: "Mira promises to return the key before dawn.", subject: null,
                supportGroups: [byId("r6-live-m2")] },
            { id: "c3", kind: "event", text: "Mira tells the guard that the key is hidden in the garden.", subject: "Mira",
                supportGroups: [byId("r6-live-m3")] },
            { id: "c4", kind: "event", text: "A tray is carried into the room.", subject: "Attendant",
                supportGroups: [byId("r6-live-m4")] },
            { id: "c5", kind: "fact", text: "The brass key is placed beneath the blue book.", subject: "Mira",
                supportGroups: [byId("r6-live-m5")] }
        ],
        observations: [{
            claimId: "c3", characterCandidate: "Mira", mode: "participated",
            scope: "Mira participated in a conversation about the key's location.",
            supportGroups: [byId("r6-live-m3")]
        }],
        disclosures: [],
        knowledgeTransitions: []
    };
    let memoryCalls = 0, hierarchyCalls = 0;
    const geminiResponse = value => ({
        candidates: [{
            finishReason: "STOP",
            content: { parts: [{ text: JSON.stringify(value) }] }
        }]
    });
    const service = {
        getSupportedProfiles: () => [profile],
        getProfile: id => id === profile.id ? profile : null,
        validateProfile: () => profile.apiMap,
        sendRequest: async (_profileId, prompt) => {
            if (prompt.startsWith("Generate one grounded ")) {
                hierarchyCalls++;
                const match = prompt.match(/^Generate one grounded (scene|chapter|arc|volume) summary\./);
                const input = JSON.parse(prompt.slice(prompt.indexOf("\n") + 1));
                const ordinals = input.sourceRanges.map(range => range.sourceOrdinal);
                const attributionFor = label => {
                    const sourceRange = input.sourceRanges.find(range =>
                        range.sourceSpeaker === label && ["host-message-id", "unique-host-name", "host-active-character"].includes(range.sourceSpeakerStatus));
                    if (!sourceRange) return null;
                    const claim = input.claims.find(candidate =>
                        (candidate.supportGroups || []).flat().some(ref =>
                            ref.messageId === sourceRange.messageId && ref.sourceHash === sourceRange.sourceHash &&
                            ref.chatId === sourceRange.chatId && ref.branchId === sourceRange.branchId &&
                            ref.start === sourceRange.start && ref.end === sourceRange.end));
                    return claim ? { claimId: claim.id, speakerId: sourceRange.sourceSpeakerId,
                        speakerLabel: sourceRange.sourceSpeaker, sourceRange } : null;
                };
                const dialogueClaim = input.claims.find(candidate =>
                    (candidate.supportGroups || []).flat().some(ref => typeof ref.evidenceQuote === "string" && ref.evidenceQuote));
                const dialogueRef = dialogueClaim?.supportGroups?.flat().find(ref =>
                    typeof ref.evidenceQuote === "string" && ref.evidenceQuote);
                const speakerAttribution = [attributionFor("Celeste"), attributionFor("Ama")].filter(Boolean);
                speakerAttribution.push({ speaker: "Attendant", target: "the attendant carrying the tray" });
                return geminiResponse({
                    summary: "Celeste crosses the platform. Ama notices her arrival. The attendant blocks the way while a porter moves a trunk and the conductor rings a handbell.",
                    claimIds: input.expectedClaimIds,
                    childIds: input.expectedChildIds,
                    sourceRanges: input.sourceRanges,
                    chronology: { startOrdinal: Math.min(...ordinals), endOrdinal: Math.max(...ordinals) },
                    unresolvedThreads: ["The key's final destination remains unresolved."],
                    uncertainty: ["The attendant's identity is not established."],
                    speakerAttribution,
                    contradictions: [],
                    dialogueReferences: dialogueClaim && dialogueRef ? [{
                        claimId: dialogueClaim.id, quote: dialogueRef.evidenceQuote,
                        sourceRange: input.sourceRanges.find(range =>
                            range.messageId === dialogueRef.messageId && range.sourceHash === dialogueRef.sourceHash &&
                            range.start === dialogueRef.start && range.end === dialogueRef.end)
                    }] : []
                });
            }
            memoryCalls++;
            return geminiResponse(providerPayload);
        }
    };
    const adapter = createMemoryProfileAdapter({
        getContext: () => context,
        loadService: async () => ({ ConnectionManagerRequestService: service })
    });
    await adapter.selectProfile(profile.id);
    const jobs = createConversationMemoryJobStore({ indexedDB });
    const chunkStore = createConversationMemoryChunkStore({ indexedDB });
    await jobs.enqueue(identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint,
        pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION
    });
    let memoryResponse = null;
    const worker = createConversationMemoryChunkWorker({
        getContext: () => context,
        store: {
            async read() { return { status: "missing", record: null }; },
            async readLedger() { return { status: "missing", record: null }; }
        },
        jobs, chunkStore,
        profileAdapter: {
            getSelection: () => adapter.getSelection(),
            requestMemory: async args => {
                memoryResponse = await adapter.requestMemory(args);
                return memoryResponse;
            },
            requestHierarchy: args => adapter.requestHierarchy(args)
        },
        concurrency: 1, leaseMs: 60000, timeoutMs: 30000
    });
    t.after(() => worker.stop());

    await worker.wake(identity);
    await worker.flush();

    const status = await worker.getStatus(identity);
    assert.equal(status.state, "completed", JSON.stringify(status));
    assert.equal(memoryCalls, 1, "the Gemini STOP memory response must be parsed once");
    assert.equal(hierarchyCalls, 2, "scene and chapter hierarchy responses must pass through the production adapter");
    assert.equal(memoryResponse.status, "success");
    assert.equal(memoryResponse.claims.length, 5);
    assert.equal(memoryResponse.knowledge.observations.length, 1);
    assert.equal(memoryResponse.extractionPartial, undefined);
    assert.equal(memoryResponse.extractionSkipped, undefined);
    const listedJobs = await jobs.list(identity);
    assert.equal(listedJobs.status, "valid");
    assert.equal(listedJobs.jobs[0].status, "completed");

    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Could not open regression database."));
    });
    const record = await new Promise((resolve, reject) => {
        const request = db.transaction("conversationMemories", "readonly")
            .objectStore("conversationMemories").get(identity.storageKey);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error("Could not read published memory."));
    });
    db.close();

    assert.ok(record?.memory, "the worker must publish a durable memory envelope");
    assert.equal(record.memory.claims.length, 5, "all five usable claims must publish");
    assert.ok(record.memory.summaries.length > 0, "deterministic summaries must publish with the claims");
    const narrativeHierarchy = record.memory.summaries.find(item =>
        item.modelVersion === MEMORY_MODEL_VERSION && item.summary.includes("porter") &&
        item.summary.includes("conductor"));
    assert.ok(narrativeHierarchy, "the narrative hierarchy must publish without the unsupported Attendant attribution");
    assert.match(narrativeHierarchy.summary, /attendant/i);
    assert.match(narrativeHierarchy.summary, /porter/i);
    assert.match(narrativeHierarchy.summary, /conductor/i);
    assert.ok(narrativeHierarchy.unresolvedThreads.includes("The key's final destination remains unresolved."));
    assert.ok(narrativeHierarchy.dialogueReferences.length > 0);
    assert.deepEqual(new Set(narrativeHierarchy.speakerAttribution.map(item => item.speakerLabel)),
        new Set(["Celeste", "Ama"]));
    assert.ok(narrativeHierarchy.speakerAttribution.every(item =>
        item.speakerId && item.sourceRange && ["host-message-id", "unique-host-name", "host-active-character"].includes(item.sourceRange.sourceSpeakerStatus)));
    assert.ok(narrativeHierarchy.speakerAttribution.every(item => item.speakerLabel !== "Attendant"));
    const c4 = record.memory.claims.find(claim => claim.text === "A tray is carried into the room.");
    assert.ok(c4, "c4 must not be dropped because its subject is a generic background role");
    assert.equal(c4.subjectCandidate, "Attendant");
    assert.equal(c4.subject, null);
    assert.equal(c4.subjectCharacterId, null);
    assert.equal(c4.subjectAttributionStatus, "not-named-in-claim");
    const c2 = record.memory.claims.find(claim => claim.text === "Mira promises to return the key before dawn.");
    assert.equal(c2.subject, null);
    assert.equal(c2.subjectAttributionStatus, "unresolved");
    const c5 = record.memory.claims.find(claim => claim.text === "The brass key is placed beneath the blue book.");
    assert.equal(c5.subject, null);
    assert.equal(c5.subjectCharacterId, null);
    assert.equal(c5.subjectAttributionStatus, "not-named-in-claim");
    const c3 = record.memory.claims.find(claim => claim.text ===
        "Mira tells the guard that the key is hidden in the garden.");
    assert.ok(c3, "c3 must survive normalization");
    const observation = record.memory.knowledgePlane?.observations?.find(item => item.claimId === c3.id);
    assert.ok(observation, "the messageId-only c3 observation must publish");
    assert.ok(observation.supportGroups[0][0].evidenceQuote.length > 2000,
        "message-ID-only evidence must retain the complete bounded owned range for long messages");
    assert.equal(observation.admissionStatus, "source-grounded-review-required");
    assert.equal(observation.characterId, "character:r6-live-mira.png");
});

test("execution UI renders sanitized statusError and diagnostic.detail when message is absent", () => {
    const memory = createEmptyConversationMemory(identity);
    const html = renderConversationMemoryMarkup({
        status: "ready", memory, identity, sources: [], profileSupported: true,
        execution: {
            state: "failed", error: "invalid-response", errorCode: "invalid-response",
            statusError: null,
            diagnostic: { code: "invalid-response", detail: "Structured claim attribution mismatch: subjectStatus." }
        }
    });
    assert.match(html, /Structured claim attribution mismatch: subjectStatus/);
});


test("job store persists only bounded, credential-redacted diagnostic messages", async () => {
    const indexedDB = new IDBFactory();
    const jobs = createConversationMemoryJobStore({ indexedDB });
    const sourceFingerprint = "diagnostic-regression-fingerprint";
    await jobs.enqueue(identity, {
        kind: "extract", sourceFingerprint, pipelineVersion: "diagnostic-regression"
    });
    const claimed = await jobs.claimNext(identity, {
        owner: "diagnostic-regression", leaseMs: 60000,
        kind: "extract", pipelineVersion: "diagnostic-regression"
    });
    assert.equal(claimed.status, "claimed");
    const raw = "Durable validation failure. Bearer very-secret-token. " + "detail ".repeat(60);
    await jobs.fail(identity, claimed.job.jobId, claimed.job.leaseToken, "invalid-response", {
        retryable: false, diagnosticMessage: raw
    });
    const listed = await jobs.list(identity);
    assert.equal(listed.status, "valid", "the persisted diagnostic must satisfy the job schema");
    const message = listed.jobs[0].lastErrorMessage;
    assert.match(message, /Bearer \[redacted\]/);
    assert.doesNotMatch(message, /very-secret-token/);
    assert.ok(message.length <= 220);
});
