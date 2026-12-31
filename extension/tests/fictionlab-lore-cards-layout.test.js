import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
    renderLoreCards,
    renderLoreCard,
    renderLoreThumbnail,
    renderEntryControls,
    renderFictionLabScenarioView
} from "../fictionlab-ui.js";

const IMAGE_VALID = { status: "valid", url: "https://fictionlab.ai/image-cdn/characters/c1.webp", kind: "portrait" };

function record(id, title, type, overrides = {}) {
    return {
        id, title, type,
        source: {
            type, title, description: `${title} description.`, content: `${title} content body.`,
            triggers: [], linkedPieces: [], pinned: false, hidden: false, smartActivation: true, weight: 3,
            ...overrides
        },
        asset: overrides.avatar ? IMAGE_VALID : null
    };
}

// ---------------------------------------------------------------------------
// CSS source-level assertions (no browser harness is installed, so the
// declarations themselves are asserted against the shipped style.css).
// ---------------------------------------------------------------------------

let CSS_TEXT = "";
test("fictionlab.lorecards loads style.css for source-level assertions", async () => {
    CSS_TEXT = await readFile(new URL("../style.css", import.meta.url), "utf8");
});

function cssBlock(selector) {
    const index = CSS_TEXT.indexOf(`${selector} {`);
    assert.ok(index !== -1, `CSS rule ${selector} present in style.css`);
    const start = CSS_TEXT.indexOf("{", index);
    let depth = 0, end = start;
    for (let i = start; i < CSS_TEXT.length; i++) {
        if (CSS_TEXT[i] === "{") depth++;
        else if (CSS_TEXT[i] === "}") { depth--; if (depth === 0) { end = i; break; } }
    }
    return CSS_TEXT.slice(start, end + 1);
}

function assertDeclaration(selector, property, value) {
    const block = cssBlock(selector);
    const normalized = block.replace(/\s+/g, " ");
    assert.ok(normalized.includes(`${property}: ${value};`),
        `expected ${selector} { ${property}: ${value}; }`);
}

// ---------------------------------------------------------------------------
// Grouping, counts and canonical type
// ---------------------------------------------------------------------------

test("fictionlab.lorecards groups every record into its type category exactly once", () => {
    const records = [
        record("c1", "Seraphine", "character"),
        record("c2", "Kaito", "character"),
        record("r1", "Magic Rule", "rule"),
        record("l1", "Hidden Location", "location"),
        record("x1", "Mystery", "secret")
    ];
    const html = renderLoreCards(records);
    // One accordion section per present type, uppercase heading with live count.
    assert.ok(html.includes("<details class=\"fl-lore-category\">"), "category accordion rendered");
    assert.ok(html.includes("CHARACTER"), "CHARACTER category header");
    assert.ok(html.includes("(2)"), "character count (2)");
    assert.ok(html.includes("RULE"), "RULE category header");
    assert.ok(html.includes("(1)"), "rule count (1)");
    assert.ok(html.includes("LOCATION"), "LOCATION category header");
    assert.ok(html.includes("(1)"), "location count (1)");
    assert.ok(html.includes("SECRET"), "SECRET category header");
    assert.ok(html.includes("(1)"), "secret count (1)");

    // Every record rendered exactly once: one article per record, unique ids.
    const articleRe = /<article class="fl-lore-card" data-fl-record-id="([^"]+)"/g;
    const ids = []; let m;
    while ((m = articleRe.exec(html))) ids.push(m[1]);
    assert.equal(ids.length, records.length, "one article per record");
    assert.equal(new Set(ids).size, records.length, "no duplicate record cards");

    // Category counts equal the actual number of records in each group.
    const countRe = /<span class="fl-lore-category-count">\((\d+)\)<\/span>/g;
    const counts = []; let c;
    while ((c = countRe.exec(html))) counts.push(Number(c[1]));
    assert.equal(counts.reduce((a, b) => a + b, 0), records.length, "category counts sum to total records");
});

test("fictionlab.lorecards covers all eleven actual record types", () => {
    const types = ["character","intimacy","rule","lore","faction","location","item","monster","starts","event","secret"];
    const records = types.map((t, i) => record(`r${i}`, `Entry ${i}`, t));
    const html = renderLoreCards(records);
    for (const t of types) {
        assert.ok(html.includes(t.toUpperCase()), `category for ${t} present`);
    }
    // Unknown types fall back to a visible category instead of vanishing.
    const unknownHtml = renderLoreCards([record("u1", "Odd", "bogus-type")]);
    assert.ok(unknownHtml.includes("BOGUS-TYPE"), "unknown type renders in its own fallback category");
    assert.ok(unknownHtml.includes("data-fl-type=\"bogus-type\""), "original type preserved on card");
    // A record with no type lands in UNKNOWN.
    const noTypeHtml = renderLoreCards([{ id: "u2", title: "NoType", source: { title: "NoType", content: "c", triggers: [], linkedPieces: [], pinned: false, hidden: false, smartActivation: true, weight: 0 } }]);
    assert.ok(noTypeHtml.includes("UNKNOWN"), "typeless record renders in UNKNOWN category");
});

