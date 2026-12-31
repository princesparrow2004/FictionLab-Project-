import test from "node:test";
import assert from "node:assert/strict";
import { createProductionGenerationOnReady, getProductionGenerationStateSnapshot } from "../index.js";
import { createFictionLabGenerateInterceptor } from "../generation-guard.js";
import { createPlaythroughState } from "../playthrough-state.js";
import { sha256Hex } from "../runtime-contract.js";

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function fixture() {
    const blueprint = { id: "timeout-scenario", sourceFingerprint: "sha256:timeout", lorePieces: [
        { id: "hero", type: "character", title: "Hero" }
    ] };
    const context = {
        chatId: "timeout-chat",
        chat: [{ mes: "canonical transcript" }],
        chatMetadata: { functionlabScenarioBinding: { blueprintId: "timeout-scenario", contentHash: "sha256:timeout" } },
        setExtensionPrompt() { this.promptWrites = (this.promptWrites || 0) + 1; }
    };
    return { blueprint, context, state: createPlaythroughState(blueprint, context.chatId) };
}

function makeInterceptor(context, dependencies, timeout = 15) {
    const onReady = createProductionGenerationOnReady(dependencies);
    return createFictionLabGenerateInterceptor({
        getContext: () => context,
        getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: dependencies.blueprint, error: null }),
        onReady,
        invocationTimeoutMs: timeout
    });
}

function waitForAbort(request) {
    if (request.signal.aborted) return Promise.resolve();
    return new Promise(resolve => request.signal.addEventListener("abort", resolve, { once: true }));
}

function hostAbortRecorder() {
    const record = { calls: 0, values: [] };
    return { record, abort(value) { record.calls++; record.values.push(value); } };
}

test("actual production callback fences delayed state-load resolution after invocation timeout", async () => {
    const { blueprint, context } = fixture();
    const stateLoad = deferred();
    const settled = deferred();
    const sinks = { persist: 0, clear: 0, inject: 0, overflow: 0 };
    let request;
    const requestReady = deferred();
    let statusRenders = 0;
    const interceptor = makeInterceptor(context, {
        blueprint,
        getContext: () => context,
        loadChatState: () => stateLoad.promise,
        persistChatState: async () => { sinks.persist++; },
        clearFictionLabPrompts: () => { sinks.clear++; },
        injectPromptAndCommit: () => { sinks.inject++; return true; },
        notifyPromptOverflow: () => { sinks.overflow++; },
        renderStatus: () => { statusRenders++; },
        onRequest: value => { request = value; requestReady.resolve(value); }
    });
    const abort = hostAbortRecorder();
    const invocation = interceptor(context.chat, 4096, abort.abort, "normal");
    await waitForAbort(await requestReady.promise);
    assert.equal(abort.record.calls, 1);
    assert.equal(request.signal.aborted, true);
    const timeoutSnapshot = {
        statusRenders,
        promptWrites: context.promptWrites || 0,
        chat: structuredClone(context.chat),
        sinks: { ...sinks },
        runtime: structuredClone(getProductionGenerationStateSnapshot())
    };
    stateLoad.resolve({ state: {}, status: "ok" });
    stateLoad.promise.then(() => settled.resolve());
    await settled.promise;
    await new Promise(resolve => setImmediate(resolve));
    await invocation;
    assert.equal(statusRenders, timeoutSnapshot.statusRenders);
    assert.equal(context.promptWrites || 0, timeoutSnapshot.promptWrites);
    assert.deepEqual(context.chat, timeoutSnapshot.chat);
    assert.deepEqual(sinks, timeoutSnapshot.sinks);
    assert.deepEqual(getProductionGenerationStateSnapshot(), timeoutSnapshot.runtime);
    assert.deepEqual(sinks, timeoutSnapshot.sinks);
    assert.deepEqual(getProductionGenerationStateSnapshot(), timeoutSnapshot.runtime);
});

