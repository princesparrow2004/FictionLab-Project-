import test from "node:test";
import assert from "node:assert/strict";
import { injectStructuredPromptSections, redactPromptAssembly, buildPromptPreviewReport } from "../inspect-ui.js";

test("structured sections map in stable order with SillyTavern enums and preserved metadata", () => {
    const calls = [];
    injectStructuredPromptSections((...args) => calls.push(args), [
        { key: "concealedNotes", order: 6, content: "private", placement: 1, role: 0, depth: 3, scan: false },
        { key: "scenarioRules", order: 0, content: "rules", placement: 0, role: 1, depth: 8 },
        { key: "activatedLore", order: 5, content: "lore", placement: 0, role: 1, depth: 4 }
    ]);
    assert.deepEqual(calls.map(row => row[0]), ["FictionLab:scenarioRules", "FictionLab:activatedLore", "FictionLab:concealedNotes"]);
    assert.deepEqual(calls[0].slice(2), [1, 1, true, 0]);
    assert.deepEqual(calls[1].slice(2), [0, 4, true, 1]);
    assert.deepEqual(calls[2].slice(2), [1, 3, false, 0]);
});

test("invalid metadata receives deterministic safe defaults and duplicate keys are ignored", () => {
    const calls = [];
    injectStructuredPromptSections((...args) => calls.push(args), [{ key: "x", content: "a", placement: 9, role: 8, depth: -2 }, { key: "x", content: "duplicate", order: 1 }]);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(2), [1, 1, true, 0]);
});

test("hidden undiscovered entries are redacted from sections and overflow diagnostics", () => {
    const secret = { id: "opaque-secret-id", title: "Opaque Secret Title", content: "Opaque Secret Body", hidden: true };
    const assembly = { sections: [{ key: "activatedLore", content: "[Opaque Secret Title]\nOpaque Secret Body", entries: [{ id: secret.id, title: secret.title }] }],
        overflowReport: { droppedEntries: [{ id: secret.id, title: secret.title, section: "activatedLore", reason: "prompt-budget" },], guidance: "generic warning" }, omittedIds: [secret.id] };
    const safe = redactPromptAssembly(assembly, { lorePieces: [secret] }, { activated: [secret] }, []);
    const report = buildPromptPreviewReport(safe);
    for (const forbidden of [secret.id, secret.title, secret.content]) assert.equal(report.includes(forbidden), false);
    assert.match(report, /redacted/);
});

test("discovered hidden entries remain visible and concealed sections remain scan-disabled", () => {
    const secret = { id: "discovered-secret", title: "Discovered", content: "Visible body", hidden: true };
    const assembly = { sections: [{ key: "concealedNotes", content: "[Discovered]\nVisible body", scan: false, entries: [{ id: secret.id, title: secret.title }] }],
        overflowReport: { actual: { chars: 20, tokens: 5, isTokenEstimate: true }, droppedEntries: [] } };
    const safe = redactPromptAssembly(assembly, { lorePieces: [secret] }, { concealed: [secret] }, [secret.id]);
    const report = buildPromptPreviewReport(safe);
    assert.match(report, /Visible body/);
    assert.match(report, /scan=false/);
});

test("preview reports per-section accounting, budgets, and overflow without truncating content", () => {
    const body = "complete-section-body";
    const report = buildPromptPreviewReport({ sections: [{ key: "activatedLore", name: "Activated", order: 5, content: body, entries: [{ id: "a" }], tokenAccounting: { tokens: 7, isEstimate: true } }],
        overflowReport: { actual: { chars: body.length, tokens: 7, isTokenEstimate: true }, hasOverflow: true, droppedEntries: [{ id: "b", title: "Dropped", section: "activatedLore", reason: "prompt-budget" }], guidance: "Raise the budget.", limits: { effectivePromptTokenLimit: 9 } } },
        { contextLimitTokens: 100, reservedTokens: 20, userCap: 0 });
    assert.match(report, /complete-section-body/);
    assert.match(report, /characters=21; tokens=7; tokenCountEstimated=true/);
    assert.match(report, /Provider context limit: 100/);
    assert.match(report, /Reserved output\/context tokens: 20/);
    assert.match(report, /unlimited \(0\)/);
    assert.match(report, /OMITTED \[activatedLore\] Dropped/);
});
