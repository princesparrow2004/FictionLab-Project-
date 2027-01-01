import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { createPlaythroughStateStore } from "../playthrough-store.js";
import {
    renderScenarioViewInto,
    applyScenarioViewAction,
    parseScenarioViewEntry
} from "../index.js";
import { loadChatState, readChatState, replaceChatState } from "../runtime-contract.js";

// ---------------------------------------------------------------------------
// Minimal fake DOM subset exercised by the delegated scenario-view listener.
//
// `document`, `requestAnimationFrame` and `HTMLDialogElement.showModal` are
// unavailable under `node --test`, so this harness supplies stand-ins that
// are good enough to assert showModal() / focus / scroll / close behaviour.
// ---------------------------------------------------------------------------

let activeElement = null;

class FakeClassList {
    constructor(element) {
        this.element = element;
        this._set = new Set();
    }
    get value() { return [...this._set].join(" "); }
    contains(name) { return this._set.has(name); }
    add(...names) {
        names.forEach(name => { if (name) this._set.add(name); });
        this.element.setAttribute("class", this.value);
    }
    remove(...names) {
        names.forEach(name => this._set.delete(name));
        this.element.setAttribute("class", this.value);
    }
    toggle(name, force) {
        if (force === undefined) force = !this._set.has(name);
        force ? this.add(name) : this.remove(name);
        return force;
    }
}

const VOID_ELEMENTS = new Set(["area","base","br","col","embed","hr","img","input","link","meta","param","source","track","wbr"]);