test("fictionlab.lorecards preserves source order within each category", () => {
    const records = [
        record("a", "First", "rule"), record("b", "Second", "rule"),
        record("c", "First char", "character"), record("d", "Second char", "character")
    ];
    const html = renderLoreCards(records);
    const rulePos = html.indexOf("First");
    assert.ok(rulePos !== -1 && html.indexOf("Second") > rulePos, "source order preserved within category");
    // Defined type order: CHARACTER precedes RULE.
    assert.ok(html.indexOf("First char") < html.indexOf("RULE"), "categories follow defined type order");
});

test("fictionlab.lorecards uses record.type as the single canonical type", () => {
    // source.type missing: record.type still drives grouping and the pill.
    const html = renderLoreCards([record("x1", "X", "location", { source: { title: "X", content: "c", triggers: [], linkedPieces: [], pinned: false, hidden: false, smartActivation: true, weight: 0 } })]);
    assert.ok(html.includes("LOCATION"), "canonical record.type groups the card");
    assert.ok(html.includes('data-fl-type="location"'), "canonical type on card");
    assert.ok(html.includes("Location"), "pill label from canonical type");
});

test("fictionlab.lorecards type counts match the records in each group", () => {
    const records = [
        record("e1", "Ev1", "event"), record("e2", "Ev2", "event"), record("e3", "Ev3", "event"),
        record("i1", "Int1", "intimacy"), record("i2", "Int2", "intimacy")
    ];
    const html = renderLoreCards(records);
    assert.ok(html.includes("EVENT"), "event category");
    assert.ok(html.includes("(3)"), "event count 3");
    assert.ok(html.includes("INTIMACY"), "intimacy category");
    assert.ok(html.includes("(2)"), "intimacy count 2");
});

// ---------------------------------------------------------------------------
// Card anatomy (title, type pill, description, collapsed content, badges)
// ---------------------------------------------------------------------------

test("fictionlab.lorecards card anatomy: title, pill, preview and expandable content", () => {
    const html = renderLoreCards([record("c1", "Seraphine", "character")]);
    assert.ok(html.includes("<h3 class=\"fl-lore-card-title\">Seraphine</h3>"), "readable title");
    assert.ok(html.includes('class="fl-lore-type-pill"'), "type pill present");
    assert.ok(html.includes('style="background:#3b82f6"'), "character pill color");
    assert.ok(html.includes("Seraphine description."), "short description rendered");
    assert.ok(html.includes('class="fl-lore-card-content">'), "content block present");
    // Long content is behind an explicit Show/Hide toggle, not an enormous always-open block.
    assert.ok(html.includes('<details class="fl-lore-content-collapse">'), "content collapsible wrapper present");
    assert.ok(html.includes('<summary class="fl-lore-content-toggle" role="button">'), "expand toggle with accessible role");
    assert.ok(html.includes("<span class=\"fl-content-toggle-show\">Show content</span>"), "show label");
    assert.ok(html.includes("<span class=\"fl-content-toggle-hide\">Hide content</span>"), "hide label");
    assert.ok(html.includes("Seraphine content body."), "content text preserved inside collapse");
});

test("fictionlab.lorecards status badges reflect pinned/hidden/smart/weight", () => {
    const pinned = renderLoreCards([record("c1", "P", "character", { pinned: true })]);
    assert.ok(pinned.includes('<span class="fl-badge fl-badge-pinned">Pinned</span>'), "pinned badge");
    const hidden = renderLoreCards([record("c1", "H", "character", { hidden: true })]);
    assert.ok(hidden.includes('<span class="fl-badge fl-badge-hidden">Hidden</span>'), "hidden badge");
    const smartOff = renderLoreCards([record("c1", "S", "character", { smartActivation: false })]);
    assert.ok(smartOff.includes('<span class="fl-badge">Smart off</span>'), "smart off badge");
    const weight = renderLoreCards([record("c1", "W", "character", { weight: 7 })]);
    assert.ok(weight.includes('<span class="fl-badge">w7</span>'), "weight badge");
});

// ---------------------------------------------------------------------------
// Controls: explicit labels, accessible names, record targeting
// ---------------------------------------------------------------------------

test("fictionlab.lorecards renders explicit CRUD labels (no glyph-only buttons)", () => {
    const html = renderLoreCards([record("c1", "Seraphine", "character", { pinned: true, hidden: false, smartActivation: true })]);
    assert.ok(html.includes('data-fl-action="edit-entry"'), "edit action");
    assert.ok(html.includes('data-fl-action="toggle-pin"'), "pin action");
    assert.ok(html.includes('data-fl-action="toggle-hide"'), "hide action");
    assert.ok(html.includes('data-fl-action="toggle-smart"'), "smart action");
    assert.ok(html.includes('data-fl-action="delete-entry"'), "delete action");
    assert.ok(html.includes('data-fl-record-id="c1"'), "record id targeted");
    // Explicit text labels are the accessible button names.
    assert.ok(html.includes(">Edit<"), "explicit Edit label");
    assert.ok(html.includes(">Unpin<"), "explicit Unpin label");
    assert.ok(html.includes(">Hide<"), "explicit Hide label");
    assert.ok(html.includes(">Smart on<"), "explicit Smart on label");
    assert.ok(html.includes(">Delete<"), "explicit Delete label");
    // Accessible names via aria-label (type label is capitalized).
    assert.ok(html.includes('aria-label="Edit Character entry"'), "edit aria-label");
    assert.ok(html.includes('aria-label="Unpin Character entry"'), "pin aria-label");
    assert.ok(html.includes('aria-label="Hide Character entry"'), "hide aria-label");
    assert.ok(html.includes('aria-label="Delete Character entry"'), "delete aria-label");
});

