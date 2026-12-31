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
    assert.deepEqual(result.activated.map(piece => piece.id), ["a", "b"], "a primary entry expands links even when its self-link makes it a linked child");
    assert.equal(result.trace.find(row => row.id === "c").activated, false, "a linked child cannot become a parent for a second hop");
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

test("past-dated and undated hidden lore stays locked despite cleaned-title and trigger matches", () => {
    const source = { lorePieces: [
        { id: "past-title", title: "News: October 1912", hidden: true, triggers: ["Oct 1912"] },
        { id: "past-trigger", title: "The October Dispatch", hidden: true, triggers: ["Oct 1912", "telegram"] },
        { id: "undated-hidden", title: "Undiscovered Secret", hidden: true, triggers: ["secret phrase"] }
    ] };
    const state = { ...createInitialState("past-hidden-recall"), currentStoryDate: "1913-06-20" };
    const result = evaluateScenario(source, "News: October 1912; telegram; secret phrase", state);
    assert.deepEqual(result.activated.map(piece => piece.id).sort(), ["past-title", "past-trigger"]);
    assert.deepEqual(result.concealed.map(piece => piece.id), ["undated-hidden"]);
    assert.equal(result.trace.find(row => row.id === "undated-hidden").concealed, true);
});

test("linkedPieces cannot bypass discovery locks on past-dated hidden targets", () => {
    const source = { lorePieces: [
        { id: "active-parent", title: "Current Dispatch", pinned: true, linkedPieces: ["past-child"] },
        { id: "past-child", title: "September 1912 Report", hidden: true, triggers: ["2 Sep 1912"] }
    ] };
    const state = { ...createInitialState("past-linked-recall"), currentStoryDate: "1913-06-20" };
    const result = evaluateScenario(source, "", state);
    assert.deepEqual(result.activated.map(piece => piece.id), ["active-parent"]);
    assert.deepEqual(result.concealed, []);
    const childRow = result.trace.find(row => row.id === "past-child");
    assert.equal(childRow.status, "skip");
    assert.equal(childRow.concealed, false);
    assert.match(childRow.reason, /date trigger windows have passed/);
    assert.equal(childRow.via, "direct");
});


import { buildNormalizedSearchIndex, computeSourceFingerprint, canonicalizeValue, isValidNormalizedSearchIndex, loadOrRebuildNormalizedSearchIndex } from "../runtime-contract.js";

test("normalized search index fingerprints canonical source and is immutable", () => {
 const shared = { value: "same" };
 const source = { id: "fingerprint", lorePieces: [{ id: "a", title: "Alpha", triggers: ["  exact  ", { value: " beta " }], linkedPieces: ["b", { id: "c" }], content: "body", extra: shared }, { id: "b", name: "Beta" }], resolvedImages: [{ label: "Z", url: "/z" }, { label: "A", url: "/a" }] };
 const index = buildNormalizedSearchIndex(source);
 assert.match(index.sourceFingerprint, /^[a-f0-9]{32}$/);
 assert.deepEqual(index.lorePieces[0].triggers, ["  exact  ", " beta "]);
 assert.deepEqual(index.lorePieces[0].linkedPieces, ["b", "c"]);
 assert.ok(Object.isFrozen(index) && Object.isFrozen(index.lorePieces) && Object.isFrozen(index.lorePieces[0]));
 assert.throws(() => { index.lorePieces[0].title = "changed"; }, TypeError);
 assert.throws(() => { delete index.byId.a; }, TypeError);
 const before = JSON.stringify(index);
 try { index.lorePieces.push({ id: "x" }); } catch {}
 assert.equal(JSON.stringify(index), before);
 assert.equal(isValidNormalizedSearchIndex(index, source, source.resolvedImages), true);
});
test("canonical fingerprint handles DAGs, special values and circular references", () => {
 const shared = { nested: { z: 1, a: 2 } };
 assert.doesNotThrow(() => canonicalizeValue({ left: shared, right: shared }));
 assert.deepEqual(canonicalizeValue([NaN, Infinity, -Infinity, 1n, new Date(), new Map(), /x/]), [null,null,null,null,null,null,null]);
 assert.deepEqual(canonicalizeValue({ omit: 1n, date: new Date(), keep: -0 }), { keep: 0 });
 const circular = {}; circular.self = circular;
 assert.throws(() => canonicalizeValue(circular), TypeError);
 const a = { id: "x", lorePieces: [{ id: "a", triggers: [{ text: "go", value: "go" }] }] };
 const b = { lorePieces: [{ triggers: [{ value: "go", text: "go" }], id: "a" }], id: "x" };
 assert.equal(computeSourceFingerprint(a), computeSourceFingerprint(b));
});
test("fingerprint tracks record order and image content but not image input order", () => {
 const one = { id: "x", lorePieces: [{ id: "a" }, { id: "b" }], resolvedImages: [{ label: "B", url: "b" }, { label: "A", url: "a" }] };
 const reordered = { ...one, lorePieces: [...one.lorePieces].reverse(), resolvedImages: [...one.resolvedImages].reverse() };
 assert.notEqual(computeSourceFingerprint(one, one.resolvedImages), computeSourceFingerprint(reordered, reordered.resolvedImages));
 const sameRecords = { ...one, resolvedImages: [...one.resolvedImages].reverse() };
 assert.equal(computeSourceFingerprint(one, one.resolvedImages), computeSourceFingerprint(sameRecords, sameRecords.resolvedImages));
});
test("resolved image changes invalidate v3 index despite stable source id and count", () => {
 const source = { id: "images", lorePieces: [{ id: "a" }], resolvedImages: [{ label: "Portrait", url: "/old" }] };
 const old = buildNormalizedSearchIndex(source);
 source.resolvedImages = [{ label: "Portrait", url: "/new" }];
 assert.equal(isValidNormalizedSearchIndex(old, source, source.resolvedImages), false);
 const fresh = buildNormalizedSearchIndex(source);
 assert.equal(fresh.imageByLabel.portrait, "/new");
});
test("structural tampering and throwing getters are rejected safely", () => {
 const source = { id: "tamper", lorePieces: [{ id: "a", type: "rule", triggers: ["go"], linkedPieces: ["b"] }], resolvedImages: [{ label: "A", url: "/a" }] };
 const original = buildNormalizedSearchIndex(source);
 for (const key of ["byId","byType","byTrigger","relationships","imageByLabel"]) {
  const candidate = JSON.parse(JSON.stringify(original));
  candidate[key] = {};
  assert.equal(isValidNormalizedSearchIndex(candidate, source, source.resolvedImages), false, key);
 }
 const throwing = Object.create(null);
 Object.defineProperty(throwing, "schemaVersion", { get() { throw new Error("getter"); } });
 assert.equal(isValidNormalizedSearchIndex(throwing, source, source.resolvedImages), false);
});
test("storage rejects schema v2 and tampered v3 indexes and persists rebuilt v3", async () => {
 const values = new Map();
 const storage = { async getItem(k) { return values.get(k) ?? null; }, async setItem(k,v) { values.set(k,v); } };
 const source = { id: "storage", lorePieces: [{ id: "a" }] };
 const binding = { blueprintId: "storage", contentHash: "hash" };
 const key = "functionlab.blueprints.v2:storage:hash:normalized-index:v1";
 values.set(key, JSON.stringify({ schemaVersion: 2, sourceId: "storage", recordCount: 1 }));
 const first = await loadOrRebuildNormalizedSearchIndex(source,binding,storage);
 assert.equal(first.schemaVersion,3);
 const tampered = JSON.parse(JSON.stringify(first)); tampered.byId.a = 99;
 values.set(key,JSON.stringify(tampered));
 const second = await loadOrRebuildNormalizedSearchIndex(source,binding,storage);
 assert.equal(second.byId.a,0);
 assert.equal(JSON.parse(values.get(key)).schemaVersion,3);
});


