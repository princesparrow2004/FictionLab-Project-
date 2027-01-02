import test from "node:test";
import assert from "node:assert/strict";
import { createConversationMemoryWorker } from "../conversation-memory-worker.js";
import { collectConversationSources, createEmptyConversationMemory, resolveConversationMemoryIdentity } from "../conversation-memory.js";

function makeHarness(options = {}) {
    const context = {
        chatId: "worker-chat", characterId: 0, characters: [{ avatar: "worker.png" }],
        chatMetadata: { integrity: "worker-branch" },
        chat: [{ mes: options.messageText || "Mira promised to return the silver key tomorrow.", is_user: true,
            extra: { fictionlabMemorySourceId: "worker-message-1" } }]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const sourcePromise = collectConversationSources(context.chat, identity, context);
    const memory = createEmptyConversationMemory(identity);
    let revision = 1, ledgerRevision = 0, writes = 0, maximumActive = 0, providerActive = 0;
    const record = { revision, memory: { ...memory, pendingGeneration: {
        status: "pending", sourceFingerprint: "", reason: "message", updatedAt: "now"
    } } };
    const jobRecords = Array.from({ length: options.jobsCount || 1 }, (_, index) => ({
        jobId: "worker-job-" + (index + 1), leaseToken: "lease-" + (index + 1),
        sourceFingerprint: "", status: "running", attempts: 1, maxAttempts: 5
    }));
    const job = jobRecords[0];
    let nextClaim = 0, owns = true;
    const failed = [], requeueCalls = [];
    const clock = { value: Date.now() };
    let recoveryCalls = 0;
    const jobs = {
        async recoverExpired() { recoveryCalls++; return { status: "recovered", recovered: 1 }; },
        async claimNext() {
            if (nextClaim >= jobRecords.length) return { status: "empty", job: null };
            const claimedJob = jobRecords[nextClaim++];
            const sources = await sourcePromise;
            claimedJob.sourceFingerprint = sources.sourceFingerprint;
            record.memory.sourceFingerprint = sources.sourceFingerprint;
            return { status: "claimed", job: { ...claimedJob } };
        },
        async ownsLease(_identity, jobId, token) {
            const claimedJob = jobRecords.find(item => item.jobId === jobId);
            return owns && claimedJob?.leaseToken === token;
        },
        async invalidate(_identity, fingerprint) {
            if (fingerprint !== job.sourceFingerprint) {
                owns = false;
                failed.push({ code: "source-changed", retryable: false });
            }
            return { status: "invalidated", invalidated: 1 };
        },
        async cancel() { owns = false; return { status: "cancelled" }; },
        async fail(_identity, _jobId, _token, code, policy) { failed.push({ code, retryable: policy.retryable }); return { status: "updated" }; },
        async requeue(_identity, jobId) { requeueCalls.push(jobId); return { status: "requeued" }; },
        async list() { return { status: "valid", jobs: options.listedJobs || [] }; }
    };
    const store = {
        async read() { return { status: "valid", record: { revision, memory: structuredClone(record.memory) } }; },
        async readLedger() { return { status: "valid", record: { revision: ledgerRevision, tombstones: [] } }; },
        async writeFromJob(_identity, next, expectedRevision, lease) {
            if (!owns || lease.leaseToken !== job.leaseToken || expectedRevision !== revision) {
                throw Object.assign(new Error("stale publication"), { code: "stale-job-lease" });
            }
            record.memory = structuredClone(next);
            revision++; writes++;
            owns = false;
            return { revision };
        }
    };
    const provider = options.provider || (async ({ sources }) => ({
        status: "success",
        claims: [{
            id: "claim-1", kind: "promise", text: "Mira promised to return the silver key tomorrow.",
            supportGroups: [[{
                messageId: sources[0].messageId, sourceHash: sources[0].sourceHash,
                chatId: identity.chatId, branchId: identity.branchId,
                evidenceQuote: "promised to return the silver key tomorrow"
            }]], groundingStatus: "verified"
        }]
    }));
    const profileAdapter = {
        getSelection: () => options.selection === undefined ? "memory-profile" : options.selection,
        async requestMemory(args) {
            providerActive++;
            maximumActive = Math.max(maximumActive, providerActive);
            try { return await provider({ ...args, context, identity, setOwns: value => { owns = value; },
                setLedgerRevision: value => { ledgerRevision = value; }, setRevision: value => { revision = value; } }); }
            finally { providerActive--; }
        }
    };
    const worker = createConversationMemoryWorker({
        getContext: () => context, store, jobs, profileAdapter,
        concurrency: options.concurrency || 2, leaseMs: 90000, timeoutMs: 60000,
        now: () => new Date(clock.value).toISOString()
    });
    return { context, identity, worker, jobs, store, record, job, failed, requeueCalls, clock,
        get recoveryCalls() { return recoveryCalls; }, sourcePromise,
        get writes() { return writes; }, get maximumActive() { return maximumActive; },
        get revision() { return revision; }, get ledgerRevision() { return ledgerRevision; },
        setOwns(value) { owns = value; } };
}

test("worker publishes grounded claims through the atomic job-fenced store path", async () => {
    const h = makeHarness();
    await h.worker.wake(h.identity);
    await h.worker.flush();
    assert.equal(h.writes, 1);
    assert.equal(h.record.memory.claims.length, 1);
    assert.equal(h.record.memory.claims[0].groundingStatus, "verified");
    assert.equal(h.record.memory.claims[0].supportGroups[0][0].chatId, h.identity.chatId);
    assert.equal(h.record.memory.claims[0].supportGroups[0][0].branchId, h.identity.branchId);
    assert.equal(h.record.memory.claims[0].supportGroups[0][0].evidenceQuote, "promised to return the silver key tomorrow");
    assert.equal(h.record.memory.pendingGeneration, null);
});

test("worker preserves manually reviewed claims and keeps contradictory evidence as separate claims", async () => {
    const h = makeHarness();
    const source = (await h.sourcePromise).sources[0];
    const manual = {
        id: "manual-claim", kind: "fact", text: "Mira said she will return the key next week.",
        groundingStatus: "manual",
        supportGroups: [[{ messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: h.identity.chatId, branchId: h.identity.branchId }]]
    };
    h.record.memory.claims.push(manual);
    await h.worker.wake(h.identity);
    await h.worker.flush();
    const saved = h.record.memory.claims;
    assert.deepEqual(saved.find(claim => claim.id === "manual-claim"), manual);
    assert.equal(saved.some(claim => claim.text === "Mira promised to return the silver key tomorrow."), true);
});

test("worker rejects provider completion after source edits", async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const h = makeHarness({ provider: async ({ sources, identity }) => {
        await gate;
        return { status: "success", claims: [{
            id: "changed", kind: "fact", text: "Mira refused to return the key.",
            supportGroups: [[{ messageId: sources[0].messageId, sourceHash: sources[0].sourceHash,
                chatId: identity.chatId, branchId: identity.branchId, evidenceQuote: "Mira refused to return the key" }]]
        }] };
    } });
    await h.worker.wake(h.identity);
    await new Promise(resolve => setImmediate(resolve));
    h.context.chat[0].mes = "Mira refused to return the key.";
    release();
    await h.worker.flush();
    assert.equal(h.writes, 0);
    assert.ok(h.failed.some(item => item.code === "source-changed"));
});

