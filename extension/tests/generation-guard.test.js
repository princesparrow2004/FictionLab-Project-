import test from "node:test";
import assert from "node:assert/strict";
import { createFictionLabGenerateInterceptor } from "../generation-guard.js";
import { createSillyTavernGenerationInvocationAdapter } from "../conversation-memory-sillytavern-adapter.js";

function makeContext(chatId = "bound-chat") {
    return { chatId, chatMetadata: {
        functionlabScenarioBinding: { blueprintId: "scenario", contentHash: "hash" }
    } };
}

// Mirrors SillyTavern 1.20.2 public/scripts/extensions.js runGenerationInterceptors:
// each Generate() call owns its abort closure; exceptions are logged and do not abort.
async function hostRun(interceptor, chat, type, dispatch) {
    let aborted = false;
    let exitImmediately = false;
    const abort = immediately => {
        aborted = true;
        exitImmediately = immediately;
    };
    try {
        await interceptor(chat, 4096, abort, type);
    } catch {
        // The host catches interceptor failures and continues unless abort() was called.
    }
    if (exitImmediately) return { dispatched: false, aborted };
    await dispatch();
    return { dispatched: true, aborted };
}

function makeRawHostHarness() {
    const listeners = new Map();
    const eventSource = {
        on(name, listener) {
            const rows = listeners.get(name) || [];
            rows.push(listener);
            listeners.set(name, rows);
        },
        removeListener(name, listener) {
            const rows = listeners.get(name) || [];
            const index = rows.indexOf(listener);
            if (index >= 0) rows.splice(index, 1);
        },
        async emit(name, ...args) {
            for (const listener of [...(listeners.get(name) || [])]) {
                try { await listener(...args); } catch { /* actual EventEmitter logs and continues */ }
            }
        },
        listenerCount(name) { return (listeners.get(name) || []).length; }
    };
    async function generateRaw(label, promptReady, dispatch) {
        const abortController = new AbortController();
        const eventAbortController = new AbortController();
        const abortHook = () => {
            abortController.abort(new Error("Cancelled by stop event"));
            eventAbortController.abort(new Error("Cancelled by extension"));
        };
        eventSource.on("generation_stopped", abortHook);
        try {
            const eventData = { chat: [{ role: "user", content: label }], dryRun: false };
            await eventSource.emit("chat_completion_prompt_ready", eventData);
            eventAbortController.signal.throwIfAborted();
            return await dispatch(eventData.chat, abortController.signal);
        } finally {
            eventSource.removeListener("generation_stopped", abortHook);
        }
    }
    return { eventSource, generateRaw };
}

test("generation interceptor aborts with visible error when a bound scenario cannot load", async () => {
    const calls = [];
    const context = makeContext();
    const interceptor = createFictionLabGenerateInterceptor({
        getContext: () => context,
        getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: null, error: "Scenario missing; re-import this scenario." }),
        toastr: { error: message => calls.push(["toastr", message]) },
        onReady: () => calls.push(["ready"])
    });
    let abortValue;
    await interceptor([], 1000, value => { abortValue = value; }, "normal");
    assert.equal(abortValue, true);
    assert.equal(calls[0][0], "toastr");
    assert.match(calls[0][1], /re-import this scenario/i);
    assert.equal(calls.some(call => call[0] === "ready"), false);
});

test("generation interceptor allows chats with no scenario binding to generate normally", async () => {
    const calls = [];
    const context = { chatId: "plain-chat", chatMetadata: {} };
    const interceptor = createFictionLabGenerateInterceptor({
        getContext: () => context,
        getStorage: () => ({}),
        resolveBlueprint: async () => { throw new Error("must not resolve without a binding"); },
        toastr: { error: message => calls.push(["toastr", message]) },
        onReady: () => calls.push(["ready"])
    });
    let abortCalled = false;
    await interceptor([], 1000, () => { abortCalled = true; }, "normal");
    assert.equal(abortCalled, false);
    assert.deepEqual(calls, []);
});

test("generation interceptor recognizes a scenario bound only to the Host Character Card", async () => {
    const calls = [];
    const context = { chatId: "branch-chat", characterId: 0, chatMetadata: {},
        characters: [{ data: { extensions: { fictionlab: { blueprintId: "scenario", contentHash: "hash" } } } }] };
    const interceptor = createFictionLabGenerateInterceptor({
        getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] }, error: null }),
        onReady: () => calls.push("ready")
    });
    await interceptor([], 1000, () => calls.push("abort"), "normal");
    assert.deepEqual(calls, ["ready"]);
});

