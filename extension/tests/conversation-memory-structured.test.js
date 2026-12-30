import test from "node:test";
import assert from "node:assert/strict";
import {
    validateStructuredMemoryClaims, buildIncrementalMemorySummaries, MEMORY_MODEL_VERSION
} from "../conversation-memory-structured.js";
import {
    createEmptyConversationMemory, resolveConversationMemoryIdentity,
    validateConversationMemory, reconcileConversationMemory, collectConversationSources
} from "../conversation-memory.js";
import { IDBFactory } from "fake-indexeddb";
import { createConversationMemoryStore } from "../conversation-memory-store.js";
import { createConversationMemoryJobStore } from "../conversation-memory-jobs.js";
import { createConversationMemoryChunkStore } from "../conversation-memory-chunk-store.js";
import { planConversationMemoryChunks } from "../conversation-memory-chunk-planner.js";

const identity = resolveConversationMemoryIdentity({
    chatId: "structured-chat", characterId: 0, characters: [{ avatar: "structured.png" }],
    chatMetadata: { integrity: "structured-branch" }, chat: []
});

function source(messageId, text, sourceOrdinal, role = "assistant", speaker = "Mira") {
    return {
        messageId, text, sourceOrdinal, sourceHash: "hash-" + messageId,
        chatId: identity.chatId, branchId: identity.branchId, role, speaker
    };
}
function owned(source, start = 0, end = source.text.length) {
    return { messageId: source.messageId, sourceHash: source.sourceHash,
        chatId: source.chatId, branchId: source.branchId, start, end };
}
function proposal(source, overrides = {}) {
    const quote = overrides.quote || source.text;
    const start = overrides.start ?? source.text.indexOf(quote);
    const end = overrides.end ?? start + quote.length;
    return {
        id: overrides.id || "claim-" + source.messageId,
        kind: overrides.kind || "fact",
        text: overrides.text || "Mira holds the silver key.",
        subject: overrides.subject ?? "Mira",
        certainty: overrides.certainty || "explicit",
        polarity: overrides.polarity || "affirmative",
        eventTime: overrides.eventTime ?? null,
        temporalQualifier: overrides.temporalQualifier ?? null,
        sceneKey: overrides.sceneKey || "scene-one",
        chapterKey: overrides.chapterKey || "chapter-one",
        relation: overrides.relation || { type: "none", targetClaimId: null },
        supportGroups: overrides.supportGroups || [[{
            messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: source.chatId, branchId: source.branchId,
            evidenceQuote: quote, start, end
        }]]
    };
}

test("strict extraction accepts all seven typed memory categories with source attribution", async () => {
    const kinds = ["fact", "event", "decision", "promise", "relationship", "goal", "unresolved_thread"];
    const src = source("m1", "Mira agrees to return the silver key tomorrow.", 0, "assistant", "Mira");
    const claims = kinds.map((kind, index) => proposal(src, {
        id: "typed-" + index, kind, text: "Typed claim " + kind + "."
    }));
    const result = await validateStructuredMemoryClaims(claims, [src], identity, [owned(src)]);
    assert.equal(result.rejected.length, 0);
    assert.deepEqual(result.accepted.map(item => item.kind), kinds);
    assert.ok(result.accepted.every(item => item.modelVersion === MEMORY_MODEL_VERSION));
    assert.deepEqual(result.accepted[0].attribution.sourceSpeakers, ["Mira"]);
    assert.equal(result.accepted[0].supportGroups[0][0].start, 0);
    assert.equal(result.accepted[0].supportGroups[0][0].end, src.text.length);
});

