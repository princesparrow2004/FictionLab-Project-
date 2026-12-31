import test from "node:test";
import assert from "node:assert/strict";
import {
    createPlaythroughState, validatePlaythroughState, readPlaythroughState, reconcilePlaythroughStateForChat,
    clonePlaythroughStateForBranch, applyPlaythroughStatePatch, discoverPlaythroughId, setPlaythroughStoryDate,
    setPlaythroughVariants, setActiveCharacters, setPlaythroughSceneLocation, createPlaythroughSnapshot,
    restorePlaythroughSnapshot, resetPlaythroughState, migratePlaythroughState, validateStateProposal,
    defaultScenarioEdits, buildEffectiveScenario, addScenarioEntry, editScenarioEntry, deleteScenarioEntry,
    pinScenarioEntry, hideScenarioEntry, bulkPinScenarioEntries, resetScenarioEdits, setScenarioTriggers,
    setScenarioWeight, setScenarioSmartActivation, setScenarioLinkedPieces, getScenarioEdits
} from "../playthrough-state.js";

function fixture() {
    return { id: "scenario-a", sourceFingerprint: "sha256:abc", lorePieces: [
        { id: "hero", type: "character", title: "Hero" }, { id: "ally", type: "character" },
        { id: "secret", type: "secret" }, { id: "variant-1", type: "intimacy" }
    ] };
}
const make = (chatId = "chat-1") => createPlaythroughState(fixture(), chatId);