test("date-matched hidden records remain locked until discovered", () => {
 const state={...createInitialState("hidden-date"),currentStoryDate:"1912-09-02"};
 const result=evaluateScenario({lorePieces:[{id:"hidden",hidden:true,triggers:["2 Sep 1912"]}]}, "", state);
 assert.deepEqual(result.activated.map(x=>x.id),["hidden"]);
 assert.deepEqual(result.concealed,[]);
});

test("News and event records fail closed when undated or malformed, but ignore descriptive triggers as dates", () => {
 const state={...createInitialState("event-fail"),currentStoryDate:"1912-09-02"};
 for (const mode of ["full-match","full-scenario"]) {
  for (const piece of [
   {id:"undated-news",title:"News: The Dispatch",pinned:true},
   {id:"bad-event",type:"event",title:"Festival",triggers:["31 Sep 1912"],pinned:true}
  ]) {
   const result=evaluateScenario({lorePieces:[piece]},"The Dispatch; Festival",state,{mode});
   assert.equal(result.activated.length,0);
  }
 }
 const valid=evaluateScenario({lorePieces:[{id:"valid-event",type:"event",title:"News: Autumn Festival",triggers:["2 Sep 1912","festival"]}]},"festival",state);
 assert.deepEqual(valid.activated.map(x=>x.id),["valid-event"]);
});

test("News multi-date windows distinguish matches, future dates, gaps and malformed candidates", () => {
 const make=(date,message="")=>evaluateScenario({lorePieces:[{id:"news",title:"News: Archive",triggers:["2 Sep 1912","10 Sep 1912","telegram"]}]},message,{...createInitialState("news-window"),currentStoryDate:date});
 assert.equal(make("1912-09-02").activated.length,1);
 assert.equal(make("1912-09-05","telegram").activated.length,1);
 assert.equal(make("1912-09-05").activated.length,0);
 assert.equal(make("1912-08-30","telegram").concealed.length,1);
 const malformed=evaluateScenario({lorePieces:[{id:"bad",title:"News: Archive",triggers:["2 Sep 1912","31 Sep 1912","telegram"]}]},"telegram",{...createInitialState("bad-news"),currentStoryDate:"1912-09-02"});
 assert.equal(malformed.activated.length,0);
});

test("primary activation sources expand linked records exactly one hop", () => {
 const source={lorePieces:[
  {id:"direct",triggers:["open"],linkedPieces:["direct-child"]},
  {id:"pinned",pinned:true,linkedPieces:["pinned-child"]},
  {id:"dated",triggers:["2 Sep 1912"],linkedPieces:["dated-child"]},
  {id:"concealed-parent",hidden:true,triggers:["secret"],linkedPieces:["concealed-child"]},
  {id:"direct-child",linkedPieces:["grandchild"]},{id:"pinned-child"},{id:"dated-child"},{id:"concealed-child",linkedPieces:["should-not-link"]},{id:"grandchild"},{id:"should-not-link"}
 ]};
 const state={...createInitialState("one-hop"),currentStoryDate:"1912-09-02"};
 const result=evaluateScenario(source,"open; secret",state);
 const ids=result.activated.map(x=>x.id);
 assert.ok(ids.includes("direct-child") && ids.includes("pinned-child") && ids.includes("dated-child"));
 assert.ok(!ids.includes("grandchild") && !ids.includes("should-not-link"));
 assert.ok(result.concealed.some(x=>x.id==="concealed-parent"));
 assert.equal(result.trace.find(x=>x.id==="concealed-parent").status,"concealed");
 assert.ok(!result.concealed.some(x=>x.id==="concealed-child"));
 assert.ok(!result.activated.some(x=>x.id==="concealed-child"));
});

