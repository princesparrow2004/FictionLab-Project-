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