class FakeElement {
    constructor(tag, attrs = {}, parent = null) {
        this.tagName = String(tag).toUpperCase();
        this.parentNode = parent;
        this.children = [];
        this.attributes = new Map();
        this._listeners = {};
        this.scrollTop = 0;
        this.scrollIntoViewCalls = [];
        this.showModalCalls = [];
        this.closeCalls = [];
        this.classList = new FakeClassList(this);
        for (const [key, value] of Object.entries(attrs)) this.setAttribute(key, value);
        if (this.tagName === "DIALOG") {
            this.showModal = () => { this.showModalCalls.push(true); this.open = true; };
            this.close = () => { this.closeCalls.push(true); this.open = false; this.dispatchEvent({ type: "close" }); };
        }
    }
    get open() { return this.attributes.has("open"); }
    set open(value) { value ? this.setAttribute("open", "") : this.removeAttribute("open"); }
    get tabIndex() { return Number(this.attributes.get("tabindex")) || 0; }
    set tabIndex(value) { this.setAttribute("tabindex", String(value)); }
    get dataset() {
        if (!this._dataset) {
            this._dataset = new Proxy({}, {
                get: (_, prop) => this.attributes.get(`data-${String(prop).replace(/[A-Z]/g, m => "-" + m.toLowerCase())}`) ?? undefined,
                set: (_, prop, value) => { this.setAttribute(`data-${String(prop).replace(/[A-Z]/g, m => "-" + m.toLowerCase())}`, String(value)); return true; }
            });
        }
        return this._dataset;
    }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    hasAttribute(name) { return this.attributes.has(name); }
    setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === "class") this.classList._set = new Set(String(value).split(/\s+/).filter(Boolean));
    }
    removeAttribute(name) {
        this.attributes.delete(name);
        if (name === "class") this.classList._set = new Set();
    }
    static parseSelector(selector) {
        const parts = [];
        let current = "", inQuote = false;
        for (const ch of selector) {
            if (inQuote) { current += ch; if (ch === inQuote) inQuote = false; continue; }
            if (ch === '"' || ch === "'") { inQuote = ch; current += ch; continue; }
            if (ch === ",") { parts.push(current.trim()); current = ""; continue; }
            current += ch;
        }
        if (current.trim()) parts.push(current.trim());
        return parts.filter(Boolean).map(FakeElement.parseCompound);
    }
    static parseCompound(part) {
        const result = { tag: null, id: null, classes: [], attrs: [], invalid: false };
        let rest = part;
        const m = rest.match(/^([a-zA-Z][a-zA-Z0-9]*)/);
        if (m) { result.tag = m[1].toLowerCase(); rest = rest.slice(m[0].length); }
        let mm;
        while ((mm = rest.match(/^(#[\w-]+|\.[\w-]+|\[[^\]]+\])/))) {
            const token = mm[0];
            rest = rest.slice(token.length);
            if (token.startsWith("#")) result.id = token.slice(1);
            else if (token.startsWith(".")) result.classes.push(token.slice(1));
            else {
                const spec = token.slice(1, -1);
                const am = spec.match(/^([\w:-]+)(?:=["'](.*)["'])?$/);
                if (am) result.attrs.push({ name: am[1], value: am[2] === undefined ? null : am[2], present: am[2] !== undefined || spec.indexOf("=") === -1 });
                else result.invalid = true;
            }
        }
        if (rest) result.invalid = true;
        return result;
    }
    static matches(element, part) {
        if (part.invalid) return false;
        if (part.tag && element.tagName.toLowerCase() !== part.tag) return false;
        if (part.id && element.getAttribute("id") !== part.id) return false;
        for (const c of part.classes) if (!element.classList.contains(c)) return false;
        for (const { name, value, present } of part.attrs) {
            if (value === null) {
                if (!present || !element.hasAttribute(name)) return false;
            } else if (element.getAttribute(name) !== value) return false;
        }
        return true;
    }
    // Selectors used by the listener are single compounds (ids, classes,
    // attributes, or combinations thereof), so no descendant combinator is needed.
    querySelectorAll(selector) {
        const out = [];
        const partsList = FakeElement.parseSelector(selector);
        const walk = (node) => {
            for (const child of node.children) {
                let matched = false;
                for (const part of partsList) {
                    if (FakeElement.matches(child, part)) {
                        out.push(child);
                        matched = true;
                        break;
                    }
                }
                if (!matched) walk(child);
            }
        };
        walk(this);
        return out;
    }
    querySelector(selector) {
        const result = this.querySelectorAll(selector);
        return result[0] ?? null;
    }
    closest(selector) {
        const partsList = FakeElement.parseSelector(selector);
        let node = this;
        while (node) {
            for (const part of partsList) {
                if (partsList.length === 1 && FakeElement.matches(node, part)) return node;
            }
            node = node.parentNode;
        }
        return null;
    }
    focus() { activeElement = this; }
    blur() { if (activeElement === this) activeElement = null; }
    click() { this.dispatchEvent({ type: "click", target: this }); }
    dispatchEvent(event) {
        event.target = event.target ?? this;
        let node = this;
        while (node) {
            (node._listeners[event.type] || []).forEach(fn => fn(event));
            node = node.parentNode;
        }
        return true;
    }
    scrollIntoView(options) { this.scrollIntoViewCalls.push(options); }
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    removeEventListener(type, fn) {
        const list = this._listeners[type];
        if (list) { const i = list.indexOf(fn); if (i !== -1) list.splice(i, 1); }
    }
    remove() {
        const parent = this.parentNode;
        if (!parent) return;
        const siblings = parent.children;
        const index = siblings.indexOf(this);
        if (index === -1) return;
        siblings.splice(index, 1);
        this.parentNode = null;
        // Keep `innerHTML` in sync with the live tree: drop the inserted HTML
        // chunk that this element came from.
        if (parent._entries) {
            for (let i = 0; i < parent._entries.length; i++) {
                if (parent._entries[i].elements.includes(this)) {
                    parent._entries.splice(i, 1);
                    break;
                }
            }
        }
    }
}

const HTML_ATTR_RE = /([\w:-]+)(?:\s*=\s*"([^"]*)")?/g;

function parseHTML(html, parent) {
    let i = 0;
    const stack = [parent];
    while (i < html.length) {
        const lt = html.indexOf("<", i);
        if (lt === -1) break;
        if (lt > i) { i = lt; continue; } // skip text runs
        const gt = html.indexOf(">", lt);
        if (gt === -1) break;
        const raw = html.slice(lt + 1, gt);
        i = gt + 1;
        const trimmed = raw.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith("/")) { if (stack.length > 1) stack.pop(); continue; }
        if (trimmed.startsWith("!--")) continue;
        const tagM = trimmed.match(/^([a-zA-Z][a-zA-Z0-9]*)\b/);
        if (!tagM) continue;
        const tag = tagM[1].toLowerCase();
        const selfClose = VOID_ELEMENTS.has(tag) || trimmed.endsWith("/");
        const remainder = trimmed.slice(tagM[0].length);
        const attrs = {};
        for (const m of remainder.matchAll(HTML_ATTR_RE)) {
            if (!m[1]) continue;
            attrs[m[1]] = m[2] === undefined ? "" : m[2];
        }
        const element = new FakeElement(tag, attrs, stack[stack.length - 1]);
        stack[stack.length - 1].children.push(element);
        if (!selfClose) stack.push(element);
    }
}

function createContainer() {
    const entries = []; // { html, elements: FakeElement[] } - inserted HTML chunks
    const container = new FakeElement("div", {}, null);
    container.scrollTop = 0;
    container._listener = null;
    container._entries = entries;
    container.addEventListener = (type, fn) => { if (type === "click") container._listener = fn; };
    container.insertAdjacentHTML = (where, html) => {
        const buffer = new FakeElement("div", {}, null);
        parseHTML(html, buffer);
        const elements = buffer.children.slice();
        elements.forEach(el => { el.parentNode = container; });
        const entry = { html, elements };
        if (where === "afterbegin") {
            entries.unshift(entry);
            container.children = [...elements, ...container.children];
        } else {
            entries.push(entry);
            container.children.push(...elements);
        }
    };
    Object.defineProperty(container, "innerHTML", {
        get() { return entries.map(entry => entry.html).join(""); },
        set(value) {
            entries.length = 0;
            container.children = [];
            parseHTML(value, container);
            entries.push({ html: value, elements: container.children.slice() });
        },
        configurable: true
    });
    return container;
}

function fakeTarget(attrs) {
    return {
        // Stand-in for a DOM element's focus() (real buttons implement it).
        focus() { activeElement = this; },
        closest(sel) {
            const name = sel.slice(6, -1); // [data-x] -> x
            return name in attrs ? this : null;
        },
        getAttribute(name) {
            const dataName = name.startsWith("data-") ? name.slice(5) : name;
            return dataName in attrs ? attrs[dataName] : null;
        }
    };
}

function click(container, target) {
    const eventTarget = target && typeof target.closest === "function" ? target : fakeTarget(target);
    return container._listener({ target: eventTarget });
}

// ---------------------------------------------------------------------------
// Test-only FormData shim.
//
// `new FormData(form)` cannot consume fake form elements under `node --test`.
// This shim is installed for the file and only takes effect when a test sets
// `formDataOverride` around a save click; it restores to native behaviour
// (empty values) otherwise, which no other test in this file relies on.
//
const NativeFormData = globalThis.FormData;
let formDataOverride = null;
globalThis.FormData = class TestFormData {
    constructor() { this._values = formDataOverride ? { ...formDataOverride } : {}; }
    get(name) { return Object.prototype.hasOwnProperty.call(this._values, name) ? this._values[name] : null; }
};

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BLUEPRINT = {
    id: "scenario-ui-actions",
    sourceFingerprint: "fp-ui-actions",
    lorePieces: [
        { id: "rec-1", type: "character", title: "Seraphine", description: "Fourth-year Lunar Hall.", content: "Seraphine content body.", triggers: [], linkedPieces: [], weight: 1, pinned: false, hidden: false, smartActivation: true, color: null, traits: [], isPlayable: false, imageUrl: "", avatar: "", image: "", avatarURL: "" },
        { id: "rec-2", type: "lore", title: "Rule of Three", description: "", content: "rule content body", triggers: [], linkedPieces: ["rec-1"], weight: 3, pinned: true, hidden: false, smartActivation: true, color: null, traits: [], isPlayable: false, imageUrl: "", avatar: "", image: "", avatarURL: "" },
        { id: "rec-3", type: "intimacy", title: "Intimacy with Seraphine", description: "", content: "intimacy content body", triggers: [], linkedPieces: [], weight: 0, pinned: false, hidden: false, smartActivation: true, color: null, traits: [], isPlayable: false, imageUrl: "", avatar: "", image: "", avatarURL: "" }
    ]
};

const LINK_BLUEPRINT = {
    id: "scenario-ui-link",
    sourceFingerprint: "fp-ui-link",
    lorePieces: [
        { id: "c-1", type: "character", title: "Seraphine", description: "A character.", content: "hero content", triggers: [], linkedPieces: ["int-1"], weight: 1, pinned: false, hidden: false, smartActivation: true, imageUrl: "", avatar: "", image: "", avatarURL: "" },
        { id: "int-1", type: "intimacy", title: "Intimacy with Seraphine", description: "", content: "intimacy content body", triggers: [], linkedPieces: [], weight: 0, pinned: false, hidden: false, smartActivation: true, imageUrl: "", avatar: "", image: "", avatarURL: "" },
        { id: "l-1", type: "lore", title: "Separate lore", description: "", content: "lore content", triggers: [], linkedPieces: [], weight: 0, pinned: false, hidden: false, smartActivation: true, imageUrl: "", avatar: "", image: "", avatarURL: "" }
    ]
};

function bigBlueprint(count = 276) {
    const records = [];
    for (let i = 0; i < count; i++) {
        records.push({
            id: `big-${i}`, type: i % 2 === 0 ? "lore" : "item", title: `Record ${i}`,
            source: { description: `description ${i}`, content: `content ${i}`, triggers: [], linkedPieces: [], weight: 0, pinned: false, hidden: false, smartActivation: true, imageUrl: "", avatar: "", image: "", avatarURL: "" }
        });
    }
    return { id: "scenario-ui-big", sourceFingerprint: "fp-ui-big", lorePieces: records };
}

function contextFor(chatId) {
    return {
        chatId: chatId || "chat-ui-actions",
        characterId: "ch-1",
        characters: { "ch-1": { avatar: "av.png" } },
        chatMetadata: {}
    };
}

async function loadState(context, blueprint, store) {
    await loadChatState(context, blueprint, { store });
    const state = readChatState(context);
    assert.ok(state, "playthrough state loaded for the test chat");
    return state;
}

function commitWith(store) {
    return async (context, source, next) => replaceChatState(context, source, next, { store });
}

function tabOf(name) { return { "fl-tab": name }; }
function actionOf(action, recordId) { return { "fl-action": action, ...(recordId ? { "fl-record-id": recordId } : {}) }; }

// ---------------------------------------------------------------------------
// Rendering / content-source policy
// ---------------------------------------------------------------------------

test("fictionlab.ui.actions initial view renders structured content, not snapshots", async () => {
    const context = contextFor("chat-actions-render");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    const html = container.innerHTML;
    assert.ok(html.includes("Seraphine"), "character record rendered from structured data");
    assert.ok(html.includes("fl-panel-details"), "Details panel rendered");
    assert.ok(!html.includes("fl-tab-images"), "no image catalogue rendered in tabs");
    assert.ok(!html.includes("Home Page"), "no full-page capture chrome rendered");
    assert.ok(html.includes("preserved, not rendered"), "snapshot preserved-not-rendered notice shown");
});

test("fictionlab.ui.actions tab navigation is an independent path", async () => {
    const context = contextFor("chat-actions-tab");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));
    const html = container.innerHTML;
    assert.ok(html.includes("fl-lore-card"), "lore cards rendered after tab switch");
    assert.ok(html.includes("Rule of Three"), "lore record rendered on Lore tab");
    assert.ok(html.includes("Seraphine content body"), "record content rendered");
    assert.ok(!html.includes("Characters ("), "Details gallery content replaced by Lore");
});

// ---------------------------------------------------------------------------
// Entry editor: native modal placement, focus and scroll behaviour
// ---------------------------------------------------------------------------

test("fictionlab.ui.actions add entry opens the viewport-centred editor via showModal()", async () => {
    const context = contextFor("chat-actions-add");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));
    const addButton = fakeTarget({ "fl-action": "add-entry" });
    await click(container, addButton);
    const html = container.innerHTML;
    assert.ok(html.includes('id="fl-entry-editor"'), "editor dialog inserted");
    assert.ok(html.includes('id="fl-edit-title"'), "title field present");
    assert.ok(html.includes('data-fl-action="save-add"'), "save-add action present");
    const editor = container.querySelector("#fl-entry-editor");
    assert.ok(editor, "editor element mounted in the container");
    assert.equal(editor.showModalCalls.length, 1, "editor opened with showModal() (viewport centred)");
    const title = editor.querySelector("#fl-edit-title");
    assert.ok(title, "title field mounted");
    assert.equal(activeElement, title, "keyboard focus moves into the editor at the title field");
    assert.ok(container.classList.contains("fl-scroll-lock"), "background scrolling is locked while the editor is open");
});

