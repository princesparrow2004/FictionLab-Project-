import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseAndPreserveFictionLabExport, validateAssetPath, resolveAssetReference, summarizeAccounting } from "../scenario-compatibility.js";
import { bindScenarioBlueprint, createBlueprintStorage, sha256Hex } from "../runtime-contract.js";

const FIXTURE_URL = new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url);
const EXPECTED_SCENARIO_ID = "01a24c49-bac2-75ca-9a67-8d286595dbda";

async function loadFixture() {
    const raw = await readFile(FIXTURE_URL, "utf8");
    return JSON.parse(raw);
}

test("r5.compatibility parses the real Lunmere fixture without errors", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
    assert.ok(result.source);
    assert.equal(result.source.id, EXPECTED_SCENARIO_ID);
});

test("r5.compatibility accounts for every top-level field", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const ac = result.accounting.topLevel;
    assert.equal(ac.total, Object.keys(payload).length);
    assert.ok(ac.rendered.includes("fullLoreAndCharacters"), "records rendered");
    assert.ok(ac.rendered.includes("resolvedImages"), "images rendered");
    assert.ok(ac.preserved.includes("exportMeta"), "exportMeta preserved");
    assert.ok(ac.preserved.includes("scenarioRoot"), "scenarioRoot preserved");
    assert.ok(ac.preserved.includes("tabsData"), "tabsData preserved");
    assert.ok(ac.preserved.includes("clickLog"), "clickLog preserved");
    assert.ok(ac.preserved.includes("domSnapshot"), "domSnapshot preserved");
    assert.ok(ac.preserved.includes("warnings"), "warnings preserved");
    assert.ok(ac.preserved.includes("apiPackets"), "apiPackets preserved");
    assert.equal(ac.rejected.length, 0, "no top-level field rejected");
    // Rendered + preserved must cover every top-level key.
    const covered = new Set([...ac.rendered, ...ac.preserved, ...ac.rejected.map(r => r.key)]);
    for (const key of Object.keys(payload)) assert.ok(covered.has(key), `top-level key ${key} accounted`);
});

test("r5.compatibility renders all 275 records and rejects none", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.accounting.records.total, 275);
    assert.equal(result.accounting.records.rendered, 275);
    assert.equal(result.accounting.records.rejected.length, 0);
    assert.equal(result.records.length, 275);
    // Stable unique identifiers.
    const ids = result.records.map(r => r.id);
    assert.equal(new Set(ids).size, 275, "all record IDs unique");
    // Every record carries its full source plus an asset entry.
    for (const entry of result.records) {
        assert.ok(entry.id, "record has id");
        assert.ok(entry.title, "record has title");
        assert.ok(entry.source, "record preserves source");
        assert.ok(entry.asset === null || (entry.asset.status && entry.asset.reason !== undefined), "record has asset entry");
    }
});

test("r5.compatibility preserves unknown / currently unsupported fields", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    // Source object retains the full envelope.
    const source = result.source;
    assert.ok(source.exportMeta, "exportMeta preserved on source");
    assert.ok(source.scenarioRoot, "scenarioRoot preserved on source");
    assert.ok(source.tabsData, "tabsData preserved on source");
    assert.ok(source.clickLog, "clickLog preserved on source");
    assert.ok(source.domSnapshot, "domSnapshot preserved on source");
    assert.ok(source.warnings, "warnings preserved on source");
    assert.ok(source.apiPackets, "apiPackets preserved on source");
    assert.equal(source.exportMeta.title, "Lunmere Magic Academy");
    assert.equal(source.scenarioRoot.title, "Lunmere Magic Academy (Modified)");
    assert.equal(Array.isArray(source.tabsData.Details), false);
    assert.equal(typeof source.tabsData.Details.rawText, "string");
    assert.equal(source.clickLog.length, 33);
    assert.equal(source.warnings.length, 1);
    assert.equal(Array.isArray(source.apiPackets), true);
    assert.equal(source.apiPackets.length, 2);
});

test("r5.compatibility scenario metadata is fully accounted", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const sc = result.accounting.scenario;
    assert.ok(sc.rendered.includes("id"), "scenario id rendered");
    assert.ok(sc.rendered.includes("title"), "scenario title rendered");
    assert.ok(sc.rendered.includes("description"), "scenario description rendered");
    assert.ok(sc.rendered.includes("customGreeting"), "scenario greeting rendered");
    assert.ok(sc.rendered.includes("mainImage"), "scenario mainImage rendered");
    assert.ok(sc.rendered.includes("avatarURL"), "scenario avatarURL rendered");
    assert.equal(result.scenario.id, EXPECTED_SCENARIO_ID);
    assert.equal(result.scenario.title, "Lunmere Magic Academy (Modified)");
    assert.equal(typeof result.scenario.description, "string");
    assert.equal(typeof result.scenario.customGreeting, "string");
    assert.equal(typeof result.scenario.customIntroduction, "string");
    assert.ok(result.scenario.customIntroduction.includes("<h1"));
    assert.ok(result.scenario.customIntroduction.includes("&#x263d;"));
});