test("actual production callback observes delayed state-load rejection after timeout without unhandled rejection", async () => {
    const { blueprint, context } = fixture();
    const stateLoad = deferred();
    let request;
    const requestReady = deferred();
    const unhandled = [];
    const listener = reason => unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
        const interceptor = makeInterceptor(context, {
            blueprint,
            getContext: () => context,
            getScenarioAdapterConfig: () => ({ scanDepth: 1, dateTriggerMap: {} }),
            renderStatus: () => {},
            loadChatState: () => stateLoad.promise,
            onRequest: value => { request = value; requestReady.resolve(value); }
        });
        const abort = hostAbortRecorder();
        const invocation = interceptor(context.chat, 4096, abort.abort, "normal");
        await waitForAbort(await requestReady.promise);
        assert.equal(abort.record.calls, 1);
        assert.equal(request.signal.aborted, true);
        stateLoad.reject(new Error("late state-load failure"));
        await assert.doesNotReject(stateLoad.promise.catch(() => undefined));
        await new Promise(resolve => setImmediate(resolve));
        await invocation;
        assert.deepEqual(unhandled, []);
        assert.equal(abort.record.calls, 1);
        assert.equal(context.promptWrites || 0, 0);
    } finally {
        process.removeListener("unhandledRejection", listener);
    }
});

test("actual production callback cannot reach prompt registration when its final budget dependency resolves after timeout", async () => {
    const { blueprint, context, state } = fixture();
    const budget = deferred();
    const sinks = { persist: 0, clear: 0, inject: 0, overflow: 0 };
    let request;
    const requestReady = deferred();
    let statusRenders = 0;
    const interceptor = makeInterceptor(context, {
        blueprint,
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ scanDepth: 1, dateTriggerMap: {} }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        loadChatState: async () => ({ state, status: "ok" }),
        persistChatState: async () => { sinks.persist++; },
        clearFictionLabPrompts: () => { sinks.clear++; },
        injectPromptAndCommit: () => { sinks.inject++; return true; },
        notifyPromptOverflow: () => { sinks.overflow++; },
        applyProviderTokenBudget: () => budget.promise,
        renderStatus: () => { statusRenders++; },
        onRequest: value => { request = value; requestReady.resolve(value); }
    });
    const abort = hostAbortRecorder();
    const invocation = interceptor(context.chat, 4096, abort.abort, "normal");
    await waitForAbort(await requestReady.promise);
    assert.equal(abort.record.calls, 1);
    assert.equal(request.signal.aborted, true);
    const timeoutSnapshot = { statusRenders, promptWrites: context.promptWrites || 0,
        chat: structuredClone(context.chat), sinks: { ...sinks },
        runtime: structuredClone(getProductionGenerationStateSnapshot()) };
    budget.resolve({ sections: [] });
    await new Promise(resolve => setImmediate(resolve));
    await invocation;
    assert.equal(statusRenders, timeoutSnapshot.statusRenders);
    assert.equal(context.promptWrites || 0, timeoutSnapshot.promptWrites);
    assert.deepEqual(context.chat, timeoutSnapshot.chat);
});

test("actual production callback propagates timeout cancellation into an in-flight state persistence operation", async () => {
    const { blueprint, context, state } = fixture();
    const persistStarted = deferred();
    let persistenceSignal;
    let durableCommits = 0;
    let request;
    const requestReady = deferred();
    const interceptor = makeInterceptor(context, {
        blueprint,
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ scanDepth: 1, dateTriggerMap: {} }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        loadChatState: async () => ({ state, status: "ok" }),
        evaluateScenario: () => ({ currentStoryDate: "2041-06-07", currentStoryDateSource: "manual" }),
        persistChatState: (_context, options) => {
            persistenceSignal = options.signal;
            persistStarted.resolve();
            return new Promise((resolve, reject) => {
                if (options.signal.aborted) {
                    reject(options.signal.reason);
                    return;
                }
                options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
            }).then(value => { durableCommits++; return value; });
        },
        renderStatus: () => {},
        onRequest: value => { request = value; requestReady.resolve(value); }
    });
    const abort = hostAbortRecorder();
    const invocation = interceptor(context.chat, 4096, abort.abort, "normal");
    await requestReady.promise;
    await persistStarted.promise;
    await waitForAbort(request);
    await invocation;
    assert.equal(abort.record.calls, 1);
    assert.equal(persistenceSignal.aborted, true);
    assert.equal(durableCommits, 0);
    assert.equal(context.promptWrites || 0, 0);
});