test("fictionlab.ui.actions edit entry opens the same viewport-centred editor via showModal()", async () => {
    const context = contextFor("chat-actions-edit");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));
    await click(container, actionOf("edit-entry", "rec-2"));
    const html = container.innerHTML;
    assert.ok(html.includes('id="fl-entry-editor"'), "edit editor inserted");
    assert.ok(html.includes("Rule of Three"), "edit editor prefilled with record title");
    assert.ok(html.includes("rule content body"), "edit editor prefilled with content");
    assert.ok(html.includes('data-fl-action="save-edit"'), "save-edit action present");
    assert.ok(html.includes('data-fl-record-id="rec-2"'), "edit targets rec-2");
    assert.ok(html.includes("readonly"), "ID field readonly in edit mode");
    const editor = container.querySelector("#fl-entry-editor");
    assert.ok(editor, "edit editor element mounted");
    assert.equal(editor.showModalCalls.length, 1, "edit editor opened with showModal()");
    assert.equal(activeElement, editor.querySelector("#fl-edit-title"), "title field focused for edit");
});

test("fictionlab.ui.actions Escape closes the editor and restores focus and scroll", async () => {
    const context = contextFor("chat-actions-escape");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));
    container.scrollTop = 42;
    const addButton = fakeTarget({ "fl-action": "add-entry" });
    await click(container, addButton);
    const editor = container.querySelector("#fl-entry-editor");
    assert.equal(activeElement, editor.querySelector("#fl-edit-title"), "title field focused while open");
    assert.equal(container.scrollTop, 42, "scroll position captured on open");
    // Escape maps to the native dialog close action.
    editor.close();
    assert.equal(editor.closeCalls.length, 1, "dialog closed");
    assert.equal(activeElement, addButton, "focus restored to the Add Entry button");
    assert.equal(container.scrollTop, 42, "scroll position restored on close");
    assert.ok(!container.classList.contains("fl-scroll-lock"), "background scrolling unlocked on close");
    assert.equal(container.querySelector("#fl-entry-editor"), null, "editor removed from the DOM");
});

