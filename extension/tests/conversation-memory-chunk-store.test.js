import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { createConversationMemoryChunkStore } from "../conversation-memory-chunk-store.js";
import { createConversationMemoryJobStore } from "../conversation-memory-jobs.js";
import { planConversationMemoryChunks } from "../conversation-memory-chunk-planner.js";
import { collectConversationSources, resolveConversationMemoryIdentity } from "../conversation-memory.js";

const EMPTY_KNOWLEDGE = { observations: [], disclosures: [], transitions: [] };

function harness(text = "Mira promised to return the silver key tomorrow.") {
    const indexedDB = new IDBFactory();
    let clock = Date.parse("2026-12-30T00:00:00.000Z");
    const now = () => new Date(clock).toISOString();
    const context = {
        chatId: "chunk-store-chat", characterId: 0,
        characters: [{ avatar: "chunk-store.png" }],
        chatMetadata: { integrity: "chunk-store-branch" },
        chat: [{ mes: text, is_user: true, extra: { fictionlabMemorySourceId: "chunk-source-1" } }]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const chunks = createConversationMemoryChunkStore({ indexedDB, now });
    return { indexedDB, now, advance: ms => { clock += ms; }, context, identity, jobs, chunks };
}

async function createFixture(h, { maxPromptCharacters = 1500, parentLeaseMs = 10000 } = {}) {
    const captured = await collectConversationSources(h.context.chat, h.identity);
    const planned = await planConversationMemoryChunks(captured.sources, h.identity, captured.sourceFingerprint,
        { maxPromptCharacters });
    await h.jobs.enqueue(h.identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint, pipelineVersion: "chunk-store-test-v1"
    });
    const parent = await h.jobs.claimNext(h.identity, { owner: "parent-worker", leaseMs: parentLeaseMs });
    assert.equal(parent.status, "claimed");
    const created = await h.chunks.createGeneration(h.identity, {
        jobId: parent.job.jobId, leaseToken: parent.job.leaseToken
    }, planned.manifest);
    assert.equal(created.status, "created");
    return { captured, planned, parent: parent.job, generation: created.generation };
}

function claimFor(h, captured, quote = "promised to return the silver key tomorrow") {
    return [{
        id: "chunk-claim", kind: "promise", text: "Mira made a promise.",
        supportGroups: [[{
            messageId: captured.sources[0].messageId,
            sourceHash: captured.sources[0].sourceHash,
            chatId: h.identity.chatId, branchId: h.identity.branchId,
            evidenceQuote: quote
        }]]
    }];
}

async function readRaw(h, storeName, key) {
    const db = await h.chunks.openDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const request = tx.objectStore(storeName).get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function mutateRaw(h, storeName, key, mutate) {
    const db = await h.chunks.openDatabase();
    await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        const request = store.get(key);
        request.onsuccess = () => store.put(mutate(request.result));
        request.onerror = () => reject(request.error);
        tx.oncomplete = resolve;
        tx.onabort = tx.onerror = () => reject(tx.error);
    });
}

test("generation persists a complete ordered chunk set and rejects a modified persisted manifest", async () => {
    const h = harness("x".repeat(5000));
    const { generation } = await createFixture(h, { maxPromptCharacters: 1500 });
    assert.ok(generation.expectedChunkCount > 1);
    const listed = await h.chunks.listChunks(h.identity, generation.generationId);
    assert.equal(listed.status, "valid");
    assert.equal(listed.chunks.length, generation.expectedChunkCount);
    await mutateRaw(h, "conversationMemoryGenerations", generation.generationId, record => ({
        ...record, manifest: { ...record.manifest, sourceFingerprint: "tampered-fingerprint" }
    }));
    assert.deepEqual(await h.chunks.getGeneration(h.identity, generation.generationId),
        { status: "corrupt", generation: null });
});

test("same-length substitute source text is rejected before evidence is persisted", async () => {
    const h = harness();
    const { captured, generation } = await createFixture(h);
    const claimed = await h.chunks.claimChunk(h.identity, {
        jobId: (await h.jobs.list(h.identity)).jobs[0].jobId,
        leaseToken: (await h.jobs.list(h.identity)).jobs[0].leaseToken
    }, generation.generationId, { leaseMs: 5000 });
    assert.equal(claimed.status, "claimed");
    const original = captured.sources[0];
    const substitute = original.text.replace("Mira", "Nira");
    assert.equal(substitute.length, original.text.length);
    await assert.rejects(h.chunks.writeChunkResult(h.identity, {
        jobId: (await h.jobs.list(h.identity)).jobs[0].jobId,
        leaseToken: (await h.jobs.list(h.identity)).jobs[0].leaseToken
    }, generation.generationId, claimed.chunk.chunkId, claimed.chunk.leaseToken,
    claimFor(h, captured), new Map([[original.messageId, {
        text: substitute, role: original.role, speaker: original.speaker
    }]]), EMPTY_KNOWLEDGE));
    const saved = await readRaw(h, "conversationMemoryChunks", claimed.chunk.chunkId);
    assert.equal(saved.status, "running");
    assert.equal(saved.resultClaims, null);
});

