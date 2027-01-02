import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { resolveConversationMemoryIdentity, createEmptyConversationMemory, collectConversationSources } from "../conversation-memory.js";
import { createConversationMemoryStore } from "../conversation-memory-store.js";
import { retrieveConversationMemory } from "../conversation-memory-retrieval.js";
import { verifyAuthoritativeErasureLedgerRevision } from "../conversation-memory-store.js";
import { createProductionGenerationOnReady } from "../index.js";
import { createPlaythroughState } from "../playthrough-state.js";
import { sha256Hex } from "../runtime-contract.js";
import { MEMORY_MODEL_VERSION } from "../conversation-memory-structured.js";

const FakeIndexedDB = IDBFactory;
const fingerprint = "a".repeat(64);

// Provide a minimal browser global so index.js's getContext()/getExtensionSettings() work in Node.
globalThis.window = { SillyTavern: { getContext: () => ({}) } };
// A single shared IndexedDB instance for the whole file. The production store
// singleton (conversation-memory-store.js) binds to globalThis.indexedDB on first
// use, so resetting it per test would leave a stale store bound to an old DB.
globalThis.indexedDB = new FakeIndexedDB();

function txDone(tx) {
    return new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = tx.onerror = () => reject(tx.error || new Error("transaction failed.")); });
}

function contextFor(chatId, chat = []) {
    return {
        chatId, characterAvatar: `${chatId}.png`,
        chatMetadata: { integrity: `${chatId}-branch` },
        chat
    };
}

function message(text, isUser, id) {
    return { mes: text, is_user: isUser, extra: { fictionlabMemorySourceId: id } };
}

async function setupStore(chatId, chat = []) {
    const context = contextFor(chatId, chat);
    const identity = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(structuredClone(context.chat), identity, context);
    const store = createConversationMemoryStore({ indexedDB: globalThis.indexedDB });
    await store.openDatabase();
    return { context, identity, store, collected };
}

// Builds a claim that passes validateConversationMemory, grounded in the first source.
async function validClaim(id, text, identity, source, firstSourceOrdinal = 0, kind = "event") {
    return {
        id, kind, text, modelVersion: MEMORY_MODEL_VERSION, certainty: "explicit", polarity: "affirmative",
        sceneKey: "scene-1", chapterKey: "chapter-1", arcKey: null, volumeKey: null,
        groupingStatus: "model-proposed", subject: null, subjectCandidate: null, subjectCharacterId: null,
        subjectAttributionStatus: "unresolved", subjectAttributionEvidence: [],
        reportedSpeaker: null, reportedSpeakerCandidate: null, reportedSpeakerCharacterId: null,
        reportedSpeakerStatus: "unresolved", reportedSpeakerAttributionEvidence: [],
        addresseeCharacterId: null, mentionedCharacterIds: [], participantCharacterIds: [],
        participantAttributionStatus: "unresolved", witnessCharacterIds: [],
        eventTime: null, temporalQualifier: null,
        relation: { type: "none", targetClaimId: null },
        firstSourceOrdinal, firstSourceOffset: 0,
        groundingStatus: "manual", sourceContentStatus: "source-attested-truth-not-established",
        attribution: {
            schemaVersion: 2, sourceSpeakers: [], speakerCharacterIds: [], speakerIdentityStatuses: [],
            subject: null, subjectCharacterId: null, subjectStatus: "unresolved", subjectEvidence: [],
            reportedSpeakerCharacterId: null, reportedSpeakerStatus: "unresolved", reportedSpeakerEvidence: [],
            addresseeCharacterId: null, addresseeStatus: "unresolved", mentionedCharacterIds: [],
            participantCharacterIds: [], participantStatus: "unresolved", witnessCharacterIds: []
        },
        supportGroups: [[{
            messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: identity.chatId, branchId: identity.branchId,
            start: 0, end: source.text.length, sourceOrdinal: firstSourceOrdinal,
            sourceRole: source.role, sourceSpeaker: source.speaker || "",
            sourceSpeakerId: source.speakerId ?? null,
            sourceSpeakerStatus: source.speakerStatus || "unresolved-host-identity",
            recipientId: source.recipientId ?? null, evidenceQuote: source.text,
            ownerChunkId: "chunk", evidenceHash: await sha256Hex(source.text)
        }]]
    };
}

async function seedMemory(store, identity, collected, claims = []) {
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = collected.sourceFingerprint;
    memory.modelVersion = MEMORY_MODEL_VERSION;
    memory.claims = claims;
    await store.write(identity, memory, 0);
    return memory;
}