test("generation interceptor unshallows a Host Character Card before checking its binding", async () => {
    const context = { chatId: "branch-chat", characterId: 0, chatMetadata: {},
        characters: [{ shallow: true }] };
    const interceptor = createFictionLabGenerateInterceptor({
        getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] }, error: null }),
        onReady: () => "ready"
    });
    context.unshallowCharacter = async index => {
        assert.equal(index, 0);
        context.characters[0] = { data: { extensions: { fictionlab: { blueprintId: "scenario", contentHash: "hash" } } } };
    };
    assert.equal(await interceptor([], 1000, () => assert.fail("should not abort"), "normal"), "ready");
});

test("generation interceptor treats legacy Host Character Cards without a content hash as unbound", async () => {
    for (const legacyBinding of [{ blueprintId: "legacy-scenario" }, { scenarioId: "legacy-scenario" }]) {
        const calls = [];
        const context = { chatId: "new-chat", characterId: 0, chatMetadata: {},
            characters: [{ data: { extensions: { fictionlab: legacyBinding } } }] };
        const interceptor = createFictionLabGenerateInterceptor({
            getContext: () => context,
            getStorage: () => ({}),
            resolveBlueprint: async () => { throw new Error("legacy card must not be resolved"); },
            toastr: { error: message => calls.push(["toastr", message]) },
            onReady: () => calls.push(["ready"])
        });
        let aborted = false;
        await interceptor([], 1000, () => { aborted = true; }, "normal");
        assert.equal(aborted, false);
        assert.deepEqual(calls, []);
    }
});

test("ordinary, regenerate, swipe, continuation, quiet and group-member callbacks retain request-local ownership", async () => {
    const calls = [];
    const context = makeContext("lifecycle-chat");
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: (...args) => calls.push({ type: args[5], request: args[6] }) });
    // SillyTavern's group wrapper calls Generate() per member, usually with
    // "normal" (and "continue" for auto-continuation), not a "group-chat" type.
    for (const type of ["normal", "regenerate", "swipe", "continue", "quiet", "normal", "continue"]) {
        await interceptor([], 1000, () => assert.fail("must not abort"), type);
    }
    assert.deepEqual(calls.map(x => x.type), ["normal", "regenerate", "swipe", "continue", "quiet", "normal", "continue"]);
    assert.equal(new Set(calls.map(x => x.request.invocationId)).size, calls.length);
});

test("chat transition rejects only the stale invocation before dispatch", async () => {
    let resolvePending;
    const pending = new Promise(resolve => { resolvePending = resolve; });
    const context = makeContext("chat-a");
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: () => pending, onReady: () => assert.fail("stale callback must not run") });
    let aborted = false;
    const run = hostRun(interceptor, [], "normal", () => assert.fail("stale request must not dispatch"));
    context.chatId = "chat-b";
    resolvePending({ source: { id: "scenario", lorePieces: [] } });
    const result = await run;
    assert.equal(result.dispatched, false);
    assert.equal(result.aborted, true);
    assert.equal(aborted, false);
});

test("two overlapping ordinary generations keep independent ownership when they complete out of order", async () => {
    let resolveFirst;
    const firstLookup = new Promise(resolve => { resolveFirst = resolve; });
    let calls = 0;
    const requests = [];
    const context = makeContext("same-chat");
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: () => ++calls === 1 ? firstLookup : Promise.resolve({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (source, ctx, chat, size, abort, type, request) => {
            requests.push({ source: source.id, chat, request,
                ownsSelf: request.ownsChat(chat),
                ownsOther: request.ownsChat(chat === firstChat ? secondChat : firstChat) });
            chat.push({ mes: type });
        } });
    const firstChat = [];
    const secondChat = [];
    const first = interceptor(firstChat, 1000, () => assert.fail("first must not be aborted"), "normal");
    const second = interceptor(secondChat, 1000, () => assert.fail("second must not be aborted"), "regenerate");
    await second;
    resolveFirst({ source: { id: "scenario", lorePieces: [] } });
    await first;
    assert.equal(requests.length, 2);
    assert.notEqual(requests[0].request.invocationId, requests[1].request.invocationId);
    assert.equal(requests[0].ownsSelf, true);
    assert.equal(requests[0].ownsOther, false);
    assert.equal(requests[1].ownsSelf, true);
    assert.equal(requests[1].ownsOther, false);
    assert.equal(requests[0].request.ownsChat(firstChat), false, "ownership is released after completion");
    assert.deepEqual(firstChat, [{ mes: "normal" }]);
    assert.deepEqual(secondChat, [{ mes: "regenerate" }]);
    assert.equal(requests.every(x => x.request.isCurrent()), false, "invocations are closed after the callback returns");
});