test("global index cache stays bounded and tampered supplied indexes are rejected", () => {
 const sources=Array.from({length:40},(_,i)=>({id:"cache-"+i,lorePieces:[{id:"piece-"+i,triggers:["token"]}]}));
 for(const source of sources) assert.equal(evaluateScenario(source,"token",createInitialState("cache")).activated.length,1);
 const original=sources[39], tampered=JSON.parse(JSON.stringify(buildNormalizedSearchIndex(original)));
 tampered.sourceId=original.id; tampered.recordCount=original.lorePieces.length; tampered.byId={};
 const result=evaluateScenario(original,"token",createInitialState("tamper"),{index:tampered});
 assert.equal(result.activated.length,1);
 const changed={id:"images-cache",lorePieces:[{id:"portrait"}],resolvedImages:[{label:"P",url:"/new"}]};
 const stale=buildNormalizedSearchIndex({...changed,resolvedImages:[{label:"P",url:"/old"}]});
 assert.equal(evaluateScenario(changed,"",createInitialState("images"),{index:stale}).activated.length,0);
});


function descriptiveScenario(characters, prompt, options = {}, state = createInitialState("descriptive-test")) {
    return evaluateScenario({ lorePieces: characters }, prompt, state, options);
}

test("descriptive matching extracts all physical sections and ignores ordinary prose headings", () => {
    const character = { id: "character-a", type: "character", title: "Named Character", triggers: ["Named Character"],
        content: "# Appearance\nAuburn hair worn loose.\n# Backstory\nA famous appearance in the old court.\n[LOOKS]\nGreen eyes." };
    const result = descriptiveScenario([character], "the auburn haired girl with green eyes");
    assert.deepEqual(result.activated.map(piece => piece.id), ["character-a"]);
    const proseOnly = descriptiveScenario([{ ...character, id: "character-b", content: "Her appearance was striking. Auburn hair and green eyes." }], "auburn hair");
    assert.deepEqual(proseOnly.activated, []);
});

test("physical descriptor isolation excludes backstory after an appearance section", () => {
    const result = descriptiveScenario([{ id: "isolated", type: "character", title: "Named Person", triggers: ["Named Person"],
        content: "# Appearance\nBlack hair and green eyes.\n# Backstory\nAuburn hair and blue eyes." }], "auburn hair");
    assert.deepEqual(result.activated, []);
});

test("descriptive normalization is symmetrical, Unicode-aware and strictly adjacent within clauses", () => {
    const character = { id: "normal", type: "character", title: "Named Person", triggers: ["Named Person"],
        content: "## Physical Description\nGray-eyed, Ａｕｂｕｒｎ-haired." };
    assert.equal(descriptiveScenario([character], "ＥＹＥ / grey").activated.length, 1);
    assert.equal(descriptiveScenario([character], "auburn curtains and long hair").activated.length, 0);
    assert.equal(descriptiveScenario([character], "auburn, hair").activated.length, 0);
});

test("scenario lore title tokens exclude descriptive phrase matches", () => {
    const result = descriptiveScenario([
        { id: "character", type: "character", title: "Named Person", triggers: ["Named Person"], content: "# Appearance\nAuburn hair." },
        { id: "lore", type: "location", title: "Auburn", content: "A location." }
    ], "auburn hair");
    assert.deepEqual(result.activated.map(piece => piece.id), ["lore"], "the non-character title may still activate through its primary cleaned-title path");
    assert.equal(result.activated.some(piece => piece.id === "character"), false);
});

test("corpus specificity rejects traits shared by three cards and corroborates two disjoint same-clause traits", () => {
    const shared = ["a", "b", "c"].map(id => ({ id, type: "character", title: "Person " + id, triggers: ["Person " + id],
        content: "# Appearance\nAuburn hair." }));
    assert.deepEqual(descriptiveScenario(shared, "auburn hair").activated, []);
    const corpus = [
        { id: "a", type: "character", title: "Person A", triggers: ["Person A"], content: "# Appearance\nAuburn hair and green eyes." },
        { id: "b", type: "character", title: "Person B", triggers: ["Person B"], content: "# Appearance\nAuburn hair and blue eyes." },
        { id: "c", type: "character", title: "Person C", triggers: ["Person C"], content: "# Appearance\nAuburn hair and brown eyes." },
        { id: "d", type: "character", title: "Person D", triggers: ["Person D"], content: "# Appearance\nBlack hair and green eyes." }
    ];
    const corroborated = descriptiveScenario(corpus, "auburn hair with green eyes");
    assert.deepEqual(corroborated.activated.map(piece => piece.id), ["a"]);
    const overlapCorpus = ["x", "y", "z"].map(id => ({ id, type: "character", title: "Person " + id,
        content: "# Appearance\nAuburn hair long." }));
    const overlap = descriptiveScenario(overlapCorpus, "auburn hair long");
    assert.deepEqual(overlap.activated, []);
});

test("small corpus specificity requires at least one phrase token in no more than two cards", () => {
    const make = third => [
        { id: "a", type: "character", title: "Person A", content: "# Appearance\nAuburn hair." },
        { id: "b", type: "character", title: "Person B", content: "# Appearance\nAuburn hair." },
        { id: "c", type: "character", title: "Person C", content: "# Appearance\n" + third }
    ];
    assert.deepEqual(descriptiveScenario(make("Auburn hair and blue eyes."), "auburn hair").activated, []);
    assert.equal(descriptiveScenario(make("Black hair and blue eyes."), "auburn hair").activated.length, 2);
});

test("descriptive ties preserve every candidate and never replace primary activations", () => {
    const tied = [
        { id: "a", type: "character", title: "Person A", content: "# Appearance\nAuburn hair." },
        { id: "b", type: "character", title: "Person B", content: "# Appearance\nAuburn hair." }
    ];
    assert.deepEqual(descriptiveScenario(tied, "auburn hair").activated.map(piece => piece.id), ["a", "b"]);
    const primary = descriptiveScenario([
        { id: "primary", type: "character", title: "Named Person", triggers: ["auburn"], content: "# Appearance\nAuburn hair." },
        { id: "secondary", type: "character", title: "Other Person", content: "# Appearance\nAuburn hair." }
    ], "auburn hair");
    assert.equal(primary.activated.find(piece => piece.id === "primary") !== undefined, true);
    assert.equal(primary.trace.find(row => row.id === "primary").activationSource.type, "trigger");
});