test("Part 4: verifyAuthoritativeErasureLedgerRevision is stable when ledger keys are reordered", async () => {
    const { identity, store } = await setupStore("canon-chat");
    const idFields = {
        storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
        scopeId: identity.scopeId, chatId: identity.chatId, branchId: identity.branchId
    };
    const db = await store.openDatabase();
    const ledger = { ...idFields, schemaVersion: 1, revision: 1, tombstones: [], updatedAt: null };
    const tx = db.transaction("memoryErasureLedger", "readwrite");
    tx.objectStore("memoryErasureLedger").put(ledger);
    await txDone(tx);
    // Same logical ledger, different property insertion order.
    const reordered = { tombstones: [], revision: 1, schemaVersion: 1, updatedAt: null, ...idFields };
    const result = await verifyAuthoritativeErasureLedgerRevision(identity, reordered);
    assert.equal(result.status, "stable");
    assert.equal(result.revision, 1);
});

test("Part 4: store.read cache returns a clone on repeat reads and invalidates after write", async () => {
    const { identity, store, collected } = await setupStore("cache-chat", [message("first turn", true, "msg-0")]);
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = collected.sourceFingerprint;
    memory.modelVersion = MEMORY_MODEL_VERSION;
    await store.write(identity, memory, 0);

    const first = await store.read(identity);
    assert.equal(first.status, "valid");
    // Repeat read returns a clone: mutating it must not affect the cached state.
    first.record.memory.claims.push({ id: "mutated", kind: "fact", text: "x", modelVersion: MEMORY_MODEL_VERSION });
    const second = await store.read(identity);
    assert.equal(second.status, "valid");
    assert.equal(second.record.memory.claims.length, 0);

    // write() invalidates the cache: a subsequent write with a new revision must be reflected.
    const updatedClaims = [await validClaim("claim-1", "a persisted claim", identity, collected.sources[0], 0)];
    const updated = createEmptyConversationMemory(identity);
    updated.sourceFingerprint = collected.sourceFingerprint;
    updated.modelVersion = MEMORY_MODEL_VERSION;
    updated.claims = updatedClaims;
    await store.write(identity, updated, 1);
    const third = await store.read(identity);
    assert.equal(third.status, "valid");
    assert.equal(third.record.revision, 2);
    assert.equal(third.record.memory.claims.length, 1);
    assert.equal(third.record.memory.claims[0].text, "a persisted claim");
});

test("Part 4: store.read cache invalidates after eraseClaims", async () => {
    const { identity, store, collected } = await setupStore("erase-cache-chat", [message("first turn", true, "msg-0")]);
    await seedMemory(store, identity, collected, [await validClaim("claim-keep", "kept claim", identity, collected.sources[0], 0)]);

    // Prime the cache.
    const first = await store.read(identity);
    assert.equal(first.status, "valid");
    assert.equal(first.record.memory.claims.length, 1);

    // eraseClaims with no targets calls readCacheInvalidate() but mutates nothing.
    const erased = await store.eraseClaims(identity, []);
    assert.equal(erased.status, "nothing-to-erase");

    // Now write a new revision: eraseClaims already cleared the cache, so the write's
    // invalidation plus the new revision must be observed on the next read.
    const updated = createEmptyConversationMemory(identity);
    updated.sourceFingerprint = collected.sourceFingerprint;
    updated.modelVersion = MEMORY_MODEL_VERSION;
    updated.claims = [
        await validClaim("claim-keep", "kept claim", identity, collected.sources[0], 0),
        await validClaim("claim-new", "newly added claim", identity, collected.sources[0], 0)
    ];
    await store.write(identity, updated, 1);
    const after = await store.read(identity);
    assert.equal(after.status, "valid");
    assert.equal(after.record.memory.claims.length, 2);
    assert.ok(after.record.memory.claims.some(c => c.id === "claim-new"));
});

test("Part 4: retrieval excludes claims inside the recent window", async () => {
    const { identity, collected } = await setupStore("recent-window-chat", [message("first turn", true, "msg-0")]);
    const source = collected.sources[0];
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = collected.sourceFingerprint;
    memory.modelVersion = MEMORY_MODEL_VERSION;
    memory.claims = [
        await validClaim("old-claim", "an old event", identity, source, 0),
        await validClaim("recent-claim", "a recent event", identity, source, 5)
    ];
    const options = {
        identity, sourceFingerprint: collected.sourceFingerprint,
        erasureLedger: { storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
            scopeId: identity.scopeId, chatId: identity.chatId, branchId: identity.branchId,
            schemaVersion: 1, revision: 0, tombstones: [], updatedAt: null },
        excludeSourceOrdinalsAtOrAfter: 3
    };
    const result = await retrieveConversationMemory(memory, {
        mode: "world", claimIds: ["old-claim", "recent-claim"]
    }, options);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.claims.map(c => c.claimId), ["old-claim"]);
    assert.ok(!result.claims.some(c => c.claimId === "recent-claim"));
});