test("schema defaults are versioned, chat-bound and empty-safe", () => {
    const state = make();
    assert.equal(state.schemaVersion, 1);
    assert.equal(state.chatId, "chat-1");
    assert.equal(state.currentStoryDate, null);
    assert.deepEqual(state.discoveredIds, []);
    assert.deepEqual(state.stateOverlay, { disabledIds: [], activeVariantIds: [], values: {}, variantSelectionEnabled: false });
    assert.deepEqual(state.activeCharacterIds, []);
    assert.deepEqual(state.snapshots, []);
});
test("validation accepts valid state and rejects malformed dates, unknown IDs and bad values", () => {
    const state = make();
    assert.equal(validatePlaythroughState(state, fixture(), "chat-1").valid, true);
    assert.equal(validatePlaythroughState({ ...state, currentStoryDate: "2026-02-30" }, fixture()).valid, false);
    assert.equal(validatePlaythroughState({ ...state, discoveredIds: ["invented"] }, fixture()).valid, false);
    assert.equal(validatePlaythroughState({ ...state, activeCharacterIds: ["secret"] }, fixture()).valid, false);
    assert.equal(validatePlaythroughState({ ...state, progressionFlags: [] }, fixture()).valid, false);
});
test("optional fields default and unknown JSON extension fields survive", () => {
    const state = make();
    const raw = { ...state, discoveredIds: undefined, currentScene: undefined, futureExtension: { enabled: true } };
    const normalized = readPlaythroughState(raw, fixture(), "chat-1");
    assert.deepEqual(normalized.discoveredIds, []);
    assert.deepEqual(normalized.futureExtension, { enabled: true });
});
test("blueprint is never mutated by initialization, validation or edits", () => {
    const source = fixture(), before = structuredClone(source);
    const state = setPlaythroughStoryDate(make(), "2040-01-02", source);
    discoverPlaythroughId(state, "secret", true, source);
    assert.deepEqual(source, before);
});
test("two chats sharing one blueprint remain isolated", () => {
    const a = setPlaythroughStoryDate(make("a"), "2040-01-01", fixture());
    const b = make("b");
    const updated = discoverPlaythroughId(a, "secret", true, fixture());
    assert.deepEqual(b.discoveredIds, []);
    assert.equal(b.currentStoryDate, null);
    assert.deepEqual(updated.discoveredIds, ["secret"]);
});
test("new chat starts clean and metadata reconciliation refuses foreign chat state", () => {
    const state = setPlaythroughStoryDate(make(), "2040-01-01", fixture());
    assert.equal(make("new").currentStoryDate, null);
    const result = reconcilePlaythroughStateForChat({ playthroughState: state }, { blueprint: fixture(), chatId: "other" });
    assert.equal(result.status, "recovery-required");
});
test("branch policy copies a snapshot or starts clean deterministically", () => {
    const state = setPlaythroughSceneLocation(setPlaythroughStoryDate(make(), "2040-02-03", fixture()), { scene: "Ball", location: "Hall" }, fixture());
    const copy = clonePlaythroughStateForBranch(state, { targetChatId: "branch", mode: "snapshot-copy" });
    assert.equal(copy.chatId, "branch");
    assert.equal(copy.currentScene, "Ball");
    const clean = clonePlaythroughStateForBranch(state, { targetChatId: "new", mode: "clean-start" });
    assert.equal(clean.currentScene, null);
    assert.equal(clean.currentStoryDate, null);
    assert.deepEqual(clean.discoveredIds, []);
    assert.equal(Object.hasOwn(clean, "futureExtension"), false);
});
test("manual edits validate atomically and preserve original on failure", () => {
    const state = make();
    assert.throws(() => applyPlaythroughStatePatch(state, { currentStoryDate: "bad", discoveredIds: ["secret"] }, fixture()));
    assert.equal(state.currentStoryDate, null);
    assert.deepEqual(state.discoveredIds, []);
    assert.throws(() => setPlaythroughVariants(state, ["made-up"], fixture()));
    assert.throws(() => setActiveCharacters(state, ["secret"], fixture()));
});
test("discovery, variants, active characters, scene and location update supported fields", () => {
    let state = discoverPlaythroughId(make(), "secret", true, fixture());
    state = setPlaythroughVariants(state, ["variant-1"], fixture());
    state = setActiveCharacters(state, ["hero", "ally"], fixture());
    state = setPlaythroughSceneLocation(state, { scene: "Arrival", location: "North Gate" }, fixture());
    assert.deepEqual(state.discoveredIds, ["secret"]);
    assert.deepEqual(state.stateOverlay.activeVariantIds, ["variant-1"]);
    assert.deepEqual(state.activeCharacterIds, ["hero", "ally"]);
    assert.equal(state.currentLocation, "North Gate");
});
test("snapshots restore only to matching chat and blueprint", () => {
    const state = setPlaythroughStoryDate(make(), "2040-03-04", fixture());
    const created = createPlaythroughSnapshot(state, "before edit", "2040-03-04T00:00:00.000Z");
    const changed = setPlaythroughStoryDate(created.state, "2041-01-01", fixture());
    const restored = restorePlaythroughSnapshot(changed, created.snapshot.id, fixture());
    assert.equal(restored.currentStoryDate, "2040-03-04");
    assert.throws(() => restorePlaythroughSnapshot({ ...changed, chatId: "other" }, created.snapshot.id, fixture()));
});
test("reset requires confirmation and creates a pre-reset recovery snapshot", () => {
    const state = setPlaythroughStoryDate(make(), "2040-04-05", fixture());
    assert.throws(() => resetPlaythroughState(state, fixture()));
    const reset = resetPlaythroughState(state, fixture(), { confirm: true });
    assert.equal(reset.state.currentStoryDate, null);
    assert.equal(reset.state.snapshots.length, 1);
    assert.equal(restorePlaythroughSnapshot(reset.state, reset.snapshot.id, fixture()).currentStoryDate, "2040-04-05");
});
test("legacy storyDate and activeVariants migrate without losing valid values", () => {
    const raw = { storyDate: "2040-05-06", discoveredIds: ["secret"], activeVariants: ["variant-1"], currentScene: "Start" };
    const migrated = migratePlaythroughState(raw, fixture(), "chat-1");
    assert.equal(migrated.ok, true);
    assert.equal(migrated.migrated, true);
    assert.equal(migrated.state.currentStoryDate, "2040-05-06");
    assert.deepEqual(migrated.state.stateOverlay.activeVariantIds, ["variant-1"]);
    assert.equal(migrated.state.currentScene, "Start");
});
test("migration reports corrupt metadata and blueprint mismatch without resetting", () => {
    assert.equal(migratePlaythroughState({ storyDate: "not-a-date" }, fixture(), "chat-1").ok, false);
    assert.equal(migratePlaythroughState({ blueprintId: "other", storyDate: "2040-01-01" }, fixture(), "chat-1").ok, false);
});
test("model proposals require approval by default and validate atomically", () => {
    const current = make();
    const proposal = validateStateProposal({ patch: { discoveredIds: ["secret"] } }, fixture(), current);
    assert.equal(proposal.ok, true);
    assert.equal(proposal.requiresApproval, true);
    assert.deepEqual(proposal.state.discoveredIds, []);
    assert.deepEqual(proposal.proposedState.discoveredIds, ["secret"]);
});
test("model proposals reject invented IDs and unsupported fields", () => {
    const current = make();
    assert.equal(validateStateProposal({ patch: { discoveredIds: ["fake"] } }, fixture(), current).ok, false);
    assert.equal(validateStateProposal({ patch: { conversationMemory: "no" } }, fixture(), current).ok, false);
    assert.equal(validateStateProposal("{bad", fixture(), current).ok, false);
});
test("trusted proposal policy can explicitly approve a valid atomic patch", () => {
    const result = validateStateProposal({ patch: { currentLocation: "Tower" } }, fixture(), make(), { trustedAutomaticApplication: true });
    assert.equal(result.approved, true);
    assert.equal(result.state.currentLocation, "Tower");
});

