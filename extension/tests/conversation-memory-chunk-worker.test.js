import test from "node:test";
import assert from "node:assert/strict";
import { createConversationMemoryChunkWorker, MEMORY_CHUNK_PIPELINE_VERSION } from "../conversation-memory-chunk-worker.js";
import { collectConversationSources, resolveConversationMemoryIdentity } from "../conversation-memory.js";
import { IDBFactory } from "fake-indexeddb";
import { createConversationMemoryJobStore } from "../conversation-memory-jobs.js";
import { createConversationMemoryChunkStore } from "../conversation-memory-chunk-store.js";
import { planConversationMemoryChunks } from "../conversation-memory-chunk-planner.js";
import { createConversationMemoryRuntime } from "../conversation-memory-runtime.js";

function makeHarness({ provider, concurrency = 2, messageCount = 2, messageLength = 40000, readGate, onReadStarted, memoryRecordFactory, writeError } = {}) {
    const contexts = new Map();
    const context = {
        chatId: "chunk-worker-chat", characterId: 0, characters: [{ avatar: "chunk-worker.png" }],
        chatMetadata: { integrity: "chunk-worker-branch" },
        chat: Array.from({ length: messageCount }, (_, index) => ({
            mes: String(index) + ":" + "x".repeat(messageLength),
            is_user: index % 2 === 0,
            extra: { fictionlabMemorySourceId: "chunk-worker-message-" + index }
        }))
    };
    const identity = resolveConversationMemoryIdentity(context);
    contexts.set(identity.storageKey, context);
    const jobsByIdentity = new Map();
    const chunkSets = new Map();
    const providerCalls = [];
    let active = 0;
    let maximumActive = 0;
    let writes = 0;
    let generationSequence = 0;

    const jobs = {
        async recoverExpired() { return { status: "recovered", recovered: 0 }; },
        async invalidateObsoletePipelines() { return { invalidated: 0 }; },
        async list(id) {
            const job = jobsByIdentity.get(id.storageKey);
            return { status: "valid", jobs: job ? [{ ...job }] : [] };
        },
        async claimNext(id, options) {
            if (jobsByIdentity.has(id.storageKey)) return { status: "empty", job: null };
            const liveContext = contexts.get(id.storageKey);
            const captured = await collectConversationSources(liveContext.chat, id, liveContext);
            const job = { jobId: "chunk-job-" + id.storageKey, leaseToken: "parent-token-" + id.storageKey,
                sourceFingerprint: captured.sourceFingerprint, status: "running", kind: options.kind,
                pipelineVersion: options.pipelineVersion };
            jobsByIdentity.set(id.storageKey, job);
            return { status: "claimed", job: { ...job } };
        },
        async ownsLease(id, jobId, token) {
            const job = jobsByIdentity.get(id.storageKey);
            return Boolean(job && job.jobId === jobId && job.leaseToken === token && job.status === "running");
        },
        async renew() { return { status: "updated" }; },
        async fail(id, jobId, token, code, policy) {
            const job = jobsByIdentity.get(id.storageKey);
            if (!job || job.jobId !== jobId || job.leaseToken !== token) return { status: "stale" };
            job.status = policy?.retryable ? "retry_wait" : "failed";
            job.lastErrorCode = code;
            job.lastErrorMessage = policy?.diagnosticMessage || null;
            return { status: "updated" };
        },
        async cancel(id, jobId) {
            const job = jobsByIdentity.get(id.storageKey);
            if (!job || job.jobId !== jobId) return { status: "missing" };
            job.status = "cancelled";
            return { status: "cancelled", job: { ...job } };
        },
        async invalidate() { return { status: "invalidated", invalidated: 1 }; },
        async requeue() { return { status: "requeued" }; }
    };
    const chunkStore = {
        async recoverExpiredChunks() { return { recovered: 0, fenced: 0 }; },
        async createGeneration(id, job, manifest) {
            const generationId = "generation-" + (++generationSequence);
            const chunks = manifest.chunks.map(item => ({
                chunkId: item.chunkId, ordinal: item.ordinal, planHash: item.chunkId,
                status: "pending", attempts: 0, leaseToken: null, ownedRanges: item.ownedRanges
            }));
            chunkSets.set(id.storageKey, { generationId, jobId: job.jobId, chunks });
            return { status: "created", generation: { generationId, status: "active" } };
        },
        async claimChunk(id, job, generationId) {
            const set = chunkSets.get(id.storageKey);
            assert.equal(set.generationId, generationId);
            assert.equal(set.jobId, job.jobId);
            const chunk = set.chunks.find(item => item.status === "pending" || item.status === "retry_wait");
            if (!chunk) return { status: "empty", chunk: null };
            chunk.status = "running";
            chunk.attempts++;
            chunk.leaseToken = "chunk-token-" + chunk.chunkId + "-" + chunk.attempts;
            chunk.leaseUntil = new Date(Date.now() + 90000).toISOString();
            return { status: "claimed", chunk: { ...chunk } };
        },
        async writeChunkResult(id, job, generationId, chunkId, token) {
            if (writeError) throw writeError;
            const set = chunkSets.get(id.storageKey);
            const chunk = set.chunks.find(item => item.chunkId === chunkId);
            if (chunk.status !== "running" || chunk.leaseToken !== token) return { status: "missing-or-stale" };
            chunk.status = "completed";
            chunk.leaseToken = null;
            writes++;
            return { status: "updated", chunk: { ...chunk } };
        },
        async failChunk(id, job, generationId, chunkId, token, code, policy) {
            const chunk = chunkSets.get(id.storageKey).chunks.find(item => item.chunkId === chunkId);
            if (chunk.status !== "running" || chunk.leaseToken !== token) return { status: "missing-or-stale" };
            chunk.status = policy?.retryable ? "retry_wait" : "failed";
            chunk.lastErrorCode = code;
            chunk.leaseToken = null;
            return { status: "updated", chunk: { ...chunk } };
        },
        async renewChunkLease() { return { status: "updated" }; },
        async listChunks(id, generationId) {
            const set = chunkSets.get(id.storageKey);
            assert.equal(set.generationId, generationId);
            return { status: "valid", chunks: set.chunks.map(item => ({ ...item })) };
        },
        async invalidateGenerations() { return { invalidated: 0 }; },
        async fenceGeneration() { return { status: "fenced" }; },
        async fenceParentGenerations() { return { status: "fenced" }; },
        async cleanupGeneration() { return { status: "cleaned" }; },
        async markReadyToPublish(id, job, generationId) {
            const set = chunkSets.get(id.storageKey);
            assert.equal(set.generationId, generationId);
            assert.ok(set.chunks.every(chunk => chunk.status === "completed"));
            return { status: "ready_to_publish" };
        }
    };
    const profileAdapter = {
        getSelection: () => "memory-profile",
        async requestMemory(args) {
            active++;
            maximumActive = Math.max(maximumActive, active);
            providerCalls.push(args);
            try {
                return await (provider ? provider(args, providerCalls.length) : Promise.resolve({ status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } }));
            } finally {
                active--;
            }
        }
    };
    const worker = createConversationMemoryChunkWorker({
        getContext: id => contexts.get(id.storageKey),
        store: { async read() { onReadStarted?.(); if (readGate) await readGate;
            return memoryRecordFactory ? await memoryRecordFactory(context, identity) : { status: "missing" };
        }, async readLedger() { return { status: "missing", record: null }; } },
        jobs, chunkStore, profileAdapter, concurrency, leaseMs: 90000, timeoutMs: 60000
    });
    return {
        worker, identity, context, jobs, chunkStore, providerCalls,
        registerContext(nextContext) {
            const nextIdentity = resolveConversationMemoryIdentity(nextContext);
            assert.equal(nextIdentity.valid, true);
            contexts.set(nextIdentity.storageKey, nextContext);
            return nextIdentity;
        },
        chunks() { return chunkSets.get(identity.storageKey)?.chunks || []; },
        chunksFor(nextIdentity) { return chunkSets.get(nextIdentity.storageKey)?.chunks || []; },
        get maximumActive() { return maximumActive; },
        get writes() { return writes; }
    };
}