test("source coverage rejects wrong offsets, stale revisions and evidence outside owned ranges", async () => {
    const src = source("m2", "Mira refused the silver key.", 0);
    const wrongOffset = proposal(src, { start: 0, end: 5 });
    const stale = { ...proposal(src), supportGroups: [[{
        messageId: src.messageId, sourceHash: "old-hash", chatId: identity.chatId,
        branchId: identity.branchId, evidenceQuote: src.text, start: 0, end: src.text.length
    }]] };
    const outside = proposal(src, { start: 0, end: src.text.length });
    const result = await validateStructuredMemoryClaims(
        [wrongOffset, stale, outside], [src], identity, [owned(src, 3, src.text.length)]
    );
    assert.equal(result.accepted.length, 0);
    assert.equal(result.rejected.length, 3);
});

test("overlapping owned ranges are rejected before any claim can be accepted", async () => {
    const src = source("m3", "Mira opened the door.", 0);
    const result = await validateStructuredMemoryClaims([proposal(src)], [src], identity, [
        owned(src, 0, 15), owned(src, 10, src.text.length)
    ]);
    assert.equal(result.accepted.length, 0);
    assert.match(result.rejected[0].errors[0], /overlap/i);
});

test("one claim can require multiple supporting messages and preserves source chronology", async () => {
    const first = source("m4", "Mira says the key is missing.", 2, "assistant", "Mira");
    const second = source("m5", "The user confirms the key is missing.", 3, "user", "");
    const claim = proposal(first, {
        supportGroups: [[
            { messageId: first.messageId, sourceHash: first.sourceHash, chatId: identity.chatId,
                branchId: identity.branchId, evidenceQuote: first.text, start: 0, end: first.text.length },
            { messageId: second.messageId, sourceHash: second.sourceHash, chatId: identity.chatId,
                branchId: identity.branchId, evidenceQuote: second.text, start: 0, end: second.text.length }
        ]]
    });
    const result = await validateStructuredMemoryClaims([claim], [first, second], identity,
        [owned(first), owned(second)]);
    assert.equal(result.accepted.length, 1);
    assert.deepEqual(result.accepted[0].attribution.sourceSpeakers, ["Mira", "user"]);
    assert.deepEqual(result.accepted[0].supportGroups[0].map(ref => ref.sourceOrdinal), [2, 3]);
    assert.equal(result.accepted[0].firstSourceOrdinal, 2);
});

test("contradictions and explicit user corrections remain separate, linked claims", async () => {
    const src = source("m6", "Actually, Mira did not return the key.", 4, "user", "");
    const prior = { id: "prior-returned", kind: "fact", text: "Mira returned the key." };
    const correction = proposal(src, {
        id: "corrected-return", kind: "fact", text: "Mira did not return the key.",
        polarity: "negative", certainty: "explicit",
        relation: { type: "correction", targetClaimId: prior.id }
    });
    const result = await validateStructuredMemoryClaims([correction], [src], identity,
        [owned(src)], [prior]);
    assert.equal(result.rejected.length, 0);
    assert.equal(result.accepted[0].relation.type, "correction");
    assert.equal(result.accepted[0].relation.targetClaimId, prior.id);
    const priorStructured = {
        ...proposal(src, { id: prior.id, text: prior.text, relation: { type: "none", targetClaimId: null } }),
        modelVersion: MEMORY_MODEL_VERSION,
        attribution: { sourceSpeakers: ["Mira"], subject: "Mira" },
        firstSourceOrdinal: 1, firstSourceOffset: 0
    };
    const summaries = buildIncrementalMemorySummaries([], [priorStructured, result.accepted[0]]);
    const scene = summaries.summaries.find(item => item.kind === "scene");
    assert.ok(scene.text.includes("Mira returned the key."));
    assert.ok(scene.text.includes("Mira did not return the key."));
    assert.ok(scene.text.includes("[correction]"));
});

