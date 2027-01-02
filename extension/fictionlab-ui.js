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

// ---------------------------------------------------------------------------
// Rich-text HTML sanitization (R5C).
//
// Converts FictionLab's exported Quill HTML into safe, renderable markup.
// Only the allowlisted tags/attributes survive; everything else is stripped.
// Spoiler blocks (ql-spoiler-true) become collapsible details accordions.
// Image src attributes are validated against the FictionLab CDN / resolved
// asset catalogue; invalid or unsafe images are removed (replacing the old
// literal [Illustration] placeholder behaviour).
// ---------------------------------------------------------------------------

const RICH_TEXT_ALLOWED_TAGS = new Set([
    "h1","h2","h3","h4","h5","h6","p","br","strong","b","em","i","u","s",
    "ul","ol","li","blockquote","div","span","hr","img"
]);

const RICH_TEXT_ALLOWED_ATTRS = new Set(["href","src","alt","class","style","align"]);

const QL_ALIGN_CLASS = /^ql-align-(center|right|justify)$/;
const QL_SIZE_CLASS = /^ql-size-(small|normal|large|huge)$/;
const IMAGE_CDN_PREFIX = "https://fictionlab.ai/image-cdn/";

function parseRichAttributes(attrString) {
    const attrs = {};
    const re = /([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s>]+))/g;
    let match;
    while ((match = re.exec(attrString)) !== null) {
        const name = match[1];
        const value = match[2] !== undefined ? match[2] : (match[3] !== undefined ? match[3] : match[4]);
        attrs[name] = value;
    }
    return attrs;
}