test("fictionlab.ui.actions close button closes the editor and restores focus and scroll", async () => {
    const context = contextFor("chat-actions-close-btn");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));
    container.scrollTop = 42;
    const addButton = fakeTarget({ "fl-action": "add-entry" });
    await click(container, addButton);
    const editor = container.querySelector("#fl-entry-editor");
    const closeButton = editor.querySelector('[data-fl-action="close-editor"]');
    assert.ok(closeButton, "accessible close button present");
    await click(container, closeButton);
    assert.equal(editor.closeCalls.length, 1, "dialog closed via the close button");
    assert.equal(activeElement, addButton, "focus restored to the Add Entry button");
    assert.equal(container.scrollTop, 42, "scroll position restored on close");
    assert.ok(!container.classList.contains("fl-scroll-lock"), "background scrolling unlocked on close");
    assert.equal(container.querySelector("#fl-entry-editor"), null, "editor removed from the DOM");
});

test("fictionlab.ui.actions backdrop dismissal closes the editor", async () => {
    const context = contextFor("chat-actions-backdrop");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));
    const addButton = fakeTarget({ "fl-action": "add-entry" });
    await click(container, addButton);
    const editor = container.querySelector("#fl-entry-editor");
    const backdrop = editor.querySelector(".fl-modal-backdrop");
    assert.ok(backdrop, "backdrop element present");
    backdrop.click();
    assert.equal(editor.closeCalls.length, 1, "dialog closed on backdrop click");
    assert.equal(activeElement, addButton, "focus restored to the Add Entry button");
    assert.equal(container.querySelector("#fl-entry-editor"), null, "editor removed from the DOM");
});