test("actual production callback cannot enter the publication mutex after timeout at the final boundary", async () => {
    const { blueprint, context, state } = fixture();
    const publicationGate = deferred();
    const publicationStarted = deferred();
    const sinks = { inject: 0, overflow: 0, render: 0 };
    let request;
    const requestReady = deferred();
    const interceptor = makeInterceptor(context, {
        blueprint,
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ scanDepth: 1, dateTriggerMap: {} }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        loadChatState: async () => ({ state, status: "ok" }),
        persistChatState: async () => {},
        applyProviderTokenBudget: async () => ({ sections: [] }),
        beforePromptRegistration: () => {
            publicationStarted.resolve();
            return publicationGate.promise;
        },
        injectPromptAndCommit: () => { sinks.inject++; return true; },
        notifyPromptOverflow: () => { sinks.overflow++; },
        renderStatus: () => { sinks.render++; },
        onRequest: value => { request = value; requestReady.resolve(value); }
    });
    const abort = hostAbortRecorder();
    const ephemeralPrompt = [{ mes: "ephemeral prompt before publication" }];
    const ephemeralSnapshot = structuredClone(ephemeralPrompt);
    const canonicalSnapshot = structuredClone(context.chat);
    const invocation = interceptor(ephemeralPrompt, 4096, abort.abort, "normal");
    await requestReady.promise;
    await publicationStarted.promise;
    await waitForAbort(request);
    assert.equal(abort.record.calls, 1);
    const timeoutSnapshot = {
        sinks: { ...sinks },
        promptWrites: context.promptWrites || 0,
        chat: structuredClone(context.chat),
        ephemeral: structuredClone(ephemeralPrompt),
        runtime: structuredClone(getProductionGenerationStateSnapshot())
    };
    publicationGate.resolve();
    await invocation;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sinks, timeoutSnapshot.sinks);
    assert.equal(context.promptWrites || 0, timeoutSnapshot.promptWrites);
    assert.deepEqual(context.chat, timeoutSnapshot.chat);
    assert.deepEqual(context.chat, canonicalSnapshot);
    assert.deepEqual(ephemeralPrompt, ephemeralSnapshot);
    assert.deepEqual(ephemeralPrompt, timeoutSnapshot.ephemeral);
    assert.deepEqual(getProductionGenerationStateSnapshot(), timeoutSnapshot.runtime);
});

test("one timed-out production invocation does not abort an independent invocation on the same chat", async () => {
    const { blueprint, context, state } = fixture();
    const delayed = deferred();
    let loads = 0;
    const requests = [];
    const firstRequestReady = deferred();
    const interceptor = makeInterceptor(context, {
        blueprint,
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ scanDepth: 1, dateTriggerMap: {} }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        loadChatState: () => ++loads === 1 ? delayed.promise : Promise.resolve({ state, status: "ok" }),
        persistChatState: async () => {},
        applyProviderTokenBudget: async () => null,
        renderStatus: () => {},
        onRequest: request => { requests.push(request); if (requests.length === 1) firstRequestReady.resolve(request); }
    });
    const firstAbort = hostAbortRecorder();
    const secondAbort = hostAbortRecorder();
    const firstPrompt = [{ mes: "first ephemeral prompt" }];
    const secondPrompt = [{ mes: "second ephemeral prompt" }];
    const firstPromptSnapshot = structuredClone(firstPrompt);
    const secondPromptSnapshot = structuredClone(secondPrompt);
    const first = interceptor(firstPrompt, 4096, firstAbort.abort, "normal");
    const second = interceptor(secondPrompt, 4096, secondAbort.abort, "quiet");
    await second;
    assert.equal(secondAbort.record.calls, 0);
    assert.equal(firstAbort.record.calls, 0);
    await waitForAbort(await firstRequestReady.promise);
    assert.equal(firstAbort.record.calls, 1);
    assert.equal(secondAbort.record.calls, 0);
    delayed.resolve({ state, status: "ok" });
    await first;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(firstAbort.record.calls, 1);
    assert.equal(secondAbort.record.calls, 0);
    assert.equal(requests.length, 2);
    assert.deepEqual(firstPrompt, firstPromptSnapshot);
    assert.deepEqual(secondPrompt, secondPromptSnapshot);
});