test("r5.compatibility relationship integrity: linkedPieces all resolve, none dangling", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.accounting.relationships.linkedPiecesTotal, 129);
    assert.equal(result.accounting.relationships.linkedResolved, 129);
    assert.equal(result.accounting.relationships.dangling.length, 0, "no dangling linkedPieces");
    // Spot check: character Seraphine links to her intimacy.
    const seraphine = result.records.find(r => r.title === "Seraphine Rothwell");
    assert.ok(seraphine, "Seraphine Rothwell present");
    const linkTarget = String(seraphine.source.linkedPieces[0]);
    assert.ok(result.records.some(r => r.id === linkTarget), "linked target exists");
});

test("r5.compatibility image / asset catalogue accounts for all 154 resolved images", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.accounting.images.total, 154);
    assert.ok(result.accounting.images.mapped > 0, "some assets mapped to explicit URLs");
    assert.equal(result.accounting.images.missing, 0, "no missing referenced assets");
    assert.equal(result.accounting.images.invalid, 0, "no invalid assets");
    // Every catalogue image is either mapped or explicitly preserved.
    const catalogueEntries = result.images.filter(i => i.kind === "catalogue");
    assert.ok(catalogueEntries.length > 0, "catalogue images accounted");
    // Scenario cover and avatar map to valid CDN URLs.
    const cover = result.images.find(i => i.kind === "scenario-cover");
    const avatar = result.images.find(i => i.kind === "scenario-avatar");
    assert.equal(cover.status, "valid");
    assert.ok(cover.url.startsWith("https://fictionlab.ai/image-cdn/"), "cover uses explicit CDN URL");
    assert.equal(avatar.status, "valid");
    assert.ok(avatar.url.startsWith("https://fictionlab.ai/image-cdn/"), "avatar uses explicit CDN URL");
    // Character portrait for Seraphine maps to the resolved image.
    const seraphine = result.records.find(r => r.title === "Seraphine Rothwell");
    assert.equal(seraphine.asset.status, "valid");
    assert.equal(seraphine.asset.url, "https://fictionlab.ai/image-cdn/characters/01a24c49-bac2-75ca-9a67-8d286595dbda-lp-1797300000000-148.webp?buster=1796852407670");
});

test("r5.compatibility serialization round-trip preserves all source data", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const source = result.source;
    // Blueprint is immutable (frozen).
    assert.equal(Object.isFrozen(source), true);
    const roundTripped = JSON.parse(JSON.stringify(source));
    assert.equal(roundTripped.lorePieces.length, 275);
    assert.equal(roundTripped.resolvedImages.length, 154);
    assert.equal(roundTripped.id, EXPECTED_SCENARIO_ID);
    assert.deepEqual(roundTripped.exportMeta, source.exportMeta);
    assert.deepEqual(roundTripped.scenarioRoot, source.scenarioRoot);
    assert.deepEqual(roundTripped.tabsData, source.tabsData);
    assert.equal(roundTripped.clickLog.length, 33);
    assert.equal(roundTripped.warnings.length, 1);
    // Nested record fields survive round-trip.
    const rtSeraphine = roundTripped.lorePieces.find(p => p.title === "Seraphine Rothwell");
    assert.equal(rtSeraphine.type, "character");
    assert.equal(Array.isArray(rtSeraphine.linkedPieces), true);
    assert.equal(rtSeraphine.linkedPieces.length, 1);
});

test("r5.compatibility binds the enriched source through the runtime without mutation", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const before = JSON.stringify(result.source);
    const storage = createBlueprintStorage({ memoryOnly: true });
    const context = { chatId: "chat-r5", chatMetadata: {}, saveMetadata() {} };
    const binding = await bindScenarioBlueprint(context, result.source, storage, { rawSourceText: await readFile(FIXTURE_URL, "utf8") });
    assert.equal(binding.blueprintId, EXPECTED_SCENARIO_ID);
    assert.ok(binding.contentHash);
    // Source not mutated by binding.
    assert.equal(JSON.stringify(result.source), before);
    // Stored blueprint preserves envelope fields.
    const key = "functionlab.blueprints.v2:" + encodeURIComponent(binding.blueprintId) + ":" + binding.contentHash;
    const stored = JSON.parse(await storage.getItem(key));
    assert.equal(stored.lorePieces.length, 275);
    assert.equal(stored.resolvedImages.length, 154);
    assert.ok(stored.exportMeta);
    assert.ok(stored.scenarioRoot);
    assert.ok(stored.tabsData);
    assert.equal(stored.clickLog.length, 33);
    assert.equal(stored.warnings.length, 1);
    // Raw source stored and matches the fixture exactly.
    const raw = await storage.getItem(key + ":raw-source:" + binding.rawSourceHash);
    assert.equal(raw, await readFile(FIXTURE_URL, "utf8"));
});