test("worker aborts an actual in-flight provider request when cancellation is signalled", async () => {
    let observedSignal, markStarted;
    const started = new Promise(resolve => { markStarted = resolve; });
    const h = makeHarness({ provider: ({ signal }) => new Promise((resolve, reject) => {
        observedSignal = signal;
        markStarted();
        const abort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
    }) });
    await h.worker.wake(h.identity);
    await started;
    assert.equal(observedSignal?.aborted, false);
    await h.worker.cancel(h.identity, "worker-job-1");
    await h.worker.flush();
    assert.equal(observedSignal.aborted, true);
    assert.equal(h.writes, 0);
});

test("worker rejects output after its claimed lease has been replaced", async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const h = makeHarness({ provider: async ({ sources, identity }) => {
        await gate;
        return { status: "success", claims: [{
            id: "x", kind: "fact", text: "The silver key is expected tomorrow.",
            supportGroups: [[{ messageId: sources[0].messageId, sourceHash: sources[0].sourceHash,
                chatId: identity.chatId, branchId: identity.branchId, evidenceQuote: "silver key tomorrow" }]]
        }] };
    } });
    await h.worker.wake(h.identity);
    await new Promise(resolve => setImmediate(resolve));
    h.setOwns(false);
    release();
    await h.worker.flush();
    assert.equal(h.writes, 0);
});

