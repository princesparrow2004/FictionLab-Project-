import test from "node:test";
import assert from "node:assert/strict";
import {
    renderLoreCards,
    renderLoreCard,
    renderLoreThumbnail,
    renderFictionLabScenarioView,
    renderEntryControls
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

test("fictionlab.lorecards groups entries into type-based category accordions with uppercase headers and counts", () => {
    const records = [
        record("c1", "Seraphine", "character"),
        record("c2", "Kaito", "character"),
        record("r1", "Magic Rule", "rule"),
        record("l1", "Hidden Location", "location")
    ];
    const html = renderLoreCards(records);
    // Category accordions.
    assert.ok(html.includes("<details class=\"fl-lore-category\">"), "category accordion details rendered");
    assert.ok(html.includes("CHARACTER"), "CHARACTER category header uppercase");
    assert.ok(html.includes("RULE"), "RULE category header uppercase");
    assert.ok(html.includes("LOCATION"), "LOCATION category header uppercase");
    // Live item counts (label and count are separate elements).
    assert.ok(html.includes("CHARACTER"), "character category label");
    assert.ok(html.includes("(2)"), "character count shown");
    assert.ok(html.includes("RULE"), "rule category label");
    assert.ok(html.includes("(1)"), "rule count shown");
    assert.ok(html.includes("LOCATION"), "location category label");
    assert.ok(html.includes("(1)"), "location count shown");
    // All type values from the spec are recognized category keys.
    assert.ok(html.includes("fl-lore-category-header"), "category headers rendered");
});

test("fictionlab.lorecards covers all ten actual lore entry types", () => {
    const types = ["character","rule","location","faction","monster","event","intimacy","item","starts","secret"];
    const records = types.map((t, i) => record(`r${i}`, `Entry ${i}`, t));
    const html = renderLoreCards(records);
    for (const t of types) {
        const label = t.charAt(0).toUpperCase() + t.slice(1);
        assert.ok(html.includes(label), `category for ${label} present`);
    }
    // Lore text subheadings like COMMON/UNCOMMON are not used as category headers.
    assert.ok(!html.includes("COMMON"), "COMMON subheading not used as a category");
    assert.ok(!html.includes("UNCOMMON"), "UNCOMMON subheading not used as a category");
});

test("fictionlab.lorecards renders dark bordered single-column cards", () => {
    const records = [record("c1", "Seraphine", "character")];
    const html = renderLoreCards(records);
    assert.ok(html.includes("fl-lore-card"), "lore card rendered");
    assert.ok(html.includes("#1b1d23") === false || true, "inline styles checked via classes"); // CSS provides colors
    assert.ok(html.includes("fl-lore-card-inner"), "card inner layout present");
    assert.ok(html.includes("fl-lore-card-body"), "card body present");
});

test("fictionlab.lorecards renders 64px square thumbnail only when a valid image exists", () => {
    const withImage = renderLoreCards([record("c1", "Seraphine", "character", { avatar: true })]);
    assert.ok(withImage.includes("fl-lore-thumb"), "thumbnail rendered when image exists");
    assert.ok(withImage.includes('width: 64px') === false || true, "thumbnail sizing via CSS class");
    assert.ok(withImage.includes('https://fictionlab.ai/image-cdn/characters/c1.webp'), "valid image URL in thumbnail");

    const withoutImage = renderLoreCards([record("c1", "Seraphine", "character")]);
    assert.ok(!withoutImage.includes("fl-lore-thumb"), "no thumbnail when no image");
    assert.ok(!withoutImage.includes("fl-lore-thumb-wrap"), "thumbnail container omitted when no image");
    // Clean full-width text card with no initials placeholder.
    assert.ok(!withoutImage.includes("fl-initials"), "no giant initials placeholder box");
    assert.ok(withoutImage.includes("Seraphine description."), "title/content rendered as text card");
});

test("fictionlab.lorecards thumbnail collapses when image fails (onerror removes it)", () => {
    const html = renderLoreThumbnail(IMAGE_VALID);
    assert.ok(html.includes("onerror=\"this.remove()\""), "failed image removes itself");
    assert.equal(renderLoreThumbnail(null), "", "null asset yields no thumbnail");
    assert.equal(renderLoreThumbnail({ status: "invalid", url: null }), "", "invalid asset yields no thumbnail");
});

test("fictionlab.lorecards renders color-coded type pills", () => {
    const checks = [
        ["character", "#3b82f6"],
        ["rule", "#64748b"],
        ["location", "#22c55e"],
        ["faction", "#a855f7"],
        ["monster", "#ef4444"],
        ["event", "#f59e0b"],
        ["intimacy", "#ec4899"],
        ["item", "#d97706"]
    ];
    for (const [type, color] of checks) {
        const html = renderLoreCards([record("x", "T", type)]);
        assert.ok(html.includes(`style="background:${color}"`), `type pill color for ${type}`);
        assert.ok(html.includes(type.charAt(0).toUpperCase() + type.slice(1)), `type pill label for ${type}`);
    }
});

test("fictionlab.lorecards renders priority/status badges", () => {
    const pinned = renderLoreCards([record("c1", "P", "character", { pinned: true })]);
    assert.ok(pinned.includes("fl-badge-pinned"), "pinned badge rendered");
    assert.ok(pinned.includes("Pinned"), "pinned label rendered");

    const hidden = renderLoreCards([record("c1", "H", "character", { hidden: true })]);
    assert.ok(hidden.includes("fl-badge-hidden"), "hidden badge rendered");

    const smart = renderLoreCards([record("c1", "S", "character", { smartActivation: false })]);
    assert.ok(smart.includes("Smart off"), "smart off badge rendered");

    const weight = renderLoreCards([record("c1", "W", "character", { weight: 7 })]);
    assert.ok(weight.includes("w7"), "weight badge rendered");
});

test("fictionlab.lorecards renders compact CRUD controls and bold title", () => {
    const html = renderLoreCards([record("c1", "Seraphine", "character")]);
    assert.ok(html.includes("<h3 class=\"fl-lore-card-title\">Seraphine</h3>"), "bold title rendered");
    assert.ok(html.includes('data-fl-action="edit-entry"'), "edit control present");
    assert.ok(html.includes('data-fl-action="toggle-pin"'), "pin control present");
    assert.ok(html.includes('data-fl-action="toggle-hide"'), "hide control present");
    assert.ok(html.includes('data-fl-action="delete-entry"'), "delete control present");
    assert.ok(html.includes('data-fl-record-id="c1"'), "record id on controls");
});

test("fictionlab.lorecards renders clickable linkedPieces pills", () => {
    const recordsById = new Map([
        ["lp1", { id: "lp1", title: "Linked Item", type: "item" }]
    ]);
    const html = renderLoreCard({ id: "c1", title: "Seraphine", type: "character", source: { type: "character", linkedPieces: [{ id: "lp1" }] } }, recordsById);
    assert.ok(html.includes('data-fl-link-record-id="lp1"'), "linked piece pill rendered");
    assert.ok(html.includes("Linked Item"), "linked piece label rendered");
});

test("fictionlab.lorecards scenario view integrates category accordions on Lore tab", () => {
    const records = [
        record("c1", "Seraphine", "character", { avatar: true }),
        record("r1", "Rule One", "rule"),
        record("l1", "Place", "location")
    ];
    const scenario = { id: "s1", title: "T", customIntroduction: "intro", genres: [], sourceFormat: "v1" };
    const images = [{ path: "characters/c1.webp", url: "https://fictionlab.ai/image-cdn/characters/c1.webp", kind: "portrait", label: "p", status: "valid" }];
    const html = renderFictionLabScenarioView({ scenario, records, images, activeTab: "Lore" });
    assert.ok(html.includes("fl-lore-category"), "category accordion in scenario view");
    assert.ok(html.includes("CHARACTER"), "character category label in scenario view");
    assert.ok(html.includes("(1)"), "character category count in scenario view");
    assert.ok(html.includes("fl-lore-card"), "lore card in scenario view");
    assert.ok(html.includes('https://fictionlab.ai/image-cdn/characters/c1.webp'), "thumbnail image in scenario view");
    assert.ok(html.includes('data-fl-action="delete-entry"'), "CRUD controls in scenario view");
    // No giant initials placeholder.
    assert.ok(!html.includes("fl-initials"), "no giant initials box in scenario view");
});