test("descriptive matching respects smartActivation, discovery, date gates and primary-only linked expansion", () => {
    const base = [
        { id: "disabled-smart", type: "character", title: "Person A", smartActivation: false, content: "# Appearance\nAuburn hair." },
        { id: "hidden", type: "character", title: "Person B", hidden: true, content: "# Appearance\nAuburn hair." },
        { id: "descriptive-parent", type: "character", title: "Person C", content: "# Appearance\nAuburn hair.", linkedPieces: ["child"] },
        { id: "child", title: "Linked Child" }
    ];
    const locked = descriptiveScenario(base.slice(0, 2), "auburn hair");
    assert.deepEqual(locked.activated, []);
    const unlocked = descriptiveScenario([{ ...base[1], id: "discovered", hidden: true }], "auburn hair", {},
        { ...createInitialState("discovered"), discoveredIds: ["discovered"] });
    assert.deepEqual(unlocked.activated.map(piece => piece.id), ["discovered"]);
    const linked = descriptiveScenario(base.slice(2), "auburn hair");
    assert.deepEqual(linked.activated.map(piece => piece.id), ["descriptive-parent"]);
    assert.equal(linked.trace.find(row => row.id === "child").activated, false);

    for (const futureLoreMode of ["blocked", "concealed"]) {
        const futureState = { ...createInitialState("future-descriptive"), currentStoryDate: "1912-09-01" };
        const future = descriptiveScenario([{ id: "future", type: "character", title: "Future Person", triggers: ["2 Sep 1912"],
            content: "# Appearance\nAuburn hair." }], "auburn hair", { futureLoreMode }, futureState);
        assert.deepEqual(future.activated, []);
        const futureDirect = descriptiveScenario([{ id: "future-direct", type: "character", title: "Future Person", triggers: ["2 Sep 1912", "auburn"],
            content: "# Appearance\nAuburn hair." }], "auburn hair", { futureLoreMode }, futureState);
        assert.deepEqual(futureDirect.activated, []);
        if (futureLoreMode === "concealed") assert.equal(futureDirect.concealed.length, 1);
    }
    const pastState = { ...createInitialState("past-descriptive"), currentStoryDate: "1913-09-03" };
    const past = descriptiveScenario([{ id: "past", type: "character", title: "Past Person", triggers: ["2 Sep 1912"],
        content: "# Appearance\nAuburn hair." }], "auburn hair", { futureLoreMode: "blocked" }, pastState);
    assert.deepEqual(past.activated, []);
    const pastDirect = descriptiveScenario([{ id: "past-direct", type: "character", title: "Past Person", triggers: ["2 Sep 1912", "auburn"],
        content: "# Appearance\nAuburn hair." }], "auburn hair", { futureLoreMode: "concealed" }, pastState);
    assert.equal(pastDirect.activated.length, 1);
    assert.equal(pastDirect.trace.find(row => row.id === "past-direct").activationSource.type, "trigger");
});


test("score bands, weight normalization, semantic helper, trace defaults and source immutability", async () => {
    const { scoreSemanticMatch } = await import("../lore-engine.js");
    assert.equal(scoreSemanticMatch(0),50); assert.equal(scoreSemanticMatch(0.5),75); assert.equal(scoreSemanticMatch(1),99);
    for(const value of [-0.1,1.1,NaN,"0.5"]) assert.equal(scoreSemanticMatch(value),null);
    const source={lorePieces:[
        {id:"pin",pinned:true,weight:0},
        {id:"trigger",triggers:["go"],weight:0},
        {id:"title",title:"Named Place",weight:0},
        {id:"full",weight:0},
        {id:"skip",triggers:["never"]},
        {id:"high",pinned:true,weight:999999},
        {id:"low",pinned:true,weight:-999999},
        {id:"nan",pinned:true,weight:NaN},
        {id:"missing",pinned:true}
    ]};
    const before=JSON.stringify(source);
    const result=evaluateScenario(source,"go; Named Place",createInitialState("scores"));
    const score=id=>result.activated.find(piece=>piece.id===id)?.score;
    assert.equal(score("pin"),1100); assert.equal(score("high"),1199); assert.equal(score("low"),1001);
    assert.equal(score("nan"),1100); assert.equal(score("missing"),1100);
    assert.equal(score("trigger"),750); assert.equal(score("title"),600);
    const fullBand=evaluateScenario({lorePieces:[{id:"full",weight:0}]},"",createInitialState("full-band"),{mode:"full-scenario"});
    assert.equal(fullBand.activated[0].score,150);
    const skipped=result.trace.find(row=>row.id==="skip");
    assert.deepEqual({score:skipped.score,matchedBy:skipped.matchedBy,reasons:skipped.reasons},{score:0,matchedBy:[],reasons:[]});
    assert.equal(JSON.stringify(source),before);
    assert.ok(result.activated.every(piece=>Number.isInteger(piece.score)&&Array.isArray(piece.matchedBy)&&Array.isArray(piece.reasons)));
});