test("worker sends only changed source ranges to the provider after a restart", async t => {
    let seededCoverage = [];
    const h = makeHarness({
        messageCount: 2, messageLength: 40,
        memoryRecordFactory: async () => ({
            status: "valid", record: { revision: 7, memory: { claims: [], extractionCoverage: seededCoverage } }
        }),
        provider: async () => ({ status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } })
    });
    const prior = await collectConversationSources(h.context.chat, h.identity, h.context);
    const planned = await planConversationMemoryChunks(prior.sources, h.identity, prior.sourceFingerprint, {
        maxPromptCharacters: 1800
    });
    seededCoverage = planned.manifest.chunks.flatMap(chunk => chunk.ownedRanges).map(range => ({
        ...range, schemaHash: planned.manifest.schemaHash, plannerVersion: planned.manifest.plannerVersion
    }));
    h.context.chat[1].mes = "Edited source message: the silver key is missing.";
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    assert.ok(seededCoverage.length > 0);
    assert.equal(h.providerCalls.length, 1);
    assert.ok(h.providerCalls.every(call => call.ownedRanges.every(range =>
        range.messageId === "chunk-worker-message-1")));
    assert.ok(h.providerCalls.some(call => call.prompt.includes("Edited source message: the silver key is missing.")));
    assert.ok(h.providerCalls.every(call => !call.prompt.includes("0:" + "x".repeat(40))));
});

