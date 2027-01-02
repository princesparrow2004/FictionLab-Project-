import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { createConversationMemoryStore } from "../conversation-memory-store.js";
import { createConversationMemoryJobStore } from "../conversation-memory-jobs.js";
import { createConversationMemoryWorker } from "../conversation-memory-worker.js";
import {
    collectConversationSources, createEmptyConversationMemory, eraseMemoryClaims,
    resolveConversationMemoryIdentity, validateGroundedMemoryClaims
} from "../conversation-memory.js";

function makeContext() {
    return {
        chatId: "indexeddb-worker-chat", characterId: 0,
        characters: [{ avatar: "indexeddb-worker.png" }],
        chatMetadata: { integrity: "indexeddb-worker-branch" },
        chat: [{ mes: "Mira promised to return the silver key tomorrow.", is_user: true,
            extra: { fictionlabMemorySourceId: "indexeddb-message-1" } }]
    };
}

test("two workers share real job and memory stores and publish one atomic generation", async () => {
    const indexedDB = new IDBFactory();
    const context = makeContext();
    const identity = resolveConversationMemoryIdentity(context);
    const captured = await collectConversationSources(context.chat, identity, context);
    const memoryStoreA = createConversationMemoryStore({ indexedDB });
    const memoryStoreB = createConversationMemoryStore({ indexedDB });
    const jobsA = createConversationMemoryJobStore({ indexedDB });
    const jobsB = createConversationMemoryJobStore({ indexedDB });
    const initial = createEmptyConversationMemory(identity);
    initial.sourceFingerprint = captured.sourceFingerprint;
    initial.pendingGeneration = {
        status: "pending", sourceFingerprint: captured.sourceFingerprint,
        reason: "message", updatedAt: new Date().toISOString()
    };
    await memoryStoreA.write(identity, initial, 0);
    await jobsA.enqueue(identity, { kind: "extract", sourceFingerprint: captured.sourceFingerprint, pipelineVersion: "1" });

    const proposed = [{
        id: "indexeddb-claim", kind: "promise",
        text: "Mira promised to return the silver key tomorrow.",
        supportGroups: [[{
            messageId: captured.sources[0].messageId,
            sourceHash: captured.sources[0].sourceHash,
            chatId: identity.chatId, branchId: identity.branchId,
            evidenceQuote: "promised to return the silver key tomorrow"
        }]]
    }];
    const grounded = await validateGroundedMemoryClaims(proposed, captured.sources, identity);
    assert.equal(grounded.rejected.length, 0);
    let providerCalls = 0;
    const adapter = {
        getSelection: () => "indexeddb-test-profile",
        async requestMemory() {
            providerCalls++;
            await new Promise(resolve => setTimeout(resolve, 20));
            return { status: "success", claims: grounded.accepted };
        }
    };
    const workerA = createConversationMemoryWorker({
        getContext: () => context, store: memoryStoreA, jobs: jobsA, profileAdapter: adapter,
        owner: "indexeddb-worker-a", leaseMs: 90000, timeoutMs: 60000
    });
    const workerB = createConversationMemoryWorker({
        getContext: () => context, store: memoryStoreB, jobs: jobsB, profileAdapter: adapter,
        owner: "indexeddb-worker-b", leaseMs: 90000, timeoutMs: 60000
    });

    await Promise.all([workerA.wake(identity), workerB.wake(identity)]);
    await Promise.all([workerA.flush(), workerB.flush()]);
    const [saved, queued] = await Promise.all([memoryStoreA.read(identity), jobsA.list(identity)]);
    assert.equal(providerCalls, 1);
    assert.equal(saved.status, "valid");
    assert.equal(saved.record.memory.claims.length, 1);
    assert.equal(saved.record.memory.pendingGeneration, null);
    assert.equal(queued.status, "valid");
    assert.equal(queued.jobs.filter(job => job.status === "completed").length, 1);
    assert.equal(queued.jobs.filter(job => job.status === "running").length, 0);
    workerA.stop();
    workerB.stop();
});


function makeHarness() {
    const indexedDB = new IDBFactory();
    let clock = Date.parse("2026-12-30T00:00:00.000Z");
    const now = () => new Date(clock).toISOString();
    const context = makeContext();
    const identity = resolveConversationMemoryIdentity(context);
    const memory = createConversationMemoryStore({ indexedDB, now });
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    return { indexedDB, context, identity, memory, jobs, now, advance: ms => { clock += ms; } };
}

