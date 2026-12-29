import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { createConversationMemoryStore } from "../conversation-memory-store.js";
import { createConversationMemoryJobStore } from "../conversation-memory-jobs.js";
import { createConversationMemoryWorker } from "../conversation-memory-worker.js";
import {
    collectConversationSources, createEmptyConversationMemory,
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
    const captured = await collectConversationSources(context.chat, identity);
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
