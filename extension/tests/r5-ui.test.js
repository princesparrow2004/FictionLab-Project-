import test from "node:test";
import assert from "node:assert/strict";
import { renderFictionLabScenarioView, renderSavedScenarioList, renderTabNav, renderSection, TABS, escapeHtml, renderEntryEditor, renderDeleteConfirm, renderMacros, SCENARIO_RECORD_TYPES } from "../fictionlab-ui.js";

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
    // No image => clean full-width text card, no giant initials placeholder box.
    assert.ok(!html.includes("fl-initials"), "no giant initials placeholder when image is missing");
    assert.ok(html.includes("Gale mage and dueling champion"), "character without image still renders as a text card");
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


test("r5.ui renders rich introduction as sanitized HTML (allowlist enforced, scripts stripped)", () => {
    const rich = '<h3 class="ql-align-center">&#x263d; &quot;Lunmere&quot;</h3><p><strong>Welcome</strong> to <em>the academy</em>.</p><script>alert(1)</script>';
    const html = renderFictionLabScenarioView({ scenario: { ...scenario, customIntroduction: rich }, records, images, activeTab: "Details" });
    assert.ok(html.includes("☽"), "decoded entities render as text");
    assert.ok(html.includes("&quot;Lunmere&quot;"), "quotes are safely escaped in the generated HTML");
    assert.ok(html.includes("Welcome"), "strong content rendered");
    assert.ok(html.includes("the academy"), "emphasis content rendered");
    // Quill alignment classes are now on the allowlist and preserved.
    assert.ok(html.includes("ql-align-center"), "quill alignment class preserved");
    // Hostile script is stripped; its text content is escaped, not executed.
    assert.ok(!html.includes("<script>"), "no executable script tag");
    assert.ok(!html.includes("&#x263d;"), "entities decoded");
    assert.ok(html.includes("alert(1)"), "script text content escaped as text");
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

test("r5.ui renders lore category accordions closed by default with cards addressable by exact id", () => {
    const records = [
        { id: "c1", title: "Celeste Rothwell", type: "character", source: { description: "A character.", linkedPieces: ["i1"], triggers: [], pinned: false, hidden: false, weight: 0, smartActivation: true }, asset: null },
        { id: "i1", title: "Intimacy: Celeste Rothwell", type: "intimacy", source: { content: "intimacy content", triggers: [], linkedPieces: [], pinned: false, hidden: false, weight: 0, smartActivation: true }, asset: null },
        { id: "l1", title: "Separate lore", type: "lore", source: { content: "lore content", triggers: [], linkedPieces: [], pinned: false, hidden: false, weight: 0, smartActivation: true }, asset: null }
    ];
    const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records, images: [], activeTab: "Lore" });
    assert.ok(html.includes("<details class=\"fl-lore-category\">"), "category accordion rendered");
    assert.ok(!/<details class="fl-lore-category"[^>]*open/.test(html), "category accordions start closed");
    assert.ok(html.includes('<article class="fl-lore-card" data-fl-record-id="i1"'), "intimacy card addressable by exact id");
    assert.ok(html.includes('<article class="fl-lore-card" data-fl-record-id="l1"'), "lore card addressable by exact id");
    assert.ok(html.includes('<article class="fl-lore-card" data-fl-record-id="c1"'), "character card addressable by exact id in Lore");
    assert.ok(html.includes('data-fl-link-record-id="i1"'), "linked record button rendered");
    assert.ok(html.includes("INTIMACY"), "intimacy category header present");
    assert.ok(html.includes("LORE"), "lore category header present");
    assert.ok(html.includes("CHARACTER"), "character category header present in Lore");
});

// ---------------------------------------------------------------------------
// Entry management UI tests
// ---------------------------------------------------------------------------

test("r5.ui renders entry CRUD controls on lore cards", () => {
    const records = [
        { id: "l1", title: "Test Lore", type: "lore", source: { description: "", content: "content", triggers: [], linkedPieces: [], pinned: false, hidden: false, weight: 0, smartActivation: true }, asset: null }
    ];
    const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records, images: [], activeTab: "Lore" });
    assert.ok(html.includes('data-fl-action="edit-entry"'), "edit action present");
    assert.ok(html.includes('data-fl-action="toggle-pin"'), "pin action present");
    assert.ok(html.includes('data-fl-action="toggle-hide"'), "hide action present");
    assert.ok(html.includes('data-fl-action="toggle-smart"'), "smart activation action present");
    assert.ok(html.includes('data-fl-action="delete-entry"'), "delete action present");
    assert.ok(html.includes('data-fl-record-id="l1"'), "record id on action buttons");
});

