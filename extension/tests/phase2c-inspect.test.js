import test from "node:test";
import assert from "node:assert/strict";
import { formatInspectTrace } from "../index.js";

test("index import is safe without SillyTavern/browser globals", () => {
    assert.equal(globalThis.FictionLabRuntime, undefined);
    assert.equal(globalThis.FunctionLabRuntime, undefined);
    assert.equal(globalThis.functionLabGenerateInterceptor, undefined);
    assert.equal(globalThis.jQuery, undefined);
});

const evaluation = {
    indexSummary: { schemaVersion: 3, sourceFingerprint: "fixture-fingerprint", recordCount: 4 },
    currentStoryDate: "2026-04-03", currentStoryDateSource: "manual", dateGatingActive: true,
    trace: [
        { id: "a", title: "Pinned", reason: "always", activated: true, concealed: false, score: 900, matchedBy: ["pinned", "trigger"], activationSource: { type: "pinned" } },
        { id: "b", title: "Future", reason: "future date", activated: true, concealed: true, score: 600, matchedBy: ["date", "linked"], activationSource: { type: "date", trigger: "2027-01-01" } },
        { id: "c", title: "Trimmed", reason: "matched", activated: true, concealed: false, score: 350, matchedBy: ["trigger", "descriptive"], activationSource: { type: "trigger", trigger: "castle", messageIndex: 2 } },
        { id: "d", title: "Skipped", reason: "no match", activated: false, concealed: false, score: 0, matchedBy: [], activationSource: null }
    ]
};
const prompt = { retainedActivatedIds: ["a"], retainedConcealedIds: ["b"], trimmedIds: ["c"], omittedIds: ["c"], budgetExceeded: true, budget: { cap: 100, used: 120, unit: "characters", pinnedExceedsCap: false } };

test("reports schemaVersion, sourceFingerprint, and recordCount", () => {
    const text = formatInspectTrace(evaluation, prompt);
    assert.match(text, /schemaVersion: 3/);
    assert.match(text, /sourceFingerprint: fixture-fingerprint/);
    assert.match(text, /recordCount: 4/);
});
test("reports score and highest-priority primary band without secondary downgrade", () => {
    const text = formatInspectTrace(evaluation, prompt);
    assert.match(text, /a \| Pinned \| always \| source: pinned \| score: 900 \| band: pinned/);
    assert.match(text, /b \| Future \| future date \| source: 2027-01-01 \| score: 600 \| band: date/);
    assert.match(text, /c \| Trimmed \| matched \| source: matched trigger "castle" at message 2 \| score: 350 \| band: trigger/);
});
test("preserves all merged matchedBy provenance", () => {
    const text = formatInspectTrace(evaluation, prompt);
    assert.match(text, /provenance: pinned, trigger/);
    assert.match(text, /provenance: date, linked/);
    assert.match(text, /provenance: trigger, descriptive/);
});
test("separates activation status from prompt retention status", () => {
    const text = formatInspectTrace(evaluation, prompt);
    assert.match(text, /FIRED \| a .*score: 900/);
    assert.match(text, /FIRED \(concealed\) \| b .*score: 600/);
    assert.match(text, /FIRED \| c .*score: 350/);
    assert.match(text, /SKIPPED \(1\):/);
    assert.match(text, /- SKIP \[d\] Skipped — no match/);
});
test("preserves established inspect report lines", () => {
    const text = formatInspectTrace(evaluation, prompt);
    assert.match(text, /^FictionLab activation trace/m);
    assert.match(text, /FIRED \| a \| Pinned \| always \| source: pinned/);
    assert.match(text, /FIRED \(concealed\) \| b \| Future \| future date \| source: 2027-01-01/);
    assert.match(text, /STORY DATE: 2026-04-03 \| source: manual/);
    assert.match(text, /DATE GATING: active/);
    assert.match(text, /BUDGET:/);
    assert.match(text, /OMITTED BY CAP \(1\): c/);
    assert.ok(text.indexOf("FIRED |") < text.indexOf("FIRED (concealed)"));
    assert.ok(text.indexOf("SKIPPED (") > text.indexOf("FIRED (concealed)"));
    assert.match(text, /- SKIP \\[d\\] Skipped — no match/);
    assert.equal((text.match(/SCORE TRACE/g) || []).length, 0);
});
test("handles missing prompt assembly and empty evaluations", () => {
    assert.match(formatInspectTrace({ trace: [] }), /FictionLab activation trace/);
    assert.equal(formatInspectTrace(null), "FictionLab: no generation has been evaluated yet.");
});