test("incremental summary updates only changed scene content and preserves unchanged revisions", async () => {
    const a = source("m7", "Mira enters the library.", 0);
    const b = source("m8", "Mira finds the key.", 1);
    const first = await validateStructuredMemoryClaims([
        proposal(a, { id: "a", sceneKey: "scene-a", chapterKey: "chapter-a", text: "Mira enters the library." }),
        proposal(b, { id: "b", sceneKey: "scene-b", chapterKey: "chapter-a", text: "Mira finds the key." })
    ], [a, b], identity, [owned(a), owned(b)]);
    const before = buildIncrementalMemorySummaries([], first.accepted, { sourceFingerprint: "fp-1", now: () => "t1" });
    const changedA = { ...first.accepted[0], text: "Mira enters the archive." };
    const after = buildIncrementalMemorySummaries(before.summaries, [changedA, first.accepted[1]], {
        sourceFingerprint: "fp-2", now: () => "t2"
    });
    const oldB = before.summaries.find(item => item.kind === "scene" && item.key === "scene-b");
    const newB = after.summaries.find(item => item.kind === "scene" && item.key === "scene-b");
    const oldA = before.summaries.find(item => item.kind === "scene" && item.key === "scene-a");
    const newA = after.summaries.find(item => item.kind === "scene" && item.key === "scene-a");
    assert.equal(newB.revision, oldB.revision);
    assert.equal(newB.updatedAt, oldB.updatedAt);
    assert.equal(newA.revision, oldA.revision + 1);
    assert.notEqual(newA.contentHash, oldA.contentHash);
});

test("scene and chapter summaries are bounded and traceable without copying raw evidence", async () => {
    const src = source("m9", "Mira records the next event.", 0);
    const claims = [];
    for (let index = 0; index < 8; index++) {
        const item = proposal(src, {
            id: "long-" + index, text: String(index) + " " + "x".repeat(1500),
            sceneKey: "long-scene", chapterKey: "long-chapter",
            start: 0, end: src.text.length
        });
        const validated = await validateStructuredMemoryClaims([item], [src], identity, [owned(src)]);
        claims.push(validated.accepted[0]);
    }
    const result = buildIncrementalMemorySummaries([], claims);
    const scenes = result.summaries.filter(item => item.kind === "scene");
    const chapters = result.summaries.filter(item => item.kind === "chapter");
    assert.ok(scenes.length > 1);
    assert.ok(chapters.length > 1);
    assert.ok(result.summaries.every(item => item.text.length <= (item.kind === "scene" ? 4000 : 10000)));
    assert.ok(result.summaries.every(item => item.claimIds.length > 0 && item.sourceRanges.length > 0));
    assert.ok(result.summaries.every(item => item.sourceRanges.every(range =>
        Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) && !("evidenceQuote" in range))));
});

test("edited or deleted source revisions invalidate dependent claims and summaries", async () => {
    const src = source("m10", "Mira promises to return the silver key.", 0);
    const grounded = await validateStructuredMemoryClaims([proposal(src)], [src], identity, [owned(src)]);
    const claim = grounded.accepted[0];
    claim.supportGroups[0][0].evidenceHash = "a".repeat(64);
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = "old-fingerprint";
    memory.claims = [claim];
    memory.summaries = buildIncrementalMemorySummaries([], [claim], { sourceFingerprint: "old-fingerprint" }).summaries;
    assert.equal(validateConversationMemory(memory, identity).valid, true);
    const changed = { ...src, text: "Mira refuses to return the silver key.", sourceHash: "new-revision-hash" };
    const reconciled = reconcileConversationMemory(memory, [changed], {
        identity, sourceFingerprint: "new-fingerprint"
    });
    assert.equal(reconciled.memory.claims.length, 0);
    assert.equal(reconciled.memory.summaries.length, 0);
    assert.deepEqual(reconciled.removedClaimIds, [claim.id]);
});

