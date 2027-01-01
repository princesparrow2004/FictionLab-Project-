import test from "node:test";
import assert from "node:assert/strict";
import { evaluateScenario, createInitialState, extractStoryDate, extractLatestStoryDate } from "../lore-engine.js";
import { injectPromptSections, assemblePrompt } from "../prompt-assembler.js";
import { getChatKey, readChatState, persistChatState, loadChatState, bindScenarioBlueprint, resolveScenarioBlueprint, sha256Hex, migrateChatState, findDuplicateLoreIds, assertUniqueLoreIds, validateCanonicalPackage } from "../runtime-contract.js";

test("custom instructions use SillyTavern numeric IN_CHAT and SYSTEM enums", () => {
    const calls = [];
    injectPromptSections((...args) => calls.push(args), { customInstructions: "rules", lore: "lore" });
    assert.deepEqual(calls[0], ["FictionLab:custom-instructions", "rules", 1, 1, true, 0]);
    assert.deepEqual(calls[1], ["FictionLab:lore", "lore", 1, 2, true, 0]);
});

test("chat state hydrates and persists through the per-chat durable adapter without saveMetadata", async () => {
    let saves = 0, record = null;
    const context = { chatId: "chat-a", chatMetadata: {}, characterId: 0,
        characters: [{ avatar: "char-a.png" }], saveMetadata: async () => { saves++; } };
    const blueprint = { id: "scenario-state", sourceFingerprint: "sha256:state", lorePieces: [] };
    const identity = { storageKey: "test-key", scopeKey: "character:char-a", scopeKind: "character",
        scopeId: "char-a", chatId: "chat-a" };
    const store = {
        async read() { return record ? { status: "valid", record } : { status: "missing", record: null }; },
        async write(_identity, proposal) {
            record = { ...identity, blueprintId: proposal.blueprintId, schemaVersion: 1,
                revision: (record?.revision || 0) + 1,
                generation: proposal.incrementGeneration ? (record?.generation || 0) + 1 : (record?.generation || 0),
                state: structuredClone(proposal.state), rawRecovery: proposal.rawRecovery || [], updatedAt: "now" };
            return structuredClone(record);
        }
    };
    const loaded = await loadChatState(context, blueprint, { store });
    assert.equal(loaded.status, "initialized");
    const state = readChatState(context);
    state.currentStoryDate = "1912-09-02";
    await persistChatState(context, { store });
    assert.equal(context.chatMetadata.functionlabPlaythroughState.currentStoryDate, "1912-09-02");
    assert.equal(record.revision, 2);
    assert.equal(saves, 0);
    assert.equal(context.chat_metadata, undefined);
    assert.equal(getChatKey(context), "chat-a");
});

test("scenario blueprint binding is isolated by active chat", async () => {
    const values = new Map();
    const storage = { setItem: async (key, value) => values.set(key, value), getItem: async key => values.get(key) ?? null };
    const a = { chatId: "a", chatMetadata: {}, saveMetadata() {} };
    const b = { chatId: "b", chatMetadata: {}, saveMetadata() {} };
    const source = { id: "scenario-a", lorePieces: [] };
    await bindScenarioBlueprint(a, source, storage);
    assert.equal((await resolveScenarioBlueprint(a, storage)).source.id, "scenario-a");
    assert.equal((await resolveScenarioBlueprint(b, storage)).source, null);
});

test("date-like triggers gate every lore type and never inspect content dates", () => {
    const source = { lorePieces: [
        { id: "future-rule", type: "rule", triggers: ["2030-01-01"], pinned: true },
        { id: "content-only", type: "lore", content: "2030-01-01", pinned: true }
    ] };
    const state = { ...createInitialState("c"), currentStoryDate: "2029-12-31" };
    const result = evaluateScenario(source, "2030-01-01", state);
    assert.deepEqual(result.activated.map(x => x.id), ["content-only"]);
    assert.match(result.trace.find(x => x.id === "future-rule").reason, /before earliest trigger date/);
});