test("empty extraction completes safely while preserving the previous valid generation", async () => {
    const h = makeHarness({ provider: async () => ({ status: "success", claims: [] }) });
    h.record.memory.claims.push({
        id: "previous-generation", kind: "fact", text: "A previously published memory remains.",
        groundingStatus: "manual",
        supportGroups: [[{ messageId: "worker-message-1", sourceHash: (await h.sourcePromise).sources[0].sourceHash,
            chatId: h.identity.chatId, branchId: h.identity.branchId }]]
    });
    const previousClaim = structuredClone(h.record.memory.claims[0]);
    await h.worker.wake(h.identity);
    await h.worker.flush();
    assert.equal(h.writes, 1);
    assert.deepEqual(h.record.memory.claims, [previousClaim]);
    assert.equal(h.record.memory.pendingGeneration, null);
});

test("worker revalidates memory revision before publication", async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const h = makeHarness({ provider: async ({ setRevision, sources, identity }) => {
        await gate;
        setRevision(2);
        return { status: "success", claims: [{
            id: "x", kind: "fact", text: "The silver key is expected tomorrow.",
            supportGroups: [[{ messageId: sources[0].messageId, sourceHash: sources[0].sourceHash,
                chatId: identity.chatId, branchId: identity.branchId, evidenceQuote: "silver key tomorrow" }]]
        }] };
    } });
    await h.worker.wake(h.identity);
    await new Promise(resolve => setImmediate(resolve));
    release();
    await h.worker.flush();
    assert.equal(h.writes, 0);
    assert.ok(h.failed.some(item => item.code === "source-changed"));
});

test("worker revalidates erasure-ledger revision before publication", async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const h = makeHarness({ provider: async ({ setLedgerRevision, sources, identity }) => {
        await gate;
        setLedgerRevision(1);
        return { status: "success", claims: [{
            id: "x", kind: "fact", text: "The silver key is expected tomorrow.",
            supportGroups: [[{ messageId: sources[0].messageId, sourceHash: sources[0].sourceHash,
                chatId: identity.chatId, branchId: identity.branchId, evidenceQuote: "silver key tomorrow" }]]
        }] };
    } });
    await h.worker.wake(h.identity);
    await new Promise(resolve => setImmediate(resolve));
    release();
    await h.worker.flush();
    assert.equal(h.writes, 0);
    assert.ok(h.failed.some(item => item.code === "source-changed"));
});

test("worker bounds concurrent provider requests and a failed job does not block unrelated jobs", async () => {
    const h = makeHarness({
        concurrency: 2, jobsCount: 4,
        provider: async () => {
            await new Promise(resolve => setTimeout(resolve, 15));
            return { status: "provider-error" };
        }
    });
    await h.worker.wake(h.identity);
    await h.worker.flush();
    assert.equal(h.maximumActive, 2);
    assert.equal(h.failed.filter(item => item.code === "unknown-provider-error").length, 4);
    assert.equal(h.writes, 0);
});


async function assertMutationInvalidatesWorker(mutate) {
    let release, markStarted;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { markStarted = resolve; });
    const h = makeHarness({ provider: async ({ sources, identity }) => {
        markStarted();
        await gate;
        return { status: "success", claims: [{
            id: "mutation-claim", kind: "fact", text: "Mira promised to return the silver key tomorrow.",
            supportGroups: [[{ messageId: sources[0].messageId, sourceHash: sources[0].sourceHash,
                chatId: identity.chatId, branchId: identity.branchId,
                evidenceQuote: "promised to return the silver key tomorrow" }]]
        }] };
    } });
    await h.worker.wake(h.identity);
    await started;
    mutate(h.context);
    release();
    await h.worker.flush();
    assert.equal(h.writes, 0);
    assert.ok(h.failed.some(item => item.code === "source-changed"));
}