test("structured claims pass the chunk-store barrier and publish traceable scene/chapter summaries", async () => {
    const indexedDB = new IDBFactory();
    const now = () => "2026-12-30T00:00:00.000Z";
    const context = {
        chatId: "structured-publication-chat", characterId: 0,
        characters: [{ avatar: "structured-publication.png" }],
        chatMetadata: { integrity: "structured-publication-branch" },
        chat: [{ mes: "Mira promises to return the silver key tomorrow.", is_user: true,
            extra: { fictionlabMemorySourceId: "structured-publication-message" } }]
    };
    const resolved = resolveConversationMemoryIdentity(context);
    const captured = await collectConversationSources(context.chat, resolved);
    const memory = createConversationMemoryStore({ indexedDB, now });
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const chunks = createConversationMemoryChunkStore({ indexedDB, now });
    await memory.write(resolved, createEmptyConversationMemory(resolved), 0);
    await jobs.enqueue(resolved, { kind: "extract", sourceFingerprint: captured.sourceFingerprint,
        pipelineVersion: "r4b-chunk-1" });
    const claimed = await jobs.claimNext(resolved, {
        owner: "structured-publication", leaseMs: 12000, kind: "extract", pipelineVersion: "r4b-chunk-1"
    });
    assert.equal(claimed.status, "claimed");
    const planned = await planConversationMemoryChunks(captured.sources, resolved, captured.sourceFingerprint);
    const created = await chunks.createGeneration(resolved, claimed.job, planned.manifest, {
        baseMemoryRevision: 1, baseErasureLedgerRevision: 0, structuredSchemaVersion: 2
    });
    assert.equal(created.status, "created");
    const source = captured.sources[0];
    const sourceTexts = new Map([[source.messageId, { text: source.text, role: source.role, speaker: source.speaker }]]);
    for (const plan of planned.chunks) {
        const lease = await chunks.claimChunk(resolved, claimed.job, created.generation.generationId, {
            owner: "structured-publication-chunk", leaseMs: 12000
        });
        assert.equal(lease.status, "claimed");
        const range = lease.chunk.ownedRanges[0];
        const quote = source.text.slice(range.start, range.end);
        const proposal = {
            id: "structured-promise", kind: "promise",
            text: "Mira promises to return the silver key tomorrow.",
            subject: "Mira", certainty: "explicit", polarity: "affirmative",
            eventTime: "tomorrow", temporalQualifier: "tomorrow",
            sceneKey: "scene-structured-publication", chapterKey: "chapter-structured-publication",
            relation: { type: "none", targetClaimId: null },
            supportGroups: [[{
                messageId: source.messageId, sourceHash: source.sourceHash,
                chatId: resolved.chatId, branchId: resolved.branchId,
                evidenceQuote: quote, start: range.start, end: range.end
            }]]
        };
        const grounded = await validateStructuredMemoryClaims([proposal], captured.sources, resolved, lease.chunk.ownedRanges, []);
        assert.equal(grounded.rejected.length, 0);
        const written = await chunks.writeChunkResult(resolved, claimed.job, created.generation.generationId,
            lease.chunk.chunkId, lease.chunk.leaseToken, grounded.accepted, sourceTexts);
        assert.equal(written.status, "updated");
    }
    const published = await chunks.publishGeneration(resolved, claimed.job, created.generation.generationId, {
        pipelineVersion: "r4b-chunk-1", sourceFingerprint: captured.sourceFingerprint, sourceTexts
    });
    assert.equal(published.status, "published");
    const persisted = await memory.read(resolved);
    assert.equal(persisted.status, "valid");
    assert.equal(persisted.record.memory.claims[0].modelVersion, MEMORY_MODEL_VERSION);
    assert.equal(persisted.record.memory.summaries.length, 2);
    assert.ok(persisted.record.memory.summaries.every(summary =>
        summary.claimIds.includes("structured-promise") && summary.sourceRanges[0].start === 0));
    assert.equal(validateConversationMemory(persisted.record.memory, resolved).valid, true);
    const storedChunks = await chunks.listChunks(resolved, created.generation.generationId);
    assert.ok(storedChunks.chunks.every(chunk => chunk.resultClaims === null));
});
