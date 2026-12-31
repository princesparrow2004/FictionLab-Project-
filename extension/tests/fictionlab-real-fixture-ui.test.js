import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseAndPreserveFictionLabExport } from "../scenario-compatibility.js";
import { renderFictionLabScenarioView } from "../fictionlab-ui.js";

const FIXTURE_URL = new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url);

async function loadFixture() {
    return JSON.parse(await readFile(FIXTURE_URL, "utf8"));
}

// ---------------------------------------------------------------------------
// Parse: the real 2 MB fixture imports without losing any structured record
// ---------------------------------------------------------------------------

test("fictionlab.fixture parses the real 2 MB export and accounts for all 275 records", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
    assert.equal(result.accounting.records.total, 275);
    assert.equal(result.accounting.records.rendered, 275);
    assert.equal(result.accounting.records.rejected.length, 0);
    assert.equal(result.records.length, 275);

    // Stable unique identifiers.
    const ids = result.records.map(r => r.id);
    assert.equal(new Set(ids).size, 275, "all record IDs unique");

    // Every record carries id, title, type, source, asset.
    for (const entry of result.records) {
        assert.ok(entry.id, "record has id");
        assert.ok(entry.title, "record has title");
        assert.ok(entry.type, "record has type");
        assert.ok(entry.source, "record preserves source");
    }

    // Canonical type: record.type is the single source of truth and agrees with
    // the preserved source type for every record.
    for (const entry of result.records) {
        assert.equal(entry.type, entry.source.type, `canonical type mismatch for ${entry.id}`);
    }

    // Type counts match the source.
    const expected = {};
    for (const raw of payload.fullLoreAndCharacters) {
        expected[raw.type] = (expected[raw.type] || 0) + 1;
    }
    const actual = {};
    for (const entry of result.records) {
        actual[entry.type] = (actual[entry.type] || 0) + 1;
    }
    assert.deepEqual(actual, expected, "type counts match the source");
    assert.equal(actual.character, 58);
    assert.equal(actual.intimacy, 58);
    assert.equal(actual.event, 56);
    assert.equal(actual.location, 23);
    assert.equal(actual.rule, 16);
    assert.equal(actual.lore, 35);
    assert.equal(actual.faction, 13);
    assert.equal(actual.monster, 11);
    assert.equal(actual.secret, 1);
    assert.equal(actual.item, 1);
    assert.equal(actual.starts, 3);

    // The 154-image catalogue is preserved on the source.
    assert.equal(result.accounting.images.total, 154);
    assert.equal(result.source.resolvedImages.length, 154);
    assert.equal(result.source.tabsData.Details.images.length, 154);
});

test("fictionlab.fixture record fields survive normalization", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const seraphine = result.records.find(r => r.title === "Seraphine Rothwell");
    assert.ok(seraphine, "Seraphine Rothwell present");
    assert.equal(seraphine.type, "character");
    assert.equal(Array.isArray(seraphine.source.linkedPieces), true);
    assert.equal(typeof seraphine.source.weight, "number");
    assert.equal(typeof seraphine.source.pinned, "boolean");
    assert.equal(typeof seraphine.source.hidden, "boolean");
    assert.equal(typeof seraphine.source.smartActivation, "boolean");
    assert.ok(seraphine.asset && seraphine.asset.status === "valid", "Seraphine portrait resolved");
    assert.equal(seraphine.asset.url, "https://fictionlab.ai/image-cdn/characters/01a24c49-bac2-75ca-9a67-8d286595dbda-lp-1797300000000-148.webp?buster=1796852407670");
});

// ---------------------------------------------------------------------------
// Render: snapshots are preserved but never rendered as authored tab content
// ---------------------------------------------------------------------------

test("fictionlab.fixture does not render whole-page captures as tab content", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const rawText = result.source.tabsData.Lore.rawText;
    assert.ok(rawText.length > 50000, "fixture captures a large full-page text");

    // "View all chats" is website navigation UI text captured in the page
    // snapshot; it survives chrome sanitization but is not authored scenario content.
    const probe = "View all chats";
    assert.ok(rawText.includes(probe), "capture-only probe present in the sanitized snapshot");
    assert.ok(!result.scenario.customIntroduction.includes(probe), "probe is not authored content");

    for (const tab of ["Details", "Story", "Lore", "Settings"]) {
        const html = renderFictionLabScenarioView({
            scenario: result.scenario, records: result.records, images: result.images,
            tabsData: result.source.tabsData, activeTab: tab
        });
        // The whole-page capture is not dumped into any tab.
        assert.ok(!html.includes(probe), `${tab} tab does not render the full-page capture`);
        assert.ok(!html.includes("Home Page"), `${tab} tab does not render website navigation chrome`);
        assert.ok(!html.includes("fl-tab-images"), `${tab} tab does not render the image catalogue`);
        // The snapshot itself is not embedded in the rendered HTML.
        assert.ok(!html.includes(rawText), `${tab} tab does not embed captured snapshot text`);
        // The preserved-not-rendered notice is shown instead.
        assert.ok(html.includes("preserved, not rendered"), `${tab} tab shows the preserved snapshot notice`);
    }
});

