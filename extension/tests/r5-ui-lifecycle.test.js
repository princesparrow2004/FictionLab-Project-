import test from "node:test";
import assert from "node:assert/strict";
import { renderFictionLabScenarioView, TABS } from "../fictionlab-ui.js";

// ---------------------------------------------------------------------------
// Repeated rendering replaces content without duplication
// ---------------------------------------------------------------------------

test("r5.lifecycle renderFictionLabScenarioView replaces content without duplication", () => {
    const scenario1 = { id: "s1", title: "Test Scenario", customIntroduction: "intro", genres: [], sourceFormat: "v1" };
    const records1 = [
        { id: "c1", title: "Seraphine", type: "character", source: { description: "desc", content: "content", triggers: [], linkedPieces: [], pinned: false, hidden: false }, asset: null }
    ];
    const firstHtml = renderFictionLabScenarioView({ scenario: scenario1, records: records1, images: [], activeTab: "Details" });
    assert.ok(firstHtml.includes("Test Scenario"));
    assert.ok(firstHtml.includes("Seraphine"));

    // Re-render with different data - old content replaced, not appended.
    const scenario2 = { id: "s2", title: "Second Scenario" };
    const secondHtml = renderFictionLabScenarioView({ scenario: scenario2, records: [], images: [], activeTab: "Story" });
    assert.ok(secondHtml.includes("Second Scenario"));
    assert.equal(secondHtml.includes("Seraphine"), false, "old content replaced, not appended");
    const titleCount = (secondHtml.match(/Second Scenario/g) || []).length;
    assert.equal(titleCount, 1, "scenario title appears exactly once");
});

// ---------------------------------------------------------------------------
// Tab navigation renders correct active tab content
// ---------------------------------------------------------------------------

test("r5.lifecycle Details tab renders character gallery", () => {
    const scenario = { id: "s1", title: "T", customIntroduction: "intro", genres: [], sourceFormat: "v1" };
    const records = [
        { id: "c1", title: "Character One", type: "character", source: { description: "d", content: "c", triggers: [], linkedPieces: [], pinned: false, hidden: false }, asset: null },
        { id: "m1", title: "Monster One", type: "monster", source: { description: "d", content: "c", triggers: [], linkedPieces: [], pinned: false, hidden: false }, asset: null }
    ];
    const html = renderFictionLabScenarioView({ scenario, records, images: [], activeTab: "Details" });
    assert.ok(html.includes("Character One"));
    assert.ok(html.includes("Monster One"));
    assert.ok(html.includes('data-fl-tab="Details"'));
    assert.ok(html.includes('aria-selected="true"'));
});

test("r5.lifecycle Story tab renders story content", () => {
    const scenario = { id: "s1", title: "T", customGreeting: "Hello world", genres: [], sourceFormat: "v1" };
    const html = renderFictionLabScenarioView({ scenario, records: [], images: [], activeTab: "Story" });
    assert.ok(html.includes("Hello world"));
    assert.ok(html.includes('data-fl-tab="Story"'));
});

test("r5.lifecycle Lore tab renders lore cards with pinned/hidden badges", () => {
    const records = [
        { id: "l1", title: "Pinned Lore", type: "lore", source: { description: "", content: "pinned content", triggers: [], linkedPieces: [], pinned: true, hidden: false }, asset: null },
        { id: "l2", title: "Hidden Lore", type: "lore", source: { description: "", content: "hidden content", triggers: [], linkedPieces: [], pinned: false, hidden: true }, asset: null }
    ];
    const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records, images: [], activeTab: "Lore" });
    assert.ok(html.includes("Pinned Lore"));
    assert.ok(html.includes("Hidden Lore"));
    assert.ok(html.includes("fl-badge-pinned"));
    assert.ok(html.includes("fl-badge-hidden"));
});

test("r5.lifecycle Settings tab renders scenario metadata", () => {
    const scenario = { id: "s1", title: "T", sourceFormat: "fictionlab-export-v1" };
    const html = renderFictionLabScenarioView({ scenario, records: [], images: [], activeTab: "Settings" });
    assert.ok(html.includes("s1"));
    assert.ok(html.includes("fictionlab-export-v1"));
});

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------

test("r5.lifecycle empty state when no scenario", () => {
    const html = renderFictionLabScenarioView({});
    assert.ok(html.includes("No scenario is loaded") || html.includes("No FictionLab scenario is bound"));
});

// ---------------------------------------------------------------------------
// Safe rendering of hostile content
// ---------------------------------------------------------------------------

test("r5.lifecycle escapes hostile markup in scenario title", () => {
    const scenario = { id: "x", title: "<script>alert(1)</script>", genres: [], sourceFormat: "v1" };
    const html = renderFictionLabScenarioView({ scenario, records: [], images: [], activeTab: "Details" });
    assert.ok(!html.includes("<script>"));
    assert.ok(html.includes("&lt;script&gt;"));
});

test("r5.lifecycle escapes hostile markup in record content", () => {
    const records = [
        { id: "r1", title: "Hostile", type: "lore", source: { description: "", content: "<img src=x onerror=alert(1)>", triggers: [], linkedPieces: [], pinned: false, hidden: false }, asset: null }
    ];
    const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records, images: [], activeTab: "Lore" });
    assert.ok(!html.includes("<img src=x"));
    assert.ok(html.includes("&lt;img"));
});

// ---------------------------------------------------------------------------
// Responsive classes present
// ---------------------------------------------------------------------------

test("r5.lifecycle responsive classes present", () => {
    const scenario = { id: "s1", title: "T", genres: [], sourceFormat: "v1" };
    const html = renderFictionLabScenarioView({ scenario, records: [], images: [], activeTab: "Details" });
    assert.ok(html.includes("fl-tabs"), "tab navigation present");
    assert.ok(html.includes("fl-card-grid"), "card grid present");
    assert.ok(html.includes("fl-scenario-view"), "scenario view container present");
});

// ---------------------------------------------------------------------------
// TABS export
// ---------------------------------------------------------------------------

test("r5.lifecycle exports all four tabs", () => {
    assert.deepEqual(TABS, ["Details", "Story", "Lore", "Settings"]);
});
