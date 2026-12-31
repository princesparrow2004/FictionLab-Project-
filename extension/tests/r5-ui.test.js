import test from "node:test";
import assert from "node:assert/strict";
import { renderFictionLabScenarioView, renderTabNav, renderSection, TABS, escapeHtml } from "../fictionlab-ui.js";

const records = [
    { id: "c1", title: "Seraphine Rothwell", type: "character", source: { description: "Lunar Hall fourth-year and student council president.", content: "profile content", triggers: ["seraphine", "rothwell"], linkedPieces: ["lp-2"], pinned: false, hidden: false }, asset: { status: "valid", url: "https://fictionlab.ai/image-cdn/characters/c1.webp", kind: "portrait" } },
    { id: "c2", title: "Kaito Ogasawara", type: "character", source: { description: "Gale mage and dueling champion.", content: "", triggers: ["kaito"], linkedPieces: [], pinned: false, hidden: false }, asset: null },
    { id: "l1", title: "Header", type: "rule", source: { description: "", content: "header lore content", triggers: [], linkedPieces: [], pinned: true, hidden: false }, asset: null },
    { id: "h1", title: "The Truth of the Moths", type: "lore", source: { description: "hidden truth", content: "hidden lore content", triggers: [], linkedPieces: [], pinned: false, hidden: true }, asset: null },
];
const images = [
    { path: "characters/c1.webp", url: "https://fictionlab.ai/image-cdn/characters/c1.webp", kind: "portrait", label: "[Character] Seraphine Rothwell", status: "valid" },
    { path: "scenarios/cover.webp", url: null, kind: "scenario-cover", label: "Scenario cover", status: "missing" }
];
const scenario = {
    id: "01a24c49-bac2-75ca-9a67-8d286595dbda",
    title: "Lunmere Magic Academy (Modified)",
    description: "A 1912 magic academy scenario.",
    customIntroduction: "<p>Rich <b>introduction</b></p>",
    customGreeting: "📅 Mon, 2 Sep 1912 | 📍 Lunmere",
    scenario: "Scenario overview text",
    genres: ["🏺 Steampunk", "🏫 School"],
    sourceFormat: "fictionlab-export-v1"
};

test("r5.ui exports the four evidenced section tabs", () => {
    assert.deepEqual(TABS, ["Details", "Story", "Lore", "Settings"]);
});

test("r5.ui renders tab navigation with all four sections", () => {
    const nav = renderTabNav("Details");
    assert.ok(nav.includes('role="tab"'));
    assert.ok(nav.includes('data-fl-tab="Details"'));
    assert.ok(nav.includes('data-fl-tab="Story"'));
    assert.ok(nav.includes('data-fl-tab="Lore"'));
    assert.ok(nav.includes('data-fl-tab="Settings"'));
    assert.ok(nav.includes('aria-selected="true"'));
    assert.equal(nav.split('data-fl-tab="Details"').length - 1, 1);
});

test("r5.ui renders scenario header, tags and description", () => {
    const html = renderFictionLabScenarioView({ scenario, records, images, activeTab: "Details" });
    assert.ok(html.includes("Lunmere Magic Academy (Modified)"));
    assert.ok(html.includes("A 1912 magic academy scenario."));
    assert.ok(html.includes("🏺 Steampunk"));
    assert.ok(html.includes("🏫 School"));
    assert.ok(html.includes("fl-tag-list"));
});

test("r5.ui renders character cards with portraits and fallback for missing assets", () => {
    const html = renderFictionLabScenarioView({ scenario, records, images, activeTab: "Details" });
    assert.ok(html.includes("Seraphine Rothwell"));
    assert.ok(html.includes("Kaito Ogasawara"));
    assert.ok(html.includes("https://fictionlab.ai/image-cdn/characters/c1.webp"), "valid portrait URL rendered");
    assert.ok(html.includes("fl-character-card"), "character card element rendered");
    assert.ok(html.includes("fl-image-missing") || html.includes("Image unavailable"), "missing asset rendered deterministically");
    // Seraphine's description and triggers appear.
    assert.ok(html.includes("Lunar Hall fourth-year"));
    assert.ok(html.includes("triggers:"));
});

test("r5.ui renders lore cards in the Lore tab with pinned/hidden badges", () => {
    const html = renderFictionLabScenarioView({ scenario, records, images, activeTab: "Lore" });
    assert.ok(html.includes("fl-lore-card"), "lore card element rendered");
    assert.ok(html.includes("Header"));
    assert.ok(html.includes("fl-badge-pinned"), "pinned badge rendered");
    assert.ok(html.includes("fl-badge-hidden"), "hidden badge rendered");
    assert.ok(html.includes("header lore content"), "lore content rendered");
});

