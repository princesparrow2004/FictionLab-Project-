import test from "node:test";
import assert from "node:assert/strict";
import { evaluateScenario, evaluateScenarioAsync, createInitialState } from "../lore-engine.js";
import { assemblePrompt } from "../prompt-assembler.js";
import { getVisibleBlueprintRecords, resolveScenarioBlueprint, createBlueprintStorage, bindScenarioBlueprint, detachScenarioFromChat, createScenarioBackup, restoreScenarioBackup, sha256Hex } from "../runtime-contract.js";
import { createFictionLabGenerateInterceptor } from "../generation-guard.js";
import { showInspectPopup } from "../inspect-ui.js";
import { startScenarioChatWithSource, buildScenarioImportConfirmation } from "../scenario-helpers.js";

const stateAt = (date, discoveredIds = []) => ({ ...createInitialState("phase2d"), currentStoryDate: date, discoveredIds });
const evalOne = (piece, date, message = "", options = {}) => evaluateScenario({ lorePieces: [piece] }, message, stateAt(date), options);

test("hidden entries stay out of viewer and concealed prompt warns about secrets", () => {
    const source = { lorePieces: [{ id: "secret", hidden: true }, { id: "public" }] };
    assert.deepEqual(getVisibleBlueprintRecords(source, createInitialState("viewer")).map(x => x.id), ["public"]);
    assert.deepEqual(getVisibleBlueprintRecords(source, { ...createInitialState("viewer"), discoveredIds: ["secret"] }).map(x => x.id), ["secret", "public"]);
    const prompt = assemblePrompt({}, { activated: [], concealed: [{ id: "secret", title: "Secret", content: "hidden text" }] });
    assert.match(prompt.concealedLore, /NOT YET HAPPENED \/ SECRET/);
    assert.match(prompt.concealedLore, /Never state or confirm it\./i);
});

test("hidden entries activate normally on a currently matching date even in blocked mode", () => {
    const result = evalOne({ id: "secret-date", hidden: true, title: "Archive", triggers: ["September 1912"] }, "1912-09-12", "", { futureLoreMode: "blocked" });
    assert.deepEqual(result.activated.map(x => x.id), ["secret-date"]);
    assert.deepEqual(result.concealed, []);
});

test("past hidden entries require a direct non-date trigger or cleaned title", () => {
    const byTrigger = evalOne({ id: "past", hidden: true, title: "Old Dispatch", triggers: ["September 1912", "telegram"] }, "1913-01-01", "telegram", { futureLoreMode: "blocked" });
    assert.deepEqual(byTrigger.activated.map(x => x.id), ["past"]);
    const byTitle = evalOne({ id: "past-title", hidden: true, title: "News: September 1912" }, "1913-01-01", "September 1912", { futureLoreMode: "blocked" });
    assert.deepEqual(byTitle.activated.map(x => x.id), ["past-title"]);
    const linkedOnly = evaluateScenario({ lorePieces: [{ id: "parent", pinned: true, linkedPieces: ["past-child"] }, { id: "past-child", hidden: true, triggers: ["September 1912", "telegram"] }] }, "", stateAt("1913-01-01"), { futureLoreMode: "concealed" });
    assert.deepEqual(linkedOnly.activated.map(x => x.id), ["parent"]);
    assert.deepEqual(linkedOnly.concealed, []);
});

test("future hidden direct matches are concealed or blocked by futureLoreMode", () => {
    const piece = { id: "future", hidden: true, title: "Future secret", triggers: ["September 1912", "secret phrase"] };
    const concealed = evalOne(piece, "1912-08-31", "secret phrase", { futureLoreMode: "concealed" });
    assert.deepEqual(concealed.activated, []);
    assert.deepEqual(concealed.concealed.map(x => x.id), ["future"]);
    const blocked = evalOne(piece, "1912-08-31", "secret phrase", { futureLoreMode: "blocked" });
    assert.deepEqual(blocked.activated, []);
    assert.deepEqual(blocked.concealed, []);
});

test("hidden multi-date gaps and undated secrets obey concealed/blocked policy", () => {
    const gapPiece = { id: "gap", hidden: true, title: "Gap secret", triggers: ["September 1912", "November 1912", "gap phrase"] };
    assert.deepEqual(evalOne(gapPiece, "1912-10-15", "gap phrase", { futureLoreMode: "concealed" }).concealed.map(x => x.id), ["gap"]);
    assert.deepEqual(evalOne(gapPiece, "1912-10-15", "gap phrase", { futureLoreMode: "blocked" }).concealed, []);
    const undated = { id: "undated", hidden: true, title: "Undated secret", triggers: ["secret phrase"] };
    assert.deepEqual(evalOne(undated, "1912-10-15", "secret phrase", { futureLoreMode: "concealed" }).concealed.map(x => x.id), ["undated"]);
    assert.deepEqual(evalOne(undated, "1912-10-15", "secret phrase", { futureLoreMode: "blocked" }).concealed, []);
});

