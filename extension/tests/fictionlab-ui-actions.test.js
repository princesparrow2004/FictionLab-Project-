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

const BLUEPRINT = {
    id: "scenario-ui-actions",
    sourceFingerprint: "fp-ui-actions",
    lorePieces: [
        { id: "rec-1", type: "character", title: "Seraphine", description: "Fourth-year Lunar Hall.", content: "Seraphine content body.", triggers: [], linkedPieces: [], weight: 1, pinned: false, hidden: false, smartActivation: true, color: null, traits: [], isPlayable: false, imageUrl: "", avatar: "", image: "", avatarURL: "" },
        { id: "rec-2", type: "lore", title: "Rule of Three", description: "", content: "rule content body", triggers: [], linkedPieces: ["rec-1"], weight: 3, pinned: true, hidden: false, smartActivation: true, color: null, traits: [], isPlayable: false, imageUrl: "", avatar: "", image: "", avatarURL: "" },
        { id: "rec-3", type: "intimacy", title: "Intimacy with Seraphine", description: "", content: "intimacy content body", triggers: [], linkedPieces: [], weight: 0, pinned: false, hidden: false, smartActivation: true, color: null, traits: [], isPlayable: false, imageUrl: "", avatar: "", image: "", avatarURL: "" }
    ]
};

function contextFor(chatId) {
    return {
        chatId: chatId || "chat-ui-actions",
        characterId: "ch-1",
        characters: { "ch-1": { avatar: "av.png" } },
        chatMetadata: {}
    };
}

async function loadState(context, store) {
    await loadChatState(context, BLUEPRINT, { store });
    const state = readChatState(context);
    assert.ok(state, "playthrough state loaded for the test chat");
    return state;
}

function commitWith(store) {
    return async (context, source, next) => replaceChatState(context, source, next, { store });
}

function createContainer() {
    const chunks = [];
    return {
        dataset: {},
        _listener: null,
        addEventListener(type, fn) {
            if (type === "click") this._listener = fn;
        },
        querySelector(sel) {
            const marker = {
                "#fl-entry-editor": 'id="fl-entry-editor"',
                "#fl-delete-confirm": 'id="fl-delete-confirm"',
                ".fl-modal-backdrop": "fl-modal-backdrop",
                ".fl-modal-panel": "fl-modal-panel"
            }[sel];
            if (!marker) return null;
            const index = chunks.findLastIndex(chunk => chunk.includes(marker));
            if (index === -1) return null;
            return { remove: () => { chunks.splice(index, 1); } };
        },
        querySelectorAll() { return []; },
        insertAdjacentHTML(where, html) {
            if (where === "beforeend") chunks.push(html);
            else if (where === "afterbegin") chunks.unshift(html);
        },
        get innerHTML() { return chunks.join(""); },
        set innerHTML(value) { chunks.splice(0, chunks.length, value); }
    };
}

function fakeTarget(attrs) {
    return {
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

function click(container, attrs) {
    return container._listener({ target: fakeTarget(attrs) });
}

async function render(container, context, store) {
    renderScenarioViewInto(container, BLUEPRINT, context, store);
}

function tabOf(name) { return { "fl-tab": name }; }
function actionOf(action, recordId) { return { "fl-action": action, ...(recordId ? { "fl-record-id": recordId } : {}) }; }

// ---------------------------------------------------------------------------
// Rendering / content-source policy
// ---------------------------------------------------------------------------

test("fictionlab.ui.actions initial view renders structured content, not snapshots", async () => {
    const context = contextFor("chat-actions-render");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, store);
    const container = createContainer();
    await render(container, context, store);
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
    await loadState(context, store);
    const container = createContainer();
    await render(container, context, store);
    await click(container, tabOf("Lore"));
    const html = container.innerHTML;
    assert.ok(html.includes("fl-lore-card"), "lore cards rendered after tab switch");
    assert.ok(html.includes("Rule of Three"), "lore record rendered on Lore tab");
    assert.ok(html.includes("Seraphine content body"), "record content rendered");
    assert.ok(!html.includes("Characters ("), "Details gallery content replaced by Lore");
});

test("fictionlab.ui.actions add entry opens the editor", async () => {
    const context = contextFor("chat-actions-add");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, store);
    const container = createContainer();
    await render(container, context, store);
    await click(container, tabOf("Lore"));
    await click(container, actionOf("add-entry"));
    const html = container.innerHTML;
    assert.ok(html.includes("id=\"fl-entry-editor\""), "editor dialog inserted");
    assert.ok(html.includes("id=\"fl-edit-title\""), "title field present");
    assert.ok(html.includes('data-fl-action="save-add"'), "save-add action present");
});

