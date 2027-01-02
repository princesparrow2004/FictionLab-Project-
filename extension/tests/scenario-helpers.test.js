import test from "node:test";
import assert from "node:assert/strict";
import {
    selectScenarioImportFiles,
    findScenarioCharacter,
    findScenarioCharacterAfterUnshallow,
    getStableCharacterAvatar,
    readFictionLabSettings,
    writeFictionLabSettings,
    getUniqueScenarioAvatarFilename,
    buildScenarioImportConfirmation,
    resolveScenarioCoverUrl,
    mergeDateExtractorConfig,
    detectScenarioImageExtension,
} from "../scenario-helpers.js";

// ---------------------------------------------------------------------------
// selectScenarioImportFiles
// ---------------------------------------------------------------------------

test("scenario-helpers.selectScenarioImportFiles picks source.json when only one JSON file", () => {
    const files = [{ name: "source.json", webkitRelativePath: "" }];
    const result = selectScenarioImportFiles(files);
    assert.equal(result.sourceFile, files[0]);
    assert.equal(result.manifestFile, null);
    assert.equal(result.isPackageFolder, false);
});

test("scenario-helpers.selectScenarioImportFiles prefers raw/source.json from webkitRelativePath", () => {
    const files = [
        { name: "other.json", webkitRelativePath: "folder/other.json" },
        { name: "source.json", webkitRelativePath: "package/raw/source.json" },
    ];
    const result = selectScenarioImportFiles(files);
    assert.equal(result.sourceFile, files[1]);
});

test("scenario-helpers.selectScenarioImportFiles detects manifest.json as package folder", () => {
    const files = [
        { name: "source.json", webkitRelativePath: "package/raw/source.json" },
        { name: "manifest.json", webkitRelativePath: "package/manifest.json" },
    ];
    const result = selectScenarioImportFiles(files);
    assert.equal(result.isPackageFolder, true);
    assert.equal(result.manifestFile, files[1]);
});

test("scenario-helpers.selectScenarioImportFiles returns null source when no JSON file", () => {
    const files = [{ name: "readme.txt", webkitRelativePath: "" }];
    const result = selectScenarioImportFiles(files);
    assert.equal(result.sourceFile, null);
    assert.equal(result.isPackageFolder, false);
});

test("scenario-helpers.selectScenarioImportFiles handles empty input", () => {
    const result = selectScenarioImportFiles([]);
    assert.equal(result.sourceFile, null);
    assert.equal(result.manifestFile, null);
    assert.equal(result.isPackageFolder, false);
});

// ---------------------------------------------------------------------------
// findScenarioCharacter
// ---------------------------------------------------------------------------

test("scenario-helpers.findScenarioCharacter finds character by fictionlab scenarioId", () => {
    const characters = [
        { data: { extensions: { fictionlab: { scenarioId: "scenario-a" } } } },
        { data: { extensions: { fictionlab: { scenarioId: "scenario-b" } } } },
    ];
    assert.equal(findScenarioCharacter(characters, "scenario-b"), 1);
});

test("scenario-helpers.findScenarioCharacter returns -1 when no match", () => {
    const characters = [{ data: { extensions: { fictionlab: { scenarioId: "scenario-a" } } } }];
    assert.equal(findScenarioCharacter(characters, "scenario-b"), -1);
});

test("scenario-helpers.findScenarioCharacter handles missing extensions gracefully", () => {
    const characters = [{ name: "no-ext" }];
    assert.equal(findScenarioCharacter(characters, "scenario-a"), -1);
});

test("scenario-helpers.findScenarioCharacter handles empty characters array", () => {
    assert.equal(findScenarioCharacter([], "scenario-a"), -1);
});

// ---------------------------------------------------------------------------
// getStableCharacterAvatar
// ---------------------------------------------------------------------------

test("scenario-helpers.getStableCharacterAvatar returns avatar string", () => {
    assert.equal(getStableCharacterAvatar({ avatar: "avatar.png" }), "avatar.png");
});

test("scenario-helpers.getStableCharacterAvatar returns null for missing avatar", () => {
    assert.equal(getStableCharacterAvatar({}), null);
    assert.equal(getStableCharacterAvatar(null), null);
    assert.equal(getStableCharacterAvatar(undefined), null);
});

// ---------------------------------------------------------------------------
// readFictionLabSettings / writeFictionLabSettings
// ---------------------------------------------------------------------------