test("concurrent claimers cannot both acquire the same single chunk", async () => {
    const h = harness();
    const { generation, parent } = await createFixture(h);
    const args = [h.identity, { jobId: parent.jobId, leaseToken: parent.leaseToken }, generation.generationId,
        { owner: "parallel-worker", leaseMs: 5000 }];
    const [a, b] = await Promise.all([h.chunks.claimChunk(...args), h.chunks.claimChunk(...args)]);
    assert.equal([a, b].filter(item => item.status === "claimed").length, 1);
    assert.equal([a, b].filter(item => item.status === "empty").length, 1);
});

test("expired chunk lease is replaced and the old token cannot write", async () => {
    const h = harness();
    const { captured, generation, parent } = await createFixture(h);
    const lease = { jobId: parent.jobId, leaseToken: parent.leaseToken };
    const first = await h.chunks.claimChunk(h.identity, lease, generation.generationId, { owner: "worker-a", leaseMs: 1000 });
    h.advance(1001);
    const second = await h.chunks.claimChunk(h.identity, lease, generation.generationId, { owner: "worker-b", leaseMs: 5000 });
    assert.equal(second.status, "claimed");
    assert.notEqual(first.chunk.leaseToken, second.chunk.leaseToken);
    const stale = await h.chunks.writeChunkResult(h.identity, lease, generation.generationId,
        first.chunk.chunkId, first.chunk.leaseToken, claimFor(h, captured),
        new Map(captured.sources.map(source => [source.messageId, source])), EMPTY_KNOWLEDGE);
    assert.equal(stale.status, "missing-or-stale");
    const saved = await readRaw(h, "conversationMemoryChunks", second.chunk.chunkId);
    assert.equal(saved.leaseToken, second.chunk.leaseToken);
    assert.equal(saved.status, "running");
});

test("renewed chunk lease uses the injected clock and preserves its fencing token", async () => {
    const h = harness();
    const { generation, parent } = await createFixture(h);
    const lease = { jobId: parent.jobId, leaseToken: parent.leaseToken };
    const claimed = await h.chunks.claimChunk(h.identity, lease, generation.generationId, { leaseMs: 5000 });
    h.advance(1000);
    const renewed = await h.chunks.renewChunkLease(h.identity, lease, generation.generationId,
        claimed.chunk.chunkId, claimed.chunk.leaseToken, 7000);
    assert.equal(renewed.status, "updated");
    assert.equal(Date.parse(renewed.chunk.leaseUntil), Date.parse(h.now()) + 7000);
    assert.equal(renewed.chunk.leaseToken, claimed.chunk.leaseToken);
});

test("expired parent lease fences child recovery and result writes", async () => {
    const h = harness();
    const { generation, parent } = await createFixture(h, { parentLeaseMs: 1000 });
    const lease = { jobId: parent.jobId, leaseToken: parent.leaseToken };
    const claimed = await h.chunks.claimChunk(h.identity, lease, generation.generationId, { leaseMs: 5000 });
    h.advance(1001);
    const recovery = await h.chunks.recoverExpiredChunks(h.identity);
    assert.equal(recovery.fenced, 1);
    const stale = await h.chunks.writeChunkResult(h.identity, lease, generation.generationId,
        claimed.chunk.chunkId, claimed.chunk.leaseToken, [], new Map(), EMPTY_KNOWLEDGE);
    assert.equal(stale.status, "parent-lease-lost");
    const saved = await readRaw(h, "conversationMemoryChunks", claimed.chunk.chunkId);
    assert.equal(saved.status, "stale");
    assert.equal(saved.leaseToken, null);
});