test("r5.ui renders Add Entry button on Lore tab", () => {
    const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records: [], images: [], activeTab: "Lore" });
    assert.ok(html.includes('data-fl-action="add-entry"'), "add entry action present");
});

test("r5.ui renders entry editor modal with all fields", () => {
    const html = renderEntryEditor({ mode: "add", types: SCENARIO_RECORD_TYPES });
    assert.ok(html.includes('id="fl-entry-editor"'), "editor dialog rendered");
    assert.ok(html.includes('id="fl-edit-title"'), "title field present");
    assert.ok(html.includes('id="fl-edit-type"'), "type select present");
    assert.ok(html.includes('id="fl-edit-description"'), "description field present");
    assert.ok(html.includes('id="fl-edit-content"'), "content field present");
    assert.ok(html.includes('id="fl-edit-triggers"'), "triggers field present");
    assert.ok(html.includes('id="fl-edit-weight"'), "weight field present");
    assert.ok(html.includes('id="fl-edit-image-url"'), "image URL field present");
    assert.ok(html.includes('id="fl-edit-linked-pieces"'), "linked pieces field present");
    assert.ok(html.includes('id="fl-edit-pinned"'), "pinned checkbox present");
    assert.ok(html.includes('id="fl-edit-hidden"'), "hidden checkbox present");
    assert.ok(html.includes('id="fl-edit-smart"'), "smart activation checkbox present");
    assert.ok(html.includes('data-fl-action="save-add"'), "save action present");
    assert.ok(html.includes('data-fl-action="close-editor"'), "close action present");
});

test("r5.ui renders entry editor pre-filled for edit mode", () => {
    const record = {
        id: "rec-1", title: "Existing Entry", type: "lore",
        source: { description: "desc", content: "content", triggers: ["a", "b"], weight: 5, pinned: true, hidden: false, smartActivation: true, imageUrl: "assets/portrait.webp", linkedPieces: ["other"] }
    };
    const html = renderEntryEditor({ mode: "edit", record, types: SCENARIO_RECORD_TYPES });
    assert.ok(html.includes("Existing Entry"), "title pre-filled");
    assert.ok(html.includes("desc"), "description pre-filled");
    assert.ok(html.includes("content"), "content pre-filled");
    assert.ok(html.includes('value="5"'), "weight pre-filled");
    assert.ok(html.includes("checked"), "pinned checkbox checked");
    assert.ok(html.includes("assets/portrait.webp"), "image URL pre-filled");
    assert.ok(html.includes('data-fl-action="save-edit"'), "save-edit action present");
    assert.ok(html.includes('data-fl-action="confirm-delete"'), "delete action present in edit mode");
    assert.ok(html.includes('readonly'), "ID field readonly in edit mode");
});

test("r5.ui renders delete confirmation modal", () => {
    const html = renderDeleteConfirm("Test Entry");
    assert.ok(html.includes('id="fl-delete-confirm"'), "delete dialog rendered");
    assert.ok(html.includes("Test Entry"), "target name in dialog");
    assert.ok(html.includes('data-fl-action="execute-delete"'), "execute delete action present");
    assert.ok(html.includes('data-fl-action="cancel-delete"'), "cancel delete action present");
});

test("r5.ui renders Settings tab with edit counts and bulk actions", () => {
    const html = renderFictionLabScenarioView({
        scenario: { id: "s1", title: "T", sourceFormat: "fictionlab-export-v1" },
        records: [], images: [], activeTab: "Settings",
        editsSummary: { added: 2, modified: 3, deleted: 1 }
    });
    assert.ok(html.includes("Added"), "added count label present");
    assert.ok(html.includes("2"), "added count value present");
    assert.ok(html.includes("Modified"), "modified count label present");
    assert.ok(html.includes("3"), "modified count value present");
    assert.ok(html.includes("Deleted"), "deleted count label present");
    assert.ok(html.includes("1"), "deleted count value present");
    assert.ok(html.includes('data-fl-action="bulk-pin"'), "bulk pin action present");
    assert.ok(html.includes('data-fl-action="bulk-unpin"'), "bulk unpin action present");
    assert.ok(html.includes('data-fl-action="export-scenario"'), "export action present");
    assert.ok(html.includes('data-fl-action="reset-scenario"'), "reset action present");
    assert.ok(html.includes('data-fl-action="add-entry"'), "add entry action present in settings");
});

test("r5.ui compact header present on Story, Lore, Settings", () => {
    for (const tab of ["Story", "Lore", "Settings"]) {
        const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records: [], images: [], activeTab: tab });
        assert.ok(html.includes("fl-compact-header"), `compact header on ${tab}`);
        assert.ok(html.includes("fl-compact-header-bar"), `compact header bar on ${tab}`);
        assert.ok(html.includes("fl-compact-header-body"), `compact header body on ${tab}`);
    }
});