async function seedMemory(h, text = "Previous valid generation.") {
    const captured = await collectConversationSources(h.context.chat, h.identity);
    const memory = createEmptyConversationMemory(h.identity);
    memory.sourceFingerprint = captured.sourceFingerprint;
    memory.claims = [{
        id: "prior-valid-claim", kind: "fact", text,
        groundingStatus: "verified",
        supportGroups: [[{
            messageId: captured.sources[0].messageId,
            sourceHash: captured.sources[0].sourceHash,
            chatId: h.identity.chatId, branchId: h.identity.branchId,
            evidenceQuote: "Mira promised to return the silver key tomorrow.",
            evidenceHash: "evidence-hash-prior"
        }]]
    }];
    await h.memory.write(h.identity, memory, 0);
    return { captured, revision: 1 };
}

async function queueAndClaim(h, pipelineVersion = "race-v1", leaseMs = 1000, owner = "worker-a") {
    const { captured } = await seedMemory(h);
    const queued = await h.jobs.enqueue(h.identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint, pipelineVersion
    });
    const claimed = await h.jobs.claimNext(h.identity, { owner, leaseMs });
    assert.equal(claimed.status, "claimed");
    return { captured, job: claimed.job, queued: queued.job };
}

function proposedClaim(h, captured, id = "race-proposal", text = "New extracted claim.") {
    return [{
        id, kind: "fact", text,
        groundingStatus: "verified",
        supportGroups: [[{
            messageId: captured.sources[0].messageId,
            sourceHash: captured.sources[0].sourceHash,
            chatId: h.identity.chatId, branchId: h.identity.branchId,
            evidenceQuote: "Mira promised to return the silver key tomorrow.",
            evidenceHash: "evidence-hash-new"
        }]]
    }];
}

test("cancellation racing with publication leaves the prior memory and cancelled job persisted", async () => {
    const h = makeHarness();
    const { captured, job } = await queueAndClaim(h, "cancel-race");
    const memoryRead = await h.memory.read(h.identity);
    const next = { ...memoryRead.record.memory, claims: [
        ...memoryRead.record.memory.claims, ...proposedClaim(h, captured)
    ] };
    const cancelled = await h.jobs.cancel(h.identity, job.jobId);
    assert.equal(cancelled.status, "cancelled");
    await assert.rejects(
        h.memory.writeFromJob(h.identity, next, memoryRead.record.revision, {
            jobId: job.jobId, leaseToken: job.leaseToken, sourceFingerprint: job.sourceFingerprint
        }),
        error => error.code === "stale-job-lease"
    );
    const saved = await h.memory.read(h.identity);
    const persistedJob = (await h.jobs.list(h.identity)).jobs.find(item => item.jobId === job.jobId);
    assert.equal(saved.record.revision, memoryRead.record.revision);
    assert.deepEqual(saved.record.memory.claims.map(item => item.id), ["prior-valid-claim"]);
    assert.equal(persistedJob.status, "cancelled");
    assert.equal(persistedJob.leaseToken, null);
});

test("expired lease is reclaimed by another worker and original worker cannot publish", async () => {
    const h = makeHarness();
    const { captured, job } = await queueAndClaim(h, "lease-replacement");
    h.advance(1001);
    const replacement = await h.jobs.claimNext(h.identity, { owner: "worker-b", leaseMs: 5000 });
    assert.equal(replacement.status, "claimed");
    assert.notEqual(replacement.job.leaseToken, job.leaseToken);
    const before = await h.memory.read(h.identity);
    const next = { ...before.record.memory, claims: [
        ...before.record.memory.claims, ...proposedClaim(h, captured)
    ] };
    await assert.rejects(
        h.memory.writeFromJob(h.identity, next, before.record.revision, {
            jobId: job.jobId, leaseToken: job.leaseToken, sourceFingerprint: job.sourceFingerprint
        }),
        error => error.code === "stale-job-lease"
    );
    const saved = await h.memory.read(h.identity);
    const persistedJob = (await h.jobs.list(h.identity)).jobs[0];
    assert.equal(saved.record.revision, before.record.revision);
    assert.deepEqual(saved.record.memory.claims.map(item => item.id), ["prior-valid-claim"]);
    assert.equal(persistedJob.status, "running");
    assert.equal(persistedJob.leaseToken, replacement.job.leaseToken);
    assert.equal(persistedJob.leaseOwner, "worker-b");
});

