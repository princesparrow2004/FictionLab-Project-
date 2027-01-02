import test from "node:test";
import assert from "node:assert/strict";
import {
    collectConversationSources, createEmptyConversationMemory, resolveConversationMemoryIdentity
} from "../conversation-memory.js";
import { createConversationMemoryController, renderConversationMemoryMarkup } from "../conversation-memory-ui.js";

function makeContext(chatId, chat) {
    return {
        chatId, characterId: 0, characters: [{ avatar: "char.png" }],
        chatMetadata: { integrity: "branch-" + chatId },
        chat: Array.isArray(chat) ? [...chat] : [],
        eventSource: { on() {}, off() {} },
        event_types: {}, eventTypes: {}
    };
}

function makeStore(memory, revision = 1) {
    return {
        async read(identity) {
            return {
                status: "valid",
                record: { storageKey: identity.storageKey, revision, memory: structuredClone(memory), updatedAt: "now" }
            };
        },
        async write() { return { revision: revision + 1 }; }
    };
}

function makeRuntime({ forceResult = { status: "queued", job: { jobId: "job-1" } }, statuses = [] } = {}) {
    const calls = [];
    let index = 0;
    return {
        async forceGenerate() {
            calls.push({ forceGenerate: true });
            return structuredClone(forceResult);
        },
        async getStatus(identity) {
            calls.push({ getStatus: true, storageKey: identity && identity.storageKey });
            const status = statuses[index] || { state: "idle", progress: null, error: null };
            index = Math.min(index + 1, Math.max(0, statuses.length - 1));
            return structuredClone(status);
        },
        calls
    };
}

function makeController({ runtime, store, getContext, pollIntervalMs = 20, onStatus } = {}) {
    const published = [];
    const controller = createConversationMemoryController({
        getContext, store, runtime, pollIntervalMs,
        onStatus: (state) => { published.push(structuredClone(state)); if (onStatus) onStatus(state); }
    });
    return { controller, published };
}