test("terminal cleanup is idempotent and scoped to one generation", async () => {
    const h = harness();
    const first = await createFixture(h);
    const otherHarness = harness("Different chat text.");
    const second = await createFixture(otherHarness);
    await h.chunks.fenceGeneration(h.identity, first.generation.generationId, "cancelled", "cancelled");
    const cleaned = await h.chunks.cleanupGeneration(h.identity, first.generation.generationId);
    const repeated = await h.chunks.cleanupGeneration(h.identity, first.generation.generationId);
    assert.equal(cleaned.status, "cleaned");
    assert.equal(repeated.status, "cleaned");
    assert.equal((await h.chunks.getGeneration(h.identity, first.generation.generationId)).status, "valid");
    assert.equal((await otherHarness.chunks.getGeneration(otherHarness.identity, second.generation.generationId)).status, "valid");
    const savedChunks = await h.chunks.listChunks(h.identity, first.generation.generationId);
    assert.ok(savedChunks.chunks.every(chunk => chunk.resultClaims === null));
});

test("valid source snapshot can persist a claim only when its quote is inside the owned range", async () => {
    const h = harness();
    const { captured, generation, parent } = await createFixture(h);
    const lease = { jobId: parent.jobId, leaseToken: parent.leaseToken };
    const claimed = await h.chunks.claimChunk(h.identity, lease, generation.generationId, { leaseMs: 5000 });
    const result = await h.chunks.writeChunkResult(h.identity, lease, generation.generationId,
        claimed.chunk.chunkId, claimed.chunk.leaseToken, claimFor(h, captured),
        new Map(captured.sources.map(source => [source.messageId, source])), EMPTY_KNOWLEDGE);
    assert.equal(result.status, "updated");
    assert.equal(result.chunk.status, "completed");
    assert.equal(result.chunk.resultClaims.length, 1);
    assert.equal(result.chunk.leaseToken, null);
});

test("terminal cleanup scrubs sensitive payloads when the generation manifest is corrupt", async () => {
    const h = harness();
    const { captured, generation, parent } = await createFixture(h);
    const lease = { jobId: parent.jobId, leaseToken: parent.leaseToken };
    const claimed = await h.chunks.claimChunk(h.identity, lease, generation.generationId, { leaseMs: 5000 });
    const completed = await h.chunks.writeChunkResult(h.identity, lease, generation.generationId,
        claimed.chunk.chunkId, claimed.chunk.leaseToken, claimFor(h, captured),
        new Map(captured.sources.map(source => [source.messageId, source])), EMPTY_KNOWLEDGE);
    assert.equal(completed.status, "updated");
    await h.chunks.fenceGeneration(h.identity, generation.generationId, "cancelled", "cancelled");
    await mutateRaw(h, "conversationMemoryGenerations", generation.generationId, record => ({
        ...record, manifest: { ...record.manifest, sourceFingerprint: "tampered-after-terminal" }
    }));
    const cleanup = await h.chunks.cleanupGeneration(h.identity, generation.generationId);
    assert.equal(cleanup.status, "cleaned");
    const remaining = await readRaw(h, "conversationMemoryChunks", claimed.chunk.chunkId);
    assert.equal(remaining.resultClaims, null);
});

test("terminal cleanup scrubs sensitive payloads even when the chunk set is incomplete", async () => {
    const h = harness("x".repeat(5000));
    const { captured, generation, parent } = await createFixture(h, { maxPromptCharacters: 1500 });
    const lease = { jobId: parent.jobId, leaseToken: parent.leaseToken };
    const claimed = await h.chunks.claimChunk(h.identity, lease, generation.generationId, { leaseMs: 5000 });
    const completed = await h.chunks.writeChunkResult(h.identity, lease, generation.generationId,
        claimed.chunk.chunkId, claimed.chunk.leaseToken, claimFor(h, captured, "x"),
        new Map(captured.sources.map(source => [source.messageId, source])), EMPTY_KNOWLEDGE);
    assert.equal(completed.status, "updated");
    await h.chunks.fenceGeneration(h.identity, generation.generationId, "cancelled", "cancelled");
    const db = await h.chunks.openDatabase();
    await new Promise((resolve, reject) => {
        const tx = db.transaction("conversationMemoryChunks", "readwrite");
        tx.objectStore("conversationMemoryChunks").delete(generation.generationId + ":" +
            generation.manifest.chunks[generation.expectedChunkCount - 1].chunkId);
        tx.oncomplete = resolve;
        tx.onabort = tx.onerror = () => reject(tx.error);
    });
    const cleanup = await h.chunks.cleanupGeneration(h.identity, generation.generationId);
    assert.equal(cleanup.status, "cleaned");
    const remaining = await readRaw(h, "conversationMemoryChunks", claimed.chunk.chunkId);
    assert.equal(remaining.resultClaims, null);
});
