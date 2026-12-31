import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseAndPreserveFictionLabExport, validateAssetPath, resolveAssetReference } from "../scenario-compatibility.js";

const FIXTURE_URL = new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url);

test("r5.assets validates safe relative paths and rejects traversal forms", async () => {
    assert.equal(validateAssetPath("characters/01a24c49-bac2-75ca-9a67-8d286595dbda-lp-1.webp?buster=123"), "characters/01a24c49-bac2-75ca-9a67-8d286595dbda-lp-1.webp?buster=123");
    assert.equal(validateAssetPath("scenarios/7b4dc3edaf4b06a26b6fa2e63b34a06714f87339f725d07f0a894dd81a708ec0-main.webp"), "scenarios/7b4dc3edaf4b06a26b6fa2e63b34a06714f87339f725d07f0a894dd81a708ec0-main.webp");
    // Absolute paths.
    assert.equal(validateAssetPath("/etc/passwd"), null);
    assert.equal(validateAssetPath("/absolute/path.webp"), null);
    // Traversal: mixed separators, dot-dot, double-encoded.
    assert.equal(validateAssetPath("assets/../secret.txt"), null);
    assert.equal(validateAssetPath("assets/..%2fsecret.txt"), null);
    assert.equal(validateAssetPath("assets\\..\\secret.txt"), null);
    assert.equal(validateAssetPath("characters/./../../etc/passwd"), null);
    // URL schemes.
    assert.equal(validateAssetPath("https://evil.com/x.png"), null);
    assert.equal(validateAssetPath("http://evil.com/x.png"), null);
    assert.equal(validateAssetPath("data:image/png;base64,abc"), null);
    assert.equal(validateAssetPath("blob:https://evil.com/x"), null);
    assert.equal(validateAssetPath("javascript:alert(1)"), null);
    // Windows drive letters.
    assert.equal(validateAssetPath("C:/Windows/evil.exe"), null);
    assert.equal(validateAssetPath("D:\\evil.exe"), null);
    // Empty / null / control characters.
    assert.equal(validateAssetPath(""), null);
    assert.equal(validateAssetPath(null), null);
    assert.equal(validateAssetPath("characters/\u0000foo.webp"), null);
    // Segments must not be . or ..
    assert.equal(validateAssetPath("./foo.webp"), null);
    assert.equal(validateAssetPath("../foo.webp"), null);
    assert.equal(validateAssetPath("foo/./bar.webp"), null);
});

test("r5.assets resolves valid references to explicit CDN URLs and reports missing ones", async () => {
    const payload = await (async () => JSON.parse(await readFile(FIXTURE_URL, "utf8")))();
    const resolvedImages = payload.resolvedImages;
    const valid = resolveAssetReference("characters/01a24c49-bac2-75ca-9a67-8d286595dbda-lp-1797300000000-148.webp?buster=1796852407670", resolvedImages, "portrait");
    assert.equal(valid.status, "valid");
    assert.equal(valid.url, "https://fictionlab.ai/image-cdn/characters/01a24c49-bac2-75ca-9a67-8d286595dbda-lp-1797300000000-148.webp?buster=1796852407670");
    assert.equal(valid.kind, "portrait");
    assert.equal(valid.reason, null);
    const missing = resolveAssetReference("characters/does-not-exist.webp", resolvedImages, "portrait");
    assert.equal(missing.status, "missing");
    assert.equal(missing.url, null);
    assert.ok(/no resolved image reference/.test(missing.reason));
    const unsafe = resolveAssetReference("/etc/passwd", resolvedImages, "portrait");
    assert.equal(unsafe.status, "invalid");
    assert.ok(unsafe.reason);
    const empty = resolveAssetReference("", resolvedImages, "portrait");
    assert.equal(empty.status, "invalid");
});