test("Part 4: retrieval defaults unchanged when excludeSourceOrdinalsAtOrAfter omitted", async () => {
    const { identity, collected } = await setupStore("default-chat", [message("first turn", true, "msg-0")]);
    const source = collected.sources[0];
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = collected.sourceFingerprint;
    memory.modelVersion = MEMORY_MODEL_VERSION;
    memory.claims = [await validClaim("claim-a", "claim a", identity, source, 0)];
    const options = {
        identity, sourceFingerprint: collected.sourceFingerprint,
        erasureLedger: { storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
            scopeId: identity.scopeId, chatId: identity.chatId, branchId: identity.branchId,
            schemaVersion: 1, revision: 0, tombstones: [], updatedAt: null }
    };
    const result = await retrieveConversationMemory(memory, { claimIds: ["claim-a"] }, options);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.claims.map(c => c.claimId), ["claim-a"]);
});

test("Part 4: stock ST path makes 0 requestCompaction calls and injects additive memory with scan:false", async () => {
    const chat = [];
    for (let i = 0; i < 10; i++) {
        chat.push(message(`turn ${i} content here`, i % 2 === 0, `msg-${i}`));
    }
    const context = contextFor("stock-chat", chat);
    const identity = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(structuredClone(context.chat), identity, context);

    let compactionCalls = 0;
    let capturedSections = null;
    const blueprint = { id: "stock", sourceFingerprint: "sha256:stock", lorePieces: [
        { id: "hero", type: "character", name: "Hero" }
    ] };

    const onReady = createProductionGenerationOnReady({
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ dateExtractor: null, dateTriggerMap: {}, scanDepth: 12 }),
        loadChatState: async () => ({
            state: Object.assign(createPlaythroughState(blueprint, "stock-chat"), {
                currentLocation: "Village", activeCharacterIds: ["hero"]
            }),
            status: "ok"
        }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        applyProviderTokenBudget: async () => ({ sections: [] }),
        injectPromptAndCommit: (setPrompt, sections) => { capturedSections = sections; return true; },
        renderStatus: () => {},
        conversationMemoryStore: {
            read: async () => ({
                status: "valid",
                record: {
                    memory: {
                        sourceFingerprint: collected.sourceFingerprint,
                        claims: [],
                        summaries: [{
                            id: "summary-ch-1", kind: "chapter", title: "The Arrival",
                            text: "The hero arrived in the village.",
                            location: "Village", namedCharacters: ["Hero"],
                            sourceRanges: [{
                                messageId: collected.sources[0].messageId, sourceHash: collected.sources[0].sourceHash,
                                chatId: identity.chatId, branchId: identity.branchId,
                                start: 0, end: 5, sourceOrdinal: 0
                            }],
                            claimIds: [], revision: 1,
                            createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
                            contentHash: "x"
                        }]
                    }
                }
            }),
            readLedger: async () => ({ status: "missing" })
        },
        conversationMemoryProfileAdapter: {
            requestCompaction: async () => { compactionCalls++; throw new Error("must not be called"); }
        },
        hostGenerationDispatchCapability: { available: false, reason: "host-generation-dispatch-contract-missing" }
    });

    const request = {
        isCurrent: () => true, ownsChat: () => true, signal: { aborted: false },
        reject: () => {}, runPromptRegistration: async (cb) => cb()
    };
    await onReady(blueprint, context, context.chat, 4096, () => {}, "normal", request);

    assert.equal(compactionCalls, 0, "requestCompaction must not be called on stock SillyTavern");
    assert.ok(capturedSections, "sections should be captured");
    const memSection = capturedSections.find(s => s.id === "conversationMemory");
    assert.ok(memSection, "conversationMemory section should be pushed");
    assert.equal(memSection.scan, false, "scan must be false so memory never re-triggers lore");
    assert.ok(memSection.content.includes("[Story Memory"), "memory header should be present");
    assert.ok(memSection.content.includes("The Arrival"), "chapter summary should be included");
    assert.ok(memSection.tokenAccounting, "tokenAccounting should be present");
    assert.ok(memSection.tokenAccounting.tokens >= 0);
});