test("fictionlab.ui.actions prevents duplicate editor dialogs", async () => {
    const context = contextFor("chat-actions-dup");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));
    const addButton = fakeTarget({ "fl-action": "add-entry" });
    await click(container, addButton);
    await click(container, addButton); // second click while the editor is open
    const editors = container.querySelectorAll("#fl-entry-editor");
    assert.equal(editors.length, 1, "only one editor dialog exists");
    assert.equal(editors[0].showModalCalls.length, 1, "showModal invoked exactly once");
});

test("fictionlab.ui.actions preserves scroll position when saving and re-rendering", async () => {
    const context = contextFor("chat-actions-save-scroll");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));
    container.scrollTop = 123;
    const addButton = fakeTarget({ "fl-action": "add-entry" });
    await click(container, addButton);
    container.scrollTop = 999; // simulate a scrolled position while the editor is open
    formDataOverride = {
        "fl-edit-id": "", "fl-edit-title": "Saved Entry", "fl-edit-type": "lore",
        "fl-edit-description": "A saved entry.", "fl-edit-content": "Saved content.",
        "fl-edit-triggers": "", "fl-edit-weight": "0", "fl-edit-image-url": "",
        "fl-edit-linked-pieces": "", "fl-edit-pinned": null, "fl-edit-hidden": null, "fl-edit-smart": "on"
    };
    try {
        await click(container, fakeTarget({ "fl-action": "save-add" }));
    } finally {
        formDataOverride = null;
    }
    const state = readChatState(context);
    assert.equal(state.scenarioEdits.added.length, 1, "record persisted through the save path");
    assert.equal(state.scenarioEdits.added[0].title, "Saved Entry", "persisted record has the submitted title");
    assert.equal(container.scrollTop, 999, "scroll position preserved across the save re-render");
    assert.equal(container.querySelector("#fl-entry-editor"), null, "editor replaced by the fresh view");
    assert.ok(container.innerHTML.includes("Saved Entry"), "saved record visible after re-render");
});

test("fictionlab.ui.actions editor opens viewport-centred via showModal() with a large fixture (>= 275 records)", async () => {
    const context = contextFor("chat-actions-big");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    const big = bigBlueprint(276);
    await loadState(context, big, store);
    const container = createContainer();
    await renderScenarioViewInto(container, big, context, store);
    await click(container, tabOf("Lore"));
    assert.ok(container.querySelectorAll(".fl-lore-card").length >= 275, "large fixture rendered");
    const addButton = fakeTarget({ "fl-action": "add-entry" });
    await click(container, addButton);
    const editor = container.querySelector("#fl-entry-editor");
    assert.ok(editor, "editor mounted beside a long record list");
    assert.equal(editor.showModalCalls.length, 1, "showModal used regardless of scenario-list height");
    assert.equal(activeElement, editor.querySelector("#fl-edit-title"), "title field focused with a large fixture");
    assert.ok(container.classList.contains("fl-scroll-lock"), "background scrolling locked with a large fixture");
});

// ---------------------------------------------------------------------------
// Linked-record navigation
// ---------------------------------------------------------------------------

test("fictionlab.ui.actions linked-piece navigation opens Lore tab and record", async () => {
    const context = contextFor("chat-actions-link");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, LINK_BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, LINK_BLUEPRINT, context, store);

    await click(container, { "fl-link-record-id": "int-1" });
    const html = container.innerHTML;
    assert.ok(html.includes("fl-lore-card"), "navigation opened the Lore tab");
    assert.ok(html.includes("Intimacy with Seraphine"), "linked record rendered");
    assert.ok(!html.includes("Characters ("), "Details gallery content replaced by Lore");
    // The linked record's category accordion is opened explicitly.
    const categories = container.querySelectorAll(".fl-lore-category");
    const intimacy = categories.find(cat => cat.querySelector('.fl-lore-card[data-fl-record-id="int-1"]'));
    assert.ok(intimacy, "INTIMACY category rendered");
    assert.ok(intimacy.open || intimacy.hasAttribute("open"), "INTIMACY accordion opened by the navigation");
    // The target card is visible and focused.
    const target = container.querySelector('.fl-lore-card[data-fl-record-id="int-1"]');
    assert.ok(target, "target card located by exact data-fl-record-id");
    assert.ok(target.scrollIntoViewCalls.length > 0, "target scrolled into view");
    assert.equal(activeElement, target, "target card receives keyboard focus");
    // The active scenario and chat binding are preserved (no state committed).
    const state = readChatState(context);
    assert.equal(state.scenarioEdits.added.length, 0, "navigation commits no scenario edits");
    assert.equal(state.scenarioEdits.deleted.length, 0, "navigation deletes nothing");
});