test("date gating is inactive without story date or configured extractor", () => {
    const source = { lorePieces: [{ id: "dated", triggers: ["2030-01-01"] }] };
    const result = evaluateScenario(source, "2030-01-01", createInitialState("c"));
    assert.equal(result.activated[0]?.id, "dated");
    assert.match(result.trace[0].reason, /date gating off/);
});

test("day triggers fire only on exact day and month triggers only within that month", () => {
    const source = { lorePieces: [
        { id: "day", triggers: ["2 Sep 1912"] },
        { id: "month", triggers: ["Sep 1912"] }
    ] };
    const atDay = evaluateScenario(source, "", { ...createInitialState("c"), currentStoryDate: "1912-09-02" });
    assert.deepEqual(atDay.activated.map(x => x.id), ["day", "month"]);
    const laterDay = evaluateScenario(source, "", { ...createInitialState("c"), currentStoryDate: "1912-09-03" });
    assert.deepEqual(laterDay.activated.map(x => x.id), ["month"]);
    const nextMonth = evaluateScenario(source, "", { ...createInitialState("c"), currentStoryDate: "1912-10-01" });
    assert.deepEqual(nextMonth.activated, []);
});

test("day-month triggers without an explicit year use the current story year", () => {
    const source = { lorePieces: [{ id: "day", triggers: ["2 Sep"] }] };
    assert.equal(evaluateScenario(source, "", { ...createInitialState("c"), currentStoryDate: "1912-09-02" }).activated.length, 1);
    assert.equal(evaluateScenario(source, "", { ...createInitialState("c"), currentStoryDate: "1912-09-03" }).activated.length, 0);
});

test("Full-Scenario cannot reactivate a date-only entry after its trigger window", () => {
    const source = { lorePieces: [{ id: "day", triggers: ["2 Sep 1912"] }] };
    const state = { ...createInitialState("c"), currentStoryDate: "1912-09-03" };
    assert.equal(evaluateScenario(source, "", state, { mode: "full-scenario" }).activated.length, 0);
});

test("month-only trigger blocks before month and stops after month", () => {
    const source = { lorePieces: [{ id: "month", triggers: ["Sep 1912"], pinned: true }] };
    assert.equal(evaluateScenario(source, "", { ...createInitialState("c"), currentStoryDate: "1912-08-31" }).activated.length, 0);
    assert.equal(evaluateScenario(source, "", { ...createInitialState("c"), currentStoryDate: "1912-09-30" }).activated.length, 1);
    assert.equal(evaluateScenario(source, "", { ...createInitialState("c"), currentStoryDate: "1912-10-01" }).activated.length, 0);
});

test("malformed stored story date disables date gating instead of blocking dated entries", () => {
    const result = evaluateScenario({ lorePieces: [{ id: "bad", triggers: ["Sep 1912"], pinned: true }] }, "", { ...createInitialState("c"), currentStoryDate: "yesterday" });
    assert.equal(result.currentStoryDate, "");
    assert.equal(result.dateGatingActive, false);
    assert.equal(result.activated.length, 1);
    assert.doesNotMatch(result.trace[0].reason, /story date could not be parsed/);
});

test("date extractor scans newest message first and returns normalized ISO", () => {
    const chat = [
        { is_user: true, mes: "Date: 1912-09-01" },
        { is_user: false, mes: "Date: 1912-09-02" },
        { is_user: true, mes: "Date: 1912-09-03" }
    ];
    const found = extractLatestStoryDate(chat, { pattern: "Date: (\\d{4}-\\d{2}-\\d{2})" }, 3);
    assert.equal(found, "1912-09-03");
});

