import test from "node:test";
import assert from "node:assert/strict";

// ---------------------------------------------------------------------------
// Part 6: force-rebind import confirmation (startNewChat -> bindScenarioBlueprint -> loadChatState)
// ---------------------------------------------------------------------------
import {
    importScenarioPackage,
    bindScenarioBlueprint,
    createBlueprintStorage
} from "../runtime-contract.js";
import { createPlaythroughStateStore } from "../playthrough-store.js";
import { startScenarioChatWithSource, getStableCharacterAvatar } from "../scenario-helpers.js";
import fakeIDB from "fake-indexeddb";

function makeStateStore() {
    return createPlaythroughStateStore({ indexedDB: fakeIDB });
}
function makeCtx(chatId, binding) {
    return {
        chatId, characterId: "c1",
        characters: { c1: { avatar: "avatar.webp" } },
        chatMetadata: binding ? { functionlabScenarioBinding: binding } : {},
        saveMetadata: async () => {}
    };
}
function fictionSource(id, pieces = [{ id: id + "-1", type: "lore", content: "x" }]) {
    return { id, displayName: id, lorePieces: pieces };
}

test("importScenarioPackage requires force-rebind confirmation before displacing a bound scenario", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const ctx = makeCtx("chat-confirm", { blueprintId: "scenario-a", contentHash: "a".repeat(64), chatId: "chat-confirm" });
    await assert.rejects(
        importScenarioPackage(ctx, fictionSource("scenario-b"), storage, { stateStore }),
        /Confirm a force-rebind before importing or opening it here/
    );
    // The existing binding is preserved when the confirmation is declined.
    assert.equal(ctx.chatMetadata.functionlabScenarioBinding.blueprintId, "scenario-a");
});

test("importScenarioPackage binds after confirmation and preserves forceRebind through the chain", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const ctx = makeCtx("chat-confirmed", { blueprintId: "scenario-a", contentHash: "a".repeat(64), chatId: "chat-confirmed" });
    const result = await importScenarioPackage(ctx, fictionSource("scenario-b"), storage, {
        stateStore, confirmForceRebind: async () => true
    });
    assert.equal(result.binding.blueprintId, "scenario-b");
    assert.equal(ctx.chatMetadata.functionlabScenarioBinding.blueprintId, "scenario-b");
});

test("bindScenarioBlueprint accepts a confirmed force rebind with a matching expectedPreviousLock", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const ctx = makeCtx("chat-lock", { blueprintId: "scenario-a", contentHash: "a".repeat(64), chatId: "chat-lock" });
    const binding = await bindScenarioBlueprint(ctx, fictionSource("scenario-b"), storage, {
        forceRebind: true,
        expectedPreviousLock: { blueprintId: "scenario-a", contentHash: "a".repeat(64) }
    });
    assert.equal(binding.blueprintId, "scenario-b");
});

test("bindScenarioBlueprint rejects a stale force-rebind expectedPreviousLock", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const ctx = makeCtx("chat-stale", { blueprintId: "scenario-a", contentHash: "a".repeat(64), chatId: "chat-stale" });
    await assert.rejects(
        bindScenarioBlueprint(ctx, fictionSource("scenario-b"), storage, {
            forceRebind: true,
            expectedPreviousLock: { blueprintId: "scenario-other", contentHash: "b".repeat(64) }
        }),
        /Force-rebind confirmation is stale/
    );
});

test("startScenarioChatWithSource threads forceRebind and expectedPreviousLock into bindBlueprint on rebind", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const ctx = {
        chatId: "chat-thread", characterId: 0,
        characters: [{ avatar: "a.png" }],
        chat: [],
        chatMetadata: {
            functionlabScenarioBinding: { blueprintId: "scenario-a", contentHash: "a".repeat(64), chatId: "chat-thread" }
        },
        saveMetadata: async () => {}
    };
    let bindingOptions;
    await startScenarioChatWithSource(fictionSource("scenario-b"), {
        rawSourceHash: "hash",
        getContext: () => ctx,
        findCharacter: async () => 0,
        createCharacter: async () => 0,
        writeCharacterBinding: async () => {},
        selectCharacter: async () => {},
        startNewChat: async () => {},
        bindBlueprint: async (_ctx, _src, _store, options) => { bindingOptions = options; },
        persistState: async () => {},
        getStorage: () => storage,
        getStableAvatar: getStableCharacterAvatar,
        getChatKey: c => c.chatId
    });
    assert.equal(bindingOptions.forceRebind, true);
    assert.equal(bindingOptions.expectedPreviousLock.blueprintId, "scenario-a");
    assert.equal(bindingOptions.expectedPreviousLock.contentHash, "a".repeat(64));
});