test("two overlapping Quiet generations have independent request identities", async () => {
    const seen = [];
    const context = makeContext("quiet-chat");
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (...args) => { seen.push(args[6]); } });
    await Promise.all([
        interceptor([], 1000, () => assert.fail("quiet A must not abort"), "quiet"),
        interceptor([], 1000, () => assert.fail("quiet B must not abort"), "quiet")
    ]);
    assert.equal(seen.length, 2);
    assert.notEqual(seen[0].invocationId, seen[1].invocationId);
});

test("cancelling one overlapping invocation prevents only its dispatch", async () => {
    const context = makeContext("cancel-chat");
    let firstRequest;
    let releaseFirst;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (...args) => {
            if (args[5] === "normal") {
                firstRequest = args[6];
                await firstGate;
            }
        } });
    const firstDispatched = [];
    const secondDispatched = [];
    const first = hostRun(interceptor, [], "normal", () => firstDispatched.push("first"));
    const second = hostRun(interceptor, [], "quiet", () => secondDispatched.push("second"));
    for (let i = 0; i < 5 && !firstRequest; i++) await Promise.resolve();
    assert.ok(firstRequest, "first invocation reached its awaited interceptor");
    assert.equal(firstRequest.reject(), true);
    releaseFirst();
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual(a, { dispatched: false, aborted: true });
    assert.deepEqual(b, { dispatched: true, aborted: false });
    assert.deepEqual(firstDispatched, []);
    assert.deepEqual(secondDispatched, ["second"]);
});

test("rejection after request-local prompt mutation is checked before dispatch", async () => {
    const context = makeContext("mutate-cancel-chat");
    const chat = [{ mes: "raw" }];
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (source, ctx, ownedChat, size, abort, type, request) => {
            assert.equal(request.ownsChat(ownedChat), true);
            ownedChat.splice(0, 1, { mes: "request-local compacted prompt" });
            request.reject();
        } });
    let dispatched = false;
    const result = await hostRun(interceptor, chat, "normal", () => { dispatched = true; });
    assert.equal(result.aborted, true);
    assert.equal(result.dispatched, false);
    assert.equal(dispatched, false);
    assert.deepEqual(chat, [{ mes: "request-local compacted prompt" }]);
});

test("a stale callback cannot claim or mutate another invocation's prompt array", async () => {
    const requests = [];
    const context = makeContext("stale-chat");
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (...args) => { requests.push(args[6]); } });
    const a = [], b = [];
    await Promise.all([interceptor(a, 1000, () => {}, "normal"), interceptor(b, 1000, () => {}, "quiet")]);
    const [first, second] = requests;
    assert.equal(first.ownsChat(a), false);
    assert.equal(first.ownsChat(b), false);
    assert.equal(second.ownsChat(b), false);
    assert.equal(first.ownsChat({}), false);
});

test("FictionLab callback failure explicitly rejects its invocation before the host catches the exception", async () => {
    const context = makeContext("listener-failure-chat");
    let captured;
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (...args) => { captured = args[6]; throw new Error("listener failed"); } });
    let dispatchCount = 0;
    const result = await hostRun(interceptor, [], "normal", () => { dispatchCount++; });
    assert.equal(result.dispatched, false);
    assert.equal(result.aborted, true);
    assert.equal(dispatchCount, 0);
    assert.equal(captured.isCurrent(), false, "failed callback must release its invocation");
    assert.equal(captured.signal.aborted, true);
});

test("an unrelated host interceptor exception is caught by SillyTavern and is not itself cancellation", async () => {
    let dispatchCount = 0;
    const result = await hostRun(async () => { throw new Error("foreign listener failed"); },
        [], "normal", () => { dispatchCount++; });
    assert.equal(result.dispatched, true);
    assert.equal(result.aborted, false);
    assert.equal(dispatchCount, 1);
});