test("fictionlab.ui.actions save-add persists a new record and re-renders fresh", async () => {
    const context = contextFor("chat-actions-save-add");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, store);
    const container = createContainer();
    await render(container, context, store);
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
    await render(container2, context, store);
    assert.ok(container2.innerHTML.includes("New Lore Entry"), "added record visible after fresh render");
    const cardCount = (container2.innerHTML.match(/<article class="fl-lore-card" data-fl-record-id=/g) || []).length;
    assert.equal(cardCount, 4, "all 4 records rendered once (3 source + 1 added)");
});

test("fictionlab.ui.actions edit entry opens prefilled editor and save-edit persists", async () => {
    const context = contextFor("chat-actions-edit");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, store);
    const container = createContainer();
    await render(container, context, store);
    await click(container, tabOf("Lore"));

    await click(container, actionOf("edit-entry", "rec-2"));
    let html = container.innerHTML;
    assert.ok(html.includes("id=\"fl-entry-editor\""), "edit editor inserted");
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
    await render(container2, context, store);
    html = container2.innerHTML;
    assert.ok(html.includes("Renamed Rule"), "renamed title visible after fresh render");
    assert.ok(!html.includes("Rule of Three"), "old title no longer rendered");
});

test("fictionlab.ui.actions toggle pin, hide and smart activation persist", async () => {
    const context = contextFor("chat-actions-toggle");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, store);
    const container = createContainer();
    await render(container, context, store);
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
    await render(container2, context, store);
    assert.ok(container2.innerHTML.includes("Seraphine"), "record still visible after toggles");
});

test("fictionlab.ui.actions bulk actions affect only intended records", async () => {
    const context = contextFor("chat-actions-bulk");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, store);
    const container = createContainer();
    await render(container, context, store);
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
    await loadState(context, store);
    const container = createContainer();
    await render(container, context, store);
    await click(container, tabOf("Lore"));

    await click(container, actionOf("delete-entry", "rec-3"));
    let html = container.innerHTML;
    assert.ok(html.includes("id=\"fl-delete-confirm\""), "delete confirmation inserted");
    assert.ok(html.includes("Intimacy with Seraphine"), "confirm names the target");
    assert.ok(html.includes('data-fl-action="execute-delete"'), "execute delete action present");
    assert.ok(html.includes('data-fl-record-id="rec-3"'), "execute delete targets rec-3");
    assert.ok(html.includes('data-fl-action="cancel-delete"'), "cancel delete present");

    await click(container, actionOf("cancel-delete"));
    html = container.innerHTML;
    assert.ok(!html.includes("id=\"fl-delete-confirm\""), "confirmation removed on cancel");
    assert.equal(readChatState(context).scenarioEdits.deleted.length, 0, "no deletion on cancel");

    await click(container, actionOf("delete-entry", "rec-3"));
    await click(container, actionOf("execute-delete", "rec-3"));
    const deleted = readChatState(context).scenarioEdits.deleted;
    assert.deepEqual(deleted, ["rec-3"], "only rec-3 deleted");

    const container2 = createContainer();
    await render(container2, context, store);
    html = container2.innerHTML;
    assert.ok(html.includes("Seraphine"), "other records remain");
    assert.ok(html.includes("Rule of Three"), "other records remain");
    assert.ok(!html.includes("Intimacy with Seraphine"), "deleted record no longer rendered");
    const cardCount = (html.match(/<article class="fl-lore-card" data-fl-record-id=/g) || []).length;
    assert.equal(cardCount, 2, "only the remaining records render");
});

test("fictionlab.ui.actions linked-piece navigation opens Lore tab and record", async () => {
    const context = contextFor("chat-actions-link");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, store);
    const container = createContainer();
    await render(container, context, store);

    await click(container, { "fl-link-record-id": "rec-1" });
    const html = container.innerHTML;
    assert.ok(html.includes("fl-lore-card"), "navigation opened the Lore tab");
    assert.ok(html.includes("Seraphine"), "linked record rendered");
    assert.ok(!html.includes("Characters ("), "Details gallery content replaced by Lore");
});

test("fictionlab.ui.actions persistence failure is visible and does not report success", async () => {
    const context = contextFor("chat-actions-fail");
    const store = createPlaythroughStateStore({ indexedDB: new IDBFactory() });
    await loadState(context, store);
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
    await loadState(context, store);
    const container = createContainer();
    await render(container, context, store);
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
