import test from "node:test";
import assert from "node:assert/strict";
import {
    sanitizeFictionLabChrome,
    sanitizeTabsData,
    sanitizeSnapshot,
    parseAndPreserveFictionLabExport
} from "../scenario-compatibility.js";
import { renderFictionLabScenarioView } from "../fictionlab-ui.js";

// Standalone sidebar chrome lines (whole-line matches only).
const CHROME_LINES = [
    "Exported content", "Home Page", "My Scenarios", "Create Content",
    "CHAT HISTORY", "View all", "TODAY", "Try FictionLab", "User Profile",
    "Settings", "Log Out", "Info #6544", "Basic Tier", "Terms of Service",
    "Privacy Policy", "Search", "Create", "Chats", "Profile", "Details",
    "Intro", "Story", "Lore", "Saves", "Main Details", "Upload Image File",
    "Generate Image", "SCENARIO DETAILS", "Scenario Name", "Scenario Description",
    "21 / 35", "186 / 250", "(5/5) Slots Used"
];

function noStandaloneChrome(text) {
    const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    for (const chrome of CHROME_LINES) {
        assert.ok(!lines.includes(chrome), `standalone chrome line leaked: ${chrome}`);
    }
}

function chromePayload() {
    return {
        exportMeta: { version: "1", site: "FictionLab", title: "T", exportedAt: "2026-01-01T00:00:00Z", url: "https://fictionlab.ai/edit-scenario/01a24c49-bac2-75ca-9a67-8d286595dbda" },
        fullLoreAndCharacters: [
            { id: "r1", title: "Real Record", type: "lore", content: "genuine scenario content", description: "", triggers: [], linkedPieces: [], weight: 3, pinned: false, hidden: false, smartActivation: true, color: null, traits: [], isPlayable: false }
        ],
        resolvedImages: [{ label: "cover", url: "https://fictionlab.ai/image-cdn/scenarios/cover.webp" }],
        scenarioRoot: { description: "d", customGreeting: "g", title: "T", scenario: "s" },
        tabsData: {
            Details: { rawText: "Home Page\n\nMy real details content.\n\nLog Out\n\n21 / 35\n\nStory continues here.", images: [], inputs: [], textareas: [], richEditors: [] },
            Story: { rawText: "Try FictionLab\n\nGenuine story text.", images: [], inputs: [], textareas: [], richEditors: [] },
            Lore: { rawText: "Settings\n\nGenuine lore text.\n\n(5/5) Slots Used", images: [], inputs: [], textareas: [], richEditors: [] },
            Settings: { rawText: "Privacy Policy\n\nGenuine settings text.", images: [], inputs: [], textareas: [], richEditors: [] }
        },
        clickLog: [], warnings: [], apiPackets: [],
        domSnapshot: { rawText: "Info #6544\n\nBasic Tier\n\nDeep snapshot content.", images: [], inputs: [], textareas: [], richEditors: [] }
    };
}

test("scenario-chrome.strip removes standalone chrome lines from text", () => {
    const input = CHROME_LINES.join("\n") + "\n\nGenuine content survives.\n\n";
    const out = sanitizeFictionLabChrome(input);
    noStandaloneChrome(out);
    assert.ok(out.includes("Genuine content survives."), "genuine content preserved");
    assert.ok(out.includes("\n\n"), "paragraph separation preserved");
});

test("scenario-chrome.strip preserves mid-paragraph words that match chrome terms", () => {
    assert.ok(sanitizeFictionLabChrome("The user profile settings page").includes("profile"), "mid-paragraph 'profile' kept");
    assert.ok(sanitizeFictionLabChrome("Go to the story details now").includes("story"), "mid-paragraph 'story' kept");
    assert.ok(sanitizeFictionLabChrome("create something new").includes("create"), "mid-paragraph 'create' kept");
});

test("scenario-chrome.sanitizeTabsData strips chrome from every tab rawText", () => {
    const out = sanitizeTabsData(chromePayload().tabsData);
    for (const tab of ["Details", "Story", "Lore", "Settings"]) {
        noStandaloneChrome(out[tab].rawText);
        assert.ok(out[tab].rawText.trim().length > 0, `tabsData.${tab} genuine content preserved`);
        assert.ok(Array.isArray(out[tab].images), "tab images array preserved");
    }
    // Genuine multi-word content that merely contains a chrome word survives intact.
    assert.ok(out.Details.rawText.includes("Story continues here."), "genuine line containing 'Story' preserved intact");
});

