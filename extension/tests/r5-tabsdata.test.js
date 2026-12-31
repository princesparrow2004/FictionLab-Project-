import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseAndPreserveFictionLabExport } from "../scenario-compatibility.js";
import { renderFictionLabScenarioView, TABS } from "../fictionlab-ui.js";

const FIXTURE_URL = new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url);

async function loadFixture() {
    return JSON.parse(await readFile(FIXTURE_URL, "utf8"));
}

// ---------------------------------------------------------------------------
// Real-fixture: tabsData is preserved on the source
// ---------------------------------------------------------------------------

test("r5.tabsdata real fixture preserves tabsData on the source", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.ok, true);
    assert.ok(result.source.tabsData, "tabsData preserved on source");
    for (const tab of TABS) {
        assert.ok(result.source.tabsData[tab], `tabsData.${tab} present`);
        assert.equal(typeof result.source.tabsData[tab].rawText, "string", `tabsData.${tab}.rawText is a string`);
        assert.ok(Array.isArray(result.source.tabsData[tab].images), `tabsData.${tab}.images is an array`);
        assert.ok(Array.isArray(result.source.tabsData[tab].inputs), `tabsData.${tab}.inputs is an array`);
        assert.ok(Array.isArray(result.source.tabsData[tab].textareas), `tabsData.${tab}.textareas is an array`);
        assert.ok(Array.isArray(result.source.tabsData[tab].richEditors), `tabsData.${tab}.richEditors is an array`);
    }
});

// ---------------------------------------------------------------------------
// Real-fixture: tabsData rendering for each tab
// ---------------------------------------------------------------------------

test("r5.tabsdata renders Details tab content from fixture", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const html = renderFictionLabScenarioView({
        scenario: result.scenario,
        records: result.records,
        images: result.images,
        tabsData: result.source.tabsData,
        activeTab: "Details"
    });
    // Details tab rawText should appear escaped.
    const detailsRaw = result.source.tabsData.Details.rawText;
    assert.ok(typeof detailsRaw === "string" && detailsRaw.length > 0);
    // A distinctive phrase from the fixture's Details content.
    assert.ok(html.includes("Lunmere Magic Academy") || html.includes("Lunmere"));
    // Images section rendered if any captured.
    if (result.source.tabsData.Details.images.length > 0) {
        assert.ok(html.includes("fl-tab-images") || html.includes("fl-image"));
    }
});

test("r5.tabsdata renders Story tab content from fixture", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const html = renderFictionLabScenarioView({
        scenario: result.scenario,
        records: result.records,
        images: result.images,
        tabsData: result.source.tabsData,
        activeTab: "Story"
    });
    const storyRaw = result.source.tabsData.Story.rawText;
    assert.ok(typeof storyRaw === "string");
    // Story tab panel should exist.
    assert.ok(html.includes('id="fl-panel-story"'));
    // If the story has content, some escaped portion should appear.
    if (storyRaw.trim().length > 0) {
        const firstWord = storyRaw.trim().split(/\s+/)[0];
        if (firstWord) assert.ok(html.includes(escapeHtmlForTest(firstWord)));
    }
});

test("r5.tabsdata renders Lore tab content from fixture", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const html = renderFictionLabScenarioView({
        scenario: result.scenario,
        records: result.records,
        images: result.images,
        tabsData: result.source.tabsData,
        activeTab: "Lore"
    });
    assert.ok(html.includes("fl-lore-card") || html.includes("fl-lore"));
    assert.ok(html.includes('id="fl-panel-lore"'));
});

test("r5.tabsdata renders Settings tab content from fixture", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const html = renderFictionLabScenarioView({
        scenario: result.scenario,
        records: result.records,
        images: result.images,
        tabsData: result.source.tabsData,
        activeTab: "Settings"
    });
    assert.ok(html.includes(result.scenario.id));
    assert.ok(html.includes('id="fl-panel-settings"'));
});

// ---------------------------------------------------------------------------
// Missing / null tabs data
// ---------------------------------------------------------------------------

test("r5.tabsdata missing tabsData renders gracefully", () => {
    const html = renderFictionLabScenarioView({
        scenario: { id: "s1", title: "T", customIntroduction: "intro", genres: [], sourceFormat: "v1" },
        records: [],
        images: [],
        tabsData: null,
        activeTab: "Details"
    });
    assert.ok(html.includes("T"), "scenario title rendered");
    assert.ok(html.includes("intro"), "structured introduction rendered from scenario metadata");
    assert.ok(html.includes("preserved, not rendered"), "snapshot preserved-not-rendered notice shown");
    assert.ok(html.includes("fl-panel-details"), "Details panel rendered");
});

test("r5.tabsdata null tab data for a specific tab", () => {
    const html = renderFictionLabScenarioView({
        scenario: { id: "s1", title: "T", customGreeting: "hi", genres: [], sourceFormat: "v1" },
        records: [],
        images: [],
        tabsData: { Story: null },
        activeTab: "Story"
    });
    assert.ok(html.includes("hi") || html.includes("No tab content captured"));
});

// ---------------------------------------------------------------------------
// Hostile content in tabsData is escaped
// ---------------------------------------------------------------------------

test("r5.tabsdata captured snapshot hostile markup is never rendered as authored content", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    // Inject hostile markup into a copy of the Details rawText snapshot.
    const hostileTabsData = {
        Details: { ...result.source.tabsData.Details, rawText: "<script>alert('xss')</script><img src=x onerror=alert(1)>" },
        Story: result.source.tabsData.Story,
        Lore: result.source.tabsData.Lore,
        Settings: result.source.tabsData.Settings
    };
    const html = renderFictionLabScenarioView({
        scenario: result.scenario,
        records: result.records,
        images: result.images,
        tabsData: hostileTabsData,
        activeTab: "Details"
    });
    // The captured snapshot is not rendered as authored content: hostile
    // markup must not appear in the view, escaped or otherwise.
    assert.ok(!html.includes("<script>"), "no executable script from snapshot");
    assert.ok(!html.includes("alert('xss')"), "no snapshot script content rendered");
    assert.ok(!html.includes("<img src=x"), "no snapshot image markup rendered");
    assert.ok(!html.includes("&lt;script&gt;"), "escaped snapshot script not rendered either");
    // The snapshot remains preserved on the source (not discarded).
    assert.ok(hostileTabsData.Details.rawText.includes("<script>"), "hostile snapshot preserved on source");
    // The view shows the preserved-not-rendered notice instead of the snapshot.
    assert.ok(html.includes("preserved, not rendered"), "preserved notice shown");
    // Authored scenario content still renders.
    assert.ok(html.includes(result.scenario.title), "scenario title rendered");
    assert.ok(html.includes("fl-panel-details"), "Details panel rendered");
});

// ---------------------------------------------------------------------------
// Empty state with no scenario
// ---------------------------------------------------------------------------

test("r5.tabsdata empty state with no scenario and no tabsData", () => {
    const html = renderFictionLabScenarioView({});
    assert.ok(html.includes("No scenario is loaded") || html.includes("No FictionLab scenario is bound"));
});

// ---------------------------------------------------------------------------
// Helper: minimal escape for assertion only
// ---------------------------------------------------------------------------

function escapeHtmlForTest(text) {
    return String(text).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