test("hidden entries are not activated by pinning, Full-Scenario, or semantic-only candidates", async () => {
    const source = { lorePieces: [{ id: "hidden", hidden: true, pinned: true, title: "Secret" }] };
    assert.deepEqual(evaluateScenario(source, "", stateAt("1912-10-15"), { mode: "full-scenario" }).activated, []);
    const semantic = await evaluateScenarioAsync(source, "", stateAt("1912-10-15"), { semanticCandidates: [{ id: "hidden", similarity: 1 }] });
    assert.deepEqual(semantic.activated, []);
    assert.deepEqual(semantic.concealed, []);
});

test("discovered hidden entries use ordinary activation rules", () => {
    const result = evaluateScenario({ lorePieces: [{ id: "known", hidden: true, pinned: true }] }, "", { ...createInitialState("known"), discoveredIds: ["known"] });
    assert.deepEqual(result.activated.map(x => x.id), ["known"]);
});

test("undated News titles and event records remain fail-closed", () => {
    const source = { lorePieces: [
        { id: "news", title: "News: Coronation", hidden: true, triggers: ["coronation"] },
        { id: "event", type: "event", title: "Coronation", hidden: true, triggers: ["coronation"] }
    ] };
    const result = evaluateScenario(source, "coronation", stateAt("1912-10-15"));
    assert.deepEqual(result.activated, []);
    assert.deepEqual(result.concealed, []);
});

test("descriptive matching retains user evidence within scanDepth, expires it outside, and ignores assistant messages", () => {
    const source = { lorePieces: [
        { id: "auburn", type: "character", title: "Auburn Character", content: "# Appearance\nAuburn hair and green eyes." },
        { id: "black", type: "character", title: "Black Character", content: "# Appearance\nBlack hair and blue eyes." }
    ] };
    const description = { is_user: true, mes: "Auburn hair and green eyes" };
    const neutral = { is_user: true, mes: "The tavern is quiet" };

    const insideWindow = evaluateScenario(source, [description, neutral], createInitialState("scan-depth-inside"), { scanDepth: 2 });
    assert.deepEqual(insideWindow.activated.map(piece => piece.id), ["auburn"], "earlier user description remains active while inside scanDepth");

    const outsideWindow = evaluateScenario(source, [description, neutral, neutral], createInitialState("scan-depth-expired"), { scanDepth: 2 });
    assert.deepEqual(outsideWindow.activated, [], "description expires once it falls outside scanDepth");

    const assistantOnly = evaluateScenario(source, [
        { is_user: true, mes: "The tavern is quiet" },
        { is_user: false, mes: "Auburn hair and green eyes" }
    ], createInitialState("assistant-never-contributes"), { scanDepth: 2 });
    assert.deepEqual(assistantOnly.activated, [], "assistant messages never contribute descriptive evidence");
});

test("descriptive matching rejects highest-strength ties among more than two characters", () => {
    const pieces = ["a", "b", "c"].map(id => ({ id, type: "character", title: "Person " + id, content: "# Appearance\nAuburn hair and green eyes." }));
    assert.deepEqual(evaluateScenario({ lorePieces: pieces }, "auburn hair with green eyes", createInitialState("three-way-tie")).activated, []);
});

test("every primary activation expands links one hop even when it is itself linked", () => {
    const result = evaluateScenario({ lorePieces: [
        { id: "a", pinned: true, linkedPieces: ["b"] },
        { id: "b", pinned: true, linkedPieces: ["c"] },
        { id: "c" }
    ] }, "", createInitialState("primary-parent"));
    assert.deepEqual(result.activated.map(x => x.id).sort(), ["a", "b", "c"]);
    assert.equal(result.trace.find(x => x.id === "c").activationSource.parentId, "b");
});

test("inspect popup keeps line breaks and supports bounded mobile scrolling", () => {
    let args;
    showInspectPopup({ POPUP_TYPE: { TEXT: "text" }, callGenericPopup(...values) { args = values; } }, "line one\nline two");
    assert.match(args[0], /white-space: pre-wrap/);
    assert.match(args[0], /text-align: left/);
    assert.match(args[0], /overflow-y: auto/);
    assert.match(args[0], /max-height: 70vh/);
    assert.deepEqual(args[3], { wide: true, large: true, leftAlign: true, allowVerticalScrolling: true });
});