test("fictionlab.ui.actions linked navigation rejects missing ids without changing the view", async () => {
    const context = contextFor("chat-actions-link-missing");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, LINK_BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, LINK_BLUEPRINT, context, store);
    await click(container, tabOf("Details")); // reset tab state leaked by earlier tests

    await click(container, { "fl-link-record-id": "ghost-99" });
    const html = container.innerHTML;
    assert.ok(html.includes("Characters ("), "still on the Details tab for a missing id");
    assert.ok(!html.includes("fl-lore-card"), "no Lore render for a missing id");
});

test("fictionlab.ui.actions linked navigation rejects deleted records without changing the view", async () => {
    const context = contextFor("chat-actions-link-deleted");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, LINK_BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, LINK_BLUEPRINT, context, store);
    await click(container, tabOf("Details")); // reset tab state leaked by earlier tests

    await applyScenarioViewAction({ context, source: LINK_BLUEPRINT, action: "delete", recordId: "int-1", commitState: commitWith(store) });
    assert.equal(readChatState(context).scenarioEdits.deleted.length, 1, "int-1 deleted");
    await click(container, { "fl-link-record-id": "int-1" });
    const html = container.innerHTML;
    assert.ok(html.includes("Characters ("), "still on the Details tab for a deleted id");
    assert.ok(!html.includes("fl-lore-card"), "no Lore render for a deleted id");
});

test("fictionlab.ui.actions linked navigation is stable across repeated clicks and re-renders", async () => {
    const context = contextFor("chat-actions-link-stable");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, LINK_BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, LINK_BLUEPRINT, context, store);

    await click(container, { "fl-link-record-id": "int-1" });
    let target = container.querySelector('.fl-lore-card[data-fl-record-id="int-1"]');
    assert.ok(target, "target located on first click");
    assert.equal(activeElement, target, "target focused on first click");

    // Re-render via a tab switch, then navigate again.
    await click(container, tabOf("Story"));
    assert.ok(container.innerHTML.includes("fl-panel-story"), "story tab rendered after switch");
    await click(container, { "fl-link-record-id": "int-1" });
    assert.ok(container.innerHTML.includes("fl-lore-card"), "second click re-opens the Lore tab");
    target = container.querySelector('.fl-lore-card[data-fl-record-id="int-1"]');
    assert.ok(target, "target located after re-render");
    assert.equal(activeElement, target, "target focused after re-render");
    const intimacy = container.querySelectorAll(".fl-lore-category").find(cat => cat.querySelector('.fl-lore-card[data-fl-record-id="int-1"]'));
    assert.ok(intimacy && (intimacy.open || intimacy.hasAttribute("open")), "INTIMACY accordion open after re-render");
    // Exactly one delegated listener owns the container.
    assert.equal(container.dataset.flScenarioViewWired, "true");
});

// ---------------------------------------------------------------------------
// Existing mutation tests (unchanged behaviour, new harness)
// ---------------------------------------------------------------------------

test("fictionlab.ui.actions save-add persists a new record and re-renders fresh", async () => {
    const context = contextFor("chat-actions-save-add");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));

    const entry = parseScenarioViewEntry({
        get: name => ({
            "fl-edit-id": "", "fl-edit-title": "New Lore Entry", "fl-edit-type": "lore",
            "fl-edit-description": "A new entry.", "fl-edit-content": "New content body.",
            "fl-edit-triggers": "new-trigger", "fl-edit-weight": "5",
            "fl-edit-image-url": "", "fl-edit-linked-pieces": "",
            "fl-edit-pinned": null, "fl-edit-hidden": null, "fl-edit-smart": "on"
        }[name] ?? null)
    });
    assert.equal(entry.title, "New Lore Entry");
    assert.equal(entry.triggers[0], "new-trigger");
    assert.equal(entry.weight, 5);
    assert.equal(entry.smartActivation, true);

    await applyScenarioViewAction({ context, source: BLUEPRINT, action: "save-add", entry, commitState: commitWith(store) });
    const state = readChatState(context);
    const added = state.scenarioEdits.added;
    assert.equal(added.length, 1, "one record added to per-chat edits");
    assert.equal(added[0].title, "New Lore Entry");
    assert.equal(added[0].type, "lore");
    assert.ok(added[0].id, "new record generated a stable ID");

    // Re-render from fresh persisted state: the new record is visible.
    const container2 = createContainer();
    await renderScenarioViewInto(container2, BLUEPRINT, context, store);
    assert.ok(container2.innerHTML.includes("New Lore Entry"), "added record visible after fresh render");
    const cardCount = (container2.innerHTML.match(/<article class="fl-lore-card" data-fl-record-id=/g) || []).length;
    assert.equal(cardCount, 4, "all 4 records rendered once (3 source + 1 added)");
});

