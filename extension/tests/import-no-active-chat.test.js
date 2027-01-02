import test from "node:test";
import assert from "node:assert/strict";
import {
    startScenarioChatWithSource,
    waitForPlaythroughIdentity,
} from "../scenario-helpers.js";

const SOURCE = {
    id: "host-bootstrap-scenario",
    displayName: "Host Bootstrap Scenario",
    title: "Host Bootstrap Scenario",
    lorePieces: [{ id: "opening", type: "character", title: "Host", content: "Opening greeting." }],
};

function makeContext(overrides = {}) {
    return {
        chatId: "",
        characterId: undefined,
        characters: [],
        chat: [],
        chatMetadata: {},
        saveMetadata() {},
        ...overrides,
    };
}

/** Build `startScenarioChatWithSource` deps over a mutable no-active-chat context. */
function bootstrapDeps(overrides = {}) {
    const context = makeContext();
    const calls = {
        createCharacter: 0,
        selectCharacter: 0,
        startNewChat: 0,
        bindBlueprint: 0,
        persistState: 0,
        beginChatTransition: 0,
        endChatTransition: 0,
    };
    const order = [];
    const optionsHolder = { bindBlueprint: null };
    const wrap = (name, fn) => async (...args) => {
        order.push(name);
        return await fn(...args);
    };
    const deps = {
        getContext: () => context,
        findCharacter: async () => -1,
        createCharacter: wrap("createCharacter", async (ctx, src) => {
            calls.createCharacter++;
            ctx.characters.push({
                avatar: "fictionlab-host-bootstrap-scenario.png",
                data: { extensions: { fictionlab: { scenarioId: src.id } } },
            });
            return ctx.characters.length - 1;
        }),
        writeCharacterBinding: async () => {},
        selectCharacter: wrap("selectCharacter", async (ctx, id) => {
            calls.selectCharacter++;
            ctx.characterId = id;
            // Deliberately does NOT populate chatId: simulates a host that only
            // assigns a real chat ID after a new chat is started.
        }),
        startNewChat: wrap("startNewChat", async (ctx) => {
            calls.startNewChat++;
            ctx.chatId = "bootstrap-chat-1";
        }),
        bindBlueprint: wrap("bindBlueprint", async (ctx, _src, _storage, options) => {
            calls.bindBlueprint++;
            optionsHolder.bindBlueprint = options;
            return { chatId: ctx.chatId };
        }),
        persistState: async () => { calls.persistState++; },
        getStorage: () => ({}),
        getStableAvatar: () => "fictionlab-host-bootstrap-scenario.png",
        getChatKey: (ctx) => ctx.chatId || "",
        rawSourceHash: "preexisting-hash",
        contentHash: "content-hash",
        beginChatTransition: wrap("beginChatTransition", () => { calls.beginChatTransition++; }),
        endChatTransition: wrap("endChatTransition", async () => { calls.endChatTransition++; }),
        ...overrides,
    };
    return { context, calls, deps, order, optionsHolder };
}

// ---------------------------------------------------------------------------
// waitForPlaythroughIdentity
// ---------------------------------------------------------------------------

test("import-no-active-chat.waitForPlaythroughIdentity returns true when identity is already valid", async () => {
    const context = { chatId: "chat-1", characterId: 0, characters: [{ avatar: "a.png" }] };
    let calls = 0;
    const ok = await waitForPlaythroughIdentity(
        () => context,
        (ctx) => { calls++; return { valid: true, chatId: ctx.chatId }; },
        { timeoutMs: 50, intervalMs: 10 }
    );
    assert.equal(ok, true);
    assert.ok(calls >= 1);
});

test("import-no-active-chat.waitForPlaythroughIdentity returns false on timeout", async () => {
    const context = { chatId: "", characterId: undefined, characters: [] };
    let calls = 0;
    const ok = await waitForPlaythroughIdentity(
        () => context,
        (ctx) => { calls++; return { valid: false, error: "no chat" }; },
        { timeoutMs: 60, intervalMs: 10 }
    );
    assert.equal(ok, false);
    assert.ok(calls >= 1);
});

test("import-no-active-chat.waitForPlaythroughIdentity honours cancellation before polling", async () => {
    const context = { chatId: "", characters: [] };
    let resolved = 0;
    const ok = await waitForPlaythroughIdentity(
        () => context,
        () => { resolved++; return { valid: false }; },
        { timeoutMs: 5000, intervalMs: 10, isCurrent: () => false }
    );
    assert.equal(ok, false);
    assert.equal(resolved, 0);
});

// ---------------------------------------------------------------------------
// startScenarioChatWithSource bootstrap (ensureValidIdentity === true)
// ---------------------------------------------------------------------------

