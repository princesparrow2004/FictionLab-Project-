import test from "node:test";
import assert from "node:assert/strict";
import { assemblePrompt } from "../prompt-assembler.js";
import { injectStructuredPromptSections } from "../inspect-ui.js";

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

test("mixed per-record placement metadata becomes distinct stable injection groups", () => {
    const output = assemblePrompt({}, { activated: [
        { id: "depth-four-late", title: "Late", content: "late-body", score: 1, sourceIndex: 5, placement: 0, role: 1, depth: 4 },
        { id: "depth-two-middle", title: "Middle", content: "middle-body", score: 2, sourceIndex: 2, placement: 1, role: 0, depth: 2 },
        { id: "depth-four-first", title: "First", content: "first-body", score: 3, sourceIndex: 0, placement: 0, role: 1, depth: 4 }
    ] });
    const section = output.sections.find(row => row.key === "activatedLore");
    assert.equal(section.injectionGroups.length, 2);
    const calls = []; injectStructuredPromptSections((...args) => calls.push(args), [section]);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map(row => row.slice(2)), [[0, 4, true, 1], [1, 2, true, 0]]);
    assert.match(calls[0][1], /first-body/); assert.match(calls[0][1], /late-body/);
    assert.doesNotMatch(calls[0][1], /middle-body/); assert.match(calls[1][1], /middle-body/);
    assert.doesNotMatch(calls[1][1], /first-body|late-body/);
});

test("pinned evaluated lore populates static lore while character records remain activated character context", () => {
    const output = assemblePrompt({}, { activated: [
        { id: "pinned-static", title: "Pinned", content: "fixed-knowledge", pinned: true },
        { id: "character-context", title: "Character", content: "character-knowledge", type: "character", score: 2 },
        { id: "dynamic-lore", title: "Dynamic", content: "triggered-knowledge", score: 1 }
    ] });
    assert.match(output.sections.find(row => row.key === "staticLore").content, /fixed-knowledge/);
    assert.doesNotMatch(output.sections.find(row => row.key === "activatedLore").content, /fixed-knowledge/);
    assert.match(output.sections.find(row => row.key === "activatedLore").content, /character-knowledge/);
    assert.match(output.sections.find(row => row.key === "activatedLore").content, /triggered-knowledge/);
    assert.deepEqual(output.includedIds, ["pinned-static", "character-context", "dynamic-lore"]);
});

test("empty and missing section sources retain all seven empty slots without fabricated records", () => {
    const output = assemblePrompt({}, {});
    assert.equal(output.sections.length, 7);
    assert.ok(output.sections.every(section => section.content === "" && section.entries.length === 0));
    assert.ok(output.sections.every(section => section.injectionGroups.length === 1 && section.injectionGroups[0].content === ""));
});

test("large eligible scenario above 32k and very long single lore record remain complete", () => {
    const many = Array.from({ length: 40 }, (_, index) => ({ id: `long-${index}`, title: `Long ${index}`, content: `record-${index}-` + "x".repeat(1100), sourceIndex: index }));
    const single = { id: "single-very-long", title: "Single", content: "UNICODE-START-🌌漢字-" + "z".repeat(42000) };
    const output = assemblePrompt({}, { activated: [...many, single] });
    assert.ok(output.overflowReport.actual.chars > 32000); assert.equal(output.trimmedCount, 0);
    for (const record of [...many, single]) assert.equal(output.sections.find(row => row.key === "activatedLore").entries.filter(entry => entry.id === record.id).length, 1);
    assert.ok(output.lore.includes(single.content));
});

test("Unicode and multilingual lore remain byte-for-byte intact without normalization", () => {
    const content = "日本語の物語 — مرحبًا بالعالم — हिन्दी कथा — 🌙🧭";
    const output = assemblePrompt({}, { activated: [{ id: "unicode", title: "多言語", content }] });
    assert.ok(output.lore.includes(content)); assert.equal(output.sections.find(row => row.key === "activatedLore").entries[0].id, "unicode");
});

test("duplicate prompt record IDs fail explicitly instead of duplicating or hiding content", () => {
    assert.throws(() => assemblePrompt({}, { activated: [{ id: "same-id", title: "First", content: "one" }], concealed: [{ id: "same-id", title: "Second", content: "two" }] }), /Duplicate prompt record ID: same-id/);
});

test("invalid or missing metadata uses safe injection defaults and preserves stable source identity", () => {
    const output = assemblePrompt({}, { activated: [
        { id: "", title: "No ID", content: "first", sourceIndex: Number.NaN, placement: 9, role: 8, depth: 101 },
        { id: "valid", title: "Valid", content: "second", sourceIndex: 3, placement: 0, role: 1, depth: 0 }
    ] });
    const section = output.sections.find(row => row.key === "activatedLore");
    assert.deepEqual(section.entries.map(row => row.id), ["activatedLore-0", "valid"]);
    assert.equal(section.entries[0].sourceIndex, 0); assert.equal(section.entries[0].order, 0);
    assert.ok(section.injectionGroups.some(group => group.placement === 1 && group.role === 0 && group.depth === 1));
    assert.ok(section.injectionGroups.some(group => group.placement === 0 && group.role === 1 && group.depth === 0));
});

test("repeated assembly is deterministic and unchanged section prefixes remain stable", () => {
    const source = { customInstructions: "system-rules", backStory: "world", staticLore: [{ id: "static", title: "Static", content: "fixed" }] };
    const first = assemblePrompt(source, { activated: [{ id: "a", title: "A", content: "dynamic-a", score: 1 }] });
    const repeat = assemblePrompt(source, { activated: [{ id: "a", title: "A", content: "dynamic-a", score: 1 }] });
    const next = assemblePrompt(source, { activated: [{ id: "b", title: "B", content: "dynamic-b", score: 1 }] });
    assert.deepEqual(first, repeat);
    assert.deepEqual(first.sections.slice(0, 3).map(row => [row.key, row.content]), next.sections.slice(0, 3).map(row => [row.key, row.content]));
    assert.notEqual(first.sections.find(row => row.key === "activatedLore").content, next.sections.find(row => row.key === "activatedLore").content);
});

test("source record identity and declared order are retained for static and concealed records", () => {
    const source = { staticLore: [{ id: "second", title: "Second", content: "second", order: 2, sourceIndex: 2 }, { id: "first", title: "First", content: "first", order: 1, sourceIndex: 1 }] };
    const output = assemblePrompt(source, { concealed: [{ id: "secret-b", title: "B", content: "B", sourceIndex: 4 }, { id: "secret-a", title: "A", content: "A", sourceIndex: 1 }] });
    assert.deepEqual(output.sections.find(row => row.key === "staticLore").entries.map(row => row.id), ["first", "second"]);
    assert.deepEqual(output.sections.find(row => row.key === "concealedNotes").entries.map(row => row.id), ["secret-a", "secret-b"]);
    assert.deepEqual(output.originalConcealedIds, ["secret-a", "secret-b"]);
});