test("scenario-helpers.readFictionLabSettings defaults missing values", () => {
    const settings = readFictionLabSettings({});
    assert.equal(settings.mode, "full-match");
    assert.equal(settings.cap, 0);
    assert.equal(settings.capUnit, "characters");
    assert.equal(settings.scanDepth, 12);
    assert.equal(settings.scanGreetingForTriggers, false);
    assert.equal(settings.futureLoreMode, "concealed");
    assert.deepEqual(settings.adapters, {});
});

test("scenario-helpers.readFictionLabSettings preserves valid values", () => {
    const root = { fictionlab: { mode: "full-scenario", cap: 500, capUnit: "tokens", scanDepth: 24, scanGreetingForTriggers: true, futureLoreMode: "blocked", adapters: { s1: { x: 1 } } } };
    const settings = readFictionLabSettings(root);
    assert.equal(settings.mode, "full-scenario");
    assert.equal(settings.cap, 500);
    assert.equal(settings.capUnit, "tokens");
    assert.equal(settings.scanDepth, 24);
    assert.equal(settings.scanGreetingForTriggers, true);
    assert.equal(settings.futureLoreMode, "blocked");
    assert.deepEqual(settings.adapters, { s1: { x: 1 } });
});

test("scenario-helpers.readFictionLabSettings rejects invalid mode and clamps scanDepth", () => {
    const settings = readFictionLabSettings({ fictionlab: { mode: "bogus", scanDepth: 999 } });
    assert.equal(settings.mode, "full-match");
    assert.equal(settings.scanDepth, 200);
});

test("scenario-helpers.writeFictionLabSettings writes nested fictionlab settings", () => {
    const root = {};
    const result = writeFictionLabSettings(root, { mode: "full-scenario", cap: 10, capUnit: "tokens", scanDepth: 8, scanGreetingForTriggers: true, futureLoreMode: "blocked", adapters: { s1: { y: 2 } } });
    assert.equal(root.fictionlab.mode, "full-scenario");
    assert.equal(root.fictionlab.cap, 10);
    assert.equal(root.fictionlab.capUnit, "tokens");
    assert.equal(root.fictionlab.scanDepth, 8);
    assert.equal(root.fictionlab.scanGreetingForTriggers, true);
    assert.equal(root.fictionlab.futureLoreMode, "blocked");
    assert.deepEqual(root.fictionlab.adapters, { s1: { y: 2 } });
    assert.equal(result, root.fictionlab);
});

test("scenario-helpers.writeFictionLabSettings preserves existing adapter config when not supplied", () => {
    const root = { fictionlab: { adapters: { s1: { keep: true } } } };
    writeFictionLabSettings(root, { mode: "full-match" });
    assert.deepEqual(root.fictionlab.adapters, { s1: { keep: true } });
});

// ---------------------------------------------------------------------------
// getUniqueScenarioAvatarFilename
// ---------------------------------------------------------------------------

test("scenario-helpers.getUniqueScenarioAvatarFilename generates safe base name", () => {
    const name = getUniqueScenarioAvatarFilename([], "My Scenario");
    assert.equal(name, "fictionlab-My-Scenario");
});

test("scenario-helpers.getUniqueScenarioAvatarFilename avoids collisions", () => {
    const characters = [{ avatar: "fictionlab-My-Scenario.png" }];
    const name = getUniqueScenarioAvatarFilename(characters, "My Scenario");
    assert.equal(name, "fictionlab-My-Scenario-2");
});

test("scenario-helpers.getUniqueScenarioAvatarFilename falls back to scenario for empty id", () => {
    assert.equal(getUniqueScenarioAvatarFilename([], ""), "fictionlab-scenario");
});

// ---------------------------------------------------------------------------
// buildScenarioImportConfirmation
// ---------------------------------------------------------------------------

test("scenario-helpers.buildScenarioImportConfirmation includes character and chat names", () => {
    const context = {
        characterId: "c1",
        characters: { c1: { name: "Celeste", avatar: "celeste.png" } },
        chatId: "chat-123",
    };
    const msg = buildScenarioImportConfirmation(context);
    assert.ok(/Celeste/.test(msg));
    assert.ok(/chat-123/.test(msg));
});

