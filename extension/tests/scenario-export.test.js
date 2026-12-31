import test from "node:test";
import assert from "node:assert/strict";
import { buildEffectiveScenario } from "../playthrough-state.js";
import { parseAndPreserveFictionLabExport } from "../scenario-compatibility.js";

function baseState() {
    return {
        schemaVersion: 1, blueprintId: "export-test", sourceFingerprint: "x", chatId: "chat-1",
        currentStoryDate: null, discoveredIds: [], stateOverlay: { disabledIds: [], activeVariantIds: [], values: {}, variantSelectionEnabled: false },
        currentScene: null, currentLocation: null, activeCharacterIds: [], progressionFlags: {}, snapshots: [],
        scenarioEdits: { schemaVersion: 1, overrides: {}, added: [], deleted: [], metadata: {} }
    };
}

function blueprint() {
    return {
        id: "export-test",
        displayName: "Export Test Scenario",
        title: "Export Test",
        description: "A test scenario for export.",
        sourceFormat: "fictionlab-export-v1",
        resolvedImages: [{ label: "Portrait", url: "https://fictionlab.ai/image-cdn/portrait.webp", path: "portrait.webp" }],
        tabsData: { Details: { rawText: "details" } },
        customEnvelopeField: { preserved: true },
        lorePieces: [
            { id: "rec-1", type: "character", title: "Character One", content: "content 1", description: "desc 1",
              triggers: ["one"], linkedPieces: [], weight: 0, pinned: false, hidden: false, smartActivation: true,
              avatarURL: "portrait.webp", customRecordField: { nested: true } },
            { id: "rec-2", type: "lore", title: "Lore One", content: "content 2", description: "desc 2",
              triggers: [], linkedPieces: [], weight: 5, pinned: true, hidden: false, smartActivation: true }
        ]
    };
}

test("scenario export retains unmodified records", () => {
    const source = blueprint();
    const state = baseState();
    const effective = buildEffectiveScenario(source, state);
    assert.equal(effective.lorePieces.length, 2);
    assert.equal(effective.lorePieces.find(p => p.id === "rec-1").title, "Character One");
    assert.equal(effective.lorePieces.find(p => p.id === "rec-2").title, "Lore One");
});

test("scenario export includes edits to existing records", () => {
    const source = blueprint();
    const state = baseState();
    state.scenarioEdits.overrides["rec-1"] = { title: "Renamed Character", weight: 99 };
    const effective = buildEffectiveScenario(source, state);
    const rec1 = effective.lorePieces.find(p => p.id === "rec-1");
    assert.equal(rec1.title, "Renamed Character");
    assert.equal(rec1.weight, 99);
    assert.equal(rec1.content, "content 1", "unmodified fields preserved");
});

test("scenario export includes added records", () => {
    const source = blueprint();
    const state = baseState();
    state.scenarioEdits.added.push({ id: "new-rec", type: "lore", title: "New Record", content: "new content", description: "",
        triggers: ["new"], linkedPieces: [], weight: 3, pinned: false, hidden: false, smartActivation: true });
    const effective = buildEffectiveScenario(source, state);
    assert.equal(effective.lorePieces.length, 3);
    assert.ok(effective.lorePieces.find(p => p.id === "new-rec"), "added record present");
    assert.equal(effective.lorePieces.find(p => p.id === "new-rec").title, "New Record");
});

test("scenario export excludes deleted records", () => {
    const source = blueprint();
    const state = baseState();
    state.scenarioEdits.deleted.push("rec-2");
    const effective = buildEffectiveScenario(source, state);
    assert.equal(effective.lorePieces.length, 1);
    assert.ok(!effective.lorePieces.some(p => p.id === "rec-2"), "deleted record excluded");
    assert.ok(effective.lorePieces.some(p => p.id === "rec-1"), "kept record retained");
});

test("scenario export preserves unknown envelope fields", () => {
    const source = blueprint();
    const state = baseState();
    const effective = buildEffectiveScenario(source, state);
    assert.equal(effective.customEnvelopeField.preserved, true, "unknown envelope field preserved");
    assert.equal(effective.tabsData.Details.rawText, "details", "tabsData preserved");
    assert.equal(effective.sourceFormat, "fictionlab-export-v1", "sourceFormat preserved");
});

test("scenario export preserves unknown record properties", () => {
    const source = blueprint();
    const state = baseState();
    const effective = buildEffectiveScenario(source, state);
    const rec1 = effective.lorePieces.find(p => p.id === "rec-1");
    assert.deepEqual(rec1.customRecordField, { nested: true }, "unknown record property preserved");
});

test("scenario export preserves valid image references", () => {
    const source = blueprint();
    const state = baseState();
    const effective = buildEffectiveScenario(source, state);
    const rec1 = effective.lorePieces.find(p => p.id === "rec-1");
    assert.equal(rec1.avatarURL, "portrait.webp", "original image reference preserved");
    assert.equal(effective.resolvedImages[0].url, "https://fictionlab.ai/image-cdn/portrait.webp", "resolved images preserved");
});

test("exported scenario round-trips through the importer", () => {
    const source = blueprint();
    const state = baseState();
    state.scenarioEdits.overrides["rec-1"] = { title: "Renamed Character" };
    state.scenarioEdits.added.push({ id: "new-rec", type: "lore", title: "New Record", content: "new", description: "",
        triggers: ["new"], linkedPieces: [], weight: 3, pinned: false, hidden: false, smartActivation: true });
    state.scenarioEdits.deleted.push("rec-2");
    state.scenarioEdits.metadata.customMeta = "value";
    const effective = buildEffectiveScenario(source, state);
    const exportJson = JSON.stringify(effective);
    const parsed = JSON.parse(exportJson);
    assert.ok(parsed.lorePieces, "export has lorePieces");
    assert.equal(parsed.lorePieces.length, 2, "export has 2 records (1 kept + 1 added, 1 deleted)");
    assert.ok(parsed.lorePieces.some(p => p.id === "rec-1" && p.title === "Renamed Character"), "edit retained");
    assert.ok(parsed.lorePieces.some(p => p.id === "new-rec"), "addition retained");
    assert.ok(!parsed.lorePieces.some(p => p.id === "rec-2"), "deletion excluded");
    assert.equal(parsed.customEnvelopeField.preserved, true, "unknown envelope field round-trips");
    assert.equal(parsed.customMeta, "value", "metadata round-trips");
    // Round-trip through the compatibility importer (wrapped in a valid envelope)
    const wrapped = { apiPackets: [{ data: parsed }], resolvedImages: parsed.resolvedImages || [] };
    const reimported = parseAndPreserveFictionLabExport(wrapped);
    assert.equal(reimported.ok, true, "re-import succeeds");
    assert.equal(reimported.records.length, 2, "re-import has 2 records");
    assert.equal(reimported.scenario.customMeta, undefined, "customMeta not in rendered scenario fields");
    assert.equal(reimported.source.customMeta, "value", "metadata preserved on source through re-import");
});