test("recent-message scan includes assistant and user messages and respects scan depth", () => {
    const source = { lorePieces: [{ id: "from-assistant", triggers: ["the old promise"] }, { id: "outside-window", triggers: ["too far back"] }] };
    const chat = [
        { is_user: true, mes: "too far back" },
        { is_user: false, mes: "the old promise" },
        { is_user: true, mes: "latest" }
    ];
    const result = evaluateScenario(source, chat, createInitialState("c"), { scanDepth: 2 });
    assert.deepEqual(result.activated.map(x => x.id), ["from-assistant"]);
});

test("non-standard calendar without a matching adapter falls back to plain triggers", () => {
    const source = { lorePieces: [{ id: "custom", triggers: ["Frostwane 4"] }] };
    const state = { ...createInitialState("c"), currentStoryDate: "Frostwane 4" };
    const result = evaluateScenario(source, "Frostwane 4", state);
    assert.equal(result.activated[0]?.id, "custom");
});

test("custom calendar date triggers require and accept an explicit scenario adapter map", () => {
    const source = { lorePieces: [{ id: "custom-date", triggers: ["Frostwane 4"] }] };
    const state = { ...createInitialState("c"), currentStoryDate: "1912-09-02" };
    const withoutAdapter = evaluateScenario(source, "Frostwane 4", state);
    assert.equal(withoutAdapter.activated[0]?.id, "custom-date");
    const withAdapter = evaluateScenario(source, "", state, { dateTriggerMap: { "Frostwane 4": "1912-09-02" } });
    assert.equal(withAdapter.activated[0]?.id, "custom-date");
    const past = evaluateScenario(source, "", { ...state, currentStoryDate: "1912-09-03" }, { dateTriggerMap: { "Frostwane 4": "1912-09-02" } });
    assert.equal(past.activated.length, 0);
});

test("undiscovered hidden entries remain locked even when deterministic triggers match", () => {
    const source = { lorePieces: [{ id: "secret", hidden: true, triggers: ["password"] }] };
    const result = evaluateScenario(source, "password", createInitialState("c"));
    assert.deepEqual(result.activated, []);
    assert.deepEqual(result.concealed.map(x => x.id), ["secret"]);
    assert.equal(result.trace[0].concealed, true);
    assert.match(result.trace[0].reason, /consistency context/);
    const discovered = evaluateScenario(source, "password", { ...createInitialState("c"), discoveredIds: ["secret"] });
    assert.equal(discovered.activated[0]?.id, "secret");
});

test("intimacy linked entries are not suppressed without explicit variant/type filtering", () => {
    const source = { lorePieces: [
        { id: "root", pinned: true, linkedPieces: ["intimate"] },
        { id: "intimate", type: "intimacy" }
    ] };
    const result = evaluateScenario(source, "", createInitialState("c"));
    assert.deepEqual(result.activated.map(x => x.id), ["root", "intimate"]);
});

test("budget cap measures rendered characters and reports omitted IDs", () => {
    const result = { activated: [
        { id: "a", title: "A", content: "12345" },
        { id: "b", title: "B", content: "67890" }
    ] };
    const prompt = assemblePrompt({}, result, { cap: 18 });
    assert.deepEqual(prompt.includedIds, ["a"]);
    assert.deepEqual(prompt.omittedIds, ["b"]);
    assert.ok(prompt.lore.length <= 18);
});

test("backStory is injected once and counted in character and token budgets", () => {
    const calls = [];
    const source = { backStory: "Scenario backstory", lorePieces: [] };
    const prompt = assemblePrompt(source, { activated: [] }, { cap: 100 });
    injectPromptSections((...args) => calls.push(args), prompt);
    assert.equal(calls.filter(call => call[0] === "FictionLab:backstory").length, 1);
    assert.equal(calls.find(call => call[0] === "FictionLab:backstory")[1], "Scenario backstory");
    assert.equal(calls.find(call => call[0] === "FictionLab:lore")[1].includes("Scenario backstory"), false);
    assert.equal(prompt.budget.usedCharacters, "Scenario backstory".length);
    assert.equal(prompt.budget.approximateTokens, Math.ceil("Scenario backstory".length / 4));
});