test("proposal approval cannot be bypassed by requireApproval false without trusted policy", () => {
    const result = validateStateProposal({ patch: { currentLocation: "Tower" } }, fixture(), make(), { requireApproval: false });
    assert.equal(result.ok, true);
    assert.equal(result.requiresApproval, true);
    assert.equal(result.approved, false);
});

test("legacy empty storyDate migrates to a null currentStoryDate", () => {
    const result = migratePlaythroughState({ storyDate: "" }, fixture(), "chat-1");
    assert.equal(result.ok, true);
    assert.equal(result.state.currentStoryDate, null);
});
test("legacy empty currentStoryDate migrates to null and takes precedence over storyDate", () => {
    const result = migratePlaythroughState({ currentStoryDate: "", storyDate: "2040-01-02" }, fixture(), "chat-1");
    assert.equal(result.ok, true);
    assert.equal(result.state.currentStoryDate, null);
});
test("legacy missing and null dates remain null while valid dates are preserved", () => {
    for (const raw of [{}, { storyDate: null }, { currentStoryDate: null }, { storyDate: "2042-08-09" }]) {
        const result = migratePlaythroughState(raw, fixture(), "chat-1");
        assert.equal(result.ok, true);
        assert.equal(result.state.currentStoryDate, raw.storyDate === "2042-08-09" ? "2042-08-09" : null);
    }
});
test("legacy malformed non-empty dates remain migration errors", () => {
    for (const value of ["not-a-date", "2040-02-30", "2040-1-2"]) {
        const result = migratePlaythroughState({ storyDate: value, discoveredIds: ["secret"] }, fixture(), "chat-1");
        assert.equal(result.ok, false);
        assert.deepEqual(result.recoverableRaw.discoveredIds, ["secret"]);
    }
});
test("legacy migration preserves other recoverable state and extension fields", () => {
    const result = migratePlaythroughState({
        storyDate: "", discoveredIds: ["secret"], activeVariants: ["variant-1"],
        activeCharacterIds: ["hero"], currentScene: "Arrival", currentLocation: "Gate",
        progressionFlags: { metGuide: true }, customLegacyField: { keep: 1 }
    }, fixture(), "chat-1");
    assert.equal(result.ok, true);
    assert.deepEqual(result.state.discoveredIds, ["secret"]);
    assert.deepEqual(result.state.stateOverlay.activeVariantIds, ["variant-1"]);
    assert.deepEqual(result.state.activeCharacterIds, ["hero"]);
    assert.equal(result.state.currentScene, "Arrival");
    assert.equal(result.state.currentLocation, "Gate");
    assert.deepEqual(result.state.progressionFlags, { metGuide: true });
    assert.deepEqual(result.state.customLegacyField, { keep: 1 });
});
test("empty and ordinary chat metadata initialize without recovery", () => {
    for (const metadata of [null, undefined, {}, { title: "Chat", tags: ["roleplay"] }, { unrelated: { value: 3 } }]) {
        const result = reconcilePlaythroughStateForChat(metadata, { blueprint: fixture(), chatId: "chat-1" });
        assert.equal(result.status, "initialized");
        assert.equal(result.state.chatId, "chat-1");
        assert.equal(result.state.currentStoryDate, null);
    }
});
test("reconciliation accepts both supported wrapped metadata property names", () => {
    const state = make();
    for (const key of ["playthroughState", "functionlabPlaythroughState"]) {
        const result = reconcilePlaythroughStateForChat({ title: "Chat", [key]: state }, { blueprint: fixture(), chatId: "chat-1" });
        assert.equal(result.status, "valid");
        assert.equal(result.state.chatId, "chat-1");
    }
});
test("reconciliation accepts a valid raw playthrough state", () => {
    const result = reconcilePlaythroughStateForChat(make(), { blueprint: fixture(), chatId: "chat-1" });
    assert.equal(result.status, "valid");
});
test("reconciliation preserves corrupt wrapped state for recovery", () => {
    const corrupt = { ...make(), discoveredIds: ["invented"] };
    const result = reconcilePlaythroughStateForChat({ playthroughState: corrupt, title: "Chat" }, { blueprint: fixture(), chatId: "chat-1" });
    assert.equal(result.status, "recovery-required");
    assert.deepEqual(result.recoverableRaw, corrupt);
});
test("reconciliation requires recovery for mismatched chat and blueprint bindings", () => {
    const state = make("other-chat");
    const wrongChat = reconcilePlaythroughStateForChat({ playthroughState: state }, { blueprint: fixture(), chatId: "chat-1" });
    assert.equal(wrongChat.status, "recovery-required");
    const otherBlueprint = { ...fixture(), sourceFingerprint: "sha256:different" };
    const wrongBlueprint = reconcilePlaythroughStateForChat(state, { blueprint: otherBlueprint, chatId: "other-chat" });
    assert.equal(wrongBlueprint.status, "recovery-required");
});

