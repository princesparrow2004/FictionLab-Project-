// FictionLab scenario UI (R5A).
//
// Recreates the evidenced FictionLab scenario experience (Details / Story /
// Lore / Settings navigation, scenario header, character and portrait
// galleries, lore cards, settings) inside the SillyTavern extension drawer.
//
// All HTML is generated as strings and injected through safe DOM APIs. Imported
// strings are rendered as escaped text; they never become executable HTML.
// Asset URLs come only from the validated compatibility layer
// (scenario-compatibility.js). Missing/invalid assets render a deterministic
// placeholder instead of failing or fetching remote content.

import { escapeInspectHtml } from "./inspect-ui.js";

export const TABS = ["Details", "Story", "Lore", "Settings"];
const PLACEHOLDER = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><rect fill='%23444' width='160' height='160'/><text x='50%' y='50%' fill='%23888' font-size='12' dominant-baseline='middle' text-anchor='middle'>image unavailable</text></svg>";

export const FICTIONLAB_UI_SECTION = "fictionlab-scenario-view";

// ---------------------------------------------------------------------------
// Safe text helpers
// ---------------------------------------------------------------------------

/** Escape a string for safe insertion as text content (never innerHTML). */
export function escapeHtml(text) {
    return escapeInspectHtml(text ?? "");
}

/** Render a multi-line text block as escaped paragraphs. */
export function renderParagraphs(text) {
    const value = String(text ?? "");
    if (!value.trim()) return "<p class=\"fl-empty\">(no content)</p>";
    return value.split(/\n\n+/).map(block => {
        const escaped = escapeHtml(block).replace(/\n/g, "<br>");
        return `<p class="fl-paragraph">${escaped}</p>`;
    }).join("");
}

/** Render a single escaped line. */
export function renderLine(text) {
    const escaped = escapeHtml(text ?? "");
    return escaped ? `<p class="fl-paragraph">${escaped.replace(/\n/g, "<br>")}</p>` : "<p class=\"fl-empty\">(no content)</p>";
}

export function decodeHtmlEntities(value) {
    const named = { amp: '&', lt: '<', gt: '>', quot: String.fromCharCode(34), apos: String.fromCharCode(39), nbsp: String.fromCharCode(160) };
    return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
        if (entity[0] === '#') {
            const hex = entity[1]?.toLowerCase() === 'x';
            const number = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
            try { return Number.isFinite(number) && number >= 0 && number <= 0x10ffff ? String.fromCodePoint(number) : match; } catch { return match; }
        }
        return Object.hasOwn(named, entity.toLowerCase()) ? named[entity.toLowerCase()] : match;
    });
}