test("import-no-active-chat: accepted confirm creates card, selects, waits for chatId, binds with rawSourceText + normalizedIndex", async () => {
    const { context, calls, deps, optionsHolder } = bootstrapDeps({
        ensureValidIdentity: true,
        rawSourceText: JSON.stringify(SOURCE),
        normalizedIndex: { resolvedImages: [] },
        waitOptions: { timeoutMs: 80, intervalMs: 10 },
    });
    const result = await startScenarioChatWithSource(SOURCE, deps);
    const bindBlueprintOptions = optionsHolder.bindBlueprint;

    assert.equal(calls.createCharacter, 1);
    assert.equal(calls.selectCharacter, 1);
    assert.equal(calls.startNewChat, 1);
    assert.equal(calls.bindBlueprint, 1);
    assert.equal(calls.persistState, 1);
    assert.equal(result.characterId, 0);
    assert.equal(result.chatKey, "bootstrap-chat-1");
    assert.equal(result.context.chatId, "bootstrap-chat-1");
    assert.strictEqual(bindBlueprintOptions.rawSourceText, JSON.stringify(SOURCE));
    assert.deepStrictEqual(bindBlueprintOptions.normalizedIndex, { resolvedImages: [] });
    assert.equal(calls.beginChatTransition, 1);
    assert.equal(calls.endChatTransition, 1);
});

test("import-no-active-chat: existing Host Character Card is reused (createCharacter not called)", async () => {
    const { context, calls, deps } = bootstrapDeps({
        ensureValidIdentity: true,
        findCharacter: async () => 0, // existing matching card at index 0
        waitOptions: { timeoutMs: 80, intervalMs: 10 },
    });
    context.characters.push({ avatar: "existing-card.png", data: { extensions: { fictionlab: {} } } });

    const result = await startScenarioChatWithSource(SOURCE, deps);

    assert.equal(calls.createCharacter, 0);
    assert.equal(calls.selectCharacter, 1);
    assert.equal(result.characterId, 0);
    assert.equal(result.chatKey, "bootstrap-chat-1");
});

test("import-no-active-chat: selectCharacter without chatId starts one new chat then binds cleanly", async () => {
    const { calls, deps } = bootstrapDeps({
        ensureValidIdentity: true,
        waitOptions: { timeoutMs: 80, intervalMs: 10 },
    });

    const result = await startScenarioChatWithSource(SOURCE, deps);

    assert.equal(calls.startNewChat, 1);
    assert.equal(calls.bindBlueprint, 1);
    assert.equal(result.chatKey, "bootstrap-chat-1");
});

test("import-no-active-chat: fails closed when host exposes no chatId after select + new chat (never binds)", async () => {
    const { calls, deps } = bootstrapDeps({
        ensureValidIdentity: true,
        startNewChat: async () => {
            // deliberately never populates chatId
        },
        waitOptions: { timeoutMs: 60, intervalMs: 10 },
    });

    await assert.rejects(
        () => startScenarioChatWithSource(SOURCE, deps),
        /no host chat identity is available/
    );
    assert.equal(calls.bindBlueprint, 0, "bindBlueprint must never be called when no chat identity exists");
    assert.equal(calls.endChatTransition, 1, "endChatTransition must run in finally even on failure");
});

test("import-no-active-chat: beginChatTransition before selectCharacter; endChatTransition in finally on error", async () => {
    const { calls, order, deps } = bootstrapDeps({
        ensureValidIdentity: true,
        startNewChat: async () => {},
        waitOptions: { timeoutMs: 60, intervalMs: 10 },
    });

    await assert.rejects(() => startScenarioChatWithSource(SOURCE, deps), /no host chat identity/);

    const beginIdx = order.indexOf("beginChatTransition");
    const selectIdx = order.indexOf("selectCharacter");
    const endIdx = order.lastIndexOf("endChatTransition");
    assert.ok(beginIdx >= 0 && selectIdx >= 0 && endIdx >= 0);
    assert.ok(beginIdx < selectIdx, "beginChatTransition must be called before selectCharacter");
    assert.ok(endIdx > beginIdx, "endChatTransition must run after begin (always released in finally)");
});

// ---------------------------------------------------------------------------
// Mid-import identity loss (started valid, lost before bind) -> stale-chat,
// no new character card created.
// ---------------------------------------------------------------------------

test("import-no-active-chat: mid-import identity loss fails stale-chat without creating a card", async () => {
    const { context, calls, deps } = bootstrapDeps({
        // ensureValidIdentity defaults to false: active-chat import path.
        findCharacter: async () => 0, // existing card -> createCharacter must not run
        bindBlueprint: async () => {
            calls.bindBlueprint++;
            throw new Error("chat identity is no longer available");
        },
    });
    context.chatId = "valid-chat-at-start";
    context.characterId = 0;
    context.characters.push({ avatar: "existing-card.png", data: { extensions: { fictionlab: {} } } });

    await assert.rejects(
        () => startScenarioChatWithSource(SOURCE, deps),
        /chat identity is no longer available/
    );
    assert.equal(calls.createCharacter, 0, "mid-import identity loss must not create a character card");
    assert.equal(calls.bindBlueprint, 1);
});