test("r5.compatibility rejects a non-envelope payload", async () => {
    const result = parseAndPreserveFictionLabExport({ lorePieces: [{ id: "a", type: "lore" }] });
    assert.equal(result.ok, false);
    assert.equal(result.errors.length, 1);
    assert.equal(result.source, null);
});

test("r5.compatibility validates and rejects unsafe asset paths", async () => {
    assert.equal(validateAssetPath("characters/foo.webp?buster=1"), "characters/foo.webp?buster=1");
    assert.equal(validateAssetPath("/etc/passwd"), null);
    assert.equal(validateAssetPath("assets/../secret.txt"), null);
    assert.equal(validateAssetPath("assets\\\\..\\\\secret.txt"), null);
    assert.equal(validateAssetPath("https://evil.com/x.png"), null);
    assert.equal(validateAssetPath("data:image/png;base64,abc"), null);
    assert.equal(validateAssetPath("blob:https://evil.com"), null);
    assert.equal(validateAssetPath("javascript:alert(1)"), null);
    assert.equal(validateAssetPath("C:/Windows/evil.exe"), null);
    assert.equal(validateAssetPath("characters/./foo.webp"), null);
    assert.equal(validateAssetPath(""), null);
    assert.equal(validateAssetPath(null), null);
});

test("r5.compatibility reports unsafe record asset references with a reason", async () => {
    const payload = {
        exportMeta: { version: "1", site: "FictionLab", title: "T", exportedAt: "2026-01-01T00:00:00Z", url: "https://fictionlab.ai/edit-scenario/01a24c49-bac2-75ca-9a67-8d286595dbda" },
        fullLoreAndCharacters: [
            { id: "r1", title: "Good", type: "character", content: "c", description: "d", triggers: [], linkedPieces: [], weight: 1, pinned: false, hidden: false, smartActivation: true, color: null, traits: [], avatarURL: "characters/01a24c49-bac2-75ca-9a67-8d286595dbda-lp-1.webp?buster=1", isPlayable: false },
            { id: "r2", title: "Bad", type: "character", content: "c", description: "d", triggers: [], linkedPieces: [], weight: 1, pinned: false, hidden: false, smartActivation: true, color: null, traits: [], avatarURL: "/etc/passwd", isPlayable: false },
            { id: "r3", title: "NoImage", type: "lore", content: "c", description: "d", triggers: [], linkedPieces: [], weight: 1, pinned: false, hidden: false, smartActivation: true, color: null, traits: [], isPlayable: false }
        ],
        resolvedImages: [{ label: "[Character] Good", url: "https://fictionlab.ai/image-cdn/characters/01a24c49-bac2-75ca-9a67-8d286595dbda-lp-1.webp?buster=1" }],
        scenarioRoot: { description: "d", customGreeting: "g", title: "T", scenario: "s" },
        tabsData: { Details: { rawText: "x" }, Story: { rawText: "x" }, Lore: { rawText: "x" }, Settings: { rawText: "x" } },
        clickLog: [], warnings: [], apiPackets: []
    };
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.ok, true);
    assert.equal(result.accounting.records.rendered, 3);
    assert.equal(result.accounting.records.rejected.length, 0);
    assert.equal(result.records.find(r => r.id === "r1").asset.status, "valid");
    assert.equal(result.records.find(r => r.id === "r2").asset.status, "invalid");
    assert.ok(/unsafe/.test(result.records.find(r => r.id === "r2").asset.reason));
    assert.equal(result.records.find(r => r.id === "r3").asset, null);
    assert.equal(result.accounting.images.mapped, 1);
    assert.equal(result.accounting.images.invalid, 1);
});

test("r5.compatibility accounting summary is serializable and leaks no private URLs", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const summary = summarizeAccounting(result.accounting);
    const text = JSON.stringify(summary);
    // Diagnostics report labels/statuses/reasons, not expanded private asset URLs.
    assert.ok(!text.includes("https://fictionlab.ai/image-cdn/"));
    assert.ok(text.includes("rendered"));
    assert.ok(text.includes("preserved"));
    assert.ok(text.includes("rejected"));
});
