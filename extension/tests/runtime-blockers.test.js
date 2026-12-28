import test from "node:test";
import assert from "node:assert/strict";
import { evaluateScenario, createInitialState, extractStoryDate, extractLatestStoryDate } from "../lore-engine.js";
import { injectPromptSections, assemblePrompt } from "../prompt-assembler.js";
import { getChatKey, readChatState, persistChatState, bindScenarioBlueprint, resolveScenarioBlueprint } from "../runtime-contract.js";

test("custom instructions use SillyTavern numeric IN_CHAT and SYSTEM enums", () => {
    const calls = [];
    injectPromptSections((...args) => calls.push(args), { customInstructions: "rules", lore: "lore" });
    assert.deepEqual(calls[0], ["FunctionLab:custom-instructions", "rules", 1, 1, true, 0]);
    assert.deepEqual(calls[1], ["FunctionLab:lore", "lore", 1, 2, true, 0]);
});

test("chat state uses camelCase chatMetadata and persists through saveMetadata", async () => {
    let saves = 0;
    const context = { chatId: "chat-a", chatMetadata: {}, saveMetadata: async () => { saves++; } };
    const state = readChatState(context);
    state.currentStoryDate = "1912-09-02";
    await persistChatState(context);
    assert.equal(context.chatMetadata.functionlabPlaythroughState.currentStoryDate, "1912-09-02");
    assert.equal(saves, 1);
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

test("malformed active story date blocks date-like entries and reports why", () => {
    const result = evaluateScenario({ lorePieces: [{ id: "bad", triggers: ["Sep 1912"], pinned: true }] }, "", { ...createInitialState("c"), currentStoryDate: "yesterday" });
    assert.equal(result.activated.length, 0);
    assert.match(result.trace[0].reason, /story date could not be parsed/);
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

test("hidden entries can activate through deterministic triggers but remain marked hidden", () => {
    const source = { lorePieces: [{ id: "secret", hidden: true, triggers: ["password"] }] };
    const result = evaluateScenario(source, "password", createInitialState("c"));
    assert.equal(result.activated[0]?.id, "secret");
    assert.equal(result.activated[0]?.hidden, true);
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