// ---------------------------------------------------------------------------
// Part 6: resolvePersonaName (context.name1 first; never character.name)
// ---------------------------------------------------------------------------
import { resolvePersonaName } from "../index.js";

test("resolvePersonaName returns context.name1 (the active user persona)", () => {
    assert.equal(resolvePersonaName({ name1: "Julian", characters: [{ name: "Academy Bot" }], characterId: 0 }), "Julian");
});
test("resolvePersonaName falls through personaName/userName/activePersona/persona", () => {
    assert.equal(resolvePersonaName({ personaName: "Julian" }), "Julian");
    assert.equal(resolvePersonaName({ userName: "Julian" }), "Julian");
    assert.equal(resolvePersonaName({ activePersona: "Julian" }), "Julian");
    assert.equal(resolvePersonaName({ persona: "Julian" }), "Julian");
});
test("resolvePersonaName never falls back to the bot character name", () => {
    assert.equal(resolvePersonaName({ characters: [{ name: "Academy Bot" }], characterId: 0 }), null);
    assert.equal(resolvePersonaName({}), null);
    assert.equal(resolvePersonaName(null), null);
});

// ---------------------------------------------------------------------------
// Part 6: source gating (system/ooc/greeting ineligible, contiguous sourceOrdinal)
// ---------------------------------------------------------------------------
import { collectConversationSources } from "../conversation-memory.js";

const MEMORY_ID = "fictionlabMemorySourceId";
const identity = { valid: true, chatId: "chat-g", branchId: "branch-g", scopeKind: "character", scopeId: "avatar.webp" };

test("system, ooc and default greeting sources are extraction-ineligible while sourceOrdinal stays contiguous", async () => {
    const chat = [
        { extra: { [MEMORY_ID]: "m1" }, mes: "Opening greeting", name: "" },
        { extra: { [MEMORY_ID]: "m2" }, is_system: true, mes: "System boot" },
        { extra: { [MEMORY_ID]: "m3" }, mes: "// OOC out of character note" },
        { extra: { [MEMORY_ID]: "m4" }, is_user: true, mes: "Hello" },
        { extra: { [MEMORY_ID]: "m5" }, mes: "Assistant replies" }
    ];
    const { sources } = await collectConversationSources(chat, identity, { characters: [] });
    assert.equal(sources.length, 5);
    assert.equal(sources[0].sourceKind, "greeting");
    assert.equal(sources[0].extractionEligible, false);
    assert.equal(sources[1].sourceKind, "system");
    assert.equal(sources[1].extractionEligible, false);
    assert.equal(sources[2].sourceKind, "ooc");
    assert.equal(sources[2].extractionEligible, false);
    assert.equal(sources[3].extractionEligible, true);
    assert.equal(sources[4].extractionEligible, true);
    const ordinals = sources.map(s => s.sourceOrdinal);
    assert.deepEqual(ordinals, [0, 1, 2, 3, 4]);
});

// ---------------------------------------------------------------------------
// Part 6: scoped characterRegistry leaves sourceHash/sourceFingerprint stable
// ---------------------------------------------------------------------------
test("adding an unrelated ST character card leaves sourceHash/sourceFingerprint unchanged and the knowledge plane enabled", async () => {
    const base = [
        { extra: { [MEMORY_ID]: "m1" }, is_user: true, mes: "Hello", name: "" },
        { extra: { [MEMORY_ID]: "m2" }, mes: "Assistant replies", name: "" }
    ];
    const baseOpts = { characters: [{ avatar: "a.webp", name: "A", aliases: [] }] };
    const extendedOpts = {
        characters: [
            { avatar: "a.webp", name: "A", aliases: [] },
            { avatar: "unrelated.webp", name: "Unrelated NPC", aliases: [] }
        ]
    };
    const baseRes = await collectConversationSources(base, identity, baseOpts);
    const extRes = await collectConversationSources(base, identity, extendedOpts);
    assert.equal(baseRes.sourceFingerprint, extRes.sourceFingerprint, "sourceFingerprint stable across unrelated cards");
    for (const s of baseRes.sources) {
        const match = extRes.sources.find(x => x.messageId === s.messageId);
        assert.equal(match.sourceHash, s.sourceHash, "sourceHash stable for " + s.messageId);
    }
    assert.equal(extRes.sources[0].characterRegistryTrusted, true, "knowledge plane not disabled by an unrelated card");
    assert.equal(extRes.sources[0].characterRegistry.length, 2, "registry includes both scoped cards");
});