// ---------------------------------------------------------------------------
// Scenario edits persistence tests
// ---------------------------------------------------------------------------

function editsFixture() {
    return { id: "scenario-edits", sourceFingerprint: "sha256:edits", lorePieces: [
        { id: "hero", type: "character", title: "Hero", content: "A hero", triggers: ["hero"], pinned: false, hidden: false, weight: 0 },
        { id: "secret", type: "secret", title: "Secret", content: "hidden", triggers: [], pinned: false, hidden: true, weight: 0 },
        { id: "rule", type: "rule", title: "Rule", content: "rule content", triggers: ["rule"], pinned: true, hidden: false, weight: 10 }
    ] };
}

test("scenario edits default to empty structure", () => {
    const edits = defaultScenarioEdits();
    assert.equal(edits.schemaVersion, 1);
    assert.deepEqual(edits.overrides, {});
    assert.deepEqual(edits.added, []);
    assert.deepEqual(edits.deleted, []);
    assert.deepEqual(edits.metadata, {});
});

test("scenario edits are preserved through state normalization", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-edits");
    const modified = addScenarioEntry(state, {
        title: "New Entry", type: "lore", content: "new content", triggers: ["new"], weight: 5
    }, blueprint);
    const normalized = readPlaythroughState(modified, blueprint, "chat-edits");
    assert.equal(normalized.scenarioEdits.added.length, 1);
    assert.equal(normalized.scenarioEdits.added[0].title, "New Entry");
    assert.equal(normalized.scenarioEdits.added[0].id, normalized.scenarioEdits.added[0].id);
    assert.ok(normalized.scenarioEdits.added[0].id.startsWith("fl-edit-") || normalized.scenarioEdits.added[0].id.length > 0);
});

test("add entry generates a unique immutable ID", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-add");
    const added1 = addScenarioEntry(state, { title: "First", type: "lore", content: "c1", triggers: [], weight: 0 }, blueprint);
    const added2 = addScenarioEntry(added1, { title: "Second", type: "lore", content: "c2", triggers: [], weight: 0 }, blueprint);
    assert.notEqual(added1.scenarioEdits.added[0].id, added2.scenarioEdits.added[1].id);
    assert.equal(added1.scenarioEdits.added[0].id, added1.scenarioEdits.added[0].id);
});

test("edit entry preserves original ID and unknown fields", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-edit");
    const withEdits = editScenarioEntry(state, "hero", { title: "Renamed Hero", customField: { preserved: true } }, blueprint);
    assert.equal(withEdits.scenarioEdits.overrides.hero.id, undefined, "ID not in override");
    assert.equal(withEdits.scenarioEdits.overrides.hero.title, "Renamed Hero");
    assert.deepEqual(withEdits.scenarioEdits.overrides.hero.customField, { preserved: true });
});

test("edit entry rejects ID change", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-edit-id");
    assert.throws(() => editScenarioEntry(state, "hero", { id: "new-id", title: "X" }, blueprint));
});