test("chunk worker issues independent provider requests concurrently within its configured bound", async t => {
    let release;
    let markTwoStarted;
    const twoStarted = new Promise(resolve => { markTwoStarted = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const h = makeHarness({
        concurrency: 2,
        provider: async () => {
            if (h.providerCalls.length === 2) markTwoStarted();
            await gate;
            return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } };
        }
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    const overlapped = await Promise.race([
        twoStarted.then(() => true),
        new Promise(resolve => setTimeout(() => resolve(false), 2000))
    ]);
    release();
    await h.worker.flush();
    assert.equal(overlapped, true, "the second chunk must start before the first provider request finishes");
    assert.equal(h.maximumActive, 2);
    assert.ok(h.providerCalls.length >= 2, "fixture must produce multiple planned chunks");
    assert.equal(h.writes, h.providerCalls.length);
    assert.ok(h.providerCalls.every(call => call.generationId && call.chunkId && call.chunkLeaseToken));
    assert.equal(new Set(h.providerCalls.map(call => call.chunkId)).size, h.providerCalls.length);
    h.worker.stop();
});

test("chunk worker retains completed chunks and retries only the incomplete chunk", async t => {
    let failedOnce = false;
    const h = makeHarness({
        concurrency: 2,
        messageLength: 7000,
        provider: async () => {
            if (!failedOnce) {
                failedOnce = true;
                return { status: "network-error" };
            }
            return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } };
        }
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    // The failed chunk is retried asynchronously; wait for all chunks to complete.
    for (let i = 0; i < 100; i++) {
        if (h.chunks().every(chunk => chunk.status === "completed")) break;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(h.chunks().length, 2);
    assert.ok(h.chunks().every(chunk => chunk.status === "completed"));
    assert.equal(h.providerCalls.length, 3);
    assert.equal(h.writes, 2);
    const perChunkCalls = h.chunks().map(chunk => h.providerCalls.filter(call => call.chunkId === chunk.chunkId).length).sort();
    assert.deepEqual(perChunkCalls, [1, 2], "the completed chunk must not be requested again");
    h.worker.stop();
});

test("chunk worker fences a provider result when cancellation occurs and provider ignores abort", async t => {
    let release;
    let startedResolve;
    const started = new Promise(resolve => { startedResolve = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const h = makeHarness({
        messageCount: 1,
        provider: async () => {
            startedResolve();
            await gate; // Deliberately ignores AbortSignal.
            return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } };
        }
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await started;
    const job = (await h.jobs.list(h.identity)).jobs[0];
    assert.equal(await h.worker.cancel(h.identity, job.jobId), true);
    release();
    await h.worker.flush();
    assert.equal(h.writes, 0);
    assert.equal(h.chunks().some(chunk => chunk.status === "completed"), false);
    h.worker.stop();
});

test("stop during asynchronous session preparation prevents provider work", async t => {
    let releaseRead;
    let markReadStarted;
    const readStarted = new Promise(resolve => { markReadStarted = resolve; });
    const readGate = new Promise(resolve => { releaseRead = resolve; });
    const h = makeHarness({
        messageCount: 1,
        readGate,
        onReadStarted: markReadStarted
    });
    t.after(() => h.worker.stop());
    const waking = h.worker.wake(h.identity);
    await readStarted;
    h.worker.stop();
    releaseRead();
    await waking;
    await h.worker.flush();
    assert.equal(h.providerCalls.length, 0, "stop must fence a session that finishes preparing after shutdown");
    assert.equal(h.writes, 0);
});


test("one busy chat cannot starve another chat and chunk work stays identity-isolated", async t => {
    let releaseFirst;
    let markFirstStarted;
    let markSecondChatStarted;
    const firstStarted = new Promise(resolve => { markFirstStarted = resolve; });
    const secondChatStarted = new Promise(resolve => { markSecondChatStarted = resolve; });
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const h = makeHarness({
        concurrency: 1,
        messageCount: 4,
        messageLength: 40000,
        provider: async args => {
            const callNumber = h.providerCalls.length;
            if (args.identity.storageKey === h.identity.storageKey && callNumber === 1) {
                markFirstStarted();
                await firstGate;
            }
            if (args.identity.storageKey !== h.identity.storageKey) markSecondChatStarted();
            return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } };
        }
    });
    t.after(() => h.worker.stop());
    const otherContext = {
        chatId: "independent-chunk-worker-chat", characterId: 0,
        characters: [{ avatar: "independent.png" }],
        chatMetadata: { integrity: "independent-branch" },
        chat: [{ mes: "Independent conversation source.", is_user: true,
            extra: { fictionlabMemorySourceId: "independent-message" } }]
    };
    const otherIdentity = h.registerContext(otherContext);
    const firstWake = h.worker.wake(h.identity);
    await firstStarted;
    await h.worker.wake(otherIdentity);
    releaseFirst();
    const progressed = await Promise.race([
        secondChatStarted.then(() => true),
        new Promise(resolve => setTimeout(() => resolve(false), 2000))
    ]);
    await h.worker.flush();
    assert.equal(progressed, true, "the queued second chat must start before the first chat drains all chunks");
    assert.ok(h.chunks().length > 1, "first chat fixture must contain multiple chunks");
    assert.ok(h.chunksFor(otherIdentity).length === 1);
    const otherCalls = h.providerCalls.filter(call => call.identity.storageKey === otherIdentity.storageKey);
    const firstCalls = h.providerCalls.filter(call => call.identity.storageKey === h.identity.storageKey);
    assert.equal(otherCalls.length, 1);
    assert.equal(firstCalls.length, h.chunks().length);
    assert.ok(otherCalls.every(call => call.sources.every(source => source.messageId === "independent-message")));
    assert.ok(firstCalls.every(call => call.sources.every(source => source.messageId.startsWith("chunk-worker-message-"))));
    assert.ok(h.chunks().every(chunk => chunk.status === "completed"));
    assert.ok(h.chunksFor(otherIdentity).every(chunk => chunk.status === "completed"));
    await firstWake;
});


test("a replacement worker resumes persisted chunks without repeating completed provider work", async t => {
    const indexedDB = new IDBFactory();
    let clock = Date.parse("2026-12-30T00:00:00.000Z");
    const now = () => new Date(clock).toISOString();
    const context = {
        chatId: "restart-chunk-worker-chat", characterId: 0,
        characters: [{ avatar: "restart.png" }],
        chatMetadata: { integrity: "restart-branch" },
        chat: Array.from({ length: 4 }, (_, index) => ({
            mes: String(index) + ":" + "r".repeat(40000),
            is_user: index % 2 === 0,
            extra: { fictionlabMemorySourceId: "restart-message-" + index }
        }))
    };
    const identity = resolveConversationMemoryIdentity(context);
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const chunkStore = createConversationMemoryChunkStore({ indexedDB, now });
    const captured = await collectConversationSources(context.chat, identity, context);
    await jobs.enqueue(identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint, pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION
    });
    const memoryStore = {
        async read() { return { status: "missing", record: null }; },
        async readLedger() { return { status: "missing", record: null }; }
    };
    let firstChunkId = null;
    let secondChunkId = null;
    let generationId = null;
    let oldRequestRelease;
    let markOldRequestStarted;
    const oldRequestStarted = new Promise(resolve => { markOldRequestStarted = resolve; });
    const oldRequestGate = new Promise(resolve => { oldRequestRelease = resolve; });
    let providerCallCount = 0;
    const provider = {
        getSelection: () => "memory-profile",
        async requestMemory(args) {
            providerCallCount++;
            generationId = args.generationId;
            if (providerCallCount === 1) {
                firstChunkId = args.chunkId;
                return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } };
            }
            if (providerCallCount === 2) {
                secondChunkId = args.chunkId;
                markOldRequestStarted();
                await oldRequestGate; // Simulate a provider that ignores shutdown abort.
                return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } };
            }
            return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } };
        }
    };
    const createWorker = () => createConversationMemoryChunkWorker({
        getContext: requested => requested.storageKey === identity.storageKey ? context : null,
        store: memoryStore, jobs, chunkStore, profileAdapter: provider,
        concurrency: 1, leaseMs: 3000, timeoutMs: 1000, now
    });
    const firstWorker = createWorker();
    t.after(() => { firstWorker.stop(); });
    await firstWorker.wake(identity);
    await oldRequestStarted;
    firstWorker.stop();
    assert.ok(firstChunkId);
    assert.ok(secondChunkId);
    assert.notEqual(firstChunkId, secondChunkId);
    clock += 4000;

    const replacementWorker = createWorker();
    t.after(() => replacementWorker.stop());
    await replacementWorker.wake(identity);
    await replacementWorker.flush();

    oldRequestRelease();
    await firstWorker.flush();

    const resumed = await chunkStore.listChunks(identity, generationId);
    assert.equal(resumed.status, "valid");
    assert.ok(resumed.chunks.length > 1);
    assert.equal(providerCallCount, resumed.chunks.length + 1,
        "restart should retain completed chunks and retry only the expired incomplete chunk");
    assert.ok(resumed.chunks.every(chunk => chunk.status === "completed"));
    assert.equal(resumed.chunks.find(chunk => chunk.chunkId === firstChunkId).attempts, 1);
    assert.equal(resumed.chunks.find(chunk => chunk.chunkId === secondChunkId).attempts, 2);
});