/** Keep only `color: ...` declarations; drop every other style (XSS surface). */
export function sanitizeStyle(value) {
    const out = [];
    for (const decl of String(value).split(";")) {
        const colon = decl.indexOf(":");
        if (colon === -1) continue;
        const prop = decl.slice(0, colon).trim().toLowerCase();
        const val = decl.slice(colon + 1).trim();
        if (prop !== "color") continue;
        if (!/^([a-z]+|#(?:[0-9a-f]{3}){1,2}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*[\d.]+\)|hsl\(\s*\d{1,3}\s*,\s*\d+%\s*,\s*\d+%\s*\))$/i.test(val)) continue;
        out.push(`color:${val}`);
    }
    return out.join(";");
}

/** An image src is valid only when it satisfies the trusted asset policy:
 *  an https:// URL on the FictionLab CDN (/image-cdn/...). Membership of the
 *  resolvedImages catalogue does NOT confer trust on an arbitrary URL - the
 *  URL itself must pass this policy before it is allowed to render. */
export function isValidImageUrl(url, images = []) {
    if (typeof url !== "string" || !url.trim()) return false;
    try {
        const u = new URL(url);
        return u.protocol === "https:" && u.hostname === "fictionlab.ai" && u.pathname.startsWith("/image-cdn/");
    } catch { return false; }
}

/** Split HTML into alternating text and tag tokens, respecting quoted
 *  attribute values so a `>` inside an attribute (for example a data URI)
 *  does not prematurely close a tag. */
function splitRichTokens(html) {
    const tokens = [];
    let i = 0;
    while (i < html.length) {
        const lt = html.indexOf("<", i);
        if (lt === -1) { tokens.push({ t: "text", v: html.slice(i) }); break; }
        if (lt > i) tokens.push({ t: "text", v: html.slice(i, lt) });
        let j = lt + 1;
        let quote = null;
        while (j < html.length) {
            const ch = html[j];
            if (quote) {
                if (ch === quote) quote = null;
                else if (ch === "\\") j++;
            } else if (ch === "\"" || ch === "'") {
                quote = ch;
            } else if (ch === ">") {
                break;
            }
            j++;
        }
        const gt = j < html.length ? j : -1;
        if (gt === -1) { tokens.push({ t: "text", v: html.slice(lt) }); break; }
        tokens.push({ t: "tag", v: html.slice(lt, gt + 1) });
        i = gt + 1;
    }
    return tokens;
}

function richTagName(raw) {
    const m = raw.match(/^<\/?([a-zA-Z][a-zA-Z0-9]*)\b/);
    return m ? m[1].toLowerCase() : null;
}

function richIsSelfClosing(raw) { return /\/\s*>$/.test(raw); }

// Void elements can never contain a spoiler body, so they must never open a
// spoiler container that would consume the rest of the document.
const RICH_TEXT_VOID_ELEMENTS = new Set(["area","base","br","col","embed","hr","img","input","link","meta","param","source","track","wbr"]);

function richHasSpoilerClass(raw) {
    // Inspect actual class tokens, not a substring match anywhere in the raw
    // tag: "xql-spoiler-true" or "ql-spoiler-true-extra" must not match.
    const name = richTagName(raw);
    if (!name) return false;
    const body = raw.slice(1, raw.length - 1);
    const afterName = body.slice(name.length).trim();
    const attrs = parseRichAttributes(afterName);
    const classes = String(attrs.class ?? "").split(/\s+/).filter(Boolean);
    return classes.includes("ql-spoiler-true");
}

/** Sanitize a single opening or closing tag. Returns "" for disallowed tags,
 *  and strips an  entirely when its src is invalid/unsafe. */
function sanitizeRichTag(raw, images = []) {
    const name = richTagName(raw);
    if (!name) return "";
    const closing = raw.startsWith("</");
    if (closing) return RICH_TEXT_ALLOWED_TAGS.has(name) ? `</${name}>` : "";
    if (!RICH_TEXT_ALLOWED_TAGS.has(name)) return "";
    const body = raw.slice(1, raw.length - 1);
    const selfClose = richIsSelfClosing(raw);
    const afterName = body.slice(name.length).trim();
    const attrs = parseRichAttributes(afterName);
    let classAttr = "";
    let styleAttr = "";
    const parts = [];
    for (const [key, value] of Object.entries(attrs)) {
        const lk = key.toLowerCase();
        if (!RICH_TEXT_ALLOWED_ATTRS.has(lk)) continue;
        if (lk === "class") {
            const keep = String(value).split(/\s+/).filter(c => c && (QL_ALIGN_CLASS.test(c) || QL_SIZE_CLASS.test(c))).join(" ");
            if (keep) classAttr = ` class="${escapeHtml(keep)}"`;
            continue;
        }
        if (lk === "style") {
            const s = sanitizeStyle(value);
            if (s) styleAttr = ` style="${escapeHtml(s)}"`;
            continue;
        }
        if (lk === "align") {
            const a = String(value).trim().toLowerCase();
            if (a === "left" || a === "center" || a === "right" || a === "justify") parts.push(` align="${escapeHtml(a)}"`);
            continue;
        }
        if (lk === "src") {
            if (!isValidImageUrl(value, images)) return "";
            parts.push(` src="${escapeHtml(value)}"`);
            continue;
        }
        if (lk === "href") {
            const h = String(value);
            if (/^(https?):\/\//i.test(h) || h.startsWith("#")) parts.push(` href="${escapeHtml(h)}"`);
            continue;
        }
        // alt and any other allowed attribute pass through escaped.
        parts.push(` ${lk}="${escapeHtml(value)}"`);
    }
    let tagClass = classAttr;
    if (name === "img") {
        // Rich-text images are inline authored illustrations: responsive,
        // never cropped, and silently removed when they fail to load.
        tagClass = classAttr ? classAttr.replace(/^ class="/, ' class="fl-image-inline ') : ' class="fl-image-inline"';
        parts.push(` onerror="this.remove()"`);
    }
    const slash = selfClose ? " /" : "";
    return `<${name}${tagClass}${styleAttr}${parts.join("")}${slash}>`.replace(/\s+>/, ">");
}

/** Render one spoiler block and everything up to its matching close tag.
 *  Nested spoiler blocks become nested details elements. Returns the sanitized
 *  inner HTML and the token index just past the closing tag (or the end of the
 *  token stream when the block is unclosed, so nothing beyond it is lost to a
 *  later sibling). */
function renderSpoilerBlock(tokens, startIndex, name, images = []) {
    const inner = [];
    let i = startIndex + 1;
    let depth = 1;
    while (i < tokens.length && depth > 0) {
        const t = tokens[i];
        if (t.t === "text") { inner.push(escapeHtml(t.v)); i++; continue; }
        const tn = richTagName(t.v);
        if (tn && RICH_TEXT_ALLOWED_TAGS.has(tn)) {
            if (!t.v.startsWith("</")) {
                if (richHasSpoilerClass(t.v)) {
                    if (RICH_TEXT_VOID_ELEMENTS.has(tn)) {
                        // Void elements never open a spoiler container.
                        inner.push(sanitizeRichTag(t.v, images));
                    } else {
                        const child = renderSpoilerBlock(tokens, i, tn, images);
                        inner.push(child.html); // nested details element
                        i = child.next;
                        continue;
                    }
                } else {
                    inner.push(sanitizeRichTag(t.v, images));
                }
            } else if (tn === name) {
                depth--;
                if (depth === 0) { i++; break; }
            } else {
                inner.push(`</${tn}>`);
            }
        }
        i++;
    }
    const wrapper = `<details class="fictionlab-spoiler"><summary><span class="spoiler-icon">&#x1F441;</span> Spoiler <span class="spoiler-hint">Click to reveal</span></summary>${inner.join("")}</details>`;
    return { html: wrapper, next: i };
}

/** Convert FictionLab's exported Quill HTML into safe, sanitized markup.
 *  Spoiler blocks render as collapsible details accordions (nested spoilers
 *  become nested accordions); valid images are preserved and invalid ones are
 *  removed. A spoiler block never swallows unrelated following content. */
export function renderRichIntroduction(value, images = []) {
    const source = String(value ?? '');
    if (!source.trim()) return '';
    const tokens = splitRichTokens(decodeHtmlEntities(source));
    const out = [];
    let i = 0;
    while (i < tokens.length) {
        const tok = tokens[i];
        if (tok.t === "text") {
            out.push(escapeHtml(tok.v));
            i++;
            continue;
        }
        const raw = tok.v;
        const name = richTagName(raw);
        if (name && RICH_TEXT_ALLOWED_TAGS.has(name) && !raw.startsWith("</") && richHasSpoilerClass(raw)) {
            if (RICH_TEXT_VOID_ELEMENTS.has(name)) {
                // A void element (img/br/hr) can never contain a spoiler body,
                // so it must never open a spoiler container that would consume
                // the rest of the document. Sanitize it inline instead.
                out.push(sanitizeRichTag(raw, images));
                i++;
                continue;
            }
            const child = renderSpoilerBlock(tokens, i, name, images);
            out.push(child.html); // complete details element, including nested spoilers
            i = child.next;
            continue;
        }
        out.push(sanitizeRichTag(raw, images));
        i++;
    }
    return out.join("").replace(/\n/g, "<br>");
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

/** Build an inline rich-text image: never wider than the content area,
 *  intrinsic aspect ratio preserved (height: auto), never cropped, and
 *  silently removed when it fails to load. */
export function renderImageInline(asset, alt) {
    const url = (asset && asset.status === "valid" && asset.url) ? asset.url : null;
    const safeAlt = escapeHtml(alt ?? "Image");
    if (!url) {
        return `<span class="fl-image fl-image-missing fl-image-inline" aria-label="${safeAlt}">${escapeHtml(alt ?? "Image unavailable")}</span>`;
    }
    return `<img class="fl-image-inline" src="${escapeHtml(url)}" alt="${safeAlt}" loading="lazy" decoding="async" onerror="this.remove()" />`;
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
    const rawType = String(record.source?.type || record.type || "unknown");
    const type = escapeHtml(rawType);
    const title = escapeHtml(String(record.title || record.source?.title || "Untitled"));
    const typeLabel = rawType.charAt(0).toUpperCase() + rawType.slice(1);
    return `
      <div class="fl-entry-actions" aria-label="Entry actions for ${title}">
        <button type="button" class="fl-btn fl-btn-edit" data-fl-action="edit-entry" data-fl-record-id="${id}" aria-label="Edit ${typeLabel} entry" title="Edit ${typeLabel} entry">Edit</button>
        <button type="button" class="fl-btn fl-btn-pin ${pinned}" data-fl-action="toggle-pin" data-fl-record-id="${id}" aria-label="${pinned ? "Unpin" : "Pin"} ${typeLabel} entry" title="${pinned ? "Unpin" : "Pin"} entry">${pinned ? "Unpin" : "Pin"}</button>
        <button type="button" class="fl-btn fl-btn-hide ${hidden}" data-fl-action="toggle-hide" data-fl-record-id="${id}" aria-label="${hidden ? "Show" : "Hide"} ${typeLabel} entry" title="${hidden ? "Show" : "Hide"} entry">${hidden ? "Show" : "Hide"}</button>
        <button type="button" class="fl-btn fl-btn-smart ${smart}" data-fl-action="toggle-smart" data-fl-record-id="${id}" aria-label="${smart ? "Smart on" : "Smart off"}" title="${smart ? "Smart on" : "Smart off"}">${smart ? "Smart on" : "Smart off"}</button>
        <button type="button" class="fl-btn fl-btn-delete" data-fl-action="delete-entry" data-fl-record-id="${id}" aria-label="Delete ${typeLabel} entry" title="Delete entry">Delete</button>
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
        ? `<label class="fl-field-label">ID (immutable)</label><input type="text" class="fl-field" id="fl-edit-id" name="fl-edit-id" value="${escapeHtml(id)}" readonly /><span class="fl-hint">Cannot be changed after creation.</span>`
        : `<label class="fl-field-label">ID</label><input type="text" class="fl-field" id="fl-edit-id" name="fl-edit-id" value="" placeholder="auto-generated" /><span class="fl-hint">Generated automatically on save.</span>`;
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
            <input type="text" class="fl-field" id="fl-edit-title" name="fl-edit-title" value="${escapeHtml(title)}" required /><span class="fl-field-error" id="fl-edit-title-error">${titleError}</span>
            <label class="fl-field-label">Type</label>
            <select class="fl-field" id="fl-edit-type" name="fl-edit-type">${typeOptions}</select>
            <label class="fl-field-label">Description</label>
            <textarea class="fl-field" id="fl-edit-description" name="fl-edit-description">${escapeHtml(description)}</textarea><span class="fl-field-error" id="fl-edit-description-error">${escapeHtml(errors.description || "")}</span>
            <label class="fl-field-label">Content</label>
            <textarea class="fl-field" id="fl-edit-content" name="fl-edit-content" rows="6">${escapeHtml(content)}</textarea>
            <label class="fl-field-label">Triggers / keywords <span class="fl-hint">comma-separated</span></label>
            <input type="text" class="fl-field" id="fl-edit-triggers" name="fl-edit-triggers" value="${escapeHtml(triggers)}" /><span class="fl-field-error" id="fl-edit-triggers-error">${triggerError}</span>
            <label class="fl-field-label">Weight <span class="fl-hint">-100 to 100</span></label>
            <input type="number" class="fl-field" id="fl-edit-weight" name="fl-edit-weight" min="-100" max="100" value="${escapeHtml(String(weight))}" /><span class="fl-field-error" id="fl-edit-weight-error">${weightError}</span>
            <label class="fl-field-label image-url-label">Image / avatar URL</label>
            <input type="text" class="fl-field" id="fl-edit-image-url" name="fl-edit-image-url" value="${escapeHtml(imageUrl)}" placeholder="Validated FictionLab asset path only" /><span class="fl-field-error" id="fl-edit-image-error">${imageError}</span>
            <label class="fl-field-label">Linked Pieces <span class="fl-hint">comma-separated record IDs</span></label>
            <input type="text" class="fl-field" id="fl-edit-linked-pieces" name="fl-edit-linked-pieces" value="${escapeHtml(linkedPieces)}" />
            <div class="fl-toggle-row">
              <label><input type="checkbox" id="fl-edit-pinned" name="fl-edit-pinned" value="on"${pinned} /> Pinned</label>${pinnedError}
              <label><input type="checkbox" id="fl-edit-hidden" name="fl-edit-hidden" value="on"${hidden} /> Hidden</label>${hiddenError}
              <label><input type="checkbox" id="fl-edit-smart" name="fl-edit-smart" value="on"${smart} /> Smart activation</label>
            </div>
            <div class="fl-modal-actions">
              <button type="button" class="fl-btn fl-btn-cancel" data-fl-action="close-editor">Cancel</button>
              <button type="submit" class="fl-btn fl-btn-save" data-fl-action="${isEdit ? "save-edit" : "save-add"}"${isEdit ? ` data-fl-record-id="${escapeHtml(id)}"` : ""}>${isEdit ? "Save Changes" : "Add Entry"}</button>
              ${isEdit ? `<button type="button" class="fl-btn fl-btn-danger" data-fl-action="confirm-delete" data-fl-record-id="${id}">Delete Entry</button>` : ""}
            </div>
          </form>
        </div>
      </div>
    `;
}

/** Render the delete confirmation modal. `recordId` is wired into the execute
 *  button so the delegated handler deletes exactly the selected record. */
export function renderDeleteConfirm(recordTitle, recordId) {
    const safe = escapeHtml(String(recordTitle || "this entry"));
    const idAttr = recordId ? ` data-fl-record-id="${escapeHtml(String(recordId))}"` : "";
    return `
      <dialog class="fl-modal fl-delete-confirm" id="fl-delete-confirm" aria-modal="true">
        <div class="fl-modal-backdrop"></div>
        <div class="fl-modal-panel fl-delete-panel">
          <h3>Delete Entry</h3>
          <p>Delete "<span class="fl-delete-target">${safe}</span>" from this chat's scenario? This cannot be undone and only affects the current chat's mutable state; the imported blueprint is unchanged.</p>
          <div class="fl-modal-actions">
            <button type="button" class="fl-btn fl-btn-cancel" data-fl-action="cancel-delete">Cancel</button>
            <button type="button" class="fl-btn fl-btn-danger" data-fl-action="execute-delete"${idAttr}>Delete</button>
          </div>
        </div>
      </dialog>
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
        ${scenario.description ? `<div class="fl-scenario-description">${renderLine(scenario.description)}</div>` : ""}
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
    // No initials/placeholder box: when there is no valid image the card is a
    // clean full-width text card (spec: eliminate giant initial placeholder boxes).
    const triggers = Array.isArray(record.source.triggers) && record.source.triggers.length
        ? `<span class="fl-triggers">triggers: ${record.source.triggers.map(t => escapeHtml(t)).join(", ")}</span>`
        : "";
    const linked = renderLinkedPieceReferences(record, recordsById);
    const controls = renderEntryControls(record);
    return `
      <article class="fl-character-card${image ? "" : " fl-card-no-image"}" data-fl-record-id="${escapeHtml(String(record.id))}" data-fl-type="${escapeHtml(type)}">
        ${image}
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
    // The Details gallery shows portrait-bearing records only. Every other
    // record type is listed in the Lore tab categories; it is not dumped here
    // as ungrouped character cards.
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
    return html;
}

// Color-coded type pills for lore cards (Character blue, Rule slate, Location
// green, Faction purple, Monster red, Event amber, Intimacy pink, Item gold).
const TYPE_PILL_COLORS = {
    character: "#3b82f6",
    rule: "#64748b",
    location: "#22c55e",
    faction: "#a855f7",
    monster: "#ef4444",
    event: "#f59e0b",
    intimacy: "#ec4899",
    item: "#d97706",
    starts: "#0ea5e9",
    secret: "#6b7280",
    lore: "#64748b",
    unknown: "#64748b"
};

/** Render a compact square portrait thumbnail (64px) only when a valid image
 *  exists. Omitted entirely when there is no valid image (no initials box). */
export function renderLoreThumbnail(asset) {
    const url = (asset && asset.status === "valid" && asset.url) ? asset.url : null;
    if (!url) return "";
    return `<img class="fl-lore-thumb" src="${escapeHtml(url)}" alt="Portrait" loading="lazy" decoding="async" onerror="this.remove()" />`;
}

/** Render a single dark bordered lore card with type pill, optional thumbnail,
 *  priority badges, title, preview, linked pieces and CRUD controls. */
export function renderLoreCard(record, recordsById = new Map(), personaName = null) {
    const source = record.source || {};
    const title = escapeHtml(record.title || source.title || "Untitled");
    // Canonical normalized type: `record.type` is the single source of truth for
    // grouping, rendering, filtering and action targeting. `source.type` is
    // preserved on the source record but never used to override it here.
    const type = String(record.type || source.type || "unknown");
    const typeColor = TYPE_PILL_COLORS[type] || TYPE_PILL_COLORS.unknown;
    const typeLabel = type.charAt(0).toUpperCase() + type.slice(1);
    const description = source.description ? renderLine(source.description) : "";
    const content = source.content ? renderParagraphs(renderMacros(source.content, personaName)) : "";
    const linked = renderLinkedPieceReferences(record, recordsById);
    const pinned = source.pinned === true;
    const hidden = source.hidden === true;
    const weight = typeof source.weight === "number" ? source.weight : 0;
    const thumb = renderLoreThumbnail(record.asset);
    const badges = [];
    if (pinned) badges.push(`<span class="fl-badge fl-badge-pinned">Pinned</span>`);
    if (hidden) badges.push(`<span class="fl-badge fl-badge-hidden">Hidden</span>`);
    if (source.smartActivation === false) badges.push(`<span class="fl-badge">Smart off</span>`);
    if (typeof weight === "number") badges.push(`<span class="fl-badge">w${weight}</span>`);
    const controls = renderEntryControls(record);
    // Long content collapses behind an explicit toggle so cards stay compact
    // and controls remain reachable on narrow viewports; the text itself is
    // never destroyed or truncated.
    const contentBlock = content ? `
      <details class="fl-lore-content-collapse">
        <summary class="fl-lore-content-toggle" role="button"><span class="fl-content-toggle-show">Show content</span><span class="fl-content-toggle-hide">Hide content</span></summary>
        <div class="fl-lore-card-content">${content}</div>
      </details>` : "";
    return `
      <article class="fl-lore-card" data-fl-record-id="${escapeHtml(String(record.id))}" data-fl-type="${escapeHtml(type)}">
        <div class="fl-lore-card-inner">
          ${thumb ? `<div class="fl-lore-thumb-wrap">${thumb}</div>` : ""}
          <div class="fl-lore-card-body">
            <div class="fl-lore-card-header">
              <h3 class="fl-lore-card-title">${title}</h3>
              <span class="fl-lore-type-pill" style="background:${escapeHtml(typeColor)}">${escapeHtml(typeLabel)}</span>
            </div>
            ${description ? `<p class="fl-lore-card-preview">${description}</p>` : ""}
            ${contentBlock}
            ${linked}
            <div class="fl-lore-card-badges">${badges.join("")}</div>
            <div class="fl-lore-card-controls">${controls}</div>
          </div>
        </div>
      </article>
    `;
}

/** Group lore entries into collapsible type-based category accordions with
 *  uppercase headers and live item counts. Renders single-column dark cards. */
export function renderLoreCards(records, personaName = null) {
    const recordsById = new Map(records.map(record => [String(record.id), record]));
    const byType = {};
    for (const r of records) {
        // Canonical grouping type: missing/non-string types fall back to
        // "unknown" so every record lands in exactly one visible category.
        const type = String(r.type || "unknown");
        (byType[type] = byType[type] || []).push(r);
    }
    const typeOrder = ["character","rule","location","faction","monster","event","intimacy","item","starts","secret","lore","unknown"];
    const orderedTypes = typeOrder.filter(t => byType[t]).concat(Object.keys(byType).filter(t => !typeOrder.includes(t)));
    const sections = orderedTypes.map(type => {
        const items = byType[type];
        const cards = items.map(r => renderLoreCard(r, recordsById, personaName)).join("");
        const label = String(type).toUpperCase();
        return `
          <details class="fl-lore-category">
            <summary class="fl-lore-category-header" role="button">${escapeHtml(label)} <span class="fl-lore-category-count">(${items.length})</span></summary>
            <div class="fl-lore-category-body">${cards}</div>
          </details>
        `;
    }).join("");
    return `<section class="fl-lore" aria-label="Lore cards"><h2 class="fl-section-title">Lore and scenario records (${records.length})</h2><div class="fl-lore-accordion">${sections}</div></section>`;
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

/** Notice shown in place of a captured tab snapshot. The snapshot (rawText,
 *  images, inputs, textareas, richEditors) remains preserved on the blueprint
 *  for diagnostics and recovery, but a full-page website capture is not
 *  authored tab content and cannot be reliably segmented into per-tab content,
 *  so it is not rendered here. */
export function renderTabPreservedNotice(tab) {
    return `<p class="fl-paragraph fl-unsupported-notice"><span class="fl-badge fl-badge-unsupported">preserved, not rendered</span> The captured ${escapeHtml(String(tab))} tab snapshot is preserved with the blueprint for diagnostics and data recovery. It is a full-page website capture (navigation, controls and page text) and is not rendered as authored scenario content.</p>`;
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
export function renderSavedScenarioList(scenarios = []) {
    const rows = (Array.isArray(scenarios) ? scenarios : []).map(item => {
        const id = escapeHtml(item.blueprintId);
        const hash = escapeHtml(item.contentHash);
        const name = escapeHtml(item.displayName || item.blueprintId);
        const lock = item.lockedElsewhere
            ? '<p class="fl-muted">Currently locked to chat: ' + escapeHtml(item.lock?.chatId || "unknown") + '</p>'
            : '<p class="fl-muted">Available to bind</p>';
        return '<article class="fl-saved-scenario" data-fl-saved-scenario="' + id + '" data-fl-saved-hash="' + hash + '">' +
            '<div><strong>' + name + '</strong><span class="fl-muted"> ' + Number(item.recordCount || 0) + ' records</span>' + lock + '</div>' +
            '<div class="fl-saved-scenario-actions"><button type="button" class="menu_button" data-fl-saved-action="bind">Bind to this chat</button>' +
            '<button type="button" class="menu_button" data-fl-saved-action="delete">Delete saved scenario</button></div></article>';
    }).join("");
    return '<div class="fl-saved-scenarios"><h3>Saved scenarios</h3>' +
        (rows || '<p class="fl-empty">No saved FictionLab scenarios were found in this browser storage.</p>') + '</div>';
}

export function renderFictionLabScenarioView({ scenario = {}, records = [], images = [], tabsData = {}, activeTab = "Details", personaName = null, editsSummary = null } = {}) {
    const characters = records.filter(r => r.type === "character");
    const monsters = records.filter(r => r.type === "monster");
    const hasScenario = Boolean(scenario && (scenario.title || scenario.displayName || scenario.description));
    const header = hasScenario ? renderScenarioHeader(scenario) : renderEmptyState("No scenario is loaded. Import a FictionLab scenario to view its Details, Story, Lore and Settings.");
    const nav = renderTabNav(activeTab);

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

    // Content-source policy: authored scenario content comes from the
    // normalized scenario metadata and structured lore records. tabsData
    // snapshots are full-page website captures - they are preserved on the
    // blueprint but are not rendered as authored tab content, and the same
    // global image catalogue is never repeated once per tab.
    const storyBody = scenario.customGreeting || scenario.scenario || scenario.description || "";
    const addEntryBtn = `<button type="button" class="fl-btn fl-btn-add" data-fl-action="add-entry" title="Add a new lore entry to this chat">Add Entry</button>`;

    let tabBody = "";
    if (activeTab === "Details") {
        tabBody = `
          ${hasScenario ? renderSection("Introduction", (scenario.customIntroduction ? renderRichIntroduction(scenario.customIntroduction, images) : renderParagraphs(scenario.description || "")), { collapsible: false }) : ""}
          <section class="fl-details-meta" aria-label="Scenario details">
            <div class="fl-meta-row"><span class="fl-meta-label">Records</span><span class="fl-meta-value">${records.length}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Characters</span><span class="fl-meta-value">${characters.length}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Monsters</span><span class="fl-meta-value">${monsters.length}</span></div>
            <div class="fl-meta-row"><span class="fl-meta-label">Assets</span><span class="fl-meta-value">${images.length}</span></div>
          </section>
          ${renderCharacterGallery(records, personaName)}
          ${renderTabPreservedNotice("Details")}
        `;
    } else if (activeTab === "Story") {
        tabBody = compactHeader("Story", `
          ${renderSection("Story", renderParagraphs(storyBody), { collapsible: false })}
          ${renderTabPreservedNotice("Story")}
        `, "fl-compact-story");
    } else if (activeTab === "Lore") {
        tabBody = compactHeader("Lore", `
          <div class="fl-lore-toolbar">${addEntryBtn}</div>
          ${renderLoreCards(records, personaName)}
          ${renderTabPreservedNotice("Lore")}
        `, "fl-compact-lore");
    } else if (activeTab === "Settings") {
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
          ${renderTabPreservedNotice("Settings")}
        `, "fl-compact-settings");
    }

    return `
      <div id="${FICTIONLAB_UI_SECTION}" class="fl-scenario-view" role="region" aria-label="FictionLab scenario">
        ${header}
        ${nav}
        <div class="fl-tab-panels">
          <div class="fl-tab-panel${activeTab === "Details" ? " fl-tab-panel-active" : ""}" id="fl-panel-details">${activeTab === "Details" ? tabBody : ""}</div>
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