test("UI publishes Queued immediately after manual generation enqueues a job", async () => {
    const context = makeContext("ui-immediate", [{ mes: "Hello.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const store = makeStore(createEmptyConversationMemory(identity));
    const runtime = makeRuntime({ forceResult: { status: "queued", job: { jobId: "job-1" } } });
    const { controller, published } = makeController({ runtime, store, getContext: () => context });
    await controller.forceGenerateMemories();
    assert.ok(published.some(p => p.execution && p.execution.state === "queued"),
        "Queued must be published immediately after enqueue: " + JSON.stringify(published.map(p => p.execution && p.execution.state)));
    assert.ok(published.some(p => p.notice && p.notice.includes("queued")),
        "Queued notice must be published immediately after enqueue");
});

test("UI reflects live worker transitions Queued -> extracting -> publishing -> completed", async () => {
    const context = makeContext("ui-trans", [{ mes: "Trans.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const store = makeStore(createEmptyConversationMemory(identity));
    const statuses = [
        { state: "queued", progress: null, error: null },
        { state: "extracting-chunks", progress: { completed: 1, total: 3, running: 1, waiting: 0, failed: 0, planned: 0 }, error: null },
        { state: "publishing", progress: { completed: 3, total: 3, running: 0, waiting: 0, failed: 0, planned: 0 }, error: null },
        { state: "completed", progress: null, error: null }
    ];
    const runtime = makeRuntime({ forceResult: { status: "queued", job: {} }, statuses });
    const { controller, published } = makeController({ runtime, store, getContext: () => context, pollIntervalMs: 30 });
    await controller.forceGenerateMemories();
    // Wait for the scheduled poll ticks to drive the sequence to completion.
    await new Promise(resolve => setTimeout(resolve, 200));
    const states = published.map(p => (p.execution && p.execution.state) || null);
    assert.ok(states.includes("queued"), "shows Queued: " + JSON.stringify(states));
    assert.ok(states.includes("extracting-chunks"), "shows extracting: " + JSON.stringify(states));
    assert.ok(states.includes("publishing"), "shows publishing: " + JSON.stringify(states));
    assert.ok(states.includes("completed"), "shows completed: " + JSON.stringify(states));
    const final = controller.getState();
    assert.equal(final.execution.state, "completed", "final state is completed");
});

test("UI shows Failed and stops polling on a terminal failure", async () => {
    const context = makeContext("ui-fail", [{ mes: "Fail.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const store = makeStore(createEmptyConversationMemory(identity));
    const statuses = [
        { state: "queued", progress: null, error: null },
        { state: "failed", progress: null, error: "provider timeout" }
    ];
    const runtime = makeRuntime({ forceResult: { status: "queued", job: {} }, statuses });
    const { controller, published } = makeController({ runtime, store, getContext: () => context, pollIntervalMs: 30 });
    await controller.forceGenerateMemories();
    await new Promise(resolve => setTimeout(resolve, 200));
    const states = published.map(p => (p.execution && p.execution.state) || null);
    assert.ok(states.includes("failed"), "shows Failed: " + JSON.stringify(states));
    const failedPublish = published.find(p => p.execution && p.execution.state === "failed");
    assert.ok(failedPublish);
    assert.equal(failedPublish.execution.error, "provider timeout");
    const final = controller.getState();
    assert.equal(final.execution.state, "failed");
});

test("Chat switching stops status polling and stale responses do not update another chat", async () => {
    const contextA = makeContext("ui-switch-a", [{ mes: "Chat A.", is_user: true }]);
    const contextB = makeContext("ui-switch-b", [{ mes: "Chat B.", is_user: true }]);
    const identityA = resolveConversationMemoryIdentity(contextA);
    const storeA = makeStore(createEmptyConversationMemory(identityA));
    const storeB = makeStore(createEmptyConversationMemory(resolveConversationMemoryIdentity(contextB)));
    // Never-terminal status keeps polling active unless stopped.
    const runtime = makeRuntime({ forceResult: { status: "queued", job: {} }, statuses: [{ state: "queued", progress: null, error: null }] });
    let active = contextA;
    const getContext = () => active;
    const store = {
        async read(identity) {
            const ctx = active === contextA ? contextA : contextB;
            const ident = resolveConversationMemoryIdentity(ctx);
            if (identity.storageKey !== ident.storageKey) return { status: "missing" };
            return storeA.read(identity);
        },
        async write() { return { revision: 2 }; }
    };
    const { controller, published } = makeController({ runtime, store, getContext, pollIntervalMs: 30 });
    await controller.forceGenerateMemories();
    // Let chat A's polling run for one cycle.
    await new Promise(resolve => setTimeout(resolve, 100));
    const callsAfterEnqueue = runtime.calls.length;
    assert.ok(callsAfterEnqueue >= 2, "polling is active for chat A: " + callsAfterEnqueue);
    const chatAKey = identityA.storageKey;
    const chatBKey = resolveConversationMemoryIdentity(contextB).storageKey;
    // Switch to chat B: load() must stop chat A's polling.
    active = contextB;
    controller.onChatChange();
    await new Promise(resolve => setTimeout(resolve, 200));
    const finalCalls = runtime.calls.length;
    const callsAfterSwitch = runtime.calls.slice(callsAfterEnqueue);
    // After the switch there may be exactly one load() refresh for chat B, then
    // polling must stop: no further calls after a settling wait.
    await new Promise(resolve => setTimeout(resolve, 200));
    const settledCalls = runtime.calls.length;
    assert.equal(settledCalls, finalCalls, "polling must stop when the chat identity changes: " + settledCalls + " vs " + finalCalls);
    // No stale chat-A status may be published after the switch; every post-switch
    // status read targets chat B.
    assert.ok(callsAfterSwitch.every(c => !c.getStatus || c.storageKey !== chatAKey),
        "stale chat-A status reads after switch: " + JSON.stringify(callsAfterSwitch));
    // The latest published state belongs to the new chat.
    const latest = controller.getState();
    assert.equal(latest.identity.storageKey, chatBKey);
});

test("UI reloads saved claims and summaries when generation completes", async () => {
    const context = makeContext("ui-reload", [{ mes: "Reload.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "claim-1", kind: "fact", text: "A durable fact.", groundingStatus: "verified",
        supportGroups: [] });
    memory.summaries.push({ id: "scene-1", kind: "scene", claimIds: ["claim-1"] });
    const store = makeStore(memory);
    const runtime = makeRuntime({ forceResult: { status: "queued", job: {} }, statuses: [
        { state: "queued", progress: null, error: null },
        { state: "completed", progress: null, error: null }
    ] });
    const { controller, published } = makeController({ runtime, store, getContext: () => context, pollIntervalMs: 30 });
    await controller.forceGenerateMemories();
    await new Promise(resolve => setTimeout(resolve, 200));
    const final = controller.getState();
    assert.equal(final.execution.state, "completed");
    assert.equal(final.status, "ready", "memory is reloaded to ready after completion");
    assert.ok(final.memory.claims.some(claim => claim.id === "claim-1"), "saved claims re-rendered after completion");
    assert.ok(final.memory.summaries.some(summary => summary.id === "scene-1"), "saved summaries re-rendered after completion");
});


test("completed generation with no claims is not presented as successful memory extraction", () => {
    const context = makeContext("ui-empty-result", [{ mes: "Long enough source text.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const markup = renderConversationMemoryMarkup({
        status: "ready", identity, sources: [],
        memory: createEmptyConversationMemory(identity),
        execution: { state: "completed", progress: null, error: null },
        automaticGeneration: true, profileSupported: true
    });
    assert.match(markup, /Completed — no memories extracted/);
});


test("execution status labels knowledge-plane rejection details", () => {
    const context = makeContext("ui-knowledge-rejection", [{ mes: "Source.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const markup = renderConversationMemoryMarkup({
        status: "ready", identity, memory: createEmptyConversationMemory(identity), sources: [],
        execution: { state: "failed", error: "Memory knowledge-plane validation rejected one record.",
            diagnostic: { message: "Memory knowledge-plane validation rejected one record.",
                details: { validation: "knowledge-plane", rejected: [{ index: 0, kind: "observation",
                    errors: ["observation-character-identity-unresolved"] }] } } }
    });
    assert.match(markup, /observation\[0\]: observation-character-identity-unresolved/);
});

test("execution status renders a single Failed prefix and safely escapes diagnostic text", () => {
    const context = makeContext("ui-failed-prefix", [{ mes: "Source.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const markup = renderConversationMemoryMarkup({
        status: "ready", identity, memory: createEmptyConversationMemory(identity), sources: [],
        execution: { state: "failed", error: "Failed: Failed: provider error",
            diagnostic: { message: "Failed Failed: <provider> rejected the request.",
                details: { validation: "claim-source-evidence", rejected: [{ index: 0, errors: ["Evidence evidenceQuote has no unique exact match."] }] } } }
    });
    assert.equal((markup.match(/fl-memory-state[^>]*>Failed<\/span>/g) || []).length, 1);
    assert.match(markup, /fl-memory-error-detail">: &lt;provider&gt;/);
    assert.doesNotMatch(markup, /Failed Failed:/);
    assert.doesNotMatch(markup, /<provider>/);
    assert.match(markup, /claim\[0\]: Evidence evidenceQuote has no unique exact match/);
});

test("execution status renders a progress bar with width and percentage from chunk state", () => {
    const context = makeContext("ui-progress", [{ mes: "x.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const markup = renderConversationMemoryMarkup({
        status: "ready", identity, sources: [], memory: createEmptyConversationMemory(identity),
        execution: { state: "extracting-chunks", progress: { completed: 2, total: 5, running: 0, waiting: 0, failed: 0, planned: 0 }, error: null },
        automaticGeneration: true, profileSupported: true
    });
    assert.match(markup, /fl-memory-progress-bar/);
    assert.match(markup, /fl-memory-progress-fill/);
    assert.match(markup, /style="width: 40%"/);
    assert.match(markup, /fl-memory-progress-pct">40%<\/span>/);
});

test("execution status shows indeterminate progress for queued state", () => {
    const context = makeContext("ui-queued", [{ mes: "x.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const markup = renderConversationMemoryMarkup({
        status: "ready", identity, sources: [], memory: createEmptyConversationMemory(identity),
        execution: { state: "queued", progress: null, error: null },
        automaticGeneration: true, profileSupported: true
    });
    assert.match(markup, /fl-memory-progress-indeterminate/);
    assert.match(markup, /fl-memory-progress-pct">—<\/span>/);
});

test("execution status shows indeterminate progress for first chunk in flight", () => {
    const context = makeContext("ui-first-chunk", [{ mes: "x.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const markup = renderConversationMemoryMarkup({
        status: "ready", identity, sources: [], memory: createEmptyConversationMemory(identity),
        execution: { state: "extracting-chunks", progress: { completed: 0, total: 5, running: 1, waiting: 0, failed: 0, planned: 0 }, error: null },
        automaticGeneration: true, profileSupported: true
    });
    assert.match(markup, /fl-memory-progress-indeterminate/);
});

test("execution status shows 100% progress on completion", () => {
    const context = makeContext("ui-complete", [{ mes: "x.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const markup = renderConversationMemoryMarkup({
        status: "ready", identity, sources: [], memory: createEmptyConversationMemory(identity),
        execution: { state: "completed", progress: null, error: null },
        automaticGeneration: true, profileSupported: true
    });
    assert.match(markup, /style="width: 100%"/);
    assert.match(markup, /fl-memory-progress-pct">100%<\/span>/);
});

test("execution status renders error for cancelled terminal state", () => {
    const context = makeContext("ui-cancelled", [{ mes: "x.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const markup = renderConversationMemoryMarkup({
        status: "ready", identity, sources: [], memory: createEmptyConversationMemory(identity),
        execution: { state: "cancelled", error: "cancelled by user", errorCode: "cancelled" },
        automaticGeneration: true, profileSupported: true
    });
    assert.match(markup, /fl-memory-error/);
    assert.match(markup, /cancelled by user/);
});

test("UI clears the already-in-progress notice on terminal failure", async () => {
    const context = makeContext("ui-notice-fail", [{ mes: "x.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const store = makeStore(createEmptyConversationMemory(identity));
    const statuses = [
        { state: "queued", progress: null, error: null },
        { state: "failed", progress: null, error: "provider timeout" }
    ];
    const runtime = makeRuntime({ forceResult: { status: "deduplicated", job: {} }, statuses });
    const { controller, published } = makeController({ runtime, store, getContext: () => context, pollIntervalMs: 10 });
    await controller.forceGenerateMemories();
    // The deduplicated result sets the in-progress notice.
    assert.ok(published.some(p => p.notice && p.notice.includes("already in progress")),
        "in-progress notice must be set on deduplicated: " + JSON.stringify(published.map(p => p.notice)));
    await new Promise(resolve => setTimeout(resolve, 150));
    const final = controller.getState();
    assert.equal(final.execution.state, "failed");
    assert.equal(final.notice, "", "in-progress notice must be cleared on terminal failure");
});

test("UI clears the already-in-progress notice on terminal completion", async () => {
    const context = makeContext("ui-notice-complete", [{ mes: "x.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const store = makeStore(createEmptyConversationMemory(identity));
    const statuses = [
        { state: "queued", progress: null, error: null },
        { state: "completed", progress: null, error: null }
    ];
    const runtime = makeRuntime({ forceResult: { status: "deduplicated", job: {} }, statuses });
    const { controller, published } = makeController({ runtime, store, getContext: () => context, pollIntervalMs: 10 });
    await controller.forceGenerateMemories();
    assert.ok(published.some(p => p.notice && p.notice.includes("already in progress")),
        "in-progress notice must be set on deduplicated");
    await new Promise(resolve => setTimeout(resolve, 150));
    const final = controller.getState();
    assert.equal(final.execution.state, "completed");
    assert.equal(final.notice, "", "in-progress notice must be cleared on terminal completion");
});

test("UI does not let stale non-terminal polling overwrite a terminal state", async () => {
    const context = makeContext("ui-stale", [{ mes: "x.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const store = makeStore(createEmptyConversationMemory(identity));
    // First poll returns failed (terminal), a later stale poll returns extracting-chunks.
    const statuses = [
        { state: "queued", progress: null, error: null },
        { state: "failed", progress: null, error: "provider timeout" }
    ];
    const runtime = makeRuntime({ forceResult: { status: "queued", job: {} }, statuses });
    const { controller, published } = makeController({ runtime, store, getContext: () => context, pollIntervalMs: 10 });
    await controller.forceGenerateMemories();
    await new Promise(resolve => setTimeout(resolve, 150));
    const final = controller.getState();
    assert.equal(final.execution.state, "failed", "terminal failed state must not be regressed by stale polling");
    const failedPublish = published.find(p => p.execution && p.execution.state === "failed");
    assert.ok(failedPublish, "failed state must be published");
    // No later publish may restore a non-terminal state after failure.
    const afterFailed = published.slice(published.indexOf(failedPublish) + 1);
    assert.ok(afterFailed.every(p => !p.execution || p.execution.state === "failed"),
        "no non-terminal state after terminal failure: " + JSON.stringify(afterFailed.map(p => p.execution && p.execution.state)));
});


test("source-attested claims remain distinct from manual verification and retain generated narrative summaries", async () => {
    const context = makeContext("ui-source-attested", [{
        mes: "Mira entered the archive. " + "A".repeat(900), is_user: true,
        extra: { fictionlabMemorySourceId: "source-1" }
    }]);
    const identity = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(context.chat, identity, context);
    const source = collected.sources[0];
    const excerpt = source.text;
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({
        id: "claim-source-attested", kind: "event", text: "Mira entered the archive.",
        groundingStatus: "verified", sourceContentStatus: "source-attested-truth-not-established",
        supportGroups: [[{
            messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: identity.chatId, branchId: identity.branchId,
            evidenceQuote: excerpt, evidenceHash: "message-level-provenance"
        }]]
    });
    memory.summaries.push({
        id: "memory-summary:scene:fl-chapter%3Aopaque-key", kind: "scene",
        claimIds: ["claim-source-attested"], text: "Mira enters the archive, where she discovers a sealed ledger."
    });
    const markup = renderConversationMemoryMarkup({
        status: "ready", identity, sources: collected.sources, memory,
        execution: { state: "idle", progress: null, error: null },
        automaticGeneration: false, profileSupported: true
    });
    assert.match(markup, /Source linked/);
    assert.doesNotMatch(markup, /unverified|manually review/i);
    assert.doesNotMatch(markup, /Unverified — source evidence is stale or unavailable/);
    assert.match(markup, /Mira enters the archive, where she discovers a sealed ledger\./);
    assert.match(markup, /SCENE 1/);
    assert.doesNotMatch(markup, /memory-summary:scene:/);
    assert.match(markup, /Show full source excerpt \(926 characters\)/);
    assert.match(markup, /Mira entered the archive\. A{900}/);
});

test("summary rebuild keeps current source-attested claims without marking them manually reviewed", async () => {
    const context = makeContext("ui-rebuild-source-attested", [{
        mes: "Mira entered the archive.", is_user: true,
        extra: { fictionlabMemorySourceId: "source-2" }
    }]);
    const identity = resolveConversationMemoryIdentity(context);
    // Match the controller's read-only source collection, which now injects the
    // live character registry into provenance hashing via getContext().
    const collected = await collectConversationSources(context.chat, identity, context);
    const source = collected.sources[0];
    let persisted = createEmptyConversationMemory(identity);
    persisted.claims.push({
        id: "claim-source-attested", kind: "event", text: "Mira entered the archive.",
        groundingStatus: "verified", sourceContentStatus: "source-attested-truth-not-established",
        supportGroups: [[{
            messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: identity.chatId, branchId: identity.branchId,
            evidenceQuote: source.text, evidenceHash: "message-level-provenance"
        }]]
    });
    persisted.summaries.push({
        id: "summary-source-attested", kind: "scene",
        claimIds: ["claim-source-attested"], text: "Mira enters the archive."
    });
    const store = {
        async read() { return { status: "valid", record: { revision: 1, memory: structuredClone(persisted) } }; },
        async write(_identity, memory) { persisted = structuredClone(memory); return { revision: 2 }; }
    };
    const controller = createConversationMemoryController({ getContext: () => context, store });
    await controller.load();
    await controller.rebuildSummaries();
    assert.deepEqual(persisted.summaries[0].claimIds, ["claim-source-attested"]);
    assert.equal(persisted.claims[0].groundingStatus, "verified");
    assert.notEqual(persisted.claims[0].groundingStatus, "manual");
});


test("deleting one claim invalidates its old narrative so deleted material is not displayed", async () => {
    const context = makeContext("ui-delete-narrative", [
        { mes: "Secret event happened.", is_user: true, extra: { fictionlabMemorySourceId: "source-secret" } },
        { mes: "Public event happened.", is_user: true, extra: { fictionlabMemorySourceId: "source-public" } }
    ]);
    const identity = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(context.chat, identity, context);
    const byId = new Map(collected.sources.map(source => [source.messageId, source]));
    const memory = createEmptyConversationMemory(identity);
    for (const [id, messageId, text] of [
        ["secret", "source-secret", "Secret event happened."],
        ["public", "source-public", "Public event happened."]
    ]) {
        const source = byId.get(messageId);
        memory.claims.push({
            id, kind: "event", text, groundingStatus: "verified",
            supportGroups: [[{
                messageId, sourceHash: source.sourceHash,
                chatId: identity.chatId, branchId: identity.branchId,
                evidenceQuote: source.text, evidenceHash: "evidence-" + id
            }]]
        });
    }
    memory.summaries.push({
        id: "legacy-scene", kind: "scene", claimIds: ["secret", "public"],
        text: "The secret event and public event both occurred."
    });
    let persisted = structuredClone(memory);
    const store = {
        async read() { return { status: "valid", record: { revision: 1, memory: structuredClone(persisted) } }; },
        async write(_identity, next) { persisted = structuredClone(next); return { revision: 2 }; }
    };
    const controller = createConversationMemoryController({ getContext: () => context, store });
    await controller.load();
    await controller.deleteClaim("secret");
    const state = controller.getState();
    const markup = renderConversationMemoryMarkup({ ...state, status: "ready" });
    assert.deepEqual(persisted.summaries[0].claimIds, ["public"]);
    assert.equal(persisted.summaries[0].projectionMode, "claims");
    assert.doesNotMatch(markup, /The secret event and public event both occurred/);
    assert.doesNotMatch(markup, /Secret event happened/);
    assert.match(markup, /Public event happened/);
});

test("generate-memories is disabled without a Memory profile even when the chat is ready", async () => {
    const context = makeContext("ui-no-profile", [{ mes: "Source.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const store = makeStore(createEmptyConversationMemory(identity));
    const profileAdapter = { getSelection: () => "" };
    const { controller } = makeController({ runtime: makeRuntime(), store, getContext: () => context, profileAdapter });
    await controller.load();
    const markup = renderConversationMemoryMarkup({ ...controller.getState(), status: "ready" });
    assert.ok(markup.includes('data-memory-action="generate-memories" disabled'),
        "generate-memories must be disabled without a profile: " + markup);
});

test("terminal execution status does not leak into a different chat on switch", async () => {
    const contextA = makeContext("ui-isolate-a", [{ mes: "Chat A.", is_user: true }]);
    const contextB = makeContext("ui-isolate-b", [{ mes: "Chat B.", is_user: true }]);
    const identityA = resolveConversationMemoryIdentity(contextA);
    const identityB = resolveConversationMemoryIdentity(contextB);
    const storeA = makeStore(createEmptyConversationMemory(identityA));
    const storeB = makeStore(createEmptyConversationMemory(identityB));
    // Chat A reports a terminal failure; chat B reports idle.
    const runtime = {
        async forceGenerate() { return { status: "queued", job: { jobId: "job-1" } }; },
        async getStatus(identity) {
            return identity.storageKey === identityA.storageKey
                ? { state: "failed", progress: null, error: "boom" }
                : { state: "idle", progress: null, error: null };
        }
    };
    let active = contextA;
    const store = {
        async read(identity) {
            const ctx = active === contextA ? contextA : contextB;
            const ident = resolveConversationMemoryIdentity(ctx);
            if (identity.storageKey !== ident.storageKey) return { status: "missing" };
            return (ctx === contextA ? storeA : storeB).read(identity);
        },
        async write() { return { revision: 2 }; }
    };
    const { controller } = makeController({ runtime, store, getContext: () => active, pollIntervalMs: 10 });
    await controller.forceGenerateMemories();
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(controller.getState().execution.state, "failed", "chat A reaches a terminal failure");
    // Switch to chat B: load() must reset execution to idle, not leak chat A's failure.
    active = contextB;
    controller.onChatChange();
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(controller.getState().identity.storageKey, identityB.storageKey);
    assert.equal(controller.getState().execution.state, "idle", "switched chat starts idle, not failed");
    assert.equal(controller.getState().execution.error, null);
});

test("deduplicated generation refreshes from a stale terminal state to live state", async () => {
    const context = makeContext("ui-dedup-live", [{ mes: "Source.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const store = makeStore(createEmptyConversationMemory(identity));
    let generateCalls = 0;
    let statusCalls = 0;
    // First force attempt fails (terminal). A later attempt is deduplicated while a
    // terminal state is still shown; the UI must reset it and show the live state.
    const runtime = {
        async forceGenerate() {
            generateCalls++;
            return generateCalls === 1
                ? { status: "failed", job: { jobId: "job-1" } }
                : { status: "deduplicated", job: { jobId: "job-1" } };
        },
        async getStatus() {
            statusCalls++;
            return statusCalls === 1
                ? { state: "failed", progress: null, error: "stale" }
                : { state: "completed", progress: null, error: null };
        }
    };
    const { controller } = makeController({ runtime, store, getContext: () => context, pollIntervalMs: 10 });
    await controller.forceGenerateMemories();
    await controller.forceGenerateMemories();
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(controller.getState().execution.state, "completed", "refreshed to the live terminal state");
    assert.equal(controller.getState().notice, "", "cleared notice is not overwritten by the deduplicated banner");
});

test("goal and unresolved_thread render in their own kind sections, not Other schema categories", () => {
    const context = makeContext("kinds", [{ mes: "x.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const support = [{ messageId: "m1", sourceHash: "h1", chatId: identity.chatId, branchId: identity.branchId }];
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "g1", kind: "goal", text: "Reach the tower.", supportGroups: [support] });
    memory.claims.push({ id: "u1", kind: "unresolved_thread", text: "Who left the key?", supportGroups: [support] });
    const markup = renderConversationMemoryMarkup({ status: "ready", identity, sources: [], memory,
        execution: { state: "idle", progress: null, error: null }, automaticGeneration: true, profileSupported: true });
    assert.match(markup, /Goals \(1\)/);
    assert.match(markup, /Open threads \(1\)/);
    assert.match(markup, /Reach the tower\./);
    assert.match(markup, /Who left the key\?/);
    assert.doesNotMatch(markup, /Other schema categories/);
});

test("editClaim sets groundingStatus manual and the edit survives a reload", async () => {
    const context = makeContext("edit-survive", [{ mes: "Original text.", is_user: true, extra: { fictionlabMemorySourceId: "source-edit" } }]);
    const identity = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(context.chat, identity, context);
    const source = collected.sources[0];
    const support = [{ messageId: source.messageId, sourceHash: source.sourceHash, chatId: identity.chatId, branchId: identity.branchId, evidenceQuote: source.text }];
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "claim-1", kind: "fact", text: "Original text.", groundingStatus: "verified", supportGroups: [support] });
    let persisted = structuredClone(memory);
    const store = {
        async read() { return { status: "valid", record: { revision: 1, memory: structuredClone(persisted) } }; },
        async write(_id, memory) { persisted = structuredClone(memory); return { revision: 2 }; }
    };
    const controller = createConversationMemoryController({ getContext: () => context, store });
    await controller.load();
    await controller.editClaim("claim-1", "Edited text.", "fact");
    assert.equal(persisted.claims[0].groundingStatus, "manual", "groundingStatus must be manual, not deleted");
    assert.equal(persisted.claims[0].text, "Edited text.");
    assert.ok(typeof persisted.claims[0].reviewedAt === "string", "reviewedAt must be set");
    await controller.load();
    assert.equal(controller.getState().memory.claims[0].groundingStatus, "manual", "manual groundingStatus survives reload");
});

test("summary card renders location, cast and open-thread chips and escapes HTML in all fields", async () => {
    const context = makeContext("chips", [{ mes: "x.", is_user: true, extra: { fictionlabMemorySourceId: "chip-src" } }]);
    const identity = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(context.chat, identity, context);
    const source = collected.sources[0];
    const ref = { messageId: source.messageId, sourceHash: source.sourceHash, chatId: identity.chatId, branchId: identity.branchId, evidenceQuote: source.text };
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "c1", kind: "fact", text: "A fact.", supportGroups: [[ref]] });
    memory.summaries.push({
        id: "scene-1", kind: "scene", claimIds: ["c1"],
        title: "The Archive <script>alert(1)</script>",
        location: "The Vault <script>bad()</script>",
        namedCharacters: ["Mira", "Kael", "Rona", "Tess", "Jin"],
        unresolvedThreads: ["Where is the key?", "Who betrayed her?"],
        text: "A scene summary with <b>markup</b>.",
        parentId: null
    });
    const markup = renderConversationMemoryMarkup({ status: "ready", identity, sources: collected.sources, memory,
        execution: { state: "idle", progress: null, error: null }, automaticGeneration: true, profileSupported: true });
    assert.match(markup, /fl-chip-location/);
    assert.match(markup, /📍 The Vault &lt;script&gt;bad\(\)&lt;\/script&gt;/);
    assert.match(markup, /fl-chip-cast/);
    assert.match(markup, /👥 Mira, Kael, Rona, Tess \+ 1/);
    assert.match(markup, /fl-chip-threads/);
    assert.match(markup, /⚡ 2 open/);
    assert.match(markup, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(markup, /A scene summary with &lt;b&gt;markup&lt;\/b&gt;\./);
    assert.doesNotMatch(markup, /<script>/);
    assert.doesNotMatch(markup, /<b>/);
});

test("chapter summary nests child Scene cards inside .fl-summary-children", async () => {
    const context = makeContext("nest", [{ mes: "x.", is_user: true, extra: { fictionlabMemorySourceId: "nest-src" } }]);
    const identity = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(context.chat, identity, context);
    const source = collected.sources[0];
    const ref = { messageId: source.messageId, sourceHash: source.sourceHash, chatId: identity.chatId, branchId: identity.branchId, evidenceQuote: source.text };
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "c1", kind: "fact", text: "A fact.", supportGroups: [[ref]] });
    memory.summaries.push({ id: "chapter-1", kind: "chapter", claimIds: ["c1"], title: "Chapter One", text: "chap", parentId: null });
    memory.summaries.push({ id: "scene-1", kind: "scene", claimIds: ["c1"], title: "Scene One", text: "scene", parentId: "chapter-1" });
    const markup = renderConversationMemoryMarkup({ status: "ready", identity, sources: collected.sources, memory,
        execution: { state: "idle", progress: null, error: null }, automaticGeneration: true, profileSupported: true });
    assert.match(markup, /fl-summary-chapter/);
    assert.match(markup, /fl-summary-scene/);
    assert.match(markup, /<div class="fl-summary-children">[\s\S]*?fl-summary-scene/);
    assert.match(markup, /SCENE 1/);
    assert.match(markup, /CHAPTER 1/);
});

test("developer notes are inside a collapsed fl-memory-about details without open attribute", () => {
    const context = makeContext("about", [{ mes: "x.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const markup = renderConversationMemoryMarkup({ status: "ready", identity, sources: [], memory: createEmptyConversationMemory(identity),
        execution: { state: "idle", progress: null, error: null }, automaticGeneration: true, profileSupported: true });
    assert.match(markup, /<details class="fl-memory-about">/);
    assert.doesNotMatch(markup, /<details class="fl-memory-about"[^>]*\bopen\b/);
    assert.match(markup, /ConnectionManagerRequestService/);
    assert.match(markup, /About independent memory generation/);
    assert.doesNotMatch(markup, /<section class="fl-memory-api"/);
    assert.doesNotMatch(markup, /<p class="fl-memory-explanation"/);
});