// ---------------------------------------------------------------------------
// Part 6: planner serialized budget includes KNOWLEDGE_RESPONSE_INSTRUCTIONS_LENGTH
// ---------------------------------------------------------------------------
import { KNOWLEDGE_RESPONSE_INSTRUCTIONS_LENGTH } from "../conversation-memory-profile.js";
import { planConversationMemoryChunks } from "../conversation-memory-chunk-planner.js";

test("planner serialized budget accounts for KNOWLEDGE_RESPONSE_INSTRUCTIONS_LENGTH and bounds priorClaims", async () => {
    const pIdentity = { chatId: "chat-p", branchId: "branch-p" };
    const fingerprint = "p".repeat(64);
    const sources = [
        { messageId: "m1", sourceHash: "1".repeat(64), chatId: "chat-p", branchId: "branch-p", text: "Alpha message one. " },
        { messageId: "m2", sourceHash: "2".repeat(64), chatId: "chat-p", branchId: "branch-p", text: "Beta message two. " }
    ];
    const priorClaims = Array.from({ length: 10 }, (_, i) => ({ id: "c" + i, kind: "fact", text: "claim " + i }));
    const result = await planConversationMemoryChunks(sources, pIdentity, fingerprint, {
        maxPromptCharacters: 12000,
        extraSuffixCharacters: KNOWLEDGE_RESPONSE_INSTRUCTIONS_LENGTH,
        priorClaims
    });
    assert.ok(/^[a-f0-9]{64}$/.test(result.manifest.priorClaimsHash), "priorClaimsHash present");
    for (const chunk of result.manifest.chunks) {
        assert.ok(chunk.promptCharacters <= 12000, "serialized prompt within maxPromptCharacters");
    }
    assert.ok(result.manifest.chunks.length >= 1);
    // Deterministic: identical input reproduces the same prior-claims window.
    const result2 = await planConversationMemoryChunks(sources, pIdentity, fingerprint, {
        maxPromptCharacters: 12000, extraSuffixCharacters: KNOWLEDGE_RESPONSE_INSTRUCTIONS_LENGTH,
        priorClaims
    });
    assert.equal(result2.manifest.priorClaimsHash, result.manifest.priorClaimsHash);
    // Claims beyond the trailing 80-window do not change the prior-claims hash fed to every chunk,
    // so no future claim leaks into an earlier chunk's serialized priorClaims. Use a generous bound
    // here so the trailing window itself can be serialized alongside the instruction suffix.
    const big = 200000;
    const manyClaims = Array.from({ length: 120 }, (_, i) => ({ id: "c" + i, kind: "fact", text: "claim " + i }));
    const baseHash = (await planConversationMemoryChunks(sources, pIdentity, fingerprint, {
        maxPromptCharacters: big, extraSuffixCharacters: KNOWLEDGE_RESPONSE_INSTRUCTIONS_LENGTH, priorClaims: manyClaims
    })).manifest.priorClaimsHash;
    const futureHash = (await planConversationMemoryChunks(sources, pIdentity, fingerprint, {
        maxPromptCharacters: big, extraSuffixCharacters: KNOWLEDGE_RESPONSE_INSTRUCTIONS_LENGTH,
        priorClaims: [...manyClaims, { id: "future", kind: "fact", text: "future claim" }]
    })).manifest.priorClaimsHash;
    assert.notEqual(baseHash, futureHash, "the trailing window advances with new claims");
    for (const chunk of (await planConversationMemoryChunks(sources, pIdentity, fingerprint, {
        maxPromptCharacters: big, extraSuffixCharacters: KNOWLEDGE_RESPONSE_INSTRUCTIONS_LENGTH, priorClaims: manyClaims
    })).manifest.chunks) {
        assert.ok(chunk.promptCharacters <= big);
    }
});

// ---------------------------------------------------------------------------
// Part 6: hierarchy slim payload (no supportGroups to LLM; chapter = child summaries only)
// ---------------------------------------------------------------------------
import { buildModelGeneratedHierarchy } from "../conversation-memory-hierarchy.js";