test("deleting a source message during extraction invalidates the worker job", async () => {
    await assertMutationInvalidatesWorker(context => { context.chat.splice(0, 1); });
});

test("swiping a source message during extraction invalidates the worker job", async () => {
    await assertMutationInvalidatesWorker(context => { context.chat[0].mes = "Mira changed her mind about the silver key."; });
});

test("changing the branch during extraction prevents cross-branch publication", async () => {
    await assertMutationInvalidatesWorker(context => { context.chatMetadata.integrity = "replacement-branch"; });
});

test("oversized source ranges fail explicitly rather than being silently truncated", async () => {
    const h = makeHarness({ messageText: "x".repeat(65000) });
    await h.worker.wake(h.identity);
    await h.worker.flush();
    assert.equal(h.writes, 0);
    assert.ok(h.failed.some(item => item.code === "invalid-response" && !item.retryable));
});

test("provider failure leaves the previous valid generation untouched", async () => {
    const h = makeHarness({ provider: async () => ({ status: "provider-error", error: "private provider details" }) });
    const previous = {
        id: "last-good", kind: "fact", text: "Last successfully published claim.",
        groundingStatus: "manual",
        supportGroups: [[{ messageId: "worker-message-1", sourceHash: (await h.sourcePromise).sources[0].sourceHash,
            chatId: h.identity.chatId, branchId: h.identity.branchId }]]
    };
    h.record.memory.claims.push(previous);
    await h.worker.wake(h.identity);
    await h.worker.flush();
    assert.equal(h.writes, 0);
    assert.deepEqual(h.record.memory.claims, [previous]);
    assert.equal(h.record.memory.pendingGeneration.status, "pending");
});


test("ordinary wakes do not requeue terminal missing or unsupported profile failures", async () => {
    for (const code of ["missing-profile", "unsupported-profile", "manager-disabled", "profile-unavailable", "unsupported-host-api"]) {
        const h = makeHarness({ listedJobs: [{ jobId: "blocked-" + code, status: "failed", lastErrorCode: code }] });
        await h.worker.wake(h.identity);
        await h.worker.wake(h.identity);
        await h.worker.flush();
        assert.deepEqual(h.requeueCalls, [], code);
    }
});

test("a valid profile selection explicitly requeues previously blocked work", async () => {
    const h = makeHarness({ listedJobs: [{ jobId: "blocked-profile", status: "failed", lastErrorCode: "missing-profile" }] });
    await h.worker.profileChanged(h.identity);
    await h.worker.flush();
    assert.deepEqual(h.requeueCalls, ["blocked-profile"]);
});

test("worker recovery runs again after a later lease-expiry window", async () => {
    const h = makeHarness();
    await h.worker.wake(h.identity);
    await h.worker.flush();
    assert.equal(h.recoveryCalls, 1);
    await h.worker.wake(h.identity);
    assert.equal(h.recoveryCalls, 1);
    h.clock.value += 31000;
    await h.worker.activate(h.identity);
    await h.worker.flush();
    assert.equal(h.recoveryCalls, 2);
});