test("multi-parent links aggregate max score, deterministic winner and strict one-hop exclusion", () => {
    const make=reverse=>({lorePieces:(reverse?[
        {id:"low-parent",pinned:true,linkedPieces:["child"]},
        {id:"high-parent",pinned:true,weight:100,linkedPieces:["child"]},
        {id:"child",linkedPieces:["grandchild"]},
        {id:"grandchild"}
    ]:[
        {id:"high-parent",pinned:true,weight:100,linkedPieces:["child"]},
        {id:"low-parent",pinned:true,linkedPieces:["child"]},
        {id:"child",linkedPieces:["grandchild"]},
        {id:"grandchild"}
    ])});
    const a=evaluateScenario(make(false),"",createInitialState("multi"));
    const b=evaluateScenario(make(true),"",createInitialState("multi"));
    const childA=a.activated.find(x=>x.id==="child"),childB=b.activated.find(x=>x.id==="child");
    assert.equal(childA.score,childB.score);
    assert.equal(childA.score,450);
    assert.equal(childA.matchedBy.includes("linked"),true);
    assert.equal(a.trace.find(x=>x.id==="child").activationSource.parentId,"high-parent");
    assert.equal(a.trace.find(x=>x.id==="child").via,"high-parent");
    assert.equal(b.trace.find(x=>x.id==="child").via,"high-parent");
    assert.equal(a.activated.some(x=>x.id==="grandchild"),false);
});

test("future linked records remain concealed and provenance is merged without gate bypass", () => {
    const state={...createInitialState("future-linked"),currentStoryDate:"1912-09-01"};
    const result=evaluateScenario({lorePieces:[
        {id:"parent",pinned:true,linkedPieces:["future"]},
        {id:"future",title:"Future Event",type:"event",triggers:["2 Sep 1912"]}
    ]},"",state);
    assert.equal(result.activated.some(x=>x.id==="future"),false);
    const item=result.concealed.find(x=>x.id==="future");
    assert.ok(item); assert.ok(item.matchedBy.includes("linked"));
    assert.equal(result.trace.find(x=>x.id==="future").concealed,true);
});

test("score ordering is descending across activation bands and linked low-parent exception", () => {
    const result=evaluateScenario({lorePieces:[
        {id:"pin",pinned:true,weight:0,linkedPieces:["linked"]},
        {id:"trigger",triggers:["go"]},
        {id:"title",title:"Named Place"},
        {id:"linked"},
        {id:"descriptive",type:"character",content:"# Appearance\nAuburn hair."}
    ]},"go; Named Place; auburn hair",createInitialState("ordering"));
    const scores=Object.fromEntries(result.activated.map(piece=>[piece.id,piece.score]));
    const descriptive=descriptiveScenario([{id:"descriptive",type:"character",content:"# Appearance\nAuburn hair."}],"auburn hair").activated[0].score;
    assert.ok(scores.pin>scores.trigger&&scores.trigger>scores.title&&scores.title>scores.linked&&scores.linked>descriptive,JSON.stringify({...scores,descriptive}));
    const full=evaluateScenario({lorePieces:[{id:"full"}]},"",createInitialState("full"),{mode:"full-scenario"});
    assert.equal(full.activated[0].score,150);
    const state={...createInitialState("low"),currentStoryDate:"1912-09-01"};
    const low=evaluateScenario({lorePieces:[{id:"parent",linkedPieces:["future"]},{id:"future",type:"lore",triggers:["2 Sep 1912"]}]},"",state,{mode:"full-scenario"});
    assert.equal(low.activated.find(x=>x.id==="parent").score,150);
    assert.equal(low.concealed.find(x=>x.id==="future").score,149);
});

test("multi-path primary activation deduplicates provenance and keeps direct metadata", () => {
    const result=evaluateScenario({lorePieces:[
        {id:"parent",pinned:true,linkedPieces:["multi"]},
        {id:"multi",pinned:true,triggers:["go"],title:"Multi Place"}
    ]},"go; Multi Place",createInitialState("paths"));
    const item=result.activated.find(x=>x.id==="multi"),row=result.trace.find(x=>x.id==="multi");
    assert.equal(result.activated.filter(x=>x.id==="multi").length,1);
    assert.deepEqual(item.matchedBy,["pinned","trigger","cleaned-title","linked"]);
    assert.equal(row.via,"direct"); assert.equal(row.activationSource.type,"pinned");
});