test("Part 4: stock ST path excludes recent-window claims and includes open threads/promises", async () => {
    const chat = [];
    for (let i = 0; i < 10; i++) {
        chat.push(message(`turn ${i} content here`, i % 2 === 0, `msg-${i}`));
    }
    const context = contextFor("thread-chat", chat);
    const identity = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(structuredClone(context.chat), identity, context);
    const source = collected.sources[0];
    const cutoffOrdinal = Math.max(0, collected.sources.length - 8); // = 2

    let capturedSections = null;
    const blueprint = { id: "thread", sourceFingerprint: "sha256:thread", lorePieces: [
        { id: "hero", type: "character", name: "Hero" }
    ] };

    const onReady = createProductionGenerationOnReady({
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ dateExtractor: null, dateTriggerMap: {}, scanDepth: 12 }),
        loadChatState: async () => ({
            state: Object.assign(createPlaythroughState(blueprint, "thread-chat"), {
                currentLocation: "Village", activeCharacterIds: ["hero"]
            }),
            status: "ok"
        }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        applyProviderTokenBudget: async () => ({ sections: [] }),
        injectPromptAndCommit: (setPrompt, sections) => { capturedSections = sections; return true; },
        renderStatus: () => {},
        conversationMemoryStore: {
            read: async () => ({
                status: "valid",
                record: {
                    memory: {
                        sourceFingerprint: collected.sourceFingerprint,
                        claims: [
                            // Old promise (ordinal 0 < cutoffOrdinal 2) -> must be included.
                            await validClaim("old-promise", "an old promise", identity, source, 0, "promise"),
                            // Recent claim (ordinal 5 >= cutoffOrdinal 2) -> must be excluded.
                            await validClaim("recent-claim", "a recent claim", identity, source, 5)
                        ],
                        summaries: []
                    }
                }
            }),
            readLedger: async () => ({ status: "missing" })
        },
        conversationMemoryProfileAdapter: {},
        hostGenerationDispatchCapability: { available: false, reason: "no-dispatch" }
    });

    const request = {
        isCurrent: () => true, ownsChat: () => true, signal: { aborted: false },
        reject: () => {}, runPromptRegistration: async (cb) => cb()
    };
    await onReady(blueprint, context, context.chat, 4096, () => {}, "normal", request);

    const memSection = capturedSections.find(s => s.id === "conversationMemory");
    assert.ok(memSection, "conversationMemory section should be pushed");
    assert.equal(memSection.scan, false);
    assert.ok(memSection.content.includes("old promise"), "old promise (before cutoff) should be included");
    assert.ok(!memSection.content.includes("recent claim"), "recent claim (inside window) must not be injected");
});

test("Part 4: stock ST path pushes no memory section when there is nothing to inject", async () => {
    const chat = [];
    for (let i = 0; i < 10; i++) {
        chat.push(message(`turn ${i} content here`, i % 2 === 0, `msg-${i}`));
    }
    const context = contextFor("budget-chat", chat);
    const identity = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(structuredClone(context.chat), identity, context);

    let capturedSections = null;
    const blueprint = { id: "budget", sourceFingerprint: "sha256:budget", lorePieces: [] };

    const onReady = createProductionGenerationOnReady({
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ dateExtractor: null, dateTriggerMap: {}, scanDepth: 12 }),
        loadChatState: async () => ({ state: createPlaythroughState(blueprint, "budget-chat"), status: "ok" }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        applyProviderTokenBudget: async () => ({ sections: [] }),
        injectPromptAndCommit: (setPrompt, sections) => { capturedSections = sections; return true; },
        renderStatus: () => {},
        conversationMemoryStore: {
            read: async () => ({
                status: "valid",
                record: { memory: { sourceFingerprint: collected.sourceFingerprint, claims: [], summaries: [] } }
            }),
            readLedger: async () => ({ status: "missing" })
        },
        conversationMemoryProfileAdapter: {},
        hostGenerationDispatchCapability: { available: false, reason: "no-dispatch" }
    });

    const request = {
        isCurrent: () => true, ownsChat: () => true, signal: { aborted: false },
        reject: () => {}, runPromptRegistration: async (cb) => cb()
    };
    await onReady(blueprint, context, context.chat, 4096, () => {}, "normal", request);

    const memSection = capturedSections.find(s => s.id === "conversationMemory");
    assert.equal(memSection, undefined, "no memory section should be pushed when there is nothing to inject");
});
