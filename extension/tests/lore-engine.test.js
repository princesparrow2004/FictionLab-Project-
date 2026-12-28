import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createInitialState, evaluateScenario, exactTriggerMatch, characterBridge, matchCharacterIdentity, extractStoryDate, extractAutoHeaderStoryDate, resolveStoryDateForEvaluation, parseDateTrigger, isDateLikeTrigger } from "../lore-engine.js";

test("preserves whitespace boundary triggers exactly", () => {
    assert.equal(exactTriggerMatch("Hana entered", " Hana"), false);
    assert.equal(exactTriggerMatch(" Hana entered", " Hana"), true);
    assert.equal(exactTriggerMatch("Hana entered ", "Hana "), true);
});

test("pinned records still obey future date and hidden discovery gates", () => {
    const source = { lorePieces: [
        { id: "future", title: "A future rule", type: "rule", triggers: ["2030-01-01"], pinned: true, content: "spoiler" },
        { id: "locked", title: "Secret", hidden: true, pinned: true, content: "locked" }
    ] };
    const state = { ...createInitialState("chat-a"), currentStoryDate: "2029-12-31" };
    const result = evaluateScenario(source, "", state);
    assert.deepEqual(result.activated, []);
    assert.match(result.trace[0].reason, /before earliest trigger date/);
    assert.match(result.trace[1].reason, /hidden/);
});

test("linked expansion is cycle-safe and cannot bypass hidden/date gates", () => {
    const source = { lorePieces: [
        { id: "a", title: "A", pinned: true, linkedPieces: ["b", "a"] },
        { id: "b", title: "B", linkedPieces: ["a", "c"] },
        { id: "c", title: "C", hidden: true }
    ] };
    const state = createInitialState("chat-a");
    const result = evaluateScenario(source, "", state);
    assert.deepEqual(result.activated.map(piece => piece.id), ["a", "b"]);
    assert.ok(result.trace.some(row => row.id === "c" && row.concealed && row.status === "concealed"));
});

test("Full-Scenario does not reveal undiscovered hidden or future event entries", () => {
    const source = { lorePieces: [
        { id: "hidden", hidden: true, title: "Hidden", content: "x" },
        { id: "future", type: "lore", triggers: ["2035-01-01"], pinned: true, content: "y" }
    ] };
    const state = { ...createInitialState("chat-a"), currentStoryDate: "2034-01-01" };
    const result = evaluateScenario(source, "", state, { mode: "full-scenario" });
    assert.deepEqual(result.activated, []);
});

test("explicit intimacy variant selection is sourced only from per-chat overlay", () => {
    const source = { lorePieces: [
        { id: "intimacy-a", type: "intimacy", title: "A", pinned: true },
        { id: "intimacy-b", type: "intimacy", title: "B", pinned: true }
    ] };
    const state = { ...createInitialState("chat-a"), stateOverlay: { activeVariantIds: ["intimacy-b"], variantSelectionEnabled: true } };
    const result = evaluateScenario(source, "", state);
    assert.deepEqual(result.activated.map(piece => piece.id), ["intimacy-b"]);
});

test("linked records expand without requiring their own trigger", () => {
    const source = { lorePieces: [
        { id: "root", pinned: true, linkedPieces: ["linked"] },
        { id: "linked", title: "Linked lore", triggers: ["never-matches"] }
    ] };
    const result = evaluateScenario(source, "", createInitialState("chat-a"));
    assert.deepEqual(result.activated.map(piece => piece.id), ["root", "linked"]);
});


test("activation trace has one final row per entry and records pinned, trigger, and linked provenance", () => {
    const source = { lorePieces: [
        { id: "pinned", title: "Pinned", pinned: true, linkedPieces: ["linked"] },
        { id: "triggered", title: "Triggered", triggers: ["silver key"] },
        { id: "linked", title: "Linked child", triggers: ["never"] },
        { id: "skipped", title: "Skipped", triggers: ["absent"] }
    ] };
    const messages = [
        { mes: "opening menu silver key", is_user: false },
        { mes: "I found the silver key", is_user: true },
        { mes: "absent", is_system: true, is_user: false }
    ];
    const result = evaluateScenario(source, messages, createInitialState("trace-chat"));
    assert.equal(result.trace.length, source.lorePieces.length);
    assert.equal(new Set(result.trace.map(row => row.id)).size, source.lorePieces.length);
    const rows = Object.fromEntries(result.trace.map(row => [row.id, row]));
    assert.equal(rows.pinned.activated, true);
    assert.deepEqual(rows.pinned.activationSource, { type: "pinned" });
    assert.equal(rows.triggered.activated, true);
    assert.deepEqual(rows.triggered.activationSource, { type: "trigger", trigger: "silver key", messageIndex: 1 });
    assert.equal(rows.linked.activated, true);
    assert.deepEqual(rows.linked.activationSource, { type: "linked", parentId: "pinned", parentTitle: "Pinned" });
    assert.equal(rows.skipped.activated, false);
});

