import test from "node:test";
import assert from "node:assert/strict";
import { createInitialState, evaluateScenario, exactTriggerMatch } from "../lore-engine.js";

test("preserves whitespace boundary triggers exactly", () => {
    assert.equal(exactTriggerMatch("Hana entered", " Hana"), false);
    assert.equal(exactTriggerMatch(" Hana entered", " Hana"), true);
    assert.equal(exactTriggerMatch("Hana entered ", "Hana "), true);
});

test("pinned records still obey future date and hidden discovery gates", () => {
    const source = { lorePieces: [
        { id: "future", title: "News: 2030-01-01", type: "event", pinned: true, content: "spoiler" },
        { id: "locked", title: "Secret", hidden: true, pinned: true, content: "locked" }
    ] };
    const state = { ...createInitialState("chat-a"), currentStoryDate: "2029-12-31" };
    const result = evaluateScenario(source, "", state);
    assert.deepEqual(result.activated, []);
    assert.match(result.trace[0].reason, /future-dated/);
    assert.match(result.trace[1].reason, /hidden/);
});

test("linked expansion is cycle-safe and cannot bypass hidden/date gates", () => {
    const source = { lorePieces: [
        { id: "a", title: "A", pinned: true, linkedPieces: ["b", "a"] },
        { id: "b", title: "B", linkedPieces: ["a", "c"] },
        { id: "c", title: "C", hidden: true }
    ] };
    const state = createInitialState("chat-a");
    const result = evaluateScenario(source, "", state);
    assert.deepEqual(result.activated.map(piece => piece.id), ["a", "b"]);
    assert.ok(result.trace.some(row => row.id === "c" && !row.activated));
});

test("Full-Scenario does not reveal undiscovered hidden or future event entries", () => {
    const source = { lorePieces: [
        { id: "hidden", hidden: true, title: "Hidden", content: "x" },
        { id: "future", type: "event", title: "2035-01-01 Festival", content: "y" }
    ] };
    const state = { ...createInitialState("chat-a"), currentStoryDate: "2034-01-01" };
    const result = evaluateScenario(source, "", state, { mode: "full-scenario" });
    assert.deepEqual(result.activated, []);
});

test("intimacy variant selection is sourced only from explicit state overlay", () => {
    const source = { lorePieces: [
        { id: "intimacy-a", type: "intimacy", title: "A", pinned: true },
        { id: "intimacy-b", type: "intimacy", title: "B", pinned: true }
    ] };
    const state = { ...createInitialState("chat-a"), stateOverlay: { activeVariantIds: ["intimacy-b"] } };
    const result = evaluateScenario(source, "", state);
    assert.deepEqual(result.activated.map(piece => piece.id), ["intimacy-b"]);
});
