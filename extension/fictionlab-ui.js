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

export const SCENARIO_RECORD_TYPES = [
    "character", "intimacy", "rule", "lore", "faction", "location", "item", "monster", "starts", "event", "secret"
];

// Visual (portrait-bearing) record types; non-visual types never get image
// placeholders when no valid image exists.
const VISUAL_TYPES = new Set(["character", "monster", "item", "location", "faction", "intimacy"]);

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

/** Apply presentation-only macro substitution at display time. Never alters
 *  source or stored templates. Supports {{user}} using the active persona name. */
export function renderMacros(text, personaName = null) {
    const source = String(text ?? "");
    let resolved = personaName ? escapeHtml(personaName) : "[User]";
    return source.replace(/\{\{\s*user\s*\}\}/gi, resolved);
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
    return `<img class="fl-image" src="${escapeHtml(url)}" alt="${safeAlt}" loading="lazy" decoding="async" onerror="this.parentElement&&this.parentElement.querySelector&&(this.parentElement.querySelector('.fl-image-failed')?.classList.remove('fl-hidden'))" />`;
}

/** An image with a deterministic placeholder fallback. */
export function renderImageWithFallback(asset, alt, label) {
    const safeLabel = escapeHtml(label ?? alt ?? "Image");
    const url = (asset && asset.status === "valid" && asset.url) ? asset.url : null;
    const hasImage = Boolean(url);
    return `
      <div class="fl-image-wrap${hasImage ? "" : " fl-image-empty"}" aria-label="${safeLabel}">
        ${hasImage ? `<img class="fl-image" src="${escapeHtml(url)}" alt="${safeLabel}" loading="lazy" decoding="async" onerror="this.parentElement&&this.parentElement.querySelector&&(this.parentElement.querySelector('.fl-image-failed')?.classList.remove('fl-hidden'))" />` : `<span class="fl-image fl-image-missing" aria-label="${safeLabel}">${safeLabel}</span>`}
        <span class="fl-image-failed fl-hidden">${escapeHtml(label ?? "Image unavailable")}</span>
      </div>
    `;
}

/** Render a portrait-only image container; collapses entirely when no valid image exists.
 *  Non-visual types never receive image placeholders. */
export function renderPortraitContainer(asset, recordType, alt, label) {
    const url = (asset && asset.status === "valid" && asset.url) ? asset.url : null;
    const safeLabel = escapeHtml(label ?? alt ?? "Image");
    const isVisual = VISUAL_TYPES.has(String(recordType || ""));
    if (!isVisual || !url) return "";
    return `
      <div class="fl-character-portrait">
        <img class="fl-image" src="${escapeHtml(url)}" alt="${safeLabel}" loading="lazy" decoding="async"
             onerror="this.closest&&this.closest('.fl-character-card')&&this.closest('.fl-character-card').classList.add('fl-portrait-failed')" />
        <span class="fl-image-failed fl-hidden">${escapeHtml(label ?? "Image unavailable")}</span>
      </div>
    `;
}