test("r5.assets fixture maps every character/intimacy portrait that has an avatarURL", async () => {
    const payload = JSON.parse(await readFile(FIXTURE_URL, "utf8"));
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.ok, true);
    const recordsWithAvatar = result.records.filter(r => r.source.avatarURL);
    assert.equal(recordsWithAvatar.length, 92, "58 characters + 34 intimacies have avatarURLs");
    for (const entry of recordsWithAvatar) {
        assert.equal(entry.asset.status, "valid", `${entry.title} portrait should be valid`);
        assert.ok(entry.asset.url.startsWith("https://fictionlab.ai/image-cdn/"), `${entry.title} uses explicit CDN URL`);
    }
    const recordsWithoutAvatar = result.records.filter(r => !r.source.avatarURL);
    assert.equal(recordsWithoutAvatar.length, 183, "records without a portrait have null asset");
    for (const entry of recordsWithoutAvatar) {
        assert.equal(entry.asset, null);
    }
    // Scenario cover and avatar both valid.
    const scenarioImages = result.images.filter(i => i.kind === "scenario-cover" || i.kind === "scenario-avatar");
    assert.equal(scenarioImages.length, 2);
    for (const img of scenarioImages) {
        assert.equal(img.status, "valid");
        assert.ok(img.url);
    }
    // No duplicate explicit URLs in the mapped catalogue.
    const mappedUrls = result.images.filter(i => i.status === "valid").map(i => i.url);
    assert.equal(new Set(mappedUrls).size, mappedUrls.filter(u => Boolean(u)).length, "no duplicate mapped URLs");
});

test("r5.assets catalogue preserves unreferenced resolved images rather than dropping them", async () => {
    const payload = JSON.parse(await readFile(FIXTURE_URL, "utf8"));
    const result = parseAndPreserveFictionLabExport(payload);
    const unreferenced = result.images.filter(i => i.kind === "catalogue" && i.reason && i.reason.includes("not directly referenced"));
    assert.ok(unreferenced.length > 0, "unreferenced catalogue images are preserved");
    for (const img of unreferenced) {
        assert.equal(img.status, "valid");
        assert.ok(img.url);
    }
});

test("r5.assets rejected content carries an actionable reason and no private data in diagnostics", async () => {
    const payload = {
        exportMeta: { version: "1", site: "FictionLab", title: "T", exportedAt: "2026-01-01T00:00:00Z", url: "https://fictionlab.ai/edit-scenario/01a24c49-bac2-75ca-9a67-8d286595dbda" },
        fullLoreAndCharacters: [
            { id: "r1", title: "Bad", type: "character", content: "c", description: "d", triggers: [], linkedPieces: [], weight: 1, pinned: false, hidden: false, smartActivation: true, color: null, traits: [], avatarURL: "../../../etc/passwd", isPlayable: false },
            { id: "r2", title: "Data", type: "character", content: "c", description: "d", triggers: [], linkedPieces: [], weight: 1, pinned: false, hidden: false, smartActivation: true, color: null, traits: [], avatarURL: "data:text/html,<script>alert(1)</script>", isPlayable: false }
        ],
        resolvedImages: [],
        scenarioRoot: { description: "d", customGreeting: "g", title: "T", scenario: "s" },
        tabsData: { Details: { rawText: "x" }, Story: { rawText: "x" }, Lore: { rawText: "x" }, Settings: { rawText: "x" } },
        clickLog: [], warnings: [], apiPackets: []
    };
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.ok, true);
    assert.equal(result.accounting.records.rejected.length, 0, "records not rejected for bad assets; assets are individually rejected");
    const bad = result.records.find(r => r.id === "r1").asset;
    assert.equal(bad.status, "invalid");
    assert.ok(bad.reason);
    const data = result.records.find(r => r.id === "r2").asset;
    assert.equal(data.status, "invalid");
    assert.equal(result.accounting.images.invalid, 2);
    // Diagnostics contain labels/reasons, not expanded private URLs.
    const summary = JSON.stringify(result.accounting);
    assert.ok(!summary.includes("/etc/passwd"));
    assert.ok(!summary.includes("<script>"));
});
