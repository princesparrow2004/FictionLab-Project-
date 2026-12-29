import test from "node:test";
import assert from "node:assert/strict";
import { assemblePrompt } from "../prompt-assembler.js";

test("returns seven deterministic sections in static-before-dynamic order", () => {
    const output = assemblePrompt({
        customInstructions: "Rules",
        backStory: "World",
        staticLore: [{ id: "pin", title: "Pinned", content: "Immutable", pinned: true, placement: 0, depth: 2, weight: 10, sourceIndex: 4 }],
        playthroughState: "Current state",
        activeCharacters: [{ id: "char", title: "Character", content: "Present" }]
    }, {
        activated: [{ id: "active", title: "Active", content: "Triggered" }],
        concealed: [{ id: "secret", title: "Secret", content: "Unknown" }]
    });
    assert.deepEqual(output.sections.map(s => s.key), [
        "scenarioRules", "backStory", "staticLore", "playthroughState",
        "activeCharacters", "activatedLore", "concealedNotes"
    ]);
    assert.equal(output.sections[0].content, "Rules");
    assert.equal(output.sections[1].content, "World");
    assert.equal(output.sections[2].entries[0].placement, 0);
    assert.equal(output.sections[2].entries[0].depth, 2);
    assert.equal(output.sections[2].entries[0].weight, 10);
    assert.equal(output.sections[2].entries[0].sourceIndex, 4);
    assert.equal(output.sections[6].scan, false);
    assert.ok(output.sections[6].content.includes("Never state or confirm it."));
});

test("token callback is used and deterministic fallback is marked as an estimate", () => {
    const exact = assemblePrompt({}, { activated: [{ id: "a", title: "A", content: "12345678" }] }, {
        estimateTokens: text => text.length === 0 ? 0 : 17
    });
    assert.equal(exact.overflowReport.actual.tokens, 17);
    assert.equal(exact.overflowReport.actual.isTokenEstimate, false);
    const fallback = assemblePrompt({}, { activated: [{ id: "a", title: "A", content: "12345678" }] });
    assert.equal(fallback.overflowReport.actual.tokens, Math.ceil(fallback.overflowReport.actual.chars / 4));
    assert.equal(fallback.overflowReport.actual.isTokenEstimate, true);
});

test("context reservation reduces the prompt token budget and reports accounting", () => {
    const output = assemblePrompt({}, {
        activated: [
            { id: "low", title: "Low", content: "x".repeat(80), score: 1 },
            { id: "high", title: "High", content: "y".repeat(80), score: 9 }
        ]
    }, { contextLimitTokens: 100, reservedTokens: 75 });
    assert.equal(output.overflowReport.limits.effectivePromptTokenLimit, 25);
    assert.ok(output.overflowReport.droppedEntries.some(entry => entry.id === "low"));
    assert.ok(output.overflowReport.sectionAccounting.some(row => row.section === "activatedLore" && row.droppedCount > 0));
});

test("unlimited defaults retain every eligible record and never truncate strings", () => {
    const body = "UNIQUE-ENTRY-" + "z".repeat(10000);
    const output = assemblePrompt({}, {
        activated: [{ id: "large", title: "Large", content: body }],
        concealed: [{ id: "secret", title: "Secret", content: "whole-secret-body" }]
    });
    assert.equal(output.trimmedCount, 0);
    assert.ok(output.lore.includes(body));
    assert.ok(output.concealedLore.includes("whole-secret-body"));
    assert.equal(output.overflowReport.hasOverflow, false);
});

test("budget drops whole entries in concealed-then-low-score activated order", () => {
    const output = assemblePrompt({}, {
        activated: [
            { id: "activated-low", title: "Low", content: "a".repeat(250), score: 1 },
            { id: "activated-high", title: "High", content: "b".repeat(250), score: 9 }
        ],
        concealed: [
            { id: "concealed-low", title: "Hidden Low", content: "c".repeat(150), score: 1 },
            { id: "concealed-high", title: "Hidden High", content: "d".repeat(150), score: 9 }
        ]
    }, { maxPromptChars: 450 });
    assert.ok(output.trimmedIds.indexOf("concealed-low") < output.trimmedIds.indexOf("activated-low"));
    assert.ok(output.trimmedIds.includes("concealed-high"));
    for (const id of output.trimmedIds) assert.ok(!output.lore.includes(id) && !output.concealedLore.includes(id));
    assert.equal(output.overflowReport.droppedEntries.length, output.trimmedCount);
});

test("pinned entries are protected and overflow is explicitly reported", () => {
    const output = assemblePrompt({}, {
        activated: [{ id: "pin", title: "Pinned", content: "p".repeat(100), pinned: true },
            { id: "ordinary", title: "Ordinary", content: "o".repeat(100), score: 1 }]
    }, { maxPromptChars: 10 });
    assert.ok(output.lore.includes("Pinned"));
    assert.ok(!output.lore.includes("Ordinary"));
    assert.equal(output.overflowReport.hasOverflow, true);
    assert.ok(output.overflowReport.guidance.length > 0);
});

test("metadata descriptors preserve source placement, role, depth, playerDepth, weight and order", () => {
    const output = assemblePrompt({}, { activated: [{
        id: "metadata", title: "Metadata", content: "Body", sourceIndex: 12,
        placement: 1, role: 0, depth: 4, playerDepth: 7, weight: 33
    }] });
    const entry = output.sections.find(s => s.key === "activatedLore").entries[0];
    assert.deepEqual({
        sourceIndex: entry.sourceIndex, placement: entry.placement, role: entry.role,
        depth: entry.depth, playerDepth: entry.playerDepth, weight: entry.weight
    }, { sourceIndex: 12, placement: 1, role: 0, depth: 4, playerDepth: 7, weight: 33 });
});