test("system messages never trigger lore activation", () => {
    const result = evaluateScenario({ lorePieces: [{ id: "system-only", triggers: ["hidden directive"] }] }, [
        { mes: "hidden directive", is_system: true, is_user: false }
    ], createInitialState("system-chat"));
    assert.equal(result.trace[0].activated, false);
});

test("non-user message zero is excluded from triggers unless greeting scan override is enabled", () => {
    const source = { lorePieces: [{ id: "start-menu", triggers: ["choose your path"] }] };
    const messages = [
        { mes: "Choose your path", is_user: false },
        { mes: "The player enters the tavern", is_user: true }
    ];
    const normal = evaluateScenario(source, messages, createInitialState("greeting-chat"));
    assert.equal(normal.trace[0].activated, false);
    const override = evaluateScenario(source, messages, createInitialState("greeting-chat"), { scanGreetingForTriggers: true });
    assert.equal(override.trace[0].activated, true);
    assert.deepEqual(override.trace[0].activationSource, { type: "trigger", trigger: "choose your path", messageIndex: 0 });
});

test("ICA bridge requires full title or explicit alias and flags first-name collisions", () => {
    const source = { lorePieces: [
        { id: "1", type: "character", title: "Alex Morgan", aliases: ["Captain Morgan"] },
        { id: "2", type: "character", title: "Alex Rivera" }
    ] };
    const bridge = characterBridge(source, source.functionLabConfig);
    assert.equal(bridge[0].firstNameCollision, true);
    assert.equal(matchCharacterIdentity("Alex Morgan arrived", bridge).status, "matched");
    assert.equal(matchCharacterIdentity("Captain Morgan arrived", bridge).character.sourceId, "1");
    assert.equal(matchCharacterIdentity("Alex arrived", bridge).status, "unmatched");
});

test("ICA matcher does not accept first-name-only or partial-title collisions", () => {
    const bridge = characterBridge({ lorePieces: [
        { id: "1", type: "character", title: "Alex Morgan" }
    ] });
    assert.equal(matchCharacterIdentity("Alex Morgan-Smith", bridge).status, "unmatched");
    assert.equal(matchCharacterIdentity("Alex Morgan", bridge).status, "matched");
});

test("intimacy records are not suppressed without explicit variant selection", () => {
    const source = { lorePieces: [{ id: "intimacy-locked", type: "intimacy", pinned: true }] };
    const result = evaluateScenario(source, "", createInitialState("chat-a"));
    assert.deepEqual(result.activated.map(piece => piece.id), ["intimacy-locked"]);
});


test("numeric-leading triggers require a non-digit boundary", () => {
    assert.equal(exactTriggerMatch("2 Sep 2029", "2 Sep"), true);
    assert.equal(exactTriggerMatch("12 Sep 2029", "2 Sep"), false);
    assert.equal(exactTriggerMatch("22 Sep 2029", "2 Sep"), false);
    assert.equal(exactTriggerMatch("Chapter 2 begins", "2"), true);
});

test("date extractor is opt-in and invalid configuration falls back cleanly", () => {
    assert.equal(extractStoryDate("Story date: 2031-09-02", undefined), null);
    assert.equal(extractStoryDate("Story date: 2031-09-02", { pattern: "Story date: (\\d{4}-\\d{2}-\\d{2})" }), "2031-09-02");
    assert.equal(extractStoryDate("No date here", { pattern: "(\\d{4}-\\d{2}-\\d{2})" }), null);
    assert.equal(extractStoryDate("2031-09-02", { pattern: "[" }), null);
});

test("ICA dialogue tag override is keyed by lore piece id", () => {
    const source = { functionLabConfig: { dialogueTagOverrides: { "1": "[Commander]" } }, lorePieces: [
        { id: "1", type: "character", title: "Alex Morgan" },
        { id: "2", type: "character", title: "Alex Rivera" }
    ] };
    const bridge = characterBridge(source, source.functionLabConfig);
    assert.equal(bridge[0].dialogueTag, "[Commander]");
    assert.equal(bridge[1].dialogueTag, "[Alex]");
});