test("all pinned lore survives a cap and reports pinned overflow", () => {
    const prompt = assemblePrompt({}, { activated: [
        { id: "ordinary", title: "Ordinary", content: "small" },
        { id: "pin-a", title: "Pinned A", content: "very long pinned text", pinned: true },
        { id: "pin-b", title: "Pinned B", content: "another long pinned text", pinned: true }
    ] }, { cap: 8 });
    assert.deepEqual(prompt.includedIds, ["pin-a", "pin-b"]);
    assert.deepEqual(prompt.omittedIds, ["ordinary"]);
    assert.equal(prompt.budget.pinnedExceedsCap, true);
});

test("chat ID changes never imply a branch-copy relationship", () => {
    const originalState = { schemaVersion: 1, chatId: "branch-a", currentStoryDate: "1912-09-02",
        discoveredIds: ["lore-1"], stateOverlay: { activeVariantIds: ["v1"], variantSelectionEnabled: true, values: { x: 1 } } };
    const context = { chatId: "branch-a", chatMetadata: {
        functionlabScenarioBinding: { chatId: "branch-a", blueprintId: "scenario", contentHash: "hash" },
        functionlabPlaythroughState: originalState
    } };
    context.chatId = "branch-b";
    assert.equal(migrateChatState(context), false);
    assert.equal(context.chatMetadata.functionlabPlaythroughState.chatId, "branch-a");
    assert.equal(context.chatMetadata.functionlabScenarioBinding.chatId, "branch-a");
    assert.deepEqual(context.chatMetadata.functionlabPlaythroughState.discoveredIds, ["lore-1"]);
});

test("empty explicit variant selection resets the filter", () => {
    const source = { lorePieces: [{ id: "intimacy-a", type: "intimacy", pinned: true }] };
    const state = { ...createInitialState("c"), stateOverlay: { activeVariantIds: [], variantSelectionEnabled: false } };
    assert.deepEqual(evaluateScenario(source, "", state).activated.map(x => x.id), ["intimacy-a"]);
});

test("pure JavaScript SHA-256 fallback matches Web Crypto", async () => {
    const original = globalThis.crypto;
    const expected = await original.subtle.digest("SHA-256", new TextEncoder().encode("FictionLab parity"));
    const expectedHex = [...new Uint8Array(expected)].map(x => x.toString(16).padStart(2, "0")).join("");
    assert.equal(await sha256Hex("FictionLab parity"), expectedHex);
    try {
        Object.defineProperty(globalThis, "crypto", { configurable: true, value: undefined });
        assert.equal(await sha256Hex("FictionLab parity"), expectedHex);
    } finally {
        Object.defineProperty(globalThis, "crypto", { configurable: true, value: original });
    }
});

test("a Host Character Card binding resolves a branch without copying foreign playthrough metadata", async () => {
    const source = { id: "scenario-card", lorePieces: [] };
    const values = new Map();
    const storage = { setItem: async (key, value) => values.set(key, value), getItem: async key => values.get(key) ?? null };
    const original = { chatId: "before", chatMetadata: {}, characterId: 0,
        characters: [{ avatar: "host.png", data: { extensions: { fictionlab: {} } } }] };
    await bindScenarioBlueprint(original, source, storage, { characterAvatar: "host.png" });
    const binding = original.chatMetadata.functionlabScenarioBinding;
    original.characters[0].data.extensions.fictionlab = { blueprintId: binding.blueprintId, contentHash: binding.contentHash };
    const foreignState = { schemaVersion: 1, chatId: "before", currentStoryDate: "1912-09-02", discoveredIds: ["d1"],
        stateOverlay: { disabledIds: [], activeVariantIds: ["v1"], variantSelectionEnabled: true, values: { flag: true } } };
    const branch = { chatId: "after", chatMetadata: { functionlabPlaythroughState: foreignState },
        characterId: 0, characters: original.characters };
    const resolved = await resolveScenarioBlueprint(branch, storage);
    assert.equal(resolved.source, null, "a character-card reference cannot bypass the original chat's exclusive scenario lock");
    assert.match(resolved.error, /locked to another/i);
    assert.equal(branch.chatMetadata.functionlabPlaythroughState.chatId, "before");
    assert.deepEqual(branch.chatMetadata.functionlabPlaythroughState.discoveredIds, ["d1"]);
    assert.deepEqual(branch.chatMetadata.functionlabPlaythroughState.stateOverlay.values, { flag: true });
});