async function productionRequest(overrides = {}) {
    return {
        isCurrent: () => true,
        ownsChat: () => true,
        signal: { aborted: false },
        reject: () => {},
        runPromptRegistration: async (callback) => callback(),
        ...overrides
    };
}

async function runProductionOnReady(context, dependencies = {}) {
    const blueprint = { id: "stock-capability-scenario", sourceFingerprint: "sha256:stock", lorePieces: [] };
    const onReady = createProductionGenerationOnReady(dependencies);
    const request = {
        isCurrent: () => true,
        ownsChat: () => true,
        signal: { aborted: false },
        reject: () => {},
        runPromptRegistration: async (callback) => callback(),
        ...(dependencies.requestOverrides || {})
    };
    await onReady(blueprint, context, context.chat || [], 4096,
        dependencies.abort || (() => {}), "normal", request);
    return request;
}

const stockBlueprint = { id: "stock-capability-scenario", sourceFingerprint: "sha256:stock", lorePieces: [] };

function stockContext(chat = []) {
    return {
        chatId: "stock-chat",
        characterAvatar: "stock.png",
        chatMetadata: {
            functionlabScenarioBinding: { blueprintId: "stock-capability-scenario", contentHash: "sha256:stock" }
        },
        chat
    };
}

test("stock SillyTavern capability leaves the host chat array untouched when no memory store is present", async () => {
    const context = stockContext([{ mes: "canonical turn", extra: { fictionlabMemorySourceId: "m1" } }]);
    const before = structuredClone(context.chat);
    const sinks = { inject: 0, sections: [] };
    await runProductionOnReady(context, {
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ dateExtractor: null, dateTriggerMap: {}, scanDepth: 12 }),
        loadChatState: async () => ({ state: createPlaythroughState(stockBlueprint, "stock-chat"), status: "ok" }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        applyProviderTokenBudget: async () => ({ sections: [] }),
        injectPromptAndCommit: () => { sinks.inject++; return true; },
        renderStatus: () => {},
        hostGenerationDispatchCapability: { available: false, reason: "host-generation-dispatch-contract-missing" }
    });
    assert.deepEqual(context.chat, before);
    assert.equal(sinks.inject, 1);
    assert.equal(sinks.sections.length, 0);
});

test("stock SillyTavern capability leaves the host chat array untouched when memory store read is invalid", async () => {
    const context = stockContext([{ mes: "canonical turn" }]);
    const before = structuredClone(context.chat);
    await runProductionOnReady(context, {
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ dateExtractor: null, dateTriggerMap: {}, scanDepth: 12 }),
        loadChatState: async () => ({ state: createPlaythroughState(stockBlueprint, "stock-chat"), status: "ok" }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        applyProviderTokenBudget: async () => ({ sections: [] }),
        injectPromptAndCommit: () => true,
        renderStatus: () => {},
        conversationMemoryStore: { read: async () => ({ status: "unavailable" }), readLedger: async () => ({ status: "missing" }) },
        hostGenerationDispatchCapability: { available: false, reason: "host-generation-dispatch-contract-missing" }
    });
    assert.deepEqual(context.chat, before);
});