test("detached chat ignores chat binding and Host Character Card auto-binding", async () => {
    const context = { chatId: "detached-chat", characterId: 0, chatMetadata: { functionlabScenarioDetached: true },
        characters: [{ avatar: "host.png", data: { extensions: { fictionlab: { blueprintId: "scenario", contentHash: "hash" } } } }] };
    const resolution = await resolveScenarioBlueprint(context, createBlueprintStorage({ memoryOnly: true }));
    assert.deepEqual(resolution, { source: null, error: null, detached: true });
    let ready = false;
    const interceptor = createFictionLabGenerateInterceptor({ getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => { throw new Error("must not resolve"); }, onReady: () => { ready = true; } });
    await interceptor([], 0, () => { throw new Error("must not abort detached chat"); });
    assert.equal(ready, false);
});

test("Start New Scenario Chat asks before updating an old card and preserves old hash on decline", async () => {
    const make = accepted => {
        const context = { chatId: "old-chat", characterId: 0, chat: [{ mes: "old greeting" }], chatMetadata: { functionlabScenarioDetached: true },
            characters: [{ name: "Host", avatar: "host.png", data: { extensions: { fictionlab: { contentHash: "old-hash" } } } }] };
        const calls = [];
        return { context, calls, deps: {
            getContext: () => context, findCharacter: async () => 0, createCharacter: async () => 0,
            writeCharacterBinding: async () => calls.push("write-card-binding"),
            confirmCharacterUpdate: async () => { calls.push("confirm"); return accepted; },
            updateCharacterCard: async () => calls.push("update-card"),
            selectCharacter: async () => calls.push("select"),
            startNewChat: async () => { calls.push("new-chat"); context.chat = [{ mes: "new greeting" }]; context.chatId = "new-chat"; },
            bindBlueprint: async () => calls.push("bind-chat"),
            persistState: async () => calls.push("persist"), getStorage: () => ({}),
            getStableAvatar: () => "host.png", getChatKey: ctx => ctx.chatId, rawSourceHash: null, contentHash: "new-hash"
        } };
    };
    const declined = make(false);
    await startScenarioChatWithSource({ id: "scenario", customGreeting: "new greeting" }, declined.deps);
    assert.deepEqual(declined.calls, ["confirm", "select", "new-chat", "bind-chat", "persist"]);
    assert.equal(declined.context.characters[0].data.extensions.fictionlab.contentHash, "old-hash");
    assert.equal(declined.context.chatMetadata.functionlabScenarioDetached, undefined);
    const accepted = make(true);
    await startScenarioChatWithSource({ id: "scenario", customGreeting: "new greeting" }, accepted.deps);
    assert.deepEqual(accepted.calls, ["confirm", "update-card", "write-card-binding", "select", "new-chat", "bind-chat", "persist"]);
});

test("explicit scenario binding clears a prior detached flag", async () => {
    const context = { chatId: "reimport", chatMetadata: { functionlabScenarioDetached: true } };
    const storage = createBlueprintStorage({ memoryOnly: true });
    await bindScenarioBlueprint(context, { id: "reimport", lorePieces: [] }, storage);
    assert.equal(context.chatMetadata.functionlabScenarioDetached, undefined);
});

test("Host Character Card updates use V2 data and verify the refreshed unshallowed read-back", async () => {
    const { updateHostCharacterCardFromScenario } = await import("../scenario-helpers.js");
    let request, persisted;
    const context = {
        characters: [{ avatar: "host.png", shallow: true }],
        getRequestHeaders: () => ({ "Content-Type": "application/json" }),
        getCharacters: async () => { context.characters = [{ avatar: "host.png", shallow: true }]; },
        unshallowCharacter: async index => { context.characters[index] = { avatar: "host.png", shallow: false, data: structuredClone(persisted.data) }; }
    };
    const original = { avatar: "host.png", first_mes: "Old greeting", data: {
        first_mes: "Old greeting", description: "Old description", personality: "Old personality",
        scenario: "Old scenario", mes_example: "Old example"
    } };
    const body = await updateHostCharacterCardFromScenario(context, original, {
        customGreeting: "New greeting", description: "New description", personality: "New personality",
        scenario: "New scenario", mes_example: "New example"
    }, { fetchImpl: async (url, options) => {
        request = { url, options };
        const sent = JSON.parse(options.body);
        const expected = { first_mes: "New greeting", description: "New description", personality: "New personality", scenario: "New scenario", mes_example: "New example" };
        assert.deepEqual(sent.data, expected);
        for (const [key, value] of Object.entries(expected)) assert.equal(sent[key], value);
        // merge-attributes persists both levels; readFromV2 then overlays data.* over top-level.
        const merged = { ...original, ...sent, data: { ...original.data, ...sent.data } };
        persisted = { ...merged, ...merged.data };
        return { ok: true, status: 200 };
    } });
    assert.equal(request.url, "/api/characters/merge-attributes");
    assert.equal(request.options.method, "POST");
    assert.deepEqual(body.data, { first_mes: "New greeting", description: "New description", personality: "New personality", scenario: "New scenario", mes_example: "New example" });
    assert.equal(context.characters[0].data.first_mes, "New greeting", "re-read greeting must be the new greeting");
});