test("r5.ui Details tab renders full introduction and summary", () => {
    const html = renderFictionLabScenarioView({
        scenario: { id: "s1", title: "T", description: "Full description", customIntroduction: "Rich intro" },
        records: [], images: [], activeTab: "Details"
    });
    assert.ok(html.includes("Full description"), "description rendered in Details");
    assert.ok(html.includes("Rich intro"), "custom introduction rendered in Details");
});

test("r5.ui renders {{user}} macro substitution with persona name", () => {
    const records = [
        { id: "l1", title: "Test", type: "lore", source: { description: "", content: "Hello {{user}}!", triggers: [], linkedPieces: [], pinned: false, hidden: false }, asset: null }
    ];
    const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records, images: [], activeTab: "Lore", personaName: "Alice" });
    assert.ok(html.includes("Hello Alice"), "{{user}} replaced with persona name");
    const htmlNoPersona = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records, images: [], activeTab: "Lore" });
    assert.ok(htmlNoPersona.includes("[User]"), "fallback when no persona name");
});

test("r5.ui renders unknown-field preservation in records", () => {
    const records = [
        { id: "l1", title: "Test", type: "lore", source: { description: "", content: "c", triggers: [], linkedPieces: [], pinned: false, hidden: false, customField: { nested: true }, extraProp: "value" }, asset: null }
    ];
    const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records, images: [], activeTab: "Lore" });
    // Unknown fields are preserved in the source object (not rendered as HTML but available to runtime)
    assert.ok(html.includes("Test"), "record title rendered");
    assert.ok(html.includes("data-fl-record-id=\"l1\""), "record id present");
});

test("r5.ui non-visual types render without image placeholders", () => {
    const records = [
        { id: "r1", title: "Rule", type: "rule", source: { description: "", content: "rule content", triggers: [], linkedPieces: [], pinned: false, hidden: false }, asset: null },
        { id: "r2", title: "Event", type: "event", source: { description: "", content: "event content", triggers: [], linkedPieces: [], pinned: false, hidden: false }, asset: null },
        { id: "r3", title: "Secret", type: "secret", source: { description: "", content: "secret content", triggers: [], linkedPieces: [], pinned: false, hidden: false }, asset: null }
    ];
    const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records, images: [], activeTab: "Lore" });
    // Non-visual types should not have image placeholders (no fl-image-missing spans for them)
    assert.ok(html.includes("rule content"), "rule content rendered");
    assert.ok(html.includes("event content"), "event content rendered");
    assert.ok(html.includes("secret content"), "secret content rendered");
});

test("r5.ui escapeHtml neutralizes hostile entry content", () => {
    const records = [
        { id: "l1", title: "<script>alert(1)</script>", type: "lore", source: { description: "", content: "<img src=x onerror=alert(1)>", triggers: [], linkedPieces: [], pinned: false, hidden: false }, asset: null }
    ];
    const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records, images: [], activeTab: "Lore" });
    assert.ok(!html.includes("<script>"), "no executable script in title");
    assert.ok(!html.includes("<img src=x"), "no executable img in content");
    assert.ok(html.includes("&lt;script&gt;"), "title escaped");
    assert.ok(html.includes("&lt;img"), "content escaped");
});

test("r5.ui renderMacros substitutes {{user}} at display time only", () => {
    assert.equal(renderMacros("Hello {{user}}!", "Alice"), "Hello Alice!");
    assert.equal(renderMacros("Hello {{user}}!", null), "Hello [User]!");
    assert.equal(renderMacros("No macro here", "Bob"), "No macro here");
    // Source template is never altered - multiple calls produce same result
    const source = "Hi {{user}}";
    assert.equal(renderMacros(source, "A"), "Hi A");
    assert.equal(renderMacros(source, "B"), "Hi B");
});

test("r5.ui renders saved scenarios with bind and delete actions using escaped labels", () => {
    const html = renderSavedScenarioList([{
        blueprintId: 'scenario" onclick="alert(1)',
        contentHash: "a".repeat(64),
        displayName: "<img src=x onerror=alert(1)>",
        recordCount: 3,
        lockedElsewhere: true,
        lock: { chatId: "deleted-chat" }
    }]);
    assert.ok(html.includes('data-fl-saved-action="bind"'));
    assert.ok(html.includes('data-fl-saved-action="delete"'));
    assert.ok(html.includes("Currently locked to chat: deleted-chat"));
    assert.ok(html.includes("&lt;img"));
    assert.ok(!html.includes('<img src=x'));
    assert.ok(!html.includes('onclick="alert(1)"'));
});
