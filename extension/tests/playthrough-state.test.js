import test from "node:test";
import assert from "node:assert/strict";
import {
    createPlaythroughState, validatePlaythroughState, readPlaythroughState, reconcilePlaythroughStateForChat,
    clonePlaythroughStateForBranch, applyPlaythroughStatePatch, discoverPlaythroughId, setPlaythroughStoryDate,
    setPlaythroughVariants, setActiveCharacters, setPlaythroughSceneLocation, createPlaythroughSnapshot,
    restorePlaythroughSnapshot, resetPlaythroughState, migratePlaythroughState, validateStateProposal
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