test("recall-first trigger matching handles allowed inflections without partial-word collisions", () => {
    const cases = [
        ["Hana arrived", "Hana", true], ["Hanas arrived", "Hana", true],
        ["cities", "city", true], ["carried", "carry", true], ["citi", "city", false], ["carr", "carry", false],
        ["the warden", "the war", false], ["my petition", "my pet", false], ["class ii", "class i", false],
        ["pregnancy", "pregnan", true], ["contraceptive", "contracept", true],
        ["chasing", "chase", true], ["Amara", "ama", false], ["public", " pub", false],
        ["cane", "cane", true], ["can", "cane", false],
        ["note", "note", true], ["not", "note", false],
        ["chasing the suspect", "chase", true], ["planned carefully", "plan", true],
        ["the plan's outcome", "plan", true], ["two planners", "plan", true],
        ["Hanako arrived", "Hana", false], ["Amara arrived", "ama", false],
        ["xHana arrived", "Hana", false], [" Hana arrived", " Hana", true],
        ["Hanas arrived", " Hana", false], ["we are chasing", " chase", true]
    ];
    for (const [message, trigger, expected] of cases) assert.equal(exactTriggerMatch(message, trigger), expected, message + " / " + trigger);
});

test("recall-first matching remains bounded across the untouched real export fixture", async () => {
    const raw = JSON.parse(await readFile(new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url), "utf8"));
    assert.equal(raw.fullLoreAndCharacters.length, 275);
    let checked = 0;
    let longerWordAssertions = 0;
    for (const piece of raw.fullLoreAndCharacters) {
        const triggers = Array.isArray(piece.triggers) ? piece.triggers : [];
        for (const trigger of triggers) {
            if (typeof trigger !== "string" || !trigger.trim()) continue;
            assert.equal(exactTriggerMatch(trigger, trigger), true, "fixture trigger should match itself");
            if (/^[\p{L}\p{N} ]+$/u.test(trigger.trim()) && !/^\d/u.test(trigger.trim())) {
                const finalWord = trigger.trim().split(/\s+/u).at(-1);
                const extendedMessage = (trigger.startsWith(" ") ? " " : "") + trigger.trim() + "xyz";
                assert.equal(exactTriggerMatch(extendedMessage, trigger), [...finalWord].length >= 5 && !trigger.endsWith(" "), "only a 5+ letter final word enables arbitrary prefix continuation when no trailing-space boundary is required");
                longerWordAssertions++;
            }
            checked++;
        }
    }
    assert.ok(checked > 100, "fixture should exercise a substantial trigger set");
    assert.ok(longerWordAssertions > 0, "longer-word prefix assertion must execute for real fixture triggers");
});


test("numeric triggers reject trailing digits while preserving exact whitespace boundaries", () => {
    assert.equal(exactTriggerMatch("19120 appeared", "1912"), false);
    assert.equal(exactTriggerMatch("1912 appeared", "1912"), true);
    assert.equal(exactTriggerMatch("2 Sep 19120", "2 Sep 1912"), false);
    assert.equal(exactTriggerMatch("2 Sep 1912 arrived", "2 Sep 1912"), true);
    assert.equal(exactTriggerMatch("Hana", "Hana "), false);
    assert.equal(exactTriggerMatch("Hana entered", "Hana "), true);
    assert.equal(exactTriggerMatch(" Hana entered", " Hana"), true);
});

test("creator wildcard length requires five letters before punctuation and preserves the raw trigger", () => {
    const trigger = "abcd,";
    assert.equal(exactTriggerMatch("abcd,xyz", trigger), false);
    assert.equal(exactTriggerMatch("abcd,", trigger), true);
    assert.equal(trigger, "abcd,");
    assert.equal(exactTriggerMatch("silverware ", "silver "), false);
});

test("ordinal dates parse cleanly without treating month-plus-ordinal noise as a date", () => {
    assert.equal(parseDateTrigger("2nd Sep 1912")?.start.iso, "1912-09-02");
    assert.equal(parseDateTrigger("May 1st"), null, "a partial ordinal date needs a story year before it is parseable");
    assert.equal(isDateLikeTrigger("May 1st"), false);
});