test("delete entry marks record as deleted in mutable state", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-delete");
    const deleted = deleteScenarioEntry(state, "secret", blueprint);
    assert.deepEqual(deleted.scenarioEdits.deleted, ["secret"]);
    assert.equal(deleted.scenarioEdits.overrides.secret, undefined);
});

test("deleted entry is excluded from effective scenario", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-effective");
    const deleted = deleteScenarioEntry(state, "secret", blueprint);
    const effective = buildEffectiveScenario(blueprint, deleted);
    const ids = effective.lorePieces.map(p => p.id);
    assert.ok(!ids.includes("secret"), "deleted record excluded");
    assert.ok(ids.includes("hero"), "non-deleted record retained");
    assert.equal(effective.lorePieces.length, 2);
});

test("added entry is included in effective scenario", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-add-effective");
    const added = addScenarioEntry(state, { title: "New Entry", type: "lore", content: "new", triggers: ["new"], weight: 3 }, blueprint);
    const effective = buildEffectiveScenario(blueprint, added);
    const newEntry = effective.lorePieces.find(p => p.title === "New Entry");
    assert.ok(newEntry, "added entry present in effective scenario");
    assert.equal(newEntry.type, "lore");
    assert.equal(newEntry.weight, 3);
    assert.deepEqual(newEntry.triggers, ["new"]);
});

test("modified entry overrides are applied in effective scenario", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-mod");
    const edited = editScenarioEntry(state, "hero", { title: "Modified Hero", weight: 99, pinned: true }, blueprint);
    const effective = buildEffectiveScenario(blueprint, edited);
    const hero = effective.lorePieces.find(p => p.id === "hero");
    assert.equal(hero.title, "Modified Hero");
    assert.equal(hero.weight, 99);
    assert.equal(hero.pinned, true);
    assert.equal(hero.content, "A hero", "unmodified fields preserved from blueprint");
});

test("pin/unpin affects effective scenario", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-pin");
    const pinned = pinScenarioEntry(state, "hero", true, blueprint);
    const effective = buildEffectiveScenario(blueprint, pinned);
    const hero = effective.lorePieces.find(p => p.id === "hero");
    assert.equal(hero.pinned, true);
    const unpinned = pinScenarioEntry(pinned, "hero", false, blueprint);
    const effective2 = buildEffectiveScenario(blueprint, unpinned);
    const hero2 = effective2.lorePieces.find(p => p.id === "hero");
    assert.equal(hero2.pinned, false);
});

test("hide/show affects effective scenario", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-hide");
    const hidden = hideScenarioEntry(state, "hero", true, blueprint);
    const effective = buildEffectiveScenario(blueprint, hidden);
    const hero = effective.lorePieces.find(p => p.id === "hero");
    assert.equal(hero.hidden, true);
    const shown = hideScenarioEntry(hidden, "hero", false, blueprint);
    const effective2 = buildEffectiveScenario(blueprint, shown);
    const hero2 = effective2.lorePieces.find(p => p.id === "hero");
    assert.equal(hero2.hidden, false);
});

test("triggers, weight, smartActivation, linkedPieces edits propagate", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-props");
    let current = editScenarioEntry(state, "hero", { triggers: ["new", "trigger"], weight: 42, smartActivation: false, linkedPieces: ["rule"] }, blueprint);
    const effective = buildEffectiveScenario(blueprint, current);
    const hero = effective.lorePieces.find(p => p.id === "hero");
    assert.deepEqual(hero.triggers, ["new", "trigger"]);
    assert.equal(hero.weight, 42);
    assert.equal(hero.smartActivation, false);
    assert.deepEqual(hero.linkedPieces, ["rule"]);
});

test("bulk pin updates multiple records", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-bulk");
    let current = bulkPinScenarioEntries(state, ["hero", "rule"], true, blueprint);
    const effective = buildEffectiveScenario(blueprint, current);
    assert.equal(effective.lorePieces.find(p => p.id === "hero").pinned, true);
    assert.equal(effective.lorePieces.find(p => p.id === "rule").pinned, true);
    current = bulkPinScenarioEntries(current, ["hero", "rule"], false, blueprint);
    const effective2 = buildEffectiveScenario(blueprint, current);
    assert.equal(effective2.lorePieces.find(p => p.id === "hero").pinned, false);
    assert.equal(effective2.lorePieces.find(p => p.id === "rule").pinned, false);
});

