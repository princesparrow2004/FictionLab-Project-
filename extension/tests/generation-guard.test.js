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

test("ordinary, regenerate, swipe, continuation, quiet and group callbacks retain their host generation type", async () => {
    const calls = [];
    const context = makeContext("lifecycle-chat");
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: (...args) => calls.push({ type: args[5], request: args[6] }) });
    for (const type of ["normal", "regenerate", "swipe", "continue", "quiet", "group-chat"]) {
        await interceptor([], 1000, () => assert.fail("must not abort"), type);
    }
    assert.deepEqual(calls.map(x => x.type), ["normal", "regenerate", "swipe", "continue", "quiet", "group-chat"]);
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
            requests.push({ source: source.id, chat, request });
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
    assert.equal(requests[0].request.ownsChat(firstChat), true);
    assert.equal(requests[0].request.ownsChat(secondChat), false);
    assert.equal(requests[1].request.ownsChat(secondChat), true);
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

test("interceptor exceptions are not an abort signal and invocation cleanup still occurs", async () => {
    const context = makeContext("listener-failure-chat");
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async () => { throw new Error("listener failed"); } });
    let dispatchCount = 0;
    const result = await hostRun(interceptor, [], "normal", () => { dispatchCount++; });
    assert.equal(result.dispatched, true);
    assert.equal(result.aborted, false);
    assert.equal(dispatchCount, 1);
});

test("raw generation events do not acquire ordinary generation ownership or affect it", async () => {
    const context = makeContext("mixed-chat");
    const seen = [];
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (...args) => { seen.push(args[6]); } });
    // Raw generateRawData creates a fresh eventData object per invocation and
    // emits CHAT_COMPLETION_PROMPT_READY / GENERATE_AFTER_COMBINE_PROMPTS. It
    // does not call the manifest generate_interceptor callback.
    const rawA = { chat: [{ role: "user", content: "A" }], dryRun: false };
    const rawB = { chat: [{ role: "user", content: "B" }], dryRun: false };
    assert.notEqual(rawA, rawB);
    await Promise.all([
        interceptor([], 1000, () => assert.fail("ordinary invocation should not abort"), "normal"),
        Promise.resolve().then(() => { rawA.chat[0].content = "raw A untouched"; }),
        Promise.resolve().then(() => { rawB.chat[0].content = "raw B untouched"; })
    ]);
    assert.equal(seen.length, 1);
    assert.equal(rawA.chat[0].content, "raw A untouched");
    assert.equal(rawB.chat[0].content, "raw B untouched");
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
    assert.equal(adapter.activeCount, 0);
    const request = adapter.begin({ chat: [], type: "normal", abort: () => {} });
    assert.ok(request);
    assert.equal(adapter.activeCount, 1);
    request.close();
    assert.equal(adapter.activeCount, 0);
    assert.equal(request.isCurrent(), false);
    const failed = adapter.begin({ chat: [], type: "quiet", abort: () => {} });
    assert.equal(adapter.activeCount, 1);
    failed.close();
    assert.equal(adapter.activeCount, 0);
});