test("memory revision change during extraction rejects publication and preserves newer generation", async () => {
    const h = makeHarness();
    const { captured, job } = await queueAndClaim(h, "memory-revision");
    const before = await h.memory.read(h.identity);
    const externallyUpdated = { ...before.record.memory, claims: [
        ...before.record.memory.claims, ...proposedClaim(h, captured, "concurrent-valid", "Concurrent valid generation.")
    ] };
    await h.memory.write(h.identity, externallyUpdated, before.record.revision);
    const staleProposal = { ...externallyUpdated, claims: [
        ...externallyUpdated.claims, ...proposedClaim(h, captured, "stale-proposal")
    ] };
    await assert.rejects(
        h.memory.writeFromJob(h.identity, staleProposal, before.record.revision, {
            jobId: job.jobId, leaseToken: job.leaseToken, sourceFingerprint: job.sourceFingerprint
        }),
        error => error.code === "revision-conflict"
    );
    const saved = await h.memory.read(h.identity);
    assert.equal(saved.record.revision, before.record.revision + 1);
    assert.deepEqual(saved.record.memory.claims.map(item => item.id), ["prior-valid-claim", "concurrent-valid"]);
    assert.equal((await h.jobs.list(h.identity)).jobs[0].status, "running");
});

test("erasure-ledger revision change during extraction rejects publication", async () => {
    const h = makeHarness();
    const { captured, job } = await queueAndClaim(h, "ledger-revision");
    const before = await h.memory.read(h.identity);
    const erased = await eraseMemoryClaims(before.record.memory, ["prior-valid-claim"], { now: h.now });
    assert.equal(erased.tombstones.length, 1);
    const db = await h.memory.openDatabase();
    const tx = db.transaction("memoryErasureLedger", "readwrite");
    const store = tx.objectStore("memoryErasureLedger");
    const current = await new Promise((resolve, reject) => {
        const request = store.get(h.identity.storageKey);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    store.put({
        ...(current || {
            storageKey: h.identity.storageKey, scopeKey: h.identity.scopeKey,
            scopeKind: h.identity.scopeKind, scopeId: h.identity.scopeId,
            chatId: h.identity.chatId, branchId: h.identity.branchId,
            schemaVersion: 1, tombstones: [], updatedAt: h.now()
        }),
        revision: (current?.revision || 0) + 1,
        tombstones: [...(current?.tombstones || []), ...erased.tombstones], updatedAt: h.now()
    });
    await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = tx.onerror = () => reject(tx.error);
    });
    const next = { ...before.record.memory, claims: [
        ...before.record.memory.claims, ...proposedClaim(h, captured)
    ] };
    await assert.rejects(
        h.memory.writeFromJob(h.identity, next, before.record.revision, {
            jobId: job.jobId, leaseToken: job.leaseToken, sourceFingerprint: job.sourceFingerprint, expectedLedgerRevision: 0
        }),
        error => error.code === "erasure-ledger-conflict"
    );
    const saved = await h.memory.read(h.identity);
    const ledger = await h.memory.readLedger(h.identity);
    assert.equal(saved.record.revision, before.record.revision);
    assert.deepEqual(saved.record.memory.claims.map(item => item.id), []);
    assert.equal(ledger.record.revision, 1);
    assert.equal(ledger.record.tombstones.length, 1);
    assert.equal((await h.jobs.list(h.identity)).jobs[0].status, "running");
});

test("competing workers publish memory and complete only the winning job atomically", async () => {
    const h = makeHarness();
    const { captured } = await seedMemory(h);
    await h.jobs.enqueue(h.identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint, pipelineVersion: "competitor-a"
    });
    await h.jobs.enqueue(h.identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint, pipelineVersion: "competitor-b"
    });
    const [a, b] = await Promise.all([
        h.jobs.claimNext(h.identity, { owner: "worker-a", leaseMs: 10000 }),
        h.jobs.claimNext(h.identity, { owner: "worker-b", leaseMs: 10000 })
    ]);
    assert.equal(a.status, "claimed");
    assert.equal(b.status, "claimed");
    const initial = await h.memory.read(h.identity);
    const attempt = (job, id) => h.memory.writeFromJob(h.identity, {
        ...initial.record.memory,
        claims: [...initial.record.memory.claims, ...proposedClaim(h, captured, id, id)]
    }, initial.record.revision, {
        jobId: job.jobId, leaseToken: job.leaseToken, sourceFingerprint: job.sourceFingerprint
    });
    const results = await Promise.allSettled([attempt(a.job, "winner-a"), attempt(b.job, "winner-b")]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const saved = await h.memory.read(h.identity);
    const listed = await h.jobs.list(h.identity);
    const completed = listed.jobs.filter(item => item.status === "completed");
    const running = listed.jobs.filter(item => item.status === "running");
    assert.equal(saved.record.revision, initial.record.revision + 1);
    assert.equal(saved.record.memory.claims.filter(item => ["winner-a", "winner-b"].includes(item.id)).length, 1);
    assert.equal(completed.length, 1);
    assert.equal(running.length, 1);
    assert.equal(completed[0].leaseToken, null);
    assert.equal(running[0].leaseToken !== null, true);
});