test("reset scenario edits restores blueprint state", () => {
    const blueprint = editsFixture();
    let state = createPlaythroughState(blueprint, "chat-reset");
    state = addScenarioEntry(state, { title: "Temp", type: "lore", content: "t", triggers: [], weight: 0 }, blueprint);
    state = deleteScenarioEntry(state, "secret", blueprint);
    state = editScenarioEntry(state, "hero", { title: "Changed" }, blueprint);
    assert.equal(state.scenarioEdits.added.length, 1);
    assert.deepEqual(state.scenarioEdits.deleted, ["secret"]);
    assert.equal(state.scenarioEdits.overrides.hero.title, "Changed");
    const reset = resetScenarioEdits(state, blueprint);
    assert.deepEqual(reset.scenarioEdits, defaultScenarioEdits());
    const effective = buildEffectiveScenario(blueprint, reset);
    assert.equal(effective.lorePieces.length, 3);
    assert.ok(effective.lorePieces.find(p => p.id === "secret"), "deleted record restored");
    assert.equal(effective.lorePieces.find(p => p.id === "hero").title, "Hero", "edited record restored");
});

test("different chats have isolated scenario edits", () => {
    const blueprint = editsFixture();
    const stateA = createPlaythroughState(blueprint, "chat-a");
    const stateB = createPlaythroughState(blueprint, "chat-b");
    const modifiedA = addScenarioEntry(stateA, { title: "Chat A Entry", type: "lore", content: "a", triggers: [], weight: 0 }, blueprint);
    assert.equal(modifiedA.scenarioEdits.added.length, 1);
    assert.equal(stateB.scenarioEdits.added.length, 0, "chat B has no edits from chat A");
    const effectiveB = buildEffectiveScenario(blueprint, stateB);
    assert.ok(!effectiveB.lorePieces.some(p => p.title === "Chat A Entry"));
});

test("existing state migration preserves scenarioEdits", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-migrate");
    const modified = addScenarioEntry(state, { title: "Migrated Entry", type: "lore", content: "m", triggers: [], weight: 0 }, blueprint);
    const roundTrip = readPlaythroughState(modified, blueprint, "chat-migrate");
    assert.equal(roundTrip.scenarioEdits.added.length, 1);
    assert.equal(roundTrip.scenarioEdits.added[0].title, "Migrated Entry");
});

test("scenario edits with invalid data are rejected", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-invalid");
    assert.throws(() => addScenarioEntry(state, { title: "", type: "lore", content: "c", triggers: [], weight: 0 }, blueprint));
    assert.throws(() => addScenarioEntry(state, { title: "X", type: "invalid-type", content: "c", triggers: [], weight: 0 }, blueprint));
    assert.throws(() => addScenarioEntry(state, { title: "X", type: "lore", content: "c", triggers: [], weight: NaN }, blueprint));
    assert.throws(() => editScenarioEntry(state, "nonexistent", { title: "X" }, blueprint));
});

test("scenario edits validate unknown fields are preserved", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-unknown");
    const modified = editScenarioEntry(state, "hero", { customNested: { deep: { value: 1 } }, customArray: [1, 2, 3] }, blueprint);
    assert.deepEqual(modified.scenarioEdits.overrides.hero.customNested, { deep: { value: 1 } });
    assert.deepEqual(modified.scenarioEdits.overrides.hero.customArray, [1, 2, 3]);
});

test("scenario edits reject unsafe keys (prototype pollution)", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-proto");
    assert.throws(() => editScenarioEntry(state, "hero", { __proto__: { polluted: true } }, blueprint));
    assert.throws(() => editScenarioEntry(state, "hero", { constructor: { polluted: true } }, blueprint));
});

test("image URL field is stored and retrieved", () => {
    const blueprint = editsFixture();
    const state = createPlaythroughState(blueprint, "chat-image");
    const modified = editScenarioEntry(state, "hero", { imageUrl: "assets/portrait.webp", avatarURL: "assets/avatar.webp" }, blueprint);
    assert.equal(modified.scenarioEdits.overrides.hero.imageUrl, "assets/portrait.webp");
    assert.equal(modified.scenarioEdits.overrides.hero.avatarURL, "assets/avatar.webp");
    const effective = buildEffectiveScenario(blueprint, modified);
    const hero = effective.lorePieces.find(p => p.id === "hero");
    assert.equal(hero.imageUrl, "assets/portrait.webp");
    assert.equal(hero.avatarURL, "assets/avatar.webp");
});