test("stock SillyTavern capability leaves the host chat array untouched when memory source fingerprint is stale", async () => {
    const context = stockContext([{ mes: "canonical turn" }]);
    const before = structuredClone(context.chat);
    const mismatchedFingerprint = "z".repeat(64);
    await runProductionOnReady(context, {
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ dateExtractor: null, dateTriggerMap: {}, scanDepth: 12 }),
        loadChatState: async () => ({ state: createPlaythroughState(stockBlueprint, "stock-chat"), status: "ok" }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        applyProviderTokenBudget: async () => ({ sections: [] }),
        injectPromptAndCommit: () => true,
        renderStatus: () => {},
        conversationMemoryStore: {
            read: async () => ({ status: "valid", record: { memory: { sourceFingerprint: mismatchedFingerprint } } }),
            readLedger: async () => ({ status: "missing" })
        },
        hostGenerationDispatchCapability: { available: false, reason: "host-generation-dispatch-contract-missing" }
    });
    assert.deepEqual(context.chat, before);
});

test("stock SillyTavern capability leaves the host chat array untouched when memory matches but there are no claims to inject", async () => {
    const context = stockContext([]);
    const before = structuredClone(context.chat);
    const matchingFingerprint = await sha256Hex("");
    await runProductionOnReady(context, {
        getContext: () => context,
        getScenarioAdapterConfig: () => ({ dateExtractor: null, dateTriggerMap: {}, scanDepth: 12 }),
        loadChatState: async () => ({ state: createPlaythroughState(stockBlueprint, "stock-chat"), status: "ok" }),
        evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
        applyProviderTokenBudget: async () => ({ sections: [] }),
        injectPromptAndCommit: () => true,
        renderStatus: () => {},
        conversationMemoryStore: {
            read: async () => ({ status: "valid", record: { memory: { sourceFingerprint: matchingFingerprint, claims: [], summaries: [] } } }),
            readLedger: async () => ({ status: "missing" })
        },
        memoryProfileAdapter: { getCompactionProfileIdentity: async () => null },
        hostGenerationDispatchCapability: { available: false, reason: "host-generation-dispatch-contract-missing" }
    });
    assert.deepEqual(context.chat, before);
});

test("R4C raw-turn splice remains disabled when host dispatch capability is unavailable even with a compaction profile adapter", async () => {
    const context = stockContext([]);
    const before = structuredClone(context.chat);
    const matchingFingerprint = await sha256Hex("");
    let spliced = false;
    const originalSplice = Array.prototype.splice;
    try {
        Array.prototype.splice = function () { spliced = true; return originalSplice.apply(this, arguments); };
        await runProductionOnReady(context, {
            getContext: () => context,
            getScenarioAdapterConfig: () => ({ dateExtractor: null, dateTriggerMap: {}, scanDepth: 12 }),
            loadChatState: async () => ({ state: createPlaythroughState(stockBlueprint, "stock-chat"), status: "ok" }),
            evaluateScenario: () => ({ currentStoryDate: null, currentStoryDateSource: null }),
            applyProviderTokenBudget: async () => ({ sections: [] }),
            injectPromptAndCommit: () => true,
            renderStatus: () => {},
            conversationMemoryStore: {
                read: async () => ({ status: "valid", record: { memory: { sourceFingerprint: matchingFingerprint, claims: [], summaries: [] } } }),
                readLedger: async () => ({ status: "missing" })
            },
            memoryProfileAdapter: { getCompactionProfileIdentity: async () => null },
            hostGenerationDispatchCapability: { available: false, reason: "host-generation-dispatch-contract-missing" }
        });
        assert.equal(spliced, false);
        assert.deepEqual(context.chat, before);
    } finally {
        Array.prototype.splice = originalSplice;
    }
});
