import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseAndPreserveFictionLabExport } from "../scenario-compatibility.js";
import { bindScenarioBlueprint, createBlueprintStorage } from "../runtime-contract.js";
import { createPlaythroughState, applyPlaythroughStatePatch, discoverPlaythroughId, readPlaythroughState } from "../playthrough-state.js";

const FIXTURE_URL = new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url);

async function loadFixture() {
    const raw = await readFile(FIXTURE_URL, "utf8");
    return JSON.parse(raw);
}

test("r5.isolation blueprint is frozen and not mutated by binding", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(Object.isFrozen(result.source), true, "source is frozen before binding");
    const before = JSON.stringify(result.source);
    const storage = createBlueprintStorage({ memoryOnly: true });
    const context = { chatId: "chat-a", chatMetadata: {}, saveMetadata() {} };
    await bindScenarioBlueprint(context, result.source, storage, { rawSourceText: await readFile(FIXTURE_URL, "utf8") });
    assert.equal(JSON.stringify(result.source), before, "binding did not mutate the source");
    assert.equal(Object.isFrozen(result.source), true, "source remains frozen after binding");
});

test("r5.isolation two chats sharing one blueprint maintain independent playthrough state", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const stateA = createPlaythroughState(result.source, "chat-a");
    const stateB = createPlaythroughState(result.source, "chat-b");
    assert.equal(stateA.chatId, "chat-a");
    assert.equal(stateB.chatId, "chat-b");
    assert.notEqual(stateA, stateB);
    // Mutating chat A (discover a lore id) must not affect chat B.
    const id = result.records[0].id;
    const nextA = discoverPlaythroughId(stateA, id, true, result.source);
    assert.ok(nextA.discoveredIds.includes(id), "chat A discovers the id");
    assert.equal(readPlaythroughState(stateB, result.source).discoveredIds.length, 0, "chat B does not discover it");
    // The source blueprint is unchanged by state mutations.
    assert.equal(result.records.length, 275);
});

test("r5.isolation state overlay and story date are per-chat", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const stateA = createPlaythroughState(result.source, "chat-a");
    const stateB = createPlaythroughState(result.source, "chat-b");
    const patchedA = applyPlaythroughStatePatch(stateA, { currentStoryDate: "1912-09-02" }, result.source).state;
    assert.equal(patchedA.currentStoryDate, "1912-09-02");
    assert.equal(readPlaythroughState(stateB, result.source).currentStoryDate, null, "chat B date untouched");
});

test("r5.isolation blueprint identity is stable across chats", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const storage = createBlueprintStorage({ memoryOnly: true });
    const ctxA = { chatId: "chat-a", chatMetadata: {}, saveMetadata() {} };
    const ctxB = { chatId: "chat-b", chatMetadata: {}, saveMetadata() {} };
    const bindingA = await bindScenarioBlueprint(ctxA, result.source, storage, { rawSourceText: await readFile(FIXTURE_URL, "utf8") });
    await assert.rejects(
        async () => bindScenarioBlueprint(ctxB, result.source, storage, { rawSourceText: await readFile(FIXTURE_URL, "utf8") }),
        error => error.code === "scenario-locked"
    );
    assert.equal(bindingA.blueprintId, result.source.id, "the owning chat retains its scenario binding");
    assert.equal(ctxB.chatMetadata.functionlabScenarioBinding, undefined, "the second chat cannot claim the locked scenario");
});