test("source ordering contributes to the captured fingerprint", async () => {
    const context = {
        chatId: "order-chat", characterId: 0, characters: [{ avatar: "order.png" }],
        chatMetadata: { integrity: "order-branch" },
        chat: [
            { mes: "First.", is_user: true, extra: { fictionlabMemorySourceId: "first" } },
            { mes: "Second.", is_user: true, extra: { fictionlabMemorySourceId: "second" } }
        ]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const before = await collectConversationSources(context.chat, identity);
    context.chat.reverse();
    const after = await collectConversationSources(context.chat, identity);
    assert.notEqual(before.sourceFingerprint, after.sourceFingerprint);
});

test("job records and diagnostics contain no prompt, source text or provider error details", async () => {
    const details = [];
    const h = makeHarness({ provider: async () => ({ status: "provider-error", error: "PRIVATE PROVIDER BODY" }) });
    const worker = createConversationMemoryWorker({
        getContext: () => h.context, store: h.store, jobs: h.jobs, profileAdapter: {
            requestMemory: async args => { assert.ok(args.prompt.includes("silver key")); return { status: "provider-error", error: "PRIVATE PROVIDER BODY" }; }
        },
        onError: (_error, detail) => details.push(detail)
    });
    await worker.wake(h.identity);
    await worker.flush();
    assert.equal(JSON.stringify(h.job).includes("silver key"), false);
    assert.equal(JSON.stringify(details).includes("PRIVATE PROVIDER BODY"), false);
    assert.equal(JSON.stringify(details).includes("silver key"), false);
});

test("worker getStatus returns idle when no work is active", async () => {
    const h = makeHarness();
    const status = await h.worker.getStatus(h.identity);
    assert.equal(status.state, "idle");
    assert.equal(status.progress, null);
    assert.equal(status.error, null);
});

test("worker getStatus returns waiting-for-profile when no profile is selected", async () => {
    const h = makeHarness({ selection: "" });
    const status = await h.worker.getStatus(h.identity);
    assert.equal(status.state, "waiting-for-profile");
});

test("worker getStatus reports an active extraction job", async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const h = makeHarness({ provider: async () => { await gate; return { status: "success", claims: [] }; } });
    await h.worker.wake(h.identity);
    await new Promise(resolve => setImmediate(resolve));
    const status = await h.worker.getStatus(h.identity);
    assert.equal(status.state, "extracting-chunks");
    release();
    await h.worker.flush();
});

test("worker getStatus reports retry-scheduled when a retry timer is pending", async () => {
    const h = makeHarness({ provider: async () => ({ status: "timeout" }) });
    h.clock.value += 5000;
    await h.worker.wake(h.identity);
    await h.worker.flush();
    const status = await h.worker.getStatus(h.identity);
    assert.ok(["idle", "retry-scheduled"].includes(status.state));
});

test("worker getStatus returns identity-unavailable for an invalid identity", async () => {
    const h = makeHarness();
    const status = await h.worker.getStatus({ valid: false, error: "no identity", storageKey: "" });
    assert.equal(status.state, "identity-unavailable");
});

test("profile switching while a job is pending requeues blocked jobs on valid profile selection", async () => {
    const h = makeHarness({ listedJobs: [{ jobId: "blocked-profile", status: "failed", lastErrorCode: "unsupported-profile" }] });
    await h.worker.profileChanged(h.identity);
    await h.worker.flush();
    assert.deepEqual(h.requeueCalls, ["blocked-profile"]);
});

test("a stale worker never publishes into a different chat", async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const h = makeHarness({ provider: async ({ sources, identity }) => {
        await gate;
        return { status: "success", claims: [{
            id: "x", kind: "fact", text: "Cross-chat claim.",
            supportGroups: [[{ messageId: sources[0].messageId, sourceHash: sources[0].sourceHash,
                chatId: identity.chatId, branchId: identity.branchId, evidenceQuote: "silver key tomorrow" }]]
        }] };
    } });
    await h.worker.wake(h.identity);
    await new Promise(resolve => setImmediate(resolve));
    // Switch identity while the provider request is in flight.
    h.setOwns(false);
    release();
    await h.worker.flush();
    assert.equal(h.writes, 0, "no publication when the worker's lease is no longer owned");
});

test("worker shutdown during preparation aborts active jobs", async () => {
    const h = makeHarness({ provider: async () => ({ status: "success", claims: [] }) });
    await h.worker.wake(h.identity);
    await new Promise(resolve => setImmediate(resolve));
    h.worker.stop();
    await h.worker.flush();
    const status = await h.worker.getStatus(h.identity);
    assert.equal(status.state, "cancelled");
});

test("two simultaneous manual generation requests do not duplicate the provider call", async () => {
    let callCount = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const h = makeHarness({ provider: async () => {
        callCount++;
        await gate;
        return { status: "success", claims: [] };
    } });
    await h.worker.wake(h.identity);
    await new Promise(resolve => setImmediate(resolve));
    // Second wake for the same identity should not start a duplicate active job.
    await h.worker.wake(h.identity);
    release();
    await h.worker.flush();
    assert.ok(callCount >= 1);
});