test("one-hop links can place an undiscovered undated hidden secret in concealed context only", () => {
    const source = { lorePieces: [
        { id: "parent", pinned: true, linkedPieces: ["secret"] },
        { id: "secret", hidden: true, title: "Hidden secret" }
    ] };
    const concealed = evaluateScenario(source, "", createInitialState("linked-secret"), { futureLoreMode: "concealed" });
    assert.deepEqual(concealed.activated.map(x => x.id), ["parent"]);
    assert.deepEqual(concealed.concealed.map(x => x.id), ["secret"]);
    const blocked = evaluateScenario(source, "", createInitialState("linked-secret-blocked"), { futureLoreMode: "blocked" });
    assert.deepEqual(blocked.activated.map(x => x.id), ["parent"]);
    assert.deepEqual(blocked.concealed, []);
});

test("hidden News/event multi-date gaps are concealed rather than treated as past recalls", () => {
    const piece = { id: "news-gap", type: "event", hidden: true, title: "News: Archive", triggers: ["September 1912", "November 1912", "gap phrase"] };
    const result = evaluateScenario({ lorePieces: [piece] }, "gap phrase", stateAt("1912-10-15"), { futureLoreMode: "concealed" });
    assert.deepEqual(result.activated, []);
    assert.deepEqual(result.concealed.map(x => x.id), ["news-gap"]);
});


test("detach clears only the chat binding, clears injected prompts, and persists detached state", async () => {
    let cleared = 0, saved = 0;
    const context = { chatId: "test-chat", chatMetadata: { functionlabScenarioBinding: { blueprintId: "keep" }, functionlabPlaythroughState: { discoveredIds: ["x"] } },
        saveMetadata: async () => { saved++; } };
    await detachScenarioFromChat(context, () => { cleared++; });
    assert.equal(context.chatMetadata.functionlabScenarioBinding, undefined);
    assert.equal(context.chatMetadata.functionlabScenarioDetached, true);
    assert.deepEqual(context.chatMetadata.functionlabPlaythroughState.discoveredIds, ["x"]);
    assert.equal(cleared, 1);
    assert.equal(saved, 1);
});

test("backup restore clears detached state only after successful restore", async () => {
    const source = { id: "restore-detached", lorePieces: [] };
    const raw = JSON.stringify(source);
    const contentHash = await sha256Hex(raw);
    const binding = { blueprintId: source.id, contentHash, chatId: "restore-chat" };
    const backup = await createScenarioBackup(raw, binding, createInitialState("restore-chat"));
    const context = { chatId: "restore-chat", characterId: 0, characters: [{ avatar: "restore-chat.png" }], chatMetadata: { functionlabScenarioDetached: true } };
    const stateStore = {
        async read() { return { status: "missing", record: null }; },
        async write(identity, proposal) {
            return { ...identity, schemaVersion: 1, blueprintId: proposal.blueprintId, revision: 1, generation: 1,
                state: structuredClone(proposal.state), rawRecovery: proposal.rawRecovery || [], updatedAt: "now" };
        }
    };
    await restoreScenarioBackup(context, backup, createBlueprintStorage({ memoryOnly: true }), { confirmed: true, stateStore });
    assert.equal(context.chatMetadata.functionlabScenarioDetached, undefined);
    assert.equal(context.chatMetadata.functionlabScenarioBinding.contentHash, contentHash);
});

test("import confirmation names the active chat and Host Character Card", () => {
    const message = buildScenarioImportConfirmation({ chatId: "Lunmere - Chapter 4", characterId: 0, characters: [{ name: "Lunmere" }] });
    assert.match(message, /Lunmere/);
    assert.match(message, /Lunmere - Chapter 4/);
});