/** Convert FictionLab's exported Quill HTML into readable, inert text. */
export function renderRichIntroduction(value) {
    const source = String(value ?? '');
    if (!source.trim()) return '';
    const readable = decodeHtmlEntities(source
        .replace(/<img\b[^>]*>/gi, ' [Illustration] ')
        .replace(/<br\s*\/?\s*>/gi, '\n')
        .replace(/<\/(p|h1|h2|h3|li|blockquote)>/gi, '\n\n')
        .replace(/<[^>]*>/g, ''));
    return renderParagraphs(readable.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n'));
}
// ---------------------------------------------------------------------------
// Asset / image helpers
// ---------------------------------------------------------------------------

/** Build an  element for a validated asset reference. */
export function renderImage(asset, alt) {
    const url = (asset && asset.status === "valid" && asset.url) ? asset.url : null;
    const safeAlt = escapeHtml(alt ?? "Image");
    if (!url) {
        return `<span class="fl-image fl-image-missing" aria-label="${safeAlt}">${escapeHtml(alt ?? "Image unavailable")}</span>`;
    }
    return `<img class="fl-image" src="${escapeHtml(url)}" alt="${safeAlt}" loading="lazy" decoding="async" onerror="this.parentElement&&this.parentElement.querySelector&&(this.parentElement.querySelector('.fl-image-fallback')?.classList.remove('fl-hidden'))" />`;
}

/** An image with a deterministic placeholder fallback. */
export function renderImageWithFallback(asset, alt, label) {
    const safeLabel = escapeHtml(label ?? alt ?? "Image");
    const url = (asset && asset.status === "valid" && asset.url) ? asset.url : null;
    const hasImage = Boolean(url);
    return `
      <div class="fl-image-wrap${hasImage ? "" : " fl-image-empty"}" aria-label="${safeLabel}">
        ${hasImage ? `<img class="fl-image" src="${escapeHtml(url)}" alt="${safeLabel}" loading="lazy" decoding="async" />` : `<span class="fl-image fl-image-missing" aria-label="${safeLabel}">${safeLabel}</span>`}
        <span class="fl-image-fallback fl-hidden">${escapeHtml(label ?? "Image unavailable")}</span>
      </div>
    `;
}

// ---------------------------------------------------------------------------
// Reusable structural components
// ---------------------------------------------------------------------------

export function renderTabNav(activeTab) {
    const items = TABS.map(tab => {
        const active = tab === activeTab;
        return `<button class="fl-tab${active ? " fl-tab-active" : ""}" type="button" role="tab" aria-selected="${active}" data-fl-tab="${escapeHtml(tab)}">${escapeHtml(tab)}</button>`;
    }).join("");
    return `<nav class="fl-tabs" aria-label="FictionLab scenario sections">${items}</nav>`;
}

export function renderSection(title, body, { collapsible = false, open = false, id } = {}) {
    const safeTitle = escapeHtml(title);
    const anchor = id ? ` id="${escapeHtml(id)}"` : "";
    if (collapsible) {
        const openAttr = open ? " open" : "";
        return `<details class="fl-section fl-collapsible"${anchor}${openAttr}><summary class="fl-section-header" role="button">${safeTitle}</summary><div class="fl-section-body">${body}</div></details>`;
    }
    return `<section class="fl-section"${anchor}><h2 class="fl-section-title">${safeTitle}</h2><div class="fl-section-body">${body}</div></section>`;
}

export function renderScenarioHeader(scenario) {
    const title = escapeHtml(scenario.title || scenario.displayName || "Untitled scenario");
    const description = scenario.description ? renderParagraphs(scenario.description) : "";
    const tags = (scenario.genres || []).map(t => `<span class="fl-tag">${escapeHtml(t)}</span>`).join("");
    const customInstructions = scenario.customInstructions ? renderParagraphs(scenario.customInstructions) : "";
    return `
      <div class="fl-scenario-header">
        <h1 class="fl-scenario-title">${title}</h1>
        ${scenario.description ? `<p class="fl-scenario-description">${renderLine(scenario.description)}</p>` : ""}
        ${tags ? `<div class="fl-tag-list">${tags}</div>` : ""}
        ${customInstructions ? `<details class="fl-collapsible"><summary class="fl-section-header">Custom scenario instructions</summary><div class="fl-section-body">${customInstructions}</div></details>` : ""}
      </div>
    `;
}

export function renderLinkedPieceReferences(record, recordsById = new Map()) {
    const links = Array.isArray(record?.source?.linkedPieces) ? record.source.linkedPieces : [];
    if (!links.length) return "";
    const items = links.map(link => {
        const id = String(link && typeof link === "object" ? link.id ?? "" : link ?? "").trim();
        const target = recordsById.get(id);
        if (!id || !target) return `<span class="fl-linked-unresolved">${escapeHtml(id || "Unknown record")} (unavailable)</span>`;
        const label = target.title || target.source?.title || id;
        const kind = target.type || "record";
        return `<button class="fl-linked-record" type="button" data-fl-link-record-id="${escapeHtml(id)}">Open ${escapeHtml(kind)}: ${escapeHtml(label)}</button>`;
    }).join("");
    return `<div class="fl-linked" aria-label="Linked records">${items}</div>`;
}

export function renderCharacterCard(record, asset, recordsById = new Map()) {
    const title = escapeHtml(record.title || "Untitled character");
    const type = escapeHtml(record.type || "character");
    const desc = record.source.description ? renderLine(record.source.description) : "";
    const image = renderImageWithFallback(asset, title, title);
    const triggers = Array.isArray(record.source.triggers) && record.source.triggers.length
        ? `<span class="fl-triggers">triggers: ${record.source.triggers.map(t => escapeHtml(t)).join(", ")}</span>`
        : "";
    const linked = renderLinkedPieceReferences(record, recordsById);
    return `
      <article class="fl-character-card" data-fl-record-id="${escapeHtml(String(record.id))}" data-fl-type="${escapeHtml(type)}">
        <div class="fl-character-portrait">${image}</div>
        <div class="fl-character-body">
          <h3 class="fl-character-name">${title}</h3>
          <span class="fl-character-type">${type}</span>
          ${desc}
          ${triggers}
          ${linked}
        </div>
      </article>
    `;
}

export function renderCharacterGallery(records) {
    const recordsById = new Map(records.map(record => [String(record.id), record]));
    const characters = records.filter(r => r.type === "character");
    const monsters = records.filter(r => r.type === "monster");
    const others = records.filter(r => r.type !== "character" && r.type !== "monster");
    const byType = {};
    for (const r of others) (byType[r.type] = byType[r.type] || []).push(r);
    let html = `<section class="fl-gallery fl-character-gallery" aria-label="Characters">`;
    html += `<h2 class="fl-section-title">Characters (${characters.length})</h2>`;
    html += `<div class="fl-card-grid">`;
    for (const r of characters) html += renderCharacterCard(r, r.asset, recordsById);
    html += `</div></section>`;
    if (monsters.length) {
        html += `<section class="fl-gallery fl-monster-gallery" aria-label="Monsters">`;
        html += `<h2 class="fl-section-title">Monsters (${monsters.length})</h2><div class="fl-card-grid">`;
        for (const r of monsters) html += renderCharacterCard(r, r.asset, recordsById);
        html += `</div></section>`;
    }
    for (const [type, items] of Object.entries(byType)) {
        html += `<section class="fl-gallery" aria-label="${escapeHtml(type)}">`;
        html += `<h2 class="fl-section-title">${escapeHtml(type)} (${items.length})</h2><div class="fl-card-grid">`;
        for (const r of items) html += renderCharacterCard(r, r.asset, recordsById);
        html += `</div></section>`;
    }
    return html;
}

export function renderLoreCards(records) {
    const recordsById = new Map(records.map(record => [String(record.id), record]));
    const bodies = records.map(r => {
        const title = escapeHtml(r.title || r.source.title || "Untitled");
        const type = escapeHtml(r.source.type || "unknown");
        const content = r.source.content ? renderParagraphs(r.source.content) : "";
        const linked = renderLinkedPieceReferences(r, recordsById);
        const hidden = r.source.hidden === true ? ` <span class="fl-badge fl-badge-hidden">hidden</span>` : "";
        const pinned = r.source.pinned === true ? ` <span class="fl-badge fl-badge-pinned">pinned</span>` : "";
        return `<details class="fl-lore-card" data-fl-record-id="${escapeHtml(String(r.id))}"><summary class="fl-lore-summary" role="button">${title} <span class="fl-lore-type">${type}</span>${hidden}${pinned}</summary><div class="fl-lore-body">${content}${linked}</div></details>`;
    }).join("");
    return `<section class="fl-lore" aria-label="Lore cards"><h2 class="fl-section-title">Lore and scenario records (${records.length})</h2><div class="fl-lore-grid">${bodies}</div></section>`;
}

export function renderEmptyState(message) {
    return `<div class="fl-empty-state"><p class="fl-empty">${escapeHtml(message)}</p></div>`;
}

export function renderLoadingState() {
    return `<div class="fl-loading"><span class="fl-empty">Loading scenario…</span></div>`;
}

export function renderErrorState(message) {
    return `<div class="fl-error-state" role="alert" aria-live="assertive"><p class="fl-error">${escapeHtml(message)}</p></div>`;
}

// ---------------------------------------------------------------------------
// Tab data rendering (captured export tab snapshots)
// ---------------------------------------------------------------------------

/**
 * Render the captured rawText of an exported tab as escaped paragraphs.
 * Imported content is always escaped text, never executable HTML.
 */
export function renderTabRawText(tab) {
    if (!tab || typeof tab !== "object") return renderEmptyState("No tab content captured for this section.");
    const rawText = tab.rawText;
    if (typeof rawText !== "string" || !rawText.trim()) {
        return renderEmptyState("This tab has no captured text content.");
    }
    return renderSection("Exported content", renderParagraphs(rawText), { collapsible: false });
}

/**
 * Render the image catalogue entries captured for a tab.
 * Only explicitly validated URLs are rendered as images; everything else is
 * shown as a deterministic placeholder with a reason.
 */
export function renderTabImages(images) {
    if (!Array.isArray(images) || images.length === 0) return "";
    const items = images.map(img => {
        const label = escapeHtml(img.label || img.path || "Image");
        if (img.status === "valid" && img.url) {
            return `<div class="fl-tab-image"><img class="fl-image" src="${escapeHtml(img.url)}" alt="${label}" loading="lazy" decoding="async" /><span class="fl-image-caption">${label}</span></div>`;
        }
        return `<div class="fl-tab-image fl-image-empty"><span class="fl-image fl-image-missing" aria-label="${label}">${escapeHtml(img.reason || "Image unavailable")}</span><span class="fl-image-caption">${label}</span></div>`;
    }).join("");
    return `<section class="fl-tab-images" aria-label="Tab images"><h3 class="fl-section-title">Captured images (${images.length})</h3><div class="fl-card-grid">${items}</div></section>`;
}

/**
 * Render an explicit notice that some exported content is preserved but not
 * rendered in this view (for example form inputs, rich editors, or unknown
 * tab structures). Prevents silent data loss by making the omission visible.
 */
export function renderUnsupportedTabNotice(tab, kind) {
    const details = [];
    if (tab && Array.isArray(tab.inputs) && tab.inputs.length) details.push(`${tab.inputs.length} input field(s)`);
    if (tab && Array.isArray(tab.textareas) && tab.textareas.length) details.push(`${tab.textareas.length} textarea field(s)`);
    if (tab && Array.isArray(tab.richEditors) && tab.richEditors.length) details.push(`${tab.richEditors.length} rich editor(s)`);
    const detailText = details.length ? " (" + details.join(", ") + ")" : "";
    return `<p class="fl-paragraph fl-unsupported-notice"><span class="fl-badge fl-badge-unsupported">preserved, not rendered</span> Captured ${kind} tab data is stored with the blueprint but not rendered as executable content${detailText}.</p>`;
}

// ---------------------------------------------------------------------------
// Full scenario view
// ---------------------------------------------------------------------------

/**
 * Build the complete FictionLab scenario view HTML.
 *
 * @param {Object} data
 * @param {Object} data.scenario - scenario metadata (title, description, ...)
 * @param {Array} data.records - normalized record entries from scenario-compatibility
 * @param {Array} data.images - validated asset catalogue
 * @param {Object} data.tabsData - captured Details/Story/Lore/Settings snapshots
 * @param {string} data.activeTab - active tab key
 * @returns {string} HTML string
 */
export function renderFictionLabScenarioView({ scenario = {}, records = [], images = [], tabsData = {}, activeTab = "Details" } = {}) {
    const characters = records.filter(r => r.type === "character");
    const monsters = records.filter(r => r.type === "monster");
    const hasScenario = Boolean(scenario && (scenario.title || scenario.displayName || scenario.description));
    const header = hasScenario ? renderScenarioHeader(scenario) : renderEmptyState("No scenario is loaded. Import a FictionLab scenario to view its Details, Story, Lore and Settings.");
    const nav = renderTabNav(activeTab);

    const tabFor = name => (tabsData && typeof tabsData === "object" ? tabsData[name] : null);

    let tabBody = "";
    if (activeTab === "Details") {
        const detailsTab = tabFor("Details");
        tabBody = `
          ${hasScenario ? renderSection("Introduction", (scenario.customIntroduction ? renderRichIntroduction(scenario.customIntroduction) : renderParagraphs(scenario.description || "")), { collapsible: false }) : ""}
          ${detailsTab ? renderTabRawText(detailsTab) : renderEmptyState("No Details tab content captured in the export.")}
          ${detailsTab ? renderTabImages(detailsTab.images) : ""}
          ${detailsTab ? renderUnsupportedTabNotice(detailsTab, "Details") : ""}
          <section class="fl-details-meta" aria-label="Scenario details">
            <div class="fl-meta-row"><span class="fl-meta-label">Records</span><span class="fl-meta-value">${records.length}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Characters</span><span class="fl-meta-value">${characters.length}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Monsters</span><span class="fl-meta-value">${monsters.length}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Assets</span><span class="fl-meta-value">${images.length}</span></div>
          </section>
          ${renderCharacterGallery(records)}
        `;
    } else if (activeTab === "Story") {
        const storyTab = tabFor("Story");
        tabBody = `
          ${storyTab ? renderTabRawText(storyTab) : renderSection("Story", renderParagraphs(scenario.customGreeting || scenario.scenario || scenario.description || ""), { collapsible: false })}
          ${storyTab ? renderTabImages(storyTab.images) : ""}
          ${storyTab ? renderUnsupportedTabNotice(storyTab, "Story") : ""}
        `;
    } else if (activeTab === "Lore") {
        const loreTab = tabFor("Lore");
        tabBody = `
          ${loreTab ? renderTabRawText(loreTab) : renderSection("Lore", "", { collapsible: false })}
          ${loreTab ? renderTabImages(loreTab.images) : ""}
          ${loreTab ? renderUnsupportedTabNotice(loreTab, "Lore") : ""}
          ${renderLoreCards(records)}
        `;
    } else if (activeTab === "Settings") {
        const settingsTab = tabFor("Settings");
        tabBody = `
          <section class="fl-section" aria-label="Scenario settings"><h2 class="fl-section-title">Settings</h2><div class="fl-section-body">
            <p class="fl-paragraph">Scenario ID: ${escapeHtml(scenario.id || "")}</p>
            <p class="fl-paragraph">Format: ${escapeHtml(scenario.sourceFormat || "fictionlab-export-v1")}</p>
            <p class="fl-paragraph">Records accounted: ${records.length}</p>
            <p class="fl-paragraph">Assets accounted: ${images.length}</p>
          </div></section>
          ${settingsTab ? renderTabRawText(settingsTab) : ""}
          ${settingsTab ? renderTabImages(settingsTab.images) : ""}
          ${settingsTab ? renderUnsupportedTabNotice(settingsTab, "Settings") : ""}
        `;
    }

    return `
      <div id="${FICTIONLAB_UI_SECTION}" class="fl-scenario-view" role="region" aria-label="FictionLab scenario">
        ${nav}
        <div class="fl-tab-panels">
          ${header}
          <div class="fl-tab-panel${activeTab === "Details" ? " fl-tab-panel-active" : ""}" id="fl-panel-details">${tabBody}</div>
          <div class="fl-tab-panel${activeTab === "Story" ? " fl-tab-panel-active" : ""}" id="fl-panel-story">${activeTab === "Story" ? tabBody : ""}</div>
          <div class="fl-tab-panel${activeTab === "Lore" ? " fl-tab-panel-active" : ""}" id="fl-panel-lore">${activeTab === "Lore" ? tabBody : ""}</div>
          <div class="fl-tab-panel${activeTab === "Settings" ? " fl-tab-panel-active" : ""}" id="fl-panel-settings">${activeTab === "Settings" ? tabBody : ""}</div>
        </div>
      </div>
    `;
}

/**
 * Mount the FictionLab scenario view inside an existing container element.
 * Replaces any previously mounted view. Returns the container.
 */
export function mountFictionLabScenarioView(container, viewData) {
    if (!container) return null;
    container.replaceChildren();
    const wrapper = document.createElement("div");
    wrapper.innerHTML = renderFictionLabScenarioView(viewData);
    container.appendChild(wrapper.firstElementChild);
    return container;
}
