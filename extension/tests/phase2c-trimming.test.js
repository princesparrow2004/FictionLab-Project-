import test from "node:test";
import assert from "node:assert/strict";
import { assemblePrompt } from "../prompt-assembler.js";

test("cap zero preserves formatting, fields and unlimited behavior", () => {
    const output = assemblePrompt(
        { backStory: "  Back story  ", customInstructions: "Rules" },
        { activated: [{ id: "a", title: "Alpha", content: "Body" }], concealed: [{ id: "c", title: "Secret", content: "Hidden" }] },
        { cap: 0 }
    );
    assert.equal(output.lore, "[Alpha]\nBody");
    assert.equal(output.concealedLore, "CONCEALED SECRET / FUTURE EVENT. For consistency only. Characters do not know this; do not reveal it unless the story uncovers it.\n\n[Secret]\nHidden");
    assert.equal(output.backStory, "Back story");
    assert.equal(output.customInstructions, "Rules");
    for (const key of ["lore", "concealedLore", "backStory", "customInstructions", "includedIds", "concealedIds", "omittedIds", "omittedByCap", "budget"]) assert.ok(Object.hasOwn(output, key));
    for (const key of ["cap", "unit", "used", "usedCharacters", "approximateTokens", "pinnedExceedsCap", "pinnedUsed"]) assert.ok(Object.hasOwn(output.budget, key));
    assert.equal(output.omittedByCap, 0);
    assert.equal(output.budget.cap, 0);
    assert.equal(output.budgetExceeded, false);
});

test("assembly never mutates result arrays or their record objects", () => {
    const source = { backStory: "Back", customInstructions: "Rules" };
    const result = {
        activated: [{ id: "a", title: "A", score: 2, sourceIndex: 4, content: "x".repeat(50) }, { id: "b", title: "B", score: 1, content: "y".repeat(50) }],
        concealed: [{ id: "c", title: "C", score: 0, content: "z".repeat(50) }]
    };
    const snapshot = JSON.stringify({ source, result });
    const arrays = [result.activated, result.concealed];
    const records = [...result.activated, ...result.concealed];
    assemblePrompt(source, result, { cap: 80 });
    assert.equal(JSON.stringify({ source, result }), snapshot);
    assert.equal(result.activated, arrays[0]);
    assert.equal(result.concealed, arrays[1]);
    assert.deepEqual([...result.activated, ...result.concealed], records);
});

test("pinned activated and concealed records are retained even when pinned content exceeds cap", () => {
    const output = assemblePrompt(
        { backStory: "b".repeat(80), customInstructions: "r".repeat(80) },
        { activated: [{ id: "active-pin", pinned: true, title: "AP", content: "p".repeat(80) }],
          concealed: [{ id: "concealed-pin", pinned: true, title: "CP", content: "q".repeat(80) },
            { id: "concealed-free", score: 0, title: "CF", content: "f".repeat(80) }] },
        { cap: 10 }
    );
    assert.ok(output.retainedActivatedIds.includes("active-pin"));
    assert.ok(output.retainedConcealedIds.includes("concealed-pin"));
    assert.ok(!output.trimmedIds.includes("active-pin"));
    assert.ok(!output.trimmedIds.includes("concealed-pin"));
    assert.equal(output.budget.pinnedExceedsCap, true);
    assert.equal(output.budgetExceeded, true);
    assert.ok(output.budget.pinnedUsed > 10);
    assert.deepEqual(output.omittedIds, output.trimmedIds);
    assert.equal(output.omittedByCap, output.trimmedCount);
});

test("trims concealed before activated, ascending score, and highest sourceIndex first on ties", () => {
    const output = assemblePrompt(
        {},
        {
            activated: [
                { id: "active-low", score: 1, sourceIndex: 1, title: "AL", content: "a".repeat(300) },
                { id: "active-high", score: 9, sourceIndex: 2, title: "AH", content: "b".repeat(300) }
            ],
            concealed: [
                { id: "concealed-tie-low-index", score: 1, sourceIndex: 2, title: "CL", content: "c".repeat(120) },
                { id: "concealed-tie-high-index", score: 1, sourceIndex: 9, title: "CH", content: "d".repeat(120) },
                { id: "concealed-high", score: 8, sourceIndex: 3, title: "CX", content: "e".repeat(120) }
            ]
        },
        { cap: 250 }
    );
    assert.ok(output.trimmedIds.indexOf("concealed-tie-high-index") < output.trimmedIds.indexOf("concealed-tie-low-index"));
    assert.ok(output.trimmedIds.indexOf("concealed-high") < output.trimmedIds.indexOf("active-low"));
    assert.ok(output.trimmedIds.indexOf("active-low") < output.trimmedIds.indexOf("active-high"));
    assert.equal(output.trimmedCount, output.trimmedIds.length);
    assert.deepEqual(output.omittedIds, output.trimmedIds);
});