test("duplicate lore IDs are rejected before binding or storage", async () => {
    const values = new Map();
    const storage = { setItem: async (key, value) => values.set(key, value), getItem: async key => values.get(key) ?? null };
    const context = { chatId: "duplicate-import", chatMetadata: {} };
    const source = { id: "duplicate-source", lorePieces: [{ id: "same", type: "lore" }, { id: "same", type: "character" }] };
    assert.deepEqual(findDuplicateLoreIds(source), ["same"]);
    assert.throws(() => assertUniqueLoreIds(source), /Duplicate lore ID/);
    await assert.rejects(bindScenarioBlueprint(context, source, storage), /Duplicate lore ID/);
    assert.equal(values.size, 0);
    assert.equal(context.chatMetadata.functionlabScenarioBinding, undefined);
});

test("raw source storage is content-hash keyed and preserves earlier exports", async () => {
    const values = new Map();
    const storage = { setItem: async (key, value) => values.set(key, value), getItem: async key => values.get(key) ?? null };
    const source = { id: "same-scenario", lorePieces: [{ id: "one", type: "lore" }] };
    const firstText = '{"export":1}', secondText = '{"export":2}';
    const first = { chatId: "raw-a", chatMetadata: {} };
    await bindScenarioBlueprint(first, source, storage, { rawSourceText: firstText });
    const firstBinding = { ...first.chatMetadata.functionlabScenarioBinding };
    await bindScenarioBlueprint(first, source, storage, { rawSourceText: secondText });
    const secondBinding = first.chatMetadata.functionlabScenarioBinding;
    assert.equal(firstBinding.rawSourceHash, await sha256Hex(firstText));
    assert.equal(secondBinding.rawSourceHash, await sha256Hex(secondText));
    const prefix = "functionlab.blueprints.v2:" + encodeURIComponent("same-scenario") + ":" + firstBinding.contentHash + ":raw-source:";
    assert.equal(await storage.getItem(prefix + firstBinding.rawSourceHash), firstText);
    assert.equal(await storage.getItem(prefix + secondBinding.rawSourceHash), secondText);
    assert.notEqual(firstBinding.rawSourceHash, secondBinding.rawSourceHash);
});

test("canonical package validation ignores OS junk files but still rejects other unlisted files", async () => {
    const raw = JSON.stringify({ id: "junk-test", lorePieces: [{ id: "one", type: "lore" }] });
    const index = JSON.stringify({ lorePieces: [{ sourceId: "one" }] });
    const manifest = { packageSchemaVersion: "1.0.0", packageId: "junk", createdAt: "2026-12-28T00:00:00Z", source: { platform: "fictionlab" }, files: {
        rawSource: { path: "raw/source.json", sizeBytes: new TextEncoder().encode(raw).length, sha256: await sha256Hex(raw) },
        normalizedIndex: { path: "normalized/index.json", sizeBytes: new TextEncoder().encode(index).length, sha256: await sha256Hex(index) }, assets: []
    } };
    const files = new Map([["raw/source.json", raw], ["normalized/index.json", index], [".DS_Store", "junk"], ["assets/Thumbs.db", "junk"]]);
    assert.equal((await validateCanonicalPackage(manifest, files)).valid, true);
    files.set("notes.txt", "unexpected");
    const rejected = await validateCanonicalPackage(manifest, files);
    assert.equal(rejected.valid, false);
    assert.match(rejected.errors.join(" "), /Unlisted package file: notes.txt/);
});