test("scored evaluation of the complete real fixture is deterministic, unique and non-mutating", async () => {
    const raw=JSON.parse(await readFile(new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json",import.meta.url),"utf8"));
    const source={lorePieces:raw.fullLoreAndCharacters};
    assert.equal(source.lorePieces.length,275);
    const before=JSON.stringify(source);
    const state=createInitialState("fixture-scored");
    const first=evaluateScenario(source,"",state,{mode:"full-scenario"});
    const second=evaluateScenario(source,"",state,{mode:"full-scenario"});
    assert.equal(JSON.stringify(source),before);
    for(const records of [first.activated,first.concealed]) {
        const ids=records.map(piece=>piece.id);
        assert.equal(new Set(ids).size,ids.length);
        for(const piece of records) {
            assert.ok(Number.isInteger(piece.score));
            assert.ok(piece.score>=50&&piece.score<=1199);
            assert.ok(Array.isArray(piece.matchedBy)&&Array.isArray(piece.reasons));
        }
    }
    assert.deepEqual(first.activated.map(({id,score,matchedBy,reasons})=>({id,score,matchedBy,reasons})),
        second.activated.map(({id,score,matchedBy,reasons})=>({id,score,matchedBy,reasons})));
    assert.deepEqual(first.concealed.map(({id,score,matchedBy,reasons})=>({id,score,matchedBy,reasons})),
        second.concealed.map(({id,score,matchedBy,reasons})=>({id,score,matchedBy,reasons})));
});

test("date, title, linked, descriptive and full-scenario score formulas honor fixed weight clamps", () => {
    const dateState={...createInitialState("date-band"),currentStoryDate:"1912-09-02"};
    const date=evaluateScenario({lorePieces:[{id:"date",triggers:["2 Sep 1912","bell"],weight:0}]},"bell",dateState);
    assert.equal(date.activated[0].score,765);
    const dateLow=evaluateScenario({lorePieces:[{id:"date-low",triggers:["2 Sep 1912"],weight:-999999}]},"",dateState);
    assert.equal(dateLow.activated[0].score,700);
    const title=evaluateScenario({lorePieces:[{id:"title",title:"The Old Tower",weight:0}]},"The Old Tower; Old Tower",createInitialState("title-band"));
    assert.equal(title.activated[0].score,610);
    const linked=evaluateScenario({lorePieces:[
        {id:"parent",pinned:true,linkedPieces:["up","down"]},
        {id:"up",weight:999999},{id:"down",weight:-999999}
    ]},"",createInitialState("linked-band"));
    assert.equal(linked.activated.find(piece=>piece.id==="up").score,499);
    assert.equal(linked.activated.find(piece=>piece.id==="down").score,401);
    const descriptive=(weight,prompt)=>descriptiveScenario([{id:"descriptor",type:"character",weight,content:"# Appearance\nAuburn hair and green eyes."}],prompt).activated[0].score;
    assert.equal(descriptive(0,"auburn hair with green eyes"),280);
    assert.equal(descriptive(999999,"auburn hair with green eyes"),329);
    assert.equal(descriptive(-999999,"auburn hair with green eyes"),231);
    const fullHigh=evaluateScenario({lorePieces:[{id:"full-high",weight:999999}]},"",createInitialState("full-high"),{mode:"full-scenario"});
    const fullLow=evaluateScenario({lorePieces:[{id:"full-low",weight:-999999}]},"",createInitialState("full-low"),{mode:"full-scenario"});
    assert.equal(fullHigh.activated[0].score,199);
    assert.equal(fullLow.activated[0].score,101);
});

test("shuffling source records preserves per-ID score and provenance while source order breaks score ties", () => {
    const pieces=[
        {id:"parent-pinned",pinned:true,linkedPieces:["child"]},
        {id:"parent-trigger",triggers:["go"],linkedPieces:["child"]},
        {id:"child"},
        {id:"tie-a",pinned:true},
        {id:"tie-b",pinned:true}
    ];
    const evaluate=items=>evaluateScenario({lorePieces:items},"go",createInitialState("shuffle"));
    const first=evaluate(pieces),second=evaluate([pieces[4],pieces[2],pieces[1],pieces[0],pieces[3]]);
    const project=result=>Object.fromEntries([...result.activated,...result.concealed].map(piece=>[piece.id,{score:piece.score,matchedBy:piece.matchedBy,reasons:piece.reasons}]));
    assert.deepEqual(project(first),project(second));
    assert.deepEqual(first.activated.filter(piece=>piece.score===1100).map(piece=>piece.id),["parent-pinned","tie-a","tie-b"]);
    assert.deepEqual(second.activated.filter(piece=>piece.score===1100).map(piece=>piece.id),["tie-b","parent-pinned","tie-a"]);
    assert.equal(first.trace.find(row=>row.id==="child").via,"parent-pinned");
    assert.equal(second.trace.find(row=>row.id==="child").via,"parent-pinned");
});


test("Japanese girl appearance descriptors match while ambiguous generic traits stay out", () => {
    const japaneseGirl = { id: "japanese-girl", type: "character", title: "Hana", triggers: ["Hana"],
        content: "# APPEARANCE\nA small Japanese girl." };
    const japaneseResult = descriptiveScenario([japaneseGirl], "Japanese girl");
    assert.deepEqual(japaneseResult.activated.map(piece => piece.id), ["japanese-girl"], JSON.stringify({ trace: japaneseResult.trace, concealed: japaneseResult.concealed }));
    assert.deepEqual(descriptiveScenario([japaneseGirl], "small Japanese girl").activated.map(piece => piece.id), ["japanese-girl"]);
    const candidates = ["a", "b", "c"].map(id => ({ id, type: "character", title: id.toUpperCase(),
        content: "# APPEARANCE\nBlack hair." }));
    assert.deepEqual(descriptiveScenario(candidates, "black hair").activated, []);
});


test("descriptive trait compounds normalize space-separated and hyphenated forms identically", () => {
    const cases = [
        { description: "Auburn-haired.", prompts: ["auburn haired", "auburn-haired"] },
        { description: "Green-eyed.", prompts: ["green eyed", "green-eyed"] },
        { description: "Dark-skinned.", prompts: ["dark skinned", "dark-skinned"] }
    ];
    for (const [index, item] of cases.entries()) {
        const character = { id: "compound-" + index, type: "character", title: "Person " + index,
            content: "# Appearance\n" + item.description };
        for (const prompt of item.prompts) {
            assert.deepEqual(descriptiveScenario([character], prompt).activated.map(piece => piece.id), [character.id],
                item.description + " should match " + prompt);
        }
    }
});

test("real Lunmere fixture descriptive matching persists only within scanDepth", async () => {
    const raw = JSON.parse(await readFile(new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url), "utf8"));
    const celeste = raw.fullLoreAndCharacters.find(piece => piece.type === "character" && piece.title === "Celeste Rothwell");
    assert.ok(celeste, "fixture must contain Celeste Rothwell");
    const source = { lorePieces: raw.fullLoreAndCharacters };
    const state = createInitialState("fixture-descriptive-window");
    const user = mes => ({ mes, is_user: true });
    const assistant = mes => ({ mes, is_user: false });
    const evaluate = messages => evaluateScenario(source, messages, state, { scanDepth: 3 });
    const first = evaluate([user("the auburn haired girl")]);
    const hyphenated = evaluate([user("the auburn-haired girl")]);
    assert.ok(first.activated.some(piece => piece.id === celeste.id), JSON.stringify(first.trace.find(row => row.id === celeste.id)));
    assert.ok(hyphenated.activated.some(piece => piece.id === celeste.id));
    assert.equal(first.trace.find(row => row.id === celeste.id).activationSource.type, "descriptive");
    const followUp = evaluate([user("the auburn haired girl"), assistant("A quiet pause."), user("I ask her name")]);
    assert.ok(followUp.activated.some(piece => piece.id === celeste.id), "description remains inside the three-message window");
    const outside = evaluate([user("the auburn haired girl"), assistant("A quiet pause."), user("I ask her name"), user("We continue walking.")]);
    assert.equal(outside.activated.some(piece => piece.id === celeste.id), false, "description at index zero is outside the three-message window");
});

test("real fixture descriptive evidence stacks independently and rechecks eligibility", async () => {
    const raw = JSON.parse(await readFile(new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url), "utf8"));
    const characters = raw.fullLoreAndCharacters.filter(piece => piece.type === "character");
    const celeste = characters.find(piece => piece.title === "Celeste Rothwell");
    const seraphine = characters.find(piece => piece.title === "Seraphine Rothwell");
    assert.ok(celeste && seraphine, "fixture must contain both character records");
    const source = { lorePieces: raw.fullLoreAndCharacters };
    const messages = [
        { mes: "the auburn haired girl", is_user: true },
        { mes: "I ask her name", is_user: true },
        { mes: "the white gold haired woman", is_user: true },
        { mes: "I turn toward the newcomer", is_user: true }
    ];
    const result = evaluateScenario(source, messages, createInitialState("fixture-descriptive-stack"), { scanDepth: 4 });
    const activeIds = result.activated.map(piece => piece.id);
    assert.ok(activeIds.includes(celeste.id), "older Celeste evidence must survive a newer description");
    assert.ok(activeIds.includes(seraphine.id), "newer Seraphine description must independently activate Seraphine");
    const disabledState = { ...createInitialState("fixture-descriptive-disabled"), stateOverlay: { disabledIds: [celeste.id] } };
    const disabled = evaluateScenario(source, messages, disabledState, { scanDepth: 4 });
    assert.equal(disabled.activated.some(piece => piece.id === celeste.id), false, "disabled IDs are rechecked on every evaluation");
    assert.ok(disabled.activated.some(piece => piece.id === seraphine.id), "other eligible character evidence remains active");
});

