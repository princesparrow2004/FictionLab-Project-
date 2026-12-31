import test from "node:test";
import assert from "node:assert/strict";
import { createFictionLabGenerateInterceptor } from "../generation-guard.js";

test("generation interceptor aborts with visible error when a bound scenario cannot load", async () => {
    const calls = [];
    const context = { chatId: "bound-chat", chatMetadata: {
        functionlabScenarioBinding: { blueprintId: "scenario", contentHash: "missing" }
    } };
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

test("normal, regeneration, swipe, continuation, and group-chat lifecycle types each invoke prompt preparation once", async () => {
    const calls = [];
    const context = { chatId: "lifecycle-chat", chatMetadata: { functionlabScenarioBinding: { blueprintId: "scenario", contentHash: "hash" } } };
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }), onReady: (...args) => calls.push(args[5]) });
    for (const type of ["normal", "regenerate", "swipe", "continue", "group-chat"]) await interceptor([], 1000, () => assert.fail("must not abort"), type);
    assert.deepEqual(calls, ["normal", "regenerate", "swipe", "continue", "group-chat"]);
});

test("chat or group transition invalidates a pending blueprint resolution", async () => {
    let resolveOld; const pending = new Promise(resolve => { resolveOld = resolve; });
    const context = { groupId: "group-a", chatMetadata: { functionlabScenarioBinding: { blueprintId: "scenario", contentHash: "hash" } } };
    const ready = [];
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}), resolveBlueprint: () => pending, onReady: () => ready.push("obsolete") });
    const old = interceptor([], 1000, () => {}, "normal"); context.groupId = "group-b";
    resolveOld({ source: { id: "scenario", lorePieces: [] } }); await old; assert.deepEqual(ready, []);
});

test("a newer concurrent generation wins even when an older blueprint lookup resolves later", async () => {
    let resolveOlder; const olderLookup = new Promise(resolve => { resolveOlder = resolve; });
    let lookupCount = 0; const ready = [];
    const context = { chatId: "same-chat", chatMetadata: { functionlabScenarioBinding: { blueprintId: "scenario", contentHash: "hash" } } };
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: () => ++lookupCount === 1 ? olderLookup : Promise.resolve({ source: { id: "newer", lorePieces: [] } }),
        onReady: source => ready.push(source.id) });
    const older = interceptor([], 1000, () => {}, "normal");
    await interceptor([], 1000, () => {}, "regenerate");
    resolveOlder({ source: { id: "older", lorePieces: [] } }); await older;
    assert.deepEqual(ready, ["newer"]);
});


test("branch identity change invalidates a pending generation callback", async () => {
    let resolvePending;
    const pending = new Promise(resolve => { resolvePending = resolve; });
    const context = { chatId: "same-chat", chatMetadata: {
        integrity: "branch-a",
        functionlabScenarioBinding: { blueprintId: "scenario", contentHash: "hash" }
    } };
    const ready = [];
    const interceptor = createFictionLabGenerateInterceptor({
        getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: () => pending,
        onReady: () => ready.push("obsolete")
    });
    const request = interceptor([], 1000, () => {}, "normal");
    context.chatMetadata.integrity = "branch-b";
    resolvePending({ source: { id: "scenario", lorePieces: [] } });
    await request;
    assert.deepEqual(ready, []);
});