async function waitForTerminal(worker, identity, expected, maxMs = 5000) {
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
        const status = await worker.getStatus(identity);
        if (status.state === expected) return status;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return await worker.getStatus(identity);
}

test("provider timeout retries once then completes all chunks", async t => {
    let failedOnce = false;
    const h = makeHarness({
        messageCount: 2, messageLength: 40,
        provider: async () => {
            if (!failedOnce) {
                failedOnce = true;
                return { status: "timeout" };
            }
            return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } };
        }
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    // The chunk-retry timer runs on real time; wait for it to fire and re-pump.
    await new Promise(resolve => setTimeout(resolve, 1500));
    await h.worker.flush();
    // Two short messages fit into a single planned chunk.
    assert.equal(h.chunks().length, 1);
    assert.ok(h.chunks().every(chunk => chunk.status === "completed"), "the chunk completes after retry");
    assert.equal(h.providerCalls.length, 2, "one initial request plus one retry");
    const status = await waitForTerminal(h.worker, h.identity, "completed");
    assert.equal(status.state, "completed");
    h.worker.stop();
});

test("server-side AbortError fails the extraction session and preserves its diagnostic", async t => {
    const h = makeHarness({
        messageCount: 1, messageLength: 40,
        provider: async () => { throw Object.assign(new Error("Generation failed: The operation was aborted."), { name: "AbortError" }); }
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    const status = await waitForTerminal(h.worker, h.identity, "failed");
    assert.equal(status.state, "failed");
    assert.equal(status.errorCode, "provider-aborted");
    assert.match(status.error, /operation was aborted/i);
    assert.equal(h.chunks()[0].status, "failed");
});

test("host server abort returned by the adapter fails the session with its diagnostic", async t => {
    const h = makeHarness({
        messageCount: 1, messageLength: 40,
        provider: async () => ({
            status: "provider-aborted",
            diagnostic: { code: "provider-aborted", message: "Generation failed: The operation was aborted.",
                phase: "transport", provider: "Sarvam AI", retryable: false }
        })
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    const status = await waitForTerminal(h.worker, h.identity, "failed");
    assert.equal(status.state, "failed");
    assert.equal(status.errorCode, "provider-aborted");
    assert.match(status.error, /operation was aborted/i);
    assert.equal(status.diagnostic.provider, "Sarvam AI");
});
test("one-message conversation reaches a terminal completed state, never stuck queued", async t => {
    const h = makeHarness({ messageCount: 1, messageLength: 40 });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    assert.equal(h.chunks().length, 1);
    assert.ok(h.chunks().every(chunk => chunk.status === "completed"));
    const status = await waitForTerminal(h.worker, h.identity, "completed");
    assert.equal(status.state, "completed", "short conversation must reach a terminal completed state");
    h.worker.stop();
});

test("three-message conversation reaches a terminal completed state", async t => {
    const h = makeHarness({ messageCount: 3, messageLength: 40 });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    assert.ok(h.chunks().length >= 1);
    assert.ok(h.chunks().every(chunk => chunk.status === "completed"));
    const status = await waitForTerminal(h.worker, h.identity, "completed");
    assert.equal(status.state, "completed");
    h.worker.stop();
});

test("a greeting or swipe message is a valid source and reaches a terminal state", async t => {
    const context = {
        chatId: "swipe-chat", characterId: 0, characters: [{ avatar: "swipe.png" }],
        chatMetadata: { integrity: "swipe-branch" },
        extensionSettings: { fictionlab: { memoryExtractGreeting: true } },
        chat: [{
            mes: "Hello there.", is_user: false, name: "Hero", swipe_id: 1,
            swipes: ["Hello there.", "Changed greeting."],
            swipe_info: [{ extra: {} }, { extra: {} }],
            extra: { fictionlabMemorySourceId: "swipe-greeting-source" }
        }]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const jobsByIdentity = new Map();
    const chunkSets = new Map();
    const providerCalls = [];
    const jobs = {
        async recoverExpired() { return { status: "recovered", recovered: 0 }; },
        async invalidateObsoletePipelines() { return { invalidated: 0 }; },
        async list(id) { return { status: "valid", jobs: jobsByIdentity.get(id.storageKey) ? [{ ...jobsByIdentity.get(id.storageKey) }] : [] }; },
        async claimNext(id) {
            if (jobsByIdentity.has(id.storageKey)) return { status: "empty", job: null };
            const captured = await collectConversationSources(context.chat, id, context);
            const job = { jobId: "swipe-job", leaseToken: "swipe-token", sourceFingerprint: captured.sourceFingerprint, status: "running", kind: "extract", pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION };
            jobsByIdentity.set(id.storageKey, job);
            return { status: "claimed", job: { ...job } };
        },
        async ownsLease(id, jobId, token) { const job = jobsByIdentity.get(id.storageKey); return Boolean(job && job.jobId === jobId && job.leaseToken === token && job.status === "running"); },
        async renew() { return { status: "updated" }; },
        async fail() { return { status: "updated" }; },
        async cancel() { return { status: "cancelled" }; },
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async requeue() { return { status: "requeued" }; }
    };
    const chunkStore = {
        async recoverExpiredChunks() { return { recovered: 0, fenced: 0 }; },
        async createGeneration(id, job, manifest) {
            const generationId = "gen-swipe";
            const chunks = manifest.chunks.map(item => ({ chunkId: item.chunkId, ordinal: item.ordinal, planHash: item.chunkId, status: "pending", attempts: 0, leaseToken: null, ownedRanges: item.ownedRanges }));
            chunkSets.set(id.storageKey, { generationId, jobId: job.jobId, chunks });
            return { status: "created", generation: { generationId, status: "active" } };
        },
        async claimChunk(id, job, generationId) {
            const set = chunkSets.get(id.storageKey);
            const chunk = set.chunks.find(item => item.status === "pending" || item.status === "retry_wait");
            if (!chunk) return { status: "empty", chunk: null };
            chunk.status = "running"; chunk.attempts++; chunk.leaseToken = "ct"; chunk.leaseUntil = new Date(Date.now() + 90000).toISOString();
            return { status: "claimed", chunk: { ...chunk } };
        },
        async writeChunkResult(id, job, generationId, chunkId, token) {
            const chunk = chunkSets.get(id.storageKey).chunks.find(item => item.chunkId === chunkId);
            chunk.status = "completed"; return { status: "updated" };
        },
        async failChunk() { return { status: "updated" }; },
        async renewChunkLease() { return { status: "updated" }; },
        async listChunks(id, generationId) {
            const set = chunkSets.get(id.storageKey);
            return { status: "valid", chunks: set.chunks.map(item => ({ ...item })) };
        },
        async invalidateGenerations() { return { invalidated: 0 }; },
        async fenceGeneration() { return { status: "fenced" }; },
        async fenceParentGenerations() { return { status: "fenced" }; },
        async cleanupGeneration() { return { status: "cleaned" }; },
        async markReadyToPublish() { return { status: "ready_to_publish" }; }
    };
    const profileAdapter = {
        getSelection: () => "memory-profile",
        async requestMemory(args) { providerCalls.push(args); return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } }; }
    };
    const worker = createConversationMemoryChunkWorker({
        getContext: () => context, store: { async read() { return { status: "missing" }; }, async readLedger() { return { status: "missing", record: null }; } },
        jobs, chunkStore, profileAdapter, concurrency: 2, leaseMs: 90000, timeoutMs: 60000
    });
    t.after(() => worker.stop());
    await worker.wake(identity);
    await worker.flush();
    const status = await waitForTerminal(worker, identity, "completed");
    assert.equal(status.state, "completed");
    const chunks = chunkSets.get(identity.storageKey).chunks;
    assert.ok(chunks && chunks.length >= 1, "swipe/greeting message produces at least one chunk");
    assert.ok(chunks.every(chunk => chunk.status === "completed"), "swipe/greeting extraction reaches completed");
    assert.ok(providerCalls.every(call => call.sources.every(source => source.messageId === "swipe-greeting-source")));
    worker.stop();
});

test("provider diagnostic propagates through the worker to getStatus", async t => {
    const h = makeHarness({
        messageCount: 2, messageLength: 40,
        provider: async () => ({ status: "authentication-failed",
            diagnostic: { code: "authentication-failed", httpStatus: 401, httpStatusText: null,
                phase: "transport", provider: "OpenAI", message: "Bad credentials.", retryable: false } })
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    await new Promise(resolve => setTimeout(resolve, 300));
    const status = await h.worker.getStatus(h.identity);
    assert.equal(status.state, "failed");
    assert.equal(status.error, "Bad credentials.");
    assert.ok(status.diagnostic, "diagnostic must survive the worker boundary");
    assert.equal(status.diagnostic.code, "authentication-failed");
    assert.equal(status.diagnostic.httpStatus, 401);
    assert.equal(status.diagnostic.phase, "transport");
    assert.equal(status.diagnostic.provider, "OpenAI");
    assert.equal(status.diagnostic.message, "Bad credentials.");
    assert.equal(status.diagnostic.retryable, false);
});

test("an empty source range (all messages empty) reaches an explicit terminal outcome instead of staying queued", async t => {
    const context = {
        chatId: "empty-chat", characterId: 0, characters: [{ avatar: "empty.png" }],
        chatMetadata: { integrity: "empty-branch" },
        chat: [{ mes: "", is_user: true, extra: { fictionlabMemorySourceId: "empty-1" } }, { mes: "", is_user: false, extra: { fictionlabMemorySourceId: "empty-2" } }]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const chunkSets = new Map();
    const jobs = {
        async recoverExpired() { return { status: "recovered", recovered: 0 }; },
        async invalidateObsoletePipelines() { return { invalidated: 0 }; },
        async list() { return { status: "valid", jobs: [] }; },
        async claimNext(id) {
            const job = { jobId: "empty-job", leaseToken: "et", sourceFingerprint: "empty-fp", status: "running", kind: "extract", pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION };
            return { status: "claimed", job: { ...job } };
        },
        async ownsLease() { return true; },
        async renew() { return { status: "updated" }; },
        async fail() { return { status: "updated" }; },
        async cancel() { return { status: "cancelled" }; },
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async requeue() { return { status: "requeued" }; }
    };
    const chunkStore = {
        async recoverExpiredChunks() { return { recovered: 0, fenced: 0 }; },
        async createGeneration(id, job, manifest) {
            const generationId = "gen-empty";
            const chunks = manifest.chunks.map(item => ({ chunkId: item.chunkId, ordinal: item.ordinal, planHash: item.chunkId, status: "pending", attempts: 0, leaseToken: null, ownedRanges: item.ownedRanges }));
            chunkSets.set(id.storageKey, { generationId, jobId: job.jobId, chunks });
            return { status: "created", generation: { generationId, status: "active" } };
        },
        async claimChunk() { return { status: "empty", chunk: null }; },
        async writeChunkResult() { return { status: "updated" }; },
        async failChunk() { return { status: "updated" }; },
        async renewChunkLease() { return { status: "updated" }; },
        async listChunks(id, generationId) {
            const set = chunkSets.get(id.storageKey);
            return { status: "valid", chunks: set ? set.chunks.map(item => ({ ...item })) : [] };
        },
        async invalidateGenerations() { return { invalidated: 0 }; },
        async fenceGeneration() { return { status: "fenced" }; },
        async fenceParentGenerations() { return { status: "fenced" }; },
        async cleanupGeneration() { return { status: "cleaned" }; },
        async markReadyToPublish() { return { status: "ready_to_publish" }; }
    };
    const profileAdapter = {
        getSelection: () => "memory-profile",
        async requestMemory() { return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } }; }
    };
    const worker = createConversationMemoryChunkWorker({
        getContext: () => context, store: { async read() { return { status: "missing" }; }, async readLedger() { return { status: "missing", record: null }; } },
        jobs, chunkStore, profileAdapter, concurrency: 2, leaseMs: 90000, timeoutMs: 60000
    });
    t.after(() => worker.stop());
    await worker.wake(identity);
    await worker.flush();
    const status = await worker.getStatus(identity);
    assert.ok(["completed", "idle"].includes(status.state), "empty source range must be terminal, not stuck queued: " + status.state);
    worker.stop();
});


test("chunk worker restarts its pump when a completed chunk enqueues work during pump finalization", async t => {
    const h = makeHarness({
        concurrency: 1,
        messageCount: 4,
        messageLength: 40000,
        provider: async () => ({
            status: "success",
            claims: [],
            knowledge: { observations: [], disclosures: [], transitions: [] }
        })
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    const status = await waitForTerminal(h.worker, h.identity, "completed");
    assert.ok(h.chunks().length > 1, "fixture must require more than one chunk");
    assert.ok(h.chunks().every(chunk => chunk.status === "completed"),
        "all chunks must drain even when enqueue races with the active pump's finalizer");
    assert.equal(status.state, "completed");
});


test("chunk worker reports planning while the dequeued job is still preparing", async t => {
    let releaseRead, markReadStarted;
    const readGate = new Promise(resolve => { releaseRead = resolve; });
    const readStarted = new Promise(resolve => { markReadStarted = resolve; });
    const h = makeHarness({
        messageCount: 2,
        messageLength: 40000,
        readGate,
        onReadStarted: markReadStarted
    });
    t.after(() => h.worker.stop());
    const waking = h.worker.wake(h.identity);
    await readStarted;
    const status = await h.worker.getStatus(h.identity);
    assert.equal(status.state, "planning-extraction",
        "a dequeued identity awaiting durable preparation must not be reported as idle");
    releaseRead();
    await waking;
    await h.worker.flush();
});

test("R6G-1: post-response-validation-error persists in job store and chunk store without collapsing to unknown", async () => {
    const indexedDB = new IDBFactory();
    const clock = Date.parse("2027-01-01T00:00:00.000Z");
    const now = () => new Date(clock).toISOString();
    const context = {
        chatId: "r6g-persist-chat", characterId: 0,
        characters: [{ avatar: "r6g.png" }],
        chatMetadata: { integrity: "r6g-branch" },
        chat: [{ mes: "R6G persistence source message.", is_user: true,
            extra: { fictionlabMemorySourceId: "r6g-persist-msg-0" } }]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const chunkStore = createConversationMemoryChunkStore({ indexedDB, now });
    const captured = await collectConversationSources(context.chat, identity, context);
    await jobs.enqueue(identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint,
        pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION
    });
    const claimed = await jobs.claimNext(identity, {
        owner: "r6g-test-owner", leaseMs: 60000, kind: "extract",
        pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION
    });
    assert.equal(claimed.status, "claimed");
    const planned = await planConversationMemoryChunks(captured.sources, identity, captured.sourceFingerprint, {});
    const created = await chunkStore.createGeneration(identity, claimed.job, planned.manifest, {
        baseMemoryRevision: 0, baseErasureLedgerRevision: 0, structuredSchemaVersion: 2
    });
    assert.equal(created.status, "created");
    const chunkClaim = await chunkStore.claimChunk(identity, claimed.job, created.generation.generationId, {
        owner: "r6g-test-owner", leaseMs: 60000
    });
    assert.equal(chunkClaim.status, "claimed");
    const failedChunk = await chunkStore.failChunk(identity, claimed.job, created.generation.generationId,
        chunkClaim.chunk.chunkId, chunkClaim.chunk.leaseToken, "post-response-validation-error", { retryable: false });
    assert.equal(failedChunk.status, "updated");
    assert.equal(failedChunk.chunk.status, "failed");
    assert.equal(failedChunk.chunk.lastErrorCode, "post-response-validation-error");

    const fenced = await chunkStore.fenceGeneration(identity, created.generation.generationId, "failed", "post-response-validation-error");
    assert.equal(fenced.status, "fenced");
    assert.equal(fenced.generation.terminalReasonCode, "post-response-validation-error");

    const failedJob = await jobs.fail(identity, claimed.job.jobId, claimed.job.leaseToken, "post-response-validation-error", { retryable: false });
    assert.equal(failedJob.status, "updated");
    assert.equal(failedJob.job.status, "failed");
    assert.equal(failedJob.job.lastErrorCode, "post-response-validation-error");

    // Strict allowlist validation must remain intact for unknown/untrusted strings.
    await jobs.enqueue(identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint,
        pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION, force: true
    });
    const claimed2 = await jobs.claimNext(identity, {
        owner: "r6g-test-owner", leaseMs: 60000, kind: "extract",
        pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION
    });
    const unknownFailed = await jobs.fail(identity, claimed2.job.jobId, claimed2.job.leaseToken, "raw secret provider dump with api_key=xyz", { retryable: false });
    assert.equal(unknownFailed.job.lastErrorCode, "unknown");
});

test("R6G-2: post-response-validation-error propagates intact through chunk worker and runtime status", async t => {
    const diagnostic = {
        code: "post-response-validation-error",
        httpStatus: 200,
        httpStatusText: "OK",
        phase: "extraction",
        provider: "TestProvider",
        message: "Evidence quote was not found in owned source range.",
        retryable: false
    };
    const h = makeHarness({
        messageCount: 1, messageLength: 40,
        provider: async () => ({ status: "post-response-validation-error", diagnostic })
    });
    t.after(() => h.worker.stop());
    const runtime = createConversationMemoryRuntime({
        getContext: () => h.context,
        store: { async read() { return { status: "missing" }; }, async write() { return { revision: 1 }; } },
        jobs: h.jobs,
        worker: h.worker
    });
    await h.worker.wake(h.identity);
    await h.worker.flush();

    // Non-retryable: must invoke provider exactly once.
    assert.equal(h.providerCalls.length, 1);
    assert.equal(h.chunks()[0].status, "failed");
    assert.equal(h.chunks()[0].lastErrorCode, "post-response-validation-error");

    const workerStatus = await h.worker.getStatus(h.identity);
    assert.equal(workerStatus.state, "failed");
    assert.equal(workerStatus.errorCode, "post-response-validation-error");
    assert.equal(workerStatus.error, diagnostic.message);
    assert.equal(workerStatus.diagnostic.code, "post-response-validation-error");
    assert.equal(workerStatus.diagnostic.phase, "extraction");
    assert.equal(workerStatus.diagnostic.retryable, false);

    const runtimeStatus = await runtime.getStatus(h.identity);
    assert.equal(runtimeStatus.state, "failed");
    assert.equal(runtimeStatus.errorCode, "post-response-validation-error");
    assert.equal(runtimeStatus.error, diagnostic.message);
    assert.equal(runtimeStatus.diagnostic.code, "post-response-validation-error");
    assert.equal(runtimeStatus.diagnostic.phase, "extraction");
});

test("R6G-3: deterministic terminal race where failChunk completes before failSession while inspectSession runs concurrently", async t => {
    let releaseFence, markFailChunkDone, markInspectListCalled;
    const fenceGate = new Promise(resolve => { releaseFence = resolve; });
    const failChunkDone = new Promise(resolve => { markFailChunkDone = resolve; });
    const inspectListCalled = new Promise(resolve => { markInspectListCalled = resolve; });
    const diagnostic = {
        code: "post-response-validation-error",
        httpStatus: 200,
        httpStatusText: "OK",
        phase: "extraction",
        provider: "TestProvider",
        message: "Structured claim attribution mismatch.",
        retryable: false
    };
    const jobsByIdentity = new Map();
    const chunkSets = new Map();
    let listCalls = 0;
    const context = {
        chatId: "r6g-race-chat", characterId: 0,
        characters: [{ avatar: "race.png" }],
        chatMetadata: { integrity: "race-branch" },
        chat: [{ mes: "Race source message.", is_user: true,
            extra: { fictionlabMemorySourceId: "r6g-race-msg-0" } }]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const jobs = {
        async recoverExpired() { return { status: "recovered", recovered: 0 }; },
        async invalidateObsoletePipelines() { return { invalidated: 0 }; },
        async list(id) {
            const job = jobsByIdentity.get(id.storageKey);
            return { status: "valid", jobs: job ? [{ ...job }] : [] };
        },
        async claimNext(id, options) {
            if (jobsByIdentity.has(id.storageKey)) return { status: "empty", job: null };
            const captured = await collectConversationSources(context.chat, id, context);
            const job = { jobId: "race-job", leaseToken: "race-token", sourceFingerprint: captured.sourceFingerprint,
                status: "running", kind: options.kind, pipelineVersion: options.pipelineVersion };
            jobsByIdentity.set(id.storageKey, job);
            return { status: "claimed", job: { ...job } };
        },
        async ownsLease() { return true; },
        async renew() { return { status: "updated" }; },
        async fail(id, jobId, token, code) {
            const job = jobsByIdentity.get(id.storageKey);
            if (!job || job.jobId !== jobId || job.leaseToken !== token) return { status: "stale" };
            job.status = "failed";
            job.lastErrorCode = code;
            return { status: "updated" };
        },
        async cancel() { return { status: "cancelled" }; },
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async requeue() { return { status: "requeued" }; }
    };
    const chunkStore = {
        async recoverExpiredChunks() { return { recovered: 0, fenced: 0 }; },
        async createGeneration(id, job, manifest) {
            const generationId = "gen-race";
            const chunks = manifest.chunks.map(item => ({
                chunkId: item.chunkId, ordinal: item.ordinal, planHash: item.chunkId,
                status: "pending", attempts: 0, leaseToken: null, ownedRanges: item.ownedRanges
            }));
            chunkSets.set(id.storageKey, { generationId, jobId: job.jobId, chunks });
            return { status: "created", generation: { generationId, status: "active" } };
        },
        async claimChunk(id) {
            const set = chunkSets.get(id.storageKey);
            const chunk = set.chunks.find(item => item.status === "pending" || item.status === "retry_wait");
            if (!chunk) return { status: "empty", chunk: null };
            chunk.status = "running";
            chunk.attempts++;
            chunk.leaseToken = "ct-" + chunk.attempts;
            chunk.leaseUntil = new Date(Date.now() + 90000).toISOString();
            return { status: "claimed", chunk: { ...chunk } };
        },
        async writeChunkResult() { return { status: "updated" }; },
        async failChunk(id, job, generationId, chunkId, token, code) {
            const chunk = chunkSets.get(id.storageKey).chunks.find(item => item.chunkId === chunkId);
            chunk.status = "failed";
            chunk.lastErrorCode = code;
            chunk.leaseToken = null;
            markFailChunkDone();
            return { status: "updated", chunk: { ...chunk } };
        },
        async renewChunkLease() { return { status: "updated" }; },
        async listChunks(id) {
            listCalls++;
            if (listCalls >= 1) markInspectListCalled();
            return { status: "valid", chunks: chunkSets.get(id.storageKey).chunks.map(item => ({ ...item })) };
        },
        async invalidateGenerations() { return { invalidated: 0 }; },
        async fenceGeneration() {
            await fenceGate;
            return { status: "fenced" };
        },
        async fenceParentGenerations() { return { status: "fenced" }; },
        async cleanupGeneration() { return { status: "cleaned" }; },
        async markReadyToPublish() { return { status: "ready_to_publish" }; }
    };
    const worker = createConversationMemoryChunkWorker({
        getContext: () => context,
        store: { async read() { return { status: "missing" }; }, async readLedger() { return { status: "missing", record: null }; } },
        jobs, chunkStore,
        profileAdapter: {
            getSelection: () => "memory-profile",
            async requestMemory() {
                return { status: "post-response-validation-error", diagnostic };
            }
        },
        concurrency: 2, leaseMs: 90000, timeoutMs: 60000
    });
    t.after(() => worker.stop());
    const waking = worker.wake(identity);
    await failChunkDone;
    // Trigger concurrent status and pump/inspectSession while fenceGeneration is still gated.
    const midStatus = await worker.getStatus(identity);
    assert.equal(midStatus.state, "failed");
    assert.equal(midStatus.errorCode, "post-response-validation-error");
    assert.equal(midStatus.diagnostic.code, "post-response-validation-error");

    const concurrentWake = worker.wake(identity);
    await Promise.race([inspectListCalled, Promise.resolve()]);
    releaseFence();
    await Promise.all([waking, concurrentWake]);
    await worker.flush();

    const finalStatus = await worker.getStatus(identity);
    assert.equal(finalStatus.state, "failed");
    assert.equal(finalStatus.errorCode, "post-response-validation-error");
    assert.equal(finalStatus.diagnostic.code, "post-response-validation-error");
    assert.equal(finalStatus.error, diagnostic.message);
    assert.equal(jobsByIdentity.get(identity.storageKey).lastErrorCode, "post-response-validation-error");
});

test("R6G-4: concurrent permanent chunk failures record one authoritative terminal failure without overwrite", async t => {
    let releaseBoth, bothStartedResolve;
    let started = 0;
    const gate = new Promise(resolve => { releaseBoth = resolve; });
    const bothStarted = new Promise(resolve => { bothStartedResolve = resolve; });
    const diagA = {
        code: "post-response-validation-error", httpStatus: 200, httpStatusText: "OK",
        phase: "extraction", provider: "P1", message: "Validation failed on chunk A.", retryable: false
    };
    const diagB = {
        code: "authentication-failed", httpStatus: 401, httpStatusText: "Unauthorized",
        phase: "transport", provider: "P1", message: "Auth failed on chunk B.", retryable: false
    };
    const h = makeHarness({
        concurrency: 2, messageCount: 2, messageLength: 40000,
        provider: async (_args, callNumber) => {
            started++;
            if (started === 2) bothStartedResolve();
            await gate;
            return callNumber === 1
                ? { status: "post-response-validation-error", diagnostic: diagA }
                : { status: "authentication-failed", diagnostic: diagB };
        }
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await bothStarted;
    releaseBoth();
    await h.worker.flush();

    const status = await h.worker.getStatus(h.identity);
    assert.equal(status.state, "failed");
    assert.notEqual(status.errorCode, "unknown-provider-error");
    assert.ok(["post-response-validation-error", "authentication-failed"].includes(status.errorCode));
    assert.ok(status.diagnostic);
    assert.equal(status.diagnostic.code, status.errorCode);
    assert.equal((await h.jobs.list(h.identity)).jobs[0].lastErrorCode, status.errorCode);
});

test("R6G-5: durable error code survives worker restart and stale workers cannot overwrite terminal state", async t => {
    const indexedDB = new IDBFactory();
    let clock = Date.parse("2027-01-01T00:00:00.000Z");
    const now = () => new Date(clock).toISOString();
    const context = {
        chatId: "r6g-restart-chat", characterId: 0,
        characters: [{ avatar: "restart-r6g.png" }],
        chatMetadata: { integrity: "restart-r6g-branch" },
        chat: [{ mes: "Restart fencing source message.", is_user: true,
            extra: { fictionlabMemorySourceId: "r6g-restart-msg-0" } }]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const chunkStore = createConversationMemoryChunkStore({ indexedDB, now });
    const captured = await collectConversationSources(context.chat, identity, context);
    await jobs.enqueue(identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint,
        pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION
    });
    const memoryStore = {
        async read() { return { status: "missing", record: null }; },
        async readLedger() { return { status: "missing", record: null }; }
    };
    const firstWorker = createConversationMemoryChunkWorker({
        getContext: () => context, store: memoryStore, jobs, chunkStore,
        profileAdapter: {
            getSelection: () => "memory-profile",
            async requestMemory() {
                return {
                    status: "post-response-validation-error",
                    diagnostic: {
                        code: "post-response-validation-error",
                        phase: "extraction",
                        message: "Post-response validation failed.",
                        retryable: false
                    }
                };
            }
        },
        concurrency: 1, leaseMs: 60000, timeoutMs: 30000, now
    });
    t.after(() => firstWorker.stop());
    await firstWorker.wake(identity);
    await firstWorker.flush();
    firstWorker.stop();

    // Capture the durable job state written by firstWorker.
    const afterFail = (await jobs.list(identity)).jobs[0];
    assert.equal(afterFail.status, "failed");
    assert.equal(afterFail.lastErrorCode, "post-response-validation-error");

    // Attempt stale lease completion/overwrite on the failed job — must be rejected.
    const staleOverwrite = await jobs.fail(identity, afterFail.jobId, "stale-lease-token", "unknown-provider-error", { retryable: false });
    assert.equal(staleOverwrite.status, "missing-or-stale");
    assert.equal((await jobs.list(identity)).jobs[0].lastErrorCode, "post-response-validation-error");

    // Construct a fresh replacement worker with no in-memory lastTerminal.
    const restartedWorker = createConversationMemoryChunkWorker({
        getContext: () => context, store: memoryStore, jobs, chunkStore,
        profileAdapter: {
            getSelection: () => "memory-profile",
            async requestMemory() { return { status: "success", claims: [], knowledge: { observations: [], disclosures: [], transitions: [] } }; }
        },
        concurrency: 1, leaseMs: 60000, timeoutMs: 30000, now
    });
    t.after(() => restartedWorker.stop());
    const status = await restartedWorker.getStatus(identity);
    assert.equal(status.state, "failed");
    assert.equal(status.errorCode, "post-response-validation-error");
});

test("R6G-6: invalid-response and authentication-failed remain non-retryable regressions", async t => {
    const h = makeHarness({
        messageCount: 1, messageLength: 40,
        provider: async () => ({
            status: "invalid-response",
            diagnostic: { code: "invalid-response", phase: "extraction", message: "Malformed JSON payload.", retryable: false }
        })
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    assert.equal(h.providerCalls.length, 1);
    const status = await h.worker.getStatus(h.identity);
    assert.equal(status.state, "failed");
    assert.equal(status.errorCode, "invalid-response");
    assert.equal(status.diagnostic.code, "invalid-response");
});


test("durable chunk validation message survives worker terminal-state persistence", async t => {
    const rawDetail = "Structured claim attribution mismatch: subjectStatus-not-named-in-claim-role-not-established. Bearer private-test-token";
    const detail = "Structured claim attribution mismatch: subjectStatus-not-named-in-claim-role-not-established. Bearer [redacted]";
    const h = makeHarness({
        messageCount: 1, messageLength: 40,
        writeError: Object.assign(new Error(rawDetail), { code: "invalid-chunk-result" })
    });
    t.after(() => h.worker.stop());
    await h.worker.wake(h.identity);
    await h.worker.flush();
    const status = await waitForTerminal(h.worker, h.identity, "failed");
    assert.equal(status.errorCode, "invalid-response");
    assert.equal(status.error, detail);
    assert.equal(status.statusError, detail);
    assert.equal(status.diagnostic.message, detail);
    assert.doesNotMatch(status.error, /private-test-token/);
    const persisted = await h.jobs.list(h.identity);
    assert.equal(persisted.jobs[0].lastErrorMessage, detail);
});