test("scenario-helpers.buildScenarioImportConfirmation falls back to defaults", () => {
    const msg = buildScenarioImportConfirmation({});
    assert.ok(/current character/.test(msg));
    assert.ok(/current chat/.test(msg));
});

// ---------------------------------------------------------------------------
// resolveScenarioCoverUrl
// ---------------------------------------------------------------------------

test("scenario-helpers.resolveScenarioCoverUrl returns mainImage", () => {
    assert.equal(resolveScenarioCoverUrl({ mainImage: "assets/cover.jpg" }), "https://fictionlab.ai/image-cdn/assets/cover.jpg");
});

test("scenario-helpers.resolveScenarioCoverUrl falls back to avatarURL", () => {
    assert.equal(resolveScenarioCoverUrl({ avatarURL: "assets/avatar.webp" }), "https://fictionlab.ai/image-cdn/assets/avatar.webp");
});

test("scenario-helpers.resolveScenarioCoverUrl passes absolute URLs through", () => {
    assert.equal(resolveScenarioCoverUrl({ mainImage: "https://example.com/img.png" }), "https://example.com/img.png");
});

test("scenario-helpers.resolveScenarioCoverUrl returns empty for missing cover", () => {
    assert.equal(resolveScenarioCoverUrl({}), "");
    assert.equal(resolveScenarioCoverUrl(null), "");
    assert.equal(resolveScenarioCoverUrl({ mainImage: "" }), "");
    assert.equal(resolveScenarioCoverUrl({ mainImage: "   " }), "");
});

// ---------------------------------------------------------------------------
// mergeDateExtractorConfig
// ---------------------------------------------------------------------------

test("scenario-helpers.mergeDateExtractorConfig returns null for empty pattern", () => {
    assert.equal(mergeDateExtractorConfig({}, ""), null);
    assert.equal(mergeDateExtractorConfig({}, null), null);
});

test("scenario-helpers.mergeDateExtractorConfig merges pattern into existing config", () => {
    const result = mergeDateExtractorConfig({ dateExtractor: { group: 2 } }, "Date: (\\d{4})");
    assert.equal(result.pattern, "Date: (\\d{4})");
    assert.equal(result.group, 2);
});

test("scenario-helpers.mergeDateExtractorConfig defaults group to 1", () => {
    const result = mergeDateExtractorConfig({}, "Date: (\\d{4})");
    assert.equal(result.group, 1);
});

// ---------------------------------------------------------------------------
// detectScenarioImageExtension
// ---------------------------------------------------------------------------

test("scenario-helpers.detectScenarioImageExtension detects webp signature", () => {
    const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    assert.equal(detectScenarioImageExtension(bytes), "webp");
});

test("scenario-helpers.detectScenarioImageExtension detects png signature", () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(detectScenarioImageExtension(bytes), "png");
});

test("scenario-helpers.detectScenarioImageExtension detects jpg signature", () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff]);
    assert.equal(detectScenarioImageExtension(bytes), "jpg");
});

test("scenario-helpers.detectScenarioImageExtension detects gif87a and gif89a", () => {
    assert.equal(detectScenarioImageExtension(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61])), "gif");
    assert.equal(detectScenarioImageExtension(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), "gif");
});

test("scenario-helpers.detectScenarioImageExtension returns empty for unknown bytes", () => {
    assert.equal(detectScenarioImageExtension(new Uint8Array([0, 0, 0, 0])), "");
    assert.equal(detectScenarioImageExtension(new Uint8Array([])), "");
});

test("scenario-helpers.detectScenarioImageExtension accepts non-Uint8Array input", () => {
    const bytes = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    assert.equal(detectScenarioImageExtension(bytes), "png");
});

// ---------------------------------------------------------------------------
// findScenarioCharacterAfterUnshallow
// ---------------------------------------------------------------------------

test("scenario-helpers.findScenarioCharacterAfterUnshallow unshallows shallow cards then finds", async () => {
    const unshallowed = [{ data: { extensions: { fictionlab: { scenarioId: "scenario-x" } } } }];
    let unshallowedIndex = null;
    const context = {
        characters: [{ shallow: true }],
        unshallowCharacter: async (index) => { unshallowedIndex = index; context.characters = unshallowed; },
    };
    const id = await findScenarioCharacterAfterUnshallow(context, "scenario-x");
    assert.equal(id, 0);
    assert.equal(unshallowedIndex, 0);
});