test("header date parser checks later matches after invalid candidates", () => {
    assert.equal(extractAutoHeaderStoryDate([{ is_user: false, mes: "📅 31 Sep 1912 / 2 Sep 1912" }]), "1912-09-02");
    assert.equal(extractAutoHeaderStoryDate([{ is_user: false, mes: "📅 3 hours 1912 | 2 Sep 1912" }]), "1912-09-02");
});

test("header detection accepts weekday, time, ordinal and italic pipe dates while rejecting prose/table false positives", () => {
    assert.equal(extractAutoHeaderStoryDate([{ is_user: false, mes: "**Date:** September 2, 1912" }]), "1912-09-02");
    assert.equal(extractAutoHeaderStoryDate([{ is_user: false, mes: "2 Sep 1912 | Location" }]), "1912-09-02");
    assert.equal(extractAutoHeaderStoryDate([{ is_user: false, mes: "Mon, 2 Sep 1912, 16:30 | Location" }]), "1912-09-02");
    assert.equal(extractAutoHeaderStoryDate([{ is_user: false, mes: "2nd Sep 1912 | Location" }]), "1912-09-02");
    assert.equal(extractAutoHeaderStoryDate([{ is_user: false, mes: "*2 Sep 1912* | Location" }]), "1912-09-02");
    assert.equal(extractAutoHeaderStoryDate([{ is_user: false, mes: "| Note | September 2, 1912 |" }]), null);
    assert.equal(extractAutoHeaderStoryDate([{ is_user: false, mes: "|---|---|" }]), null);
    assert.equal(extractAutoHeaderStoryDate([{ is_user: false, mes: "The date was September 2, 1912." }]), null);
});

test("invalid stored manual date disables date gating instead of bricking dated lore", () => {
    const state = { ...createInitialState("invalid-manual-date"), currentStoryDate: "1912-02-30", currentStoryDateSource: "manual" };
    const resolved = resolveStoryDateForEvaluation([{ is_user: false, mes: "Date: 2 Sep 1912" }], state);
    assert.deepEqual(resolved, { date: "", source: "manual-invalid" });
    const result = evaluateScenario({ lorePieces: [{ id: "dated", pinned: true, triggers: ["2 Sep 1912"] }] }, "", state);
    assert.equal(result.currentStoryDate, "");
    assert.equal(result.dateGatingActive, false);
    assert.deepEqual(result.activated.map(piece => piece.id), ["dated"]);
});

test("past-dated hidden lore recalled by cleaned title or trigger activates normally, while undated hidden lore stays concealed", () => {
    const source = { lorePieces: [
        { id: "past-title", title: "News: October 1912", hidden: true, triggers: ["Oct 1912"] },
        { id: "past-trigger", title: "The October Dispatch", hidden: true, triggers: ["Oct 1912", "telegram"] },
        { id: "undated-hidden", title: "Undiscovered Secret", hidden: true, triggers: ["secret phrase"] }
    ] };
    const state = { ...createInitialState("past-hidden-recall"), currentStoryDate: "1913-06-20" };
    const result = evaluateScenario(source, "News: October 1912; telegram; secret phrase", state);
    assert.deepEqual(result.activated.map(piece => piece.id), ["past-title", "past-trigger"]);
    assert.deepEqual(result.concealed.map(piece => piece.id), ["undated-hidden"]);
    const rows = Object.fromEntries(result.trace.map(row => [row.id, row]));
    assert.equal(rows["past-title"].status, "fired");
    assert.equal(rows["past-title"].concealed, false);
    assert.equal(rows["past-trigger"].status, "fired");
    assert.equal(rows["past-trigger"].concealed, false);
    assert.equal(rows["undated-hidden"].status, "concealed");
});

test("linkedPieces from active non-concealed lore activates past-dated hidden targets normally", () => {
    const source = { lorePieces: [
        { id: "active-parent", title: "Current Dispatch", pinned: true, linkedPieces: ["past-child"] },
        { id: "past-child", title: "September 1912 Report", hidden: true, triggers: ["2 Sep 1912"] }
    ] };
    const state = { ...createInitialState("past-linked-recall"), currentStoryDate: "1913-06-20" };
    const result = evaluateScenario(source, "", state);
    assert.deepEqual(result.activated.map(piece => piece.id), ["active-parent", "past-child"]);
    assert.deepEqual(result.concealed, []);
    const childRow = result.trace.find(row => row.id === "past-child");
    assert.equal(childRow.status, "fired");
    assert.equal(childRow.concealed, false);
    assert.equal(childRow.via, "active-parent");
});