test("scenario-chrome.sanitizeSnapshot deep-strips chrome from nested snapshot", () => {
    const out = sanitizeSnapshot(chromePayload().domSnapshot);
    noStandaloneChrome(out.rawText);
    assert.ok(out.rawText.includes("Deep snapshot content"), "snapshot genuine content preserved");
    const flat = JSON.stringify(out);
    assert.ok(!flat.includes("Info #6544"), "snapshot stripped Info #");
    assert.ok(!flat.includes("Basic Tier"), "snapshot stripped Basic Tier");
});

test("scenario-chrome.imported export strips chrome and does not render it in Scenario View", async () => {
    const payload = chromePayload();
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.ok, true);
    assert.ok(result.source.tabsData, "tabsData preserved on source");
    for (const tab of ["Details", "Story", "Lore", "Settings"]) {
        noStandaloneChrome(result.source.tabsData[tab].rawText);
    }
    noStandaloneChrome(JSON.stringify(result.source.domSnapshot));

    // Rendered Scenario View must not leak sidebar chrome into the tab panels.
    const html = renderFictionLabScenarioView({
        scenario: result.scenario,
        records: result.records,
        images: result.images,
        tabsData: result.source.tabsData,
        activeTab: "Details"
    });
    // These chrome phrases must not appear anywhere in the rendered view.
    for (const line of ["Home Page", "My Scenarios", "Log Out", "21 / 35", "Try FictionLab",
        "Info #6544", "Basic Tier", "Terms of Service", "Privacy Policy", "User Profile",
        "Create Content", "CHAT HISTORY", "View all", "TODAY", "Search", "Chats", "Profile",
        "Saves", "Main Details", "Upload Image File", "Generate Image", "SCENARIO DETAILS",
        "Scenario Name", "Scenario Description", "(5/5) Slots Used", "186 / 250"]) {
        assert.ok(!html.includes(line), `rendered view must not contain chrome: ${line}`);
    }
    // Genuine tab snapshot content remains preserved on the source but is not
    // rendered as authored tab content (full-page capture, not segmentable).
    assert.ok(result.source.tabsData.Details.rawText.includes("My real details content"), "genuine snapshot content preserved on source");
    assert.ok(result.source.tabsData.Details.rawText.includes("Story continues here."), "genuine snapshot line preserved on source");
    assert.ok(result.source.tabsData.Story.rawText.includes("Genuine story text."), "genuine snapshot line preserved on source");
    assert.ok(!html.includes("My real details content"), "snapshot content not rendered as authored Details content");
    assert.ok(!html.includes("Story continues here."), "snapshot content not rendered as authored Story content");
    // The view shows the preserved-not-rendered notice instead.
    assert.ok(html.includes("preserved, not rendered"), "preserved notice shown in place of snapshots");
    // The lore record's structured content renders on the Lore tab.
    const loreHtml = renderFictionLabScenarioView({
        scenario: result.scenario,
        records: result.records,
        images: result.images,
        tabsData: result.source.tabsData,
        activeTab: "Lore"
    });
    assert.ok(loreHtml.includes("genuine scenario content"), "genuine record content rendered on Lore tab");
    assert.ok(loreHtml.includes("Real Record"), "real record rendered on Lore tab");
    assert.ok(loreHtml.includes("fl-lore-card"), "lore card rendered for the source record");
});

test("scenario-chrome.exported content domSnapshot block does not render in normal tabs", () => {
    const payload = chromePayload();
    const result = parseAndPreserveFictionLabExport(payload);
    const html = renderFictionLabScenarioView({
        scenario: result.scenario,
        records: result.records,
        images: result.images,
        tabsData: result.source.tabsData,
        activeTab: "Details"
    });
    // The domSnapshot chrome must not leak into the Details/Story/Lore/Settings panels.
    assert.ok(!html.includes("Info #6544"), "domSnapshot chrome not in rendered view");
    assert.ok(!html.includes("Basic Tier"), "domSnapshot chrome not in rendered view");
    assert.ok(html.includes("fl-panel-details"), "Details panel rendered");
    assert.ok(html.includes("fl-panel-story"), "Story panel rendered");
    assert.ok(html.includes("fl-panel-lore"), "Lore panel rendered");
    assert.ok(html.includes("fl-panel-settings"), "Settings panel rendered");
});