// ---------------------------------------------------------------------------
// Effective scenario runtime integration tests
// ---------------------------------------------------------------------------

import { buildEffectiveScenario } from "../playthrough-state.js";

test("effective scenario incorporates newly added record trigger activation", () => {
    const blueprint = { id: "eff-1", lorePieces: [
        { id: "root", type: "lore", title: "Root", content: "root", triggers: ["root"], pinned: false, hidden: false, weight: 0 }
    ] };
    const state = { ...createInitialState("eff-add"), scenarioEdits: {
        schemaVersion: 1,
        overrides: {},
        added: [{ id: "new-entry", type: "lore", title: "New Entry", content: "new", triggers: ["new-trigger"], pinned: false, hidden: false, weight: 0 }],
        deleted: [],
        metadata: {}
    } };
    const effective = buildEffectiveScenario(blueprint, state);
    const result = evaluateScenario(effective, "root; new-trigger", createInitialState("eff-add"));
    assert.deepEqual(result.activated.map(p => p.id).sort(), ["new-entry", "root"]);
});

test("effective scenario incorporates modified trigger activation", () => {
    const blueprint = { id: "eff-2", lorePieces: [
        { id: "mod", type: "lore", title: "Mod", content: "mod", triggers: ["old-trigger"], pinned: false, hidden: false, weight: 0 }
    ] };
    const state = { ...createInitialState("eff-mod"), scenarioEdits: {
        schemaVersion: 1,
        overrides: { mod: { triggers: ["new-trigger"] } },
        added: [],
        deleted: [],
        metadata: {}
    } };
    const effective = buildEffectiveScenario(blueprint, state);
    const result = evaluateScenario(effective, "new-trigger", createInitialState("eff-mod"));
    assert.deepEqual(result.activated.map(p => p.id), ["mod"]);
    const result2 = evaluateScenario(effective, "old-trigger", createInitialState("eff-mod"));
    assert.equal(result2.activated.length, 0, "old trigger no longer matches");
});

test("effective scenario excludes deleted entries", () => {
    const blueprint = { id: "eff-3", lorePieces: [
        { id: "keep", type: "lore", title: "Keep", content: "keep", triggers: ["keep"], pinned: false, hidden: false, weight: 0 },
        { id: "gone", type: "lore", title: "Gone", content: "gone", triggers: ["gone"], pinned: false, hidden: false, weight: 0 }
    ] };
    const state = { ...createInitialState("eff-del"), scenarioEdits: {
        schemaVersion: 1,
        overrides: {},
        added: [],
        deleted: ["gone"],
        metadata: {}
    } };
    const effective = buildEffectiveScenario(blueprint, state);
    const result = evaluateScenario(effective, "keep; gone", createInitialState("eff-del"));
    assert.deepEqual(result.activated.map(p => p.id), ["keep"]);
    assert.ok(!result.activated.some(p => p.id === "gone"), "deleted entry not activated");
});

test("effective scenario applies pinned scoring", () => {
    const blueprint = { id: "eff-4", lorePieces: [
        { id: "unpinned", type: "lore", title: "Unpinned", content: "u", triggers: ["t"], pinned: false, hidden: false, weight: 0 },
        { id: "pin", type: "lore", title: "Pin", content: "p", triggers: ["t"], pinned: false, hidden: false, weight: 0 }
    ] };
    const state = { ...createInitialState("eff-pin"), scenarioEdits: {
        schemaVersion: 1,
        overrides: { pin: { pinned: true } },
        added: [],
        deleted: [],
        metadata: {}
    } };
    const effective = buildEffectiveScenario(blueprint, state);
    const result = evaluateScenario(effective, "t", createInitialState("eff-pin"));
    const pinScore = result.activated.find(p => p.id === "pin").score;
    const unpinScore = result.activated.find(p => p.id === "unpinned").score;
    assert.ok(pinScore > unpinScore, "pinned entry has higher score");
});