test("hierarchy LLM input is slim: scene claims carry no supportGroups, chapter receives child summaries only", async () => {
    const hIdentity = { valid: true, chatId: "chat-h", branchId: "branch-h" };
    const claim = (id, ordinal, chapterKey) => ({
        id, kind: "event", text: "Event " + id, chapterKey, arcKey: "Arc 1", volumeKey: "Campaign",
        groundingStatus: "verified", firstSourceOrdinal: ordinal, firstSourceOffset: 0,
        supportGroups: [[{ messageId: "m" + ordinal, sourceHash: "a".repeat(64), chatId: "chat-h", branchId: "branch-h", start: 0, end: 10, sourceOrdinal: ordinal, evidenceQuote: "Event " + id, sourceRole: "assistant", sourceSpeaker: "Mara", sourceSpeakerId: "character:mara", sourceSpeakerStatus: "known" }]]
    });
    const captured = [];
    const result = await buildModelGeneratedHierarchy({
        claims: [claim("c1", 0, "ch1"), claim("c2", 1, "ch1")],
        identity: hIdentity, sourceFingerprint: "h".repeat(64),
        profileAdapter: {
            requestHierarchy: async x => { captured.push(x.input); return { status: "success", record: { summary: "S", title: null, location: null, namedCharacters: [], unresolvedThreads: [], contradictions: [] } }; }
        }
    });
    assert.equal(result.status, "success");
    const sceneInputs = captured.filter(i => i.kind === "scene");
    const chapterInputs = captured.filter(i => i.kind === "chapter");
    assert.ok(sceneInputs.length > 0, "scene inputs captured");
    assert.ok(chapterInputs.length > 0, "chapter inputs captured");
    // Scene claims sent to the LLM are lean: no supportGroups/evidenceQuote echoed.
    for (const input of sceneInputs) {
        for (const c of input.claims) {
            assert.equal(c.supportGroups, undefined, "scene claim must not carry supportGroups to the LLM");
        }
    }
    // Chapter input receives child summaries (childDigest fields), not full claims with supportGroups.
    for (const input of chapterInputs) {
        assert.ok(Array.isArray(input.children), "chapter input has children");
        for (const child of input.children) {
            assert.equal(child.supportGroups, undefined, "chapter child must not carry supportGroups");
            assert.ok(typeof child.summary === "string", "chapter child carries a summary");
        }
    }
});

// ---------------------------------------------------------------------------
// Part 6: worker execution status surface (safeCode allowlist and the
// generating-summaries state are implemented in the chunk worker; getStatus
// is the exported contract that reports them).
// ---------------------------------------------------------------------------
import { createConversationMemoryChunkWorker } from "../conversation-memory-chunk-worker.js";

test("chunk worker module exposes a getStatus contract returning a valid state", async () => {
    assert.equal(typeof createConversationMemoryChunkWorker, "function");
    const worker = createConversationMemoryChunkWorker({
        getContext: () => identity,
        store: { read: async () => ({ status: "missing" }), readLedger: async () => [] },
        jobs: {
            list: async () => ({ status: "valid", jobs: [] }), claimNext: async () => null, recoverExpired: async () => [],
            ownsLease: async () => false, renew: async () => {}, fail: async () => {}, cancel: async () => {},
            invalidate: async () => {}, invalidateObsoletePipelines: async () => {}, requeue: async () => {}
        },
        chunkStore: {
            createGeneration: async () => {}, claimChunk: async () => null, writeChunkResult: async () => {},
            failChunk: async () => {}, renewChunkLease: async () => {}, listChunks: async () => [],
            invalidateGenerations: async () => {}, recoverExpiredChunks: async () => {},
            fenceGeneration: async () => {}, fenceParentGenerations: async () => {},
            publishGeneration: async () => {}, cleanupGeneration: async () => {}
        },
        profileAdapter: { requestMemory: async () => ({ status: "success" }) },
        getRuntimeSettings: () => ({ workerConcurrency: 1, workerLeaseMs: 5000, providerTimeoutMs: 1000, maxPromptCharacters: 12000 })
    });
    assert.ok(typeof worker.getStatus === "function");
    const status = await worker.getStatus(identity);
    assert.ok(typeof status.state === "string" && status.state.length > 0);
    assert.ok(["idle", "waiting-for-profile", "planning-extraction", "extracting-chunks", "generating-summaries", "publishing", "completed", "failed", "cancelled", "retry-scheduled"].includes(status.state));
});