test("fictionlab.ui.actions edit entry opens prefilled editor and save-edit persists", async () => {
    const context = contextFor("chat-actions-edit-persist");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));

    await click(container, actionOf("edit-entry", "rec-2"));
    let html = container.innerHTML;
    assert.ok(html.includes('id="fl-entry-editor"'), "edit editor inserted");
    assert.ok(html.includes("Rule of Three"), "edit editor prefilled with record title");
    assert.ok(html.includes("rule content body"), "edit editor prefilled with content");
    assert.ok(html.includes('data-fl-action="save-edit"'), "save-edit action present");
    assert.ok(html.includes('data-fl-record-id="rec-2"'), "edit targets rec-2");
    assert.ok(html.includes("readonly"), "ID field readonly in edit mode");

    const entry = parseScenarioViewEntry({
        get: name => ({
            "fl-edit-id": "rec-2", "fl-edit-title": "Renamed Rule", "fl-edit-type": "lore",
            "fl-edit-description": "", "fl-edit-content": "Updated rule content.",
            "fl-edit-triggers": "", "fl-edit-weight": "9",
            "fl-edit-image-url": "", "fl-edit-linked-pieces": "",
            "fl-edit-pinned": null, "fl-edit-hidden": null, "fl-edit-smart": "on"
        }[name] ?? null)
    });
    await applyScenarioViewAction({ context, source: BLUEPRINT, action: "save-edit", recordId: "rec-2", entry, commitState: commitWith(store) });
    const state = readChatState(context);
    const override = state.scenarioEdits.overrides["rec-2"];
    assert.ok(override, "override created for rec-2");
    assert.equal(override.title, "Renamed Rule", "edit persisted to the correct record");
    assert.equal(override.weight, 9, "weight persisted");

    const container2 = createContainer();
    await renderScenarioViewInto(container2, BLUEPRINT, context, store);
    html = container2.innerHTML;
    assert.ok(html.includes("Renamed Rule"), "renamed title visible after fresh render");
    assert.ok(!html.includes("Rule of Three"), "old title no longer rendered");
});

test("fictionlab.ui.actions toggle pin, hide and smart activation persist", async () => {
    const context = contextFor("chat-actions-toggle");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));

    await click(container, actionOf("toggle-pin", "rec-1"));
    await click(container, actionOf("toggle-hide", "rec-1"));
    await click(container, actionOf("toggle-smart", "rec-1"));

    const state = readChatState(context);
    const overrides = state.scenarioEdits.overrides["rec-1"];
    assert.equal(overrides.pinned, true, "pin persisted");
    assert.equal(overrides.hidden, true, "hide persisted");
    assert.equal(overrides.smartActivation, false, "smart activation off persisted");

    await click(container, actionOf("toggle-pin", "rec-1"));
    await click(container, actionOf("toggle-smart", "rec-1"));
    const state2 = readChatState(context);
    assert.equal(state2.scenarioEdits.overrides["rec-1"].pinned, false, "unpin persisted");
    assert.equal(state2.scenarioEdits.overrides["rec-1"].smartActivation, true, "smart on persisted");

    const container2 = createContainer();
    await renderScenarioViewInto(container2, BLUEPRINT, context, store);
    assert.ok(container2.innerHTML.includes("Seraphine"), "record still visible after toggles");
});

test("fictionlab.ui.actions bulk actions affect only intended records", async () => {
    const context = contextFor("chat-actions-bulk");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Settings"));

    await click(container, actionOf("bulk-pin"));
    const state = readChatState(context);
    const ids = Object.keys(state.scenarioEdits.overrides);
    assert.equal(ids.length, 3, "bulk pin touched all 3 records");
    for (const id of ids) assert.equal(state.scenarioEdits.overrides[id].pinned, true, `${id} pinned`);

    await click(container, actionOf("bulk-unpin"));
    const state2 = readChatState(context);
    for (const id of Object.keys(state2.scenarioEdits.overrides)) {
        assert.equal(state2.scenarioEdits.overrides[id].pinned, false, `${id} unpinned`);
    }
});