/** Render an initials-based fallback badge for entries without a portrait. */
export function renderInitialsFallback(title) {
    const safeTitle = escapeHtml(title ?? "Entry");
    const initials = String(title ?? "")
        .split(/\s+/u)
        .filter(Boolean)
        .map(word => word.charAt(0))
        .slice(0, 2)
        .join("")
        .toLocaleUpperCase() || "?";
    return `<span class="fl-image fl-image-missing fl-initials" aria-label="${safeTitle}">${escapeHtml(initials)}</span>`;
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

// ---------------------------------------------------------------------------
// Scenario entry CRUD controls and editor
// ---------------------------------------------------------------------------

/** Render the CRUD action buttons for a single lore/character record. */
export function renderEntryControls(record) {
    const id = escapeHtml(String(record.id));
    const pinned = record.source?.pinned === true ? "fl-btn-active" : "";
    const hidden = record.source?.hidden === true ? "fl-btn-active" : "";
    const smart = record.source?.smartActivation === false ? "" : "fl-btn-active";
    const weight = typeof record.source?.weight === "number" ? record.source.weight : 0;
    const triggers = Array.isArray(record.source?.triggers) ? record.source.triggers.join(", ") : "";
    const type = escapeHtml(String(record.source?.type || record.type || "unknown"));
    const title = escapeHtml(String(record.title || record.source?.title || "Untitled"));
    return `
      <div class="fl-entry-actions" aria-label="Entry actions for ${title}">
        <button type="button" class="fl-btn fl-btn-edit" data-fl-action="edit-entry" data-fl-record-id="${id}" title="Edit entry">${escapeHtml(String(record.source?.type || record.type || "entry")).charAt(0).toUpperCase() + String(record.source?.type || record.type || "entry").slice(1)} details</button>
        <button type="button" class="fl-btn fl-btn-pin ${pinned}" data-fl-action="toggle-pin" data-fl-record-id="${id}" title="${pinned ? "Unpin" : "Pin"} entry">${pinned ? "&#10003;" : "&#9733;"}</button>
        <button type="button" class="fl-btn fl-btn-hide ${hidden}" data-fl-action="toggle-hide" data-fl-record-id="${id}" title="${hidden ? "Show" : "Hide"} entry">${hidden ? "&#10003;" : "&#126;"}</button>
        <button type="button" class="fl-btn fl-btn-smart ${smart}" data-fl-action="toggle-smart" data-fl-record-id="${id}" title="Smart activation">${smart ? "&#10003;" : "&#8227;"}</button>
        <button type="button" class="fl-btn fl-btn-delete" data-fl-action="delete-entry" data-fl-record-id="${id}" title="Delete entry">&#10007;</button>
        <span class="fl-entry-meta" title="Type: ${type}&#10;Weight: ${weight}&#10;Triggers: ${triggers || "(none)"}">${type} &#8226; w${weight}</span>
      </div>
    `;
}

/** Render the entry editor modal (add or edit). */
export function renderEntryEditor({ mode = "add", record = null, types = SCENARIO_RECORD_TYPES, errors = {} } = {}) {
    const isEdit = mode === "edit" && record;
    const id = record ? String(record.id) : "";
    const title = record ? String(record.title || record.source?.title || "") : "";
    const type = record ? String(record.source?.type || record.type || "character") : "character";
    const description = record ? String(record.source?.description || "") : "";
    const content = record ? String(record.source?.content || "") : "";
    const triggers = record && Array.isArray(record.source?.triggers) ? record.source.triggers.join(", ") : "";
    const weight = record && typeof record.source?.weight === "number" ? record.source.weight : 0;
    const pinned = record && record.source?.pinned === true ? " checked" : "";
    const hidden = record && record.source?.hidden === true ? " checked" : "";
    const smart = record && record.source?.smartActivation === false ? "" : " checked";
    const imageUrl = record ? String(record.source?.imageUrl || record.source?.avatarURL || record.source?.avatar || record.source?.image || "") : "";
    const linkedPieces = record && Array.isArray(record.source?.linkedPieces) ? record.source.linkedPieces.map(l => typeof l === "object" ? String(l.id || "") : String(l)).join(", ") : "";
    const modeTitle = isEdit ? "Edit Entry" : "Add Entry";
    const idField = isEdit
        ? `<label class="fl-field-label">ID (immutable)</label><input type="text" class="fl-field" id="fl-edit-id" value="${escapeHtml(id)}" readonly /><span class="fl-hint">Cannot be changed after creation.</span>`
        : `<label class="fl-field-label">ID</label><input type="text" class="fl-field" id="fl-edit-id" value="" placeholder="auto-generated" /><span class="fl-hint">Generated automatically on save.</span>`;
    const typeOptions = types.map(t => `<option value="${escapeHtml(t)}"${t === type ? " selected" : ""}>${escapeHtml(t)}</option>`).join("");
    const pinnedError = errors.pinned ? `<span class="fl-field-error">${escapeHtml(errors.pinned)}</span>` : "";
    const hiddenError = errors.hidden ? `<span class="fl-field-error">${escapeHtml(errors.hidden)}</span>` : "";
    const weightError = errors.weight ? `<span class="fl-field-error">${escapeHtml(errors.weight)}</span>` : "";
    const triggerError = errors.triggers ? `<span class="fl-field-error">${escapeHtml(errors.triggers)}</span>` : "";
    const idError = errors.id ? `<span class="fl-field-error">${escapeHtml(errors.id)}</span>` : "";
    const titleError = errors.title ? `<span class="fl-field-error">${escapeHtml(errors.title)}</span>` : "";
    const imageError = errors.image ? `<span class="fl-field-error">${escapeHtml(errors.image)}</span>` : "";
    return `
      <dialog class="fl-modal fl-entry-editor" id="fl-entry-editor" aria-labelledby="fl-editor-title" aria-modal="true">
        <div class="fl-modal-backdrop"></div>
        <div class="fl-modal-panel">
          <div class="fl-modal-header">
            <h3 id="fl-editor-title">${escapeHtml(modeTitle)}</h3>
            <button type="button" class="fl-btn fl-btn-close" data-fl-action="close-editor" aria-label="Close editor">&#10007;</button>
          </div>
          <form id="fl-entry-editor-form">
            ${idField}
            <label class="fl-field-label">Title <span class="fl-required">*</span></label>
            <input type="text" class="fl-field" id="fl-edit-title" value="${escapeHtml(title)}" required /><span class="fl-field-error" id="fl-edit-title-error">${titleError}</span>
            <label class="fl-field-label">Type</label>
            <select class="fl-field" id="fl-edit-type">${typeOptions}</select>
            <label class="fl-field-label">Description</label>
            <textarea class="fl-field" id="fl-edit-description">${escapeHtml(description)}</textarea><span class="fl-field-error" id="fl-edit-description-error">${errors.description || ""}</span>
            <label class="fl-field-label">Content</label>
            <textarea class="fl-field" id="fl-edit-content" rows="6">${escapeHtml(content)}</textarea>
            <label class="fl-field-label">Triggers / keywords <span class="fl-hint">comma-separated</span></label>
            <input type="text" class="fl-field" id="fl-edit-triggers" value="${escapeHtml(triggers)}" /><span class="fl-field-error" id="fl-edit-triggers-error">${triggerError}</span>
            <label class="fl-field-label">Weight <span class="fl-hint">-100 to 100</span></label>
            <input type="number" class="fl-field" id="fl-edit-weight" min="-100" max="100" value="${escapeHtml(String(weight))}" /><span class="fl-field-error" id="fl-edit-weight-error">${weightError}</span>
            <label class="fl-field-label image-url-label">Image / avatar URL</label>
            <input type="text" class="fl-field" id="fl-edit-image-url" value="${escapeHtml(imageUrl)}" placeholder="Validated FictionLab asset path only" /><span class="fl-field-error" id="fl-edit-image-error">${imageError}</span>
            <label class="fl-field-label">Linked Pieces <span class="fl-hint">comma-separated record IDs</span></label>
            <input type="text" class="fl-field" id="fl-edit-linked-pieces" value="${escapeHtml(linkedPieces)}" />
            <div class="fl-toggle-row">
              <label><input type="checkbox" id="fl-edit-pinned"${pinned} /> Pinned</label>${pinnedError}
              <label><input type="checkbox" id="fl-edit-hidden"${hidden} /> Hidden</label>${hiddenError}
              <label><input type="checkbox" id="fl-edit-smart"${smart} /> Smart activation</label>
            </div>
            <div class="fl-modal-actions">
              <button type="button" class="fl-btn fl-btn-cancel" data-fl-action="close-editor">Cancel</button>
              <button type="submit" class="fl-btn fl-btn-save" data-fl-action="${isEdit ? "save-edit" : "save-add"}">${isEdit ? "Save Changes" : "Add Entry"}</button>
              ${isEdit ? `<button type="button" class="fl-btn fl-btn-danger" data-fl-action="confirm-delete" data-fl-record-id="${id}">Delete Entry</button>` : ""}
            </div>
          </form>
        </div>
      </div>
    `;
}

/** Render the delete confirmation modal. */
export function renderDeleteConfirm(recordTitle) {
    const safe = escapeHtml(String(recordTitle || "this entry"));
    return `
      <dialog class="fl-modal fl-delete-confirm" id="fl-delete-confirm" aria-modal="true">
        <div class="fl-modal-backdrop"></div>
        <div class="fl-modal-panel fl-delete-panel">
          <h3>Delete Entry</h3>
          <p>Delete "<span class="fl-delete-target">${safe}</span>" from this chat's scenario? This cannot be undone and only affects the current chat's mutable state; the imported blueprint is unchanged.</p>
          <div class="fl-modal-actions">
            <button type="button" class="fl-btn fl-btn-cancel" data-fl-action="cancel-delete">Cancel</button>
            <button type="button" class="fl-btn fl-btn-danger" data-fl-action="execute-delete">Delete</button>
          </div>
        </div>
      </div>
    `;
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
    const image = renderPortraitContainer(asset, record.type, title, title);
    const initials = !image ? renderInitialsFallback(title) : "";
    const triggers = Array.isArray(record.source.triggers) && record.source.triggers.length
        ? `<span class="fl-triggers">triggers: ${record.source.triggers.map(t => escapeHtml(t)).join(", ")}</span>`
        : "";
    const linked = renderLinkedPieceReferences(record, recordsById);
    const controls = renderEntryControls(record);
    return `
      <article class="fl-character-card${image ? "" : " fl-card-no-image"}" data-fl-record-id="${escapeHtml(String(record.id))}" data-fl-type="${escapeHtml(type)}">
        <div class="fl-character-portrait">${image}${initials}</div>
        <div class="fl-character-body">
          <h3 class="fl-character-name">${title}</h3>
          <span class="fl-character-type">${type}</span>
          ${desc}
          ${triggers}
          ${linked}
          ${controls}
        </div>
      </article>
    `;
}

export function renderCharacterGallery(records, personaName = null) {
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

export function renderLoreCards(records, personaName = null) {
    const recordsById = new Map(records.map(record => [String(record.id), record]));
    const bodies = records.map(r => {
        const title = escapeHtml(r.title || r.source.title || "Untitled");
        const type = escapeHtml(r.source.type || "unknown");
        const content = r.source.content ? renderParagraphs(renderMacros(r.source.content, personaName)) : "";
        const linked = renderLinkedPieceReferences(r, recordsById);
        const hidden = r.source.hidden === true ? ` <span class="fl-badge fl-badge-hidden">hidden</span>` : "";
        const pinned = r.source.pinned === true ? ` <span class="fl-badge fl-badge-pinned">pinned</span>` : "";
        const smart = r.source.smartActivation === false ? ` <span class="fl-badge" style="background:#666;">smart-off</span>` : "";
        const weight = typeof r.source.weight === "number" ? ` <span class="fl-badge" style="background:#888;">w${r.source.weight}</span>` : "";
        const controls = renderEntryControls(r);
        return `<details class="fl-lore-card" data-fl-record-id="${escapeHtml(String(r.id))}"><summary class="fl-lore-summary" role="button">${title} <span class="fl-lore-type">${type}</span>${hidden}${pinned}${smart}${weight}</summary><div class="fl-lore-body">${content}${linked}${controls}</div></details>`;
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
 * @param {string} data.personaName - active SillyTavern persona name for macro rendering
 * @param {Object} data.editsSummary - { added, modified, deleted } counts for Settings tab
 * @returns {string} HTML string
 */
export function renderFictionLabScenarioView({ scenario = {}, records = [], images = [], tabsData = {}, activeTab = "Details", personaName = null, editsSummary = null } = {}) {
    const characters = records.filter(r => r.type === "character");
    const monsters = records.filter(r => r.type === "monster");
    const hasScenario = Boolean(scenario && (scenario.title || scenario.displayName || scenario.description));
    const header = hasScenario ? renderScenarioHeader(scenario) : renderEmptyState("No scenario is loaded. Import a FictionLab scenario to view its Details, Story, Lore and Settings.");
    const nav = renderTabNav(activeTab);

    const tabFor = name => (tabsData && typeof tabsData === "object" ? tabsData[name] : null);

    const addedCount = editsSummary && typeof editsSummary.added === "number" ? editsSummary.added : 0;
    const modifiedCount = editsSummary && typeof editsSummary.modified === "number" ? editsSummary.modified : 0;
    const deletedCount = editsSummary && typeof editsSummary.deleted === "number" ? editsSummary.deleted : 0;

    const compactHeader = (title, body, collapsibleId) => `
      <section class="fl-section fl-compact-header" aria-label="${escapeHtml(title)}">
        <div class="fl-compact-header-bar" role="button" tabindex="0" aria-controls="${collapsibleId}" aria-expanded="true">
          <h2 class="fl-compact-header-title">${escapeHtml(title)}</h2>
          <span class="fl-compact-header-toggle" aria-label="Toggle details">&#9660;</span>
        </div>
        <div id="${collapsibleId}" class="fl-compact-header-body fl-panel-open">${body}</div>
      </section>
    `;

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
          ${renderCharacterGallery(records, personaName)}
        `;
    } else if (activeTab === "Story") {
        const storyTab = tabFor("Story");
        tabBody = compactHeader("Story", `
          ${storyTab ? renderTabRawText(storyTab) : renderSection("Story", renderParagraphs(scenario.customGreeting || scenario.scenario || scenario.description || ""), { collapsible: false })}
          ${storyTab ? renderTabImages(storyTab.images) : ""}
          ${storyTab ? renderUnsupportedTabNotice(storyTab, "Story") : ""}
        `, "fl-compact-story");
    } else if (activeTab === "Lore") {
        const loreTab = tabFor("Lore");
        const addEntryBtn = `<button type="button" class="fl-btn fl-btn-add" data-fl-action="add-entry" title="Add a new lore entry to this chat">&#10010; Add Entry</button>`;
        tabBody = compactHeader("Lore", `
          ${loreTab ? renderTabRawText(loreTab) : renderSection("Lore", "", { collapsible: false })}
          ${loreTab ? renderTabImages(loreTab.images) : ""}
          ${loreTab ? renderUnsupportedTabNotice(loreTab, "Lore") : ""}
          <div class="fl-lore-toolbar">${addEntryBtn}</div>
          ${renderLoreCards(records, personaName)}
        `, "fl-compact-lore");
    } else if (activeTab === "Settings") {
        const settingsTab = tabFor("Settings");
        tabBody = compactHeader("Settings", `
          <section class="fl-section" aria-label="Scenario settings"><h2 class="fl-section-title">Settings</h2><div class="fl-section-body">
            <div class="fl-meta-row"><span class="fl-meta-label">Scenario ID</span><span class="fl-meta-value">${escapeHtml(scenario.id || "")}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Source format</span><span class="fl-meta-value">${escapeHtml(scenario.sourceFormat || "fictionlab-export-v1")}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Records</span><span class="fl-meta-value">${records.length}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Assets</span><span class="fl-meta-value">${images.length}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Added</span><span class="fl-meta-value">${addedCount}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Modified</span><span class="fl-meta-value">${modifiedCount}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Deleted</span><span class="fl-meta-value">${deletedCount}</span></div>
          </div></section>
          <div class="fl-settings-actions">
            <button type="button" class="fl-btn fl-btn-add" data-fl-action="add-entry">Add New Entry</button>
            <button type="button" class="fl-btn" data-fl-action="bulk-pin">Bulk Pin</button>
            <button type="button" class="fl-btn" data-fl-action="bulk-unpin">Bulk Unpin</button>
            <button type="button" class="fl-btn" data-fl-action="export-scenario">Export Modified Scenario JSON</button>
            <button type="button" class="fl-btn fl-btn-danger" data-fl-action="reset-scenario">Reset Scenario Changes</button>
          </div>
          ${settingsTab ? renderTabRawText(settingsTab) : ""}
          ${settingsTab ? renderTabImages(settingsTab.images) : ""}
          ${settingsTab ? renderUnsupportedTabNotice(settingsTab, "Settings") : ""}
        `, "fl-compact-settings");
    }

    return `
      <div id="${FICTIONLAB_UI_SECTION}" class="fl-scenario-view" role="region" aria-label="FictionLab scenario">
        ${header}
        ${nav}
        <div class="fl-tab-panels">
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