test("effective scenario respects hidden-entry safeguards", () => {
    const blueprint = { id: "eff-5", lorePieces: [
        { id: "hidden", type: "lore", title: "Hidden", content: "h", triggers: ["secret"], pinned: false, hidden: true, weight: 0 }
    ] };
    const state1 = { ...createInitialState("eff-hid1"), scenarioEdits: {
        schemaVersion: 1, overrides: {}, added: [], deleted: [], metadata: {}
    }, discoveredIds: [] };
    const effective1 = buildEffectiveScenario(blueprint, state1);
    const result1 = evaluateScenario(effective1, "secret", state1);
    assert.deepEqual(result1.activated, []);
    const state2 = { ...createInitialState("eff-hid2"), scenarioEdits: {
        schemaVersion: 1, overrides: {}, added: [], deleted: [], metadata: {}
    }, discoveredIds: ["hidden"] };
    const effective2 = buildEffectiveScenario(blueprint, state2);
    const result2 = evaluateScenario(effective2, "secret", state2);
    assert.deepEqual(result2.activated.map(p => p.id), ["hidden"]);
});

test("effective scenario applies smartActivation changes", () => {
    const blueprint = { id: "eff-6", lorePieces: [
        { id: "smart", type: "character", title: "Smart", content: "# Appearance\nAuburn hair.", triggers: [], pinned: false, hidden: false, smartActivation: true, weight: 0 }
    ] };
    const state1 = { ...createInitialState("eff-smart1"), scenarioEdits: {
        schemaVersion: 1, overrides: { smart: { smartActivation: false } }, added: [], deleted: [], metadata: {}
    } };
    const effective1 = buildEffectiveScenario(blueprint, state1);
    const result1 = evaluateScenario(effective1, "auburn hair", createInitialState("eff-smart1"));
    assert.equal(result1.activated.length, 0, "smart-off excludes descriptive match");
    const state2 = { ...createInitialState("eff-smart2"), scenarioEdits: {
        schemaVersion: 1, overrides: { smart: { smartActivation: true } }, added: [], deleted: [], metadata: {}
    } };
    const effective2 = buildEffectiveScenario(blueprint, state2);
    const result2 = evaluateScenario(effective2, "auburn hair", createInitialState("eff-smart2"));
    assert.ok(result2.activated.some(p => p.id === "smart"), "smart-on includes descriptive match");
});

test("effective scenario applies weight changes", () => {
    const blueprint = { id: "eff-7", lorePieces: [
        { id: "low", type: "lore", title: "Low", content: "l", triggers: ["t"], pinned: false, hidden: false, weight: 0 },
        { id: "high", type: "lore", title: "High", content: "h", triggers: ["t"], pinned: false, hidden: false, weight: 0 }
    ] };
    const state = { ...createInitialState("eff-weight"), scenarioEdits: {
        schemaVersion: 1,
        overrides: { high: { weight: 50 } },
        added: [],
        deleted: [],
        metadata: {}
    } };
    const effective = buildEffectiveScenario(blueprint, state);
    const result = evaluateScenario(effective, "t", createInitialState("eff-weight"));
    const lowScore = result.activated.find(p => p.id === "low").score;
    const highScore = result.activated.find(p => p.id === "high").score;
    assert.ok(highScore > lowScore, "higher weight yields higher score");
});

test("effective scenario linked-record behavior after editing/deletion", () => {
    const blueprint = { id: "eff-8", lorePieces: [
        { id: "parent", type: "lore", title: "Parent", content: "p", triggers: ["parent"], pinned: true, hidden: false, linkedPieces: ["child"], weight: 0 },
        { id: "child", type: "lore", title: "Child", content: "c", triggers: [], pinned: false, hidden: false, weight: 0 }
    ] };
    const state1 = { ...createInitialState("eff-link1"), scenarioEdits: {
        schemaVersion: 1, overrides: {}, added: [], deleted: ["child"], metadata: {}
    } };
    const effective1 = buildEffectiveScenario(blueprint, state1);
    const result1 = evaluateScenario(effective1, "parent", createInitialState("eff-link1"));
    assert.ok(result1.activated.some(p => p.id === "parent"), "parent activated");
    assert.ok(!result1.activated.some(p => p.id === "child"), "deleted child not activated");
    assert.ok(!result1.concealed.some(p => p.id === "child"), "deleted child not concealed");
    const state2 = { ...createInitialState("eff-link2"), scenarioEdits: {
        schemaVersion: 1, overrides: { child: { title: "Renamed Child" } }, added: [], deleted: [], metadata: {}
    } };
    const effective2 = buildEffectiveScenario(blueprint, state2);
    const result2 = evaluateScenario(effective2, "parent", createInitialState("eff-link2"));
    const childActivated = result2.activated.find(p => p.id === "child");
    assert.ok(childActivated, "child activated via link");
    assert.equal(childActivated.title, "Renamed Child", "modified title reflected");
});

test("effective scenario includes new records in linked-record traversal", () => {
    const blueprint = { id: "eff-9", lorePieces: [
        { id: "parent", type: "lore", title: "Parent", content: "p", triggers: ["parent"], pinned: true, hidden: false, weight: 0 }
    ] };
    const state = { ...createInitialState("eff-newlink"), scenarioEdits: {
        schemaVersion: 1,
        overrides: {},
        added: [{ id: "new-child", type: "lore", title: "New Child", content: "nc", triggers: [], pinned: false, hidden: false, weight: 0, linkedPieces: [] }],
        deleted: [],
        metadata: {}
    } };
    const effective = buildEffectiveScenario(blueprint, state);
    const result = evaluateScenario(effective, "parent", createInitialState("eff-newlink"));
    assert.ok(result.activated.some(p => p.id === "parent"), "parent activated");
    assert.ok(!result.activated.some(p => p.id === "new-child"), "unlinked new child not activated");
});