test("fictionlab.ui.actions delete opens confirmation and execute-delete deletes only the selected record", async () => {
    const context = contextFor("chat-actions-delete");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));

    await click(container, actionOf("delete-entry", "rec-3"));
    let html = container.innerHTML;
    assert.ok(html.includes('id="fl-delete-confirm"'), "delete confirmation inserted");
    assert.ok(html.includes("Intimacy with Seraphine"), "confirm names the target");
    assert.ok(html.includes('data-fl-action="execute-delete"'), "execute delete action present");
    assert.ok(html.includes('data-fl-record-id="rec-3"'), "execute delete targets rec-3");
    assert.ok(html.includes('data-fl-action="cancel-delete"'), "cancel delete present");

    await click(container, actionOf("cancel-delete"));
    html = container.innerHTML;
    assert.ok(!html.includes('id="fl-delete-confirm"'), "confirmation removed on cancel");
    assert.equal(readChatState(context).scenarioEdits.deleted.length, 0, "no deletion on cancel");

    await click(container, actionOf("delete-entry", "rec-3"));
    await click(container, actionOf("execute-delete", "rec-3"));
    const deleted = readChatState(context).scenarioEdits.deleted;
    assert.deepEqual(deleted, ["rec-3"], "only rec-3 deleted");

    const container2 = createContainer();
    await renderScenarioViewInto(container2, BLUEPRINT, context, store);
    html = container2.innerHTML;
    assert.ok(html.includes("Seraphine"), "other records remain");
    assert.ok(html.includes("Rule of Three"), "other records remain");
    assert.ok(!html.includes("Intimacy with Seraphine"), "deleted record no longer rendered");
    const cardCount = (html.match(/<article class="fl-lore-card" data-fl-record-id=/g) || []).length;
    assert.equal(cardCount, 2, "only the remaining records render");
});

test("fictionlab.ui.actions persistence failure is visible and does not report success", async () => {
    const context = contextFor("chat-actions-fail");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const failing = async () => { throw new Error("IndexedDB quota exceeded"); };
    const entry = parseScenarioViewEntry({
        get: name => ({
            "fl-edit-id": "", "fl-edit-title": "Should Not Persist", "fl-edit-type": "lore",
            "fl-edit-description": "", "fl-edit-content": "", "fl-edit-triggers": "",
            "fl-edit-weight": "0", "fl-edit-image-url": "", "fl-edit-linked-pieces": "",
            "fl-edit-pinned": null, "fl-edit-hidden": null, "fl-edit-smart": "on"
        }[name] ?? null)
    });
    await assert.rejects(
        applyScenarioViewAction({ context, source: BLUEPRINT, action: "save-add", entry, commitState: failing }),
        /IndexedDB quota exceeded/,
        "persistence failure propagates instead of reporting success"
    );
    const state = readChatState(context);
    assert.equal(state.scenarioEdits.added.length, 0, "no record added after failed persistence");
});

test("fictionlab.ui.actions listener error path renders visible feedback", async () => {
    const context = contextFor("chat-actions-error");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, BLUEPRINT, store);
    const container = createContainer();
    await renderScenarioViewInto(container, BLUEPRINT, context, store);
    await click(container, tabOf("Lore"));
    // Toggling an unknown record fails validation; the listener surfaces an
    // inline error instead of silently failing.
    await click(container, actionOf("toggle-pin", "rec-does-not-exist"));
    const html = container.innerHTML;
    assert.ok(html.includes("fl-error-state"), "visible error feedback rendered");
    assert.ok(html.includes("Unknown record ID"), "error message shown");
    // State is unchanged by the failed action.
    assert.equal(readChatState(context).scenarioEdits.overrides["rec-does-not-exist"], undefined);
});

// ---------------------------------------------------------------------------
// Form parsing helper
// ---------------------------------------------------------------------------

test("fictionlab.ui.actions parseScenarioViewEntry maps form fields", () => {
    const values = {
        "fl-edit-id": "rec-9", "fl-edit-title": "T", "fl-edit-type": "monster",
        "fl-edit-description": "d", "fl-edit-content": "c", "fl-edit-triggers": "a, b; c",
        "fl-edit-weight": "-7", "fl-edit-image-url": "assets/m.png",
        "fl-edit-linked-pieces": "rec-1, rec-2",
        "fl-edit-pinned": "on", "fl-edit-hidden": "on", "fl-edit-smart": "off"
    };
    const entry = parseScenarioViewEntry({ get: name => values[name] ?? null }, true);
    assert.deepEqual(entry, {
        id: "rec-9", title: "T", type: "monster", description: "d", content: "c",
        triggers: ["a", "b", "c"], weight: -7, pinned: true, hidden: true,
        smartActivation: false, imageUrl: "assets/m.png", linkedPieces: ["rec-1", "rec-2"]
    });
});

test("fictionlab.ui.actions save-add passes the id through for the state layer to generate", () => {
    const entry = parseScenarioViewEntry({
        get: name => ({
            "fl-edit-id": "", "fl-edit-title": "Auto ID", "fl-edit-type": "lore",
            "fl-edit-description": "", "fl-edit-content": "", "fl-edit-triggers": "",
            "fl-edit-weight": "0", "fl-edit-image-url": "", "fl-edit-linked-pieces": "",
            "fl-edit-pinned": null, "fl-edit-hidden": null, "fl-edit-smart": "on"
        }[name] ?? null)
    });
    assert.equal(entry.id, undefined, "id is passed through undefined; the state layer generates it");
});