test("a timed-out callback resolving later cannot write prompts, mutate chat or update runtime state", async () => {
    const context = makeContext("timeout-chat");
    let captured;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const chat = [];
    const promptRegistry = [];
    const runtimeState = { evaluations: 0, storyDate: "unchanged" };
    const interceptor = createFictionLabGenerateInterceptor({
        getContext: () => context, getStorage: () => ({}), invocationTimeoutMs: 5,
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (...args) => {
            captured = args[6];
            await gate;
            if (!captured.isActive()) return;
            await captured.runPromptRegistration(async () => {
                if (!captured.isActive()) return;
                promptRegistry.push("late prompt");
                chat.push({ mes: "late publication" });
                runtimeState.evaluations++;
                runtimeState.storyDate = "2099-01-01";
            });
        }
    });
    let dispatchCount = 0;
    const result = await hostRun(interceptor, chat, "normal", () => { dispatchCount++; });
    assert.deepEqual(result, { dispatched: false, aborted: true });
    assert.equal(captured.signal.aborted, true);
    assert.equal(captured.isCurrent(), false);
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(dispatchCount, 0);
    assert.deepEqual(promptRegistry, []);
    assert.deepEqual(chat, []);
    assert.deepEqual(runtimeState, { evaluations: 0, storyDate: "unchanged" });
});

test("a timed-out callback rejection is observed after the host invocation has already aborted", async () => {
    const context = makeContext("late-rejection-chat");
    let captured;
    let rejectLate;
    const late = new Promise((_resolve, reject) => { rejectLate = reject; });
    const interceptor = createFictionLabGenerateInterceptor({
        getContext: () => context, getStorage: () => ({}), invocationTimeoutMs: 5,
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (...args) => { captured = args[6]; await late; }
    });
    const result = await hostRun(interceptor, [], "normal", () => assert.fail("timed-out request must not dispatch"));
    assert.deepEqual(result, { dispatched: false, aborted: true });
    assert.equal(captured.signal.aborted, true);
    rejectLate(new Error("late provider callback rejection"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(captured.isCurrent(), false);
});

test("prompt-registration mutex serializes overlapping invocations for same and different chats", async () => {
    const context = makeContext("same-chat");
    let releaseFirst;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const order = [];
    const promptRegistry = new Map();
    const interceptor = createFictionLabGenerateInterceptor({
        getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (_source, _ctx, chat, _size, _abort, _type, request) => {
            const label = chat[0].label;
            await request.runPromptRegistration(async () => {
                assert.equal(request.isActive(), true);
                order.push(label + ":begin");
                promptRegistry.set("FictionLab:scenarioRules", label);
                if (label === "A") await firstGate;
                assert.equal(promptRegistry.get("FictionLab:scenarioRules"), label);
                order.push(label + ":end");
            });
        }
    });
    const sameChatA = [{ label: "A" }];
    const sameChatB = [{ label: "B" }];
    const otherBranch = [{ label: "C" }];
    const a = interceptor(sameChatA, 1000, () => {}, "normal");
    const b = interceptor(sameChatB, 1000, () => {}, "quiet");
    const c = interceptor(otherBranch, 1000, () => {}, "normal");
    for (let i = 0; i < 10 && order.length === 0; i++) await Promise.resolve();
    assert.deepEqual(order, ["A:begin"]);
    releaseFirst();
    await Promise.all([a, b, c]);
    assert.deepEqual(order, ["A:begin", "A:end", "B:begin", "B:end", "C:begin", "C:end"]);
    assert.equal(promptRegistry.get("FictionLab:scenarioRules"), "C");
});

test("dispatch failure after an owned callback also leaves no active invocation", async () => {
    const context = makeContext("dispatch-failure-chat");
    let captured;
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: (...args) => { captured = args[6]; } });
    await assert.rejects(hostRun(interceptor, [], "normal", async () => { throw new Error("provider dispatch failed"); }),
        /provider dispatch failed/);
    assert.ok(captured);
    assert.equal(captured.isCurrent(), false, "request ownership is released before dispatch begins");
});

test("two overlapping raw generations mutate only their own prompt-ready payloads", async () => {
    const raw = makeRawHostHarness();
    let releaseA;
    const delayA = new Promise(resolve => { releaseA = resolve; });
    const seen = [];
    const promptReady = async eventData => {
        if (eventData.chat[0].content === "raw-A") await delayA;
        eventData.chat[0].content += "-mutated";
        seen.push(eventData.chat[0].content);
    };
    raw.eventSource.on("chat_completion_prompt_ready", promptReady);
    const dispatched = [];
    const a = raw.generateRaw("raw-A", promptReady, async chat => { dispatched.push(chat[0].content); return "A"; });
    const b = raw.generateRaw("raw-B", promptReady, async chat => { dispatched.push(chat[0].content); return "B"; });
    await Promise.resolve();
    releaseA();
    assert.deepEqual(await Promise.all([a, b]), ["A", "B"]);
    assert.deepEqual(new Set(dispatched), new Set(["raw-A-mutated", "raw-B-mutated"]));
    assert.equal(raw.eventSource.listenerCount("generation_stopped"), 0);
});