test("r5.ui renders the Story tab", () => {
    const html = renderFictionLabScenarioView({ scenario, records, images, activeTab: "Story" });
    assert.ok(html.includes("📅 Mon, 2 Sep 1912 | 📍 Lunmere"), "custom greeting rendered");
});

test("r5.ui renders the Settings tab", () => {
    const html = renderFictionLabScenarioView({ scenario, records, images, activeTab: "Settings" });
    assert.ok(html.includes("01a24c49-bac2-75ca-9a67-8d286595dbda"), "scenario ID rendered");
    assert.ok(html.includes("fictionlab-export-v1"), "source format rendered");
});

test("r5.ui renders an empty state when no scenario is loaded", () => {
    const html = renderFictionLabScenarioView({});
    assert.ok(html.includes("No FictionLab scenario is bound to this chat") || html.includes("No scenario is loaded"), "empty state rendered");
});

test("r5.ui escapes imported content and never emits executable HTML", () => {
    const dirtyScenario = { id: "x", title: "<script>alert(1)</script>", description: "<img src=x onerror=alert(1)>", customGreeting: "", customIntroduction: "", scenario: "", genres: [], sourceFormat: "v1" };
    const html = renderFictionLabScenarioView({ scenario: dirtyScenario, records, images, activeTab: "Details" });
    assert.ok(!html.includes("<script>"), "no executable script from title");
    assert.ok(!html.includes("<img src=x onerror=alert(1)>"), "hostile img markup not rendered unescaped");
    assert.ok(html.includes("&lt;script&gt;"), "title escaped");
    assert.ok(html.includes("&lt;img"), "description escaped");
});

test("r5.ui section component renders collapsible and plain sections", () => {
    const plain = renderSection("Title", "<p>body</p>");
    assert.ok(plain.includes("<h2 class=\"fl-section-title\">Title</h2>"));
    assert.ok(plain.includes("<p>body</p>"));
    const collapsible = renderSection("Details", "<p>body</p>", { collapsible: true, open: true });
    assert.ok(collapsible.includes("<details"));
    assert.ok(collapsible.includes("<summary"));
    assert.ok(collapsible.includes("open"));
});

test("r5.ui escapeHtml neutralizes hostile markup", () => {
    assert.equal(escapeHtml('<img src=x onerror=alert(1)>'), "&lt;img src=x onerror=alert(1)&gt;");
    assert.equal(escapeHtml('"quote"'), "&quot;quote&quot;");
});

test("r5.ui uses responsive classes for narrow viewports", () => {
    const html = renderFictionLabScenarioView({ scenario, records, images, activeTab: "Details" });
    assert.ok(html.includes("fl-card-grid"), "responsive card grid present");
    assert.ok(html.includes("fl-tabs"), "tab navigation present");
    // Character cards are in a grid.
    assert.ok(html.includes('data-fl-record-id="c1"'), "record id attribute present");
    assert.ok(html.includes('data-fl-type="character"'), "record type attribute present");
});


test("r5.ui renders rich introduction as readable decoded text, not serialized HTML", () => {
    const rich = '<h3 class="ql-align-center">&#x263d; &quot;Lunmere&quot;</h3><p><strong>Welcome</strong> to <em>the academy</em>.</p><script>alert(1)</script>';
    const html = renderFictionLabScenarioView({ scenario: { ...scenario, customIntroduction: rich }, records, images, activeTab: "Details" });
    assert.ok(html.includes("☽"));
    assert.ok(html.includes("&quot;Lunmere&quot;"), "quotes are safely escaped in the generated HTML and display as text");
    assert.ok(html.includes("Welcome to the academy."));
    assert.ok(!html.includes("ql-align-center") && !html.includes("<script>") && !html.includes("&#x263d;"));
    assert.ok(html.includes("alert(1)"));
});

test("r5.ui renders linked lore IDs as named navigable record references", () => {
    const linkedRecords = [
        { id: "c1", title: "Celeste Rothwell", type: "character", source: { description: "A character.", linkedPieces: ["i1"] }, asset: null },
        { id: "i1", title: "Intimacy: Celeste Rothwell", type: "intimacy", source: { content: "Separate linked record.", linkedPieces: [] }, asset: null }
    ];
    const details = renderFictionLabScenarioView({ scenario, records: linkedRecords, activeTab: "Details" });
    assert.ok(details.includes('data-fl-link-record-id="i1"'));
    assert.ok(details.includes("Intimacy: Celeste Rothwell"));
    assert.ok(!details.includes("linked: i1"));
    const lore = renderFictionLabScenarioView({ scenario, records: linkedRecords, activeTab: "Lore" });
    assert.ok(lore.includes('data-fl-record-id="i1"'));
    assert.ok(lore.includes("Separate linked record."));
    assert.ok(lore.includes('data-fl-link-record-id="i1"'), "Lore entries also expose their linked records");
});