// ---------------------------------------------------------------------------
// Render: the Lore tab groups all 275 records into correctly counted categories
// ---------------------------------------------------------------------------

test("fictionlab.fixture Lore tab renders every record exactly once in counted categories", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const html = renderFictionLabScenarioView({
        scenario: result.scenario, records: result.records, images: result.images,
        tabsData: result.source.tabsData, activeTab: "Lore"
    });

    // One article per record, each exactly once.
    const articleRe = /<article class="fl-lore-card" data-fl-record-id="([^"]+)"/g;
    const renderedIds = []; let m;
    while ((m = articleRe.exec(html))) renderedIds.push(m[1]);
    assert.equal(renderedIds.length, 275, "every record rendered once");
    assert.equal(new Set(renderedIds).size, 275, "no duplicate lore cards");

    // Category headings with live counts; counts sum to 275.
    const countRe = /<span class="fl-lore-category-count">\((\d+)\)<\/span>/g;
    let sum = 0; let c;
    while ((c = countRe.exec(html))) sum += Number(c[1]);
    assert.equal(sum, 275, "category counts sum to all records");

    const expected = {};
    for (const raw of payload.fullLoreAndCharacters) {
        expected[raw.type] = (expected[raw.type] || 0) + 1;
    }
    for (const [type, count] of Object.entries(expected)) {
        assert.ok(html.includes(`(${count})`), `${type} category shows count ${count}`);
    }

    // Every rendered record has visible CRUD controls: article + 5 action buttons.
    for (const id of renderedIds) {
        let occurrences = 0;
        const idRe = new RegExp(`data-fl-record-id="${escapeRegExp(id)}"`, "g");
        let om;
        while ((om = idRe.exec(html))) occurrences++;
        assert.equal(occurrences, 6, `record ${id} has article + 5 controls`);
    }
    const actionCount = (html.match(/data-fl-action=/g) || []).length;
    assert.equal(actionCount, 275 * 5 + 1, "5 CRUD actions per record plus Add Entry");

    // No accidental duplication: one lore section, one toolbar, no tab image catalogue.
    assert.equal((html.match(/<section class="fl-lore" /g) || []).length, 1, "one lore section");
    assert.equal((html.match(/fl-tab-images/g) || []).length, 0, "no image catalogue in Lore tab");
});

test("fictionlab.fixture every category is addressable and cards carry type pills and content", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const html = renderFictionLabScenarioView({
        scenario: result.scenario, records: result.records, images: result.images,
        tabsData: result.source.tabsData, activeTab: "Lore"
    });

    // All eleven types appear as categories.
    for (const type of ["character","intimacy","rule","lore","faction","location","item","monster","starts","event","secret"]) {
        assert.ok(html.includes(type.toUpperCase()), `${type} category present`);
    }

    // Cards show title, type pill, content behind a toggle and explicit controls.
    assert.ok(html.includes('<h3 class="fl-lore-card-title">Seraphine Rothwell</h3>'), "character title readable");
    assert.ok(html.includes('<details class="fl-lore-content-collapse">'), "content collapsible pattern present");
    assert.ok(html.includes("<span class=\"fl-content-toggle-show\">Show content</span>"), "show label present");
    assert.ok(html.includes('data-fl-action="edit-entry"'), "Edit control visible");
    assert.ok(html.includes('data-fl-action="toggle-pin"'), "Pin control visible");
    assert.ok(html.includes('data-fl-action="toggle-hide"'), "Hide control visible");
    assert.ok(html.includes('data-fl-action="delete-entry"'), "Delete control visible");
    assert.ok(html.includes("data-fl-link-record-id="), "linked-piece navigation present");

    // Lore thumbnails stay compact (64px via CSS class) and never expand full viewport.
    const thumbRe = /<img class="fl-lore-thumb"[^>]*>/g;
    let thumbs = 0; let tm;
    while ((tm = thumbRe.exec(html))) thumbs++;
    assert.ok(thumbs > 0, "lore thumbnails rendered for records with portraits");
});

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

function escapeRegExp(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