test("ordinary and raw generation overlap without sharing invocation ownership", async () => {
    const context = makeContext("mixed-chat");
    const seen = [];
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (...args) => { seen.push(args[6]); args[2].push({ mes: "ordinary-only" }); } });
    const raw = makeRawHostHarness();
    raw.eventSource.on("chat_completion_prompt_ready", async eventData => {
        eventData.chat[0].content += "-raw-only";
    });
    const ordinaryChat = [];
    const ordinary = hostRun(interceptor, ordinaryChat, "normal", async () => "ordinary-dispatched");
    const rawDispatch = raw.generateRaw("raw-chat", null, async chat => chat[0].content);
    const [ordinaryResult, rawResult] = await Promise.all([ordinary, rawDispatch]);
    assert.equal(ordinaryResult.dispatched, true);
    assert.equal(rawResult, "raw-chat-raw-only");
    assert.equal(seen.length, 1);
    assert.deepEqual(ordinaryChat, [{ mes: "ordinary-only" }]);
});

test("the raw GENERATION_STOPPED bridge cancels every overlapping raw request, not one request", async () => {
    const raw = makeRawHostHarness();
    let releaseA, releaseB;
    const gateA = new Promise(resolve => { releaseA = resolve; });
    const gateB = new Promise(resolve => { releaseB = resolve; });
    const dispatches = [];
    raw.eventSource.on("chat_completion_prompt_ready", async eventData => {
        if (eventData.chat[0].content === "A") await gateA;
        else await gateB;
    });
    const a = raw.generateRaw("A", null, async (_chat, signal) => {
        signal.throwIfAborted(); dispatches.push("A");
    }).catch(error => error);
    const b = raw.generateRaw("B", null, async (_chat, signal) => {
        signal.throwIfAborted(); dispatches.push("B");
    }).catch(error => error);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await raw.eventSource.emit("generation_stopped");
    releaseA(); releaseB();
    const [resultA, resultB] = await Promise.all([a, b]);
    assert.ok(resultA instanceof Error);
    assert.ok(resultB instanceof Error);
    assert.deepEqual(dispatches, []);
    assert.equal(raw.eventSource.listenerCount("generation_stopped"), 0);
});

test("provider changes do not merge invocation identities, but the adapter makes no provider-routing guarantee", async () => {
    const context = makeContext("provider-race-chat");
    context.mainApi = "openai";
    const seen = [];
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (...args) => {
            seen.push({ id: args[6].invocationId, chat: args[2] });
            await Promise.resolve();
        } });
    const a = [], b = [];
    const one = interceptor(a, 1000, () => {}, "normal");
    context.mainApi = "kobold";
    const two = interceptor(b, 1000, () => {}, "quiet");
    await Promise.all([one, two]);
    assert.notEqual(seen[0].id, seen[1].id);
    assert.notEqual(seen[0].chat, seen[1].chat);
    assert.equal(context.mainApi, "kobold");
});

test("invocation adapter rejects unsupported callback shapes and cleans every terminal path", async () => {
    const context = makeContext("adapter-chat");
    const adapter = createSillyTavernGenerationInvocationAdapter({ getContext: () => context });
    assert.equal(adapter.begin({ chat: [], type: "normal" }), null);
    assert.equal(adapter.begin({ chat: [], abort: () => {} }), null, "generation type is mandatory");
    assert.equal(adapter.activeCount, 0);
    const request = adapter.begin({ chat: [], type: "normal", abort: () => {} });
    assert.ok(request);
    assert.equal(adapter.activeCount, 1);
    request.close();
    assert.equal(adapter.activeCount, 0);
    assert.equal(request.isCurrent(), false);
    assert.equal(request.signal.aborted, true);
    const failed = adapter.begin({ chat: [], type: "quiet", abort: () => {} });
    assert.equal(adapter.activeCount, 1);
    failed.close();
    assert.equal(adapter.activeCount, 0);
});