test("fictionlab.lorecards control labels flip with state", () => {
    const hidden = renderLoreCards([record("c1", "H", "character", { hidden: true })]);
    assert.ok(hidden.includes(">Show<"), "Show label when hidden");
    assert.ok(hidden.includes('aria-label="Show Character entry"'), "Show aria-label");
    const smartOff = renderLoreCards([record("c1", "S", "character", { smartActivation: false })]);
    assert.ok(smartOff.includes(">Smart off<"), "Smart off label");
    const pinned = renderLoreCards([record("c1", "P", "character", { pinned: true })]);
    assert.ok(pinned.includes(">Unpin<"), "Unpin label when pinned");
});

test("fictionlab.lorecards renders linked-piece navigation buttons", () => {
    const recordsById = new Map([
        ["lp1", { id: "lp1", title: "Linked Item", type: "item" }]
    ]);
    const html = renderLoreCard({ id: "c1", title: "Seraphine", type: "character", source: { type: "character", linkedPieces: [{ id: "lp1" }] } }, recordsById);
    assert.ok(html.includes('data-fl-link-record-id="lp1"'), "linked piece pill rendered");
    assert.ok(html.includes("Open item: Linked Item"), "linked piece label navigates to type + title");
});

// ---------------------------------------------------------------------------
// Thumbnail: compact 64px via CSS class, removed on load failure
// ---------------------------------------------------------------------------

test("fictionlab.lorecards thumbnail is a compact 64px square via CSS, omitted without image", () => {
    const withImage = renderLoreCards([record("c1", "Seraphine", "character", { avatar: true })]);
    assert.ok(withImage.includes("fl-lore-thumb"), "thumbnail rendered when image exists");
    assert.ok(withImage.includes("https://fictionlab.ai/image-cdn/characters/c1.webp"), "valid CDN thumbnail URL");
    assertDeclaration(".fl-lore-thumb", "width", "64px");
    assertDeclaration(".fl-lore-thumb", "height", "64px");
    assertDeclaration(".fl-lore-thumb", "object-fit", "cover");

    const withoutImage = renderLoreCards([record("c1", "Seraphine", "character")]);
    assert.ok(!withoutImage.includes("fl-lore-thumb"), "no thumbnail when no image");
    assert.ok(!withoutImage.includes("fl-lore-thumb-wrap"), "thumbnail container omitted when no image");
    assert.ok(!withoutImage.includes("fl-initials"), "no giant initials placeholder box");
});

test("fictionlab.lorecards thumbnail removes itself on load failure", () => {
    assert.ok(renderLoreThumbnail(IMAGE_VALID).includes("onerror=\"this.remove()\""), "failed thumbnail removes itself");
    assert.equal(renderLoreThumbnail(null), "", "null asset yields no thumbnail");
});

// ---------------------------------------------------------------------------
// Entry controls standalone
// ---------------------------------------------------------------------------

test("fictionlab.lorecards entry controls expose record id and action on every button", () => {
    const html = renderEntryControls({ id: "r9", title: "T", type: "rule", source: { type: "rule", pinned: false, hidden: false, smartActivation: true, weight: 0, triggers: [] } });
    for (const action of ["edit-entry", "toggle-pin", "toggle-hide", "toggle-smart", "delete-entry"]) {
        assert.ok(html.includes(`data-fl-action="${action}" data-fl-record-id="r9"`), `${action} targets r9`);
    }
});

// ---------------------------------------------------------------------------
// Scenario view: Lore tab integration
// ---------------------------------------------------------------------------

test("fictionlab.lorecards scenario view renders Lore tab cards once with counts", () => {
    const records = [record("c1", "Seraphine", "character"), record("r1", "Rule One", "rule")];
    const html = renderFictionLabScenarioView({ scenario: { id: "s1", title: "T" }, records, images: [], activeTab: "Lore" });
    const articleRe = /<article class="fl-lore-card" data-fl-record-id="([^"]+)"/g;
    const ids = []; let m;
    while ((m = articleRe.exec(html))) ids.push(m[1]);
    assert.equal(ids.length, 2, "two lore cards in scenario view");
    assert.ok(html.includes("CHARACTER"), "character category in scenario view");
    assert.ok(html.includes("(1)"), "category count in scenario view");
    assert.ok(html.includes('data-fl-action="edit-entry"'), "CRUD controls in scenario view");
    // No duplicate full-page snapshot or image catalogue in the Lore tab.
    assert.ok(!html.includes("fl-tab-images"), "no tab image catalogue rendered");
});
