import test from "node:test";
import assert from "node:assert/strict";
import { injectStructuredPromptSections, redactPromptAssembly, buildPromptPreviewReport, getPromptOverflowNotice } from "../inspect-ui.js";
import { assemblePrompt } from "../prompt-assembler.js";
import { formatInspectTrace, registerInspectCommand, injectPromptAndCommit } from "../index.js";

test("structured sections map in stable order with SillyTavern enums and preserved metadata", () => {
    const calls = [];
    injectStructuredPromptSections((...args) => calls.push(args), [
        { key: "concealedNotes", order: 6, content: "private", placement: 1, role: 0, depth: 3, scan: false },
        { key: "scenarioRules", order: 0, content: "rules", placement: 0, role: 1, depth: 8 },
        { key: "activatedLore", order: 5, content: "lore", placement: 0, role: 1, depth: 4 }
    ]);
    assert.deepEqual(calls.map(row => row[0]), ["FictionLab:scenarioRules", "FictionLab:activatedLore", "FictionLab:concealedNotes"]);
    assert.deepEqual(calls[0].slice(2), [1, 1, true, 0]);
    assert.deepEqual(calls[1].slice(2), [0, 4, true, 1]);
    assert.deepEqual(calls[2].slice(2), [1, 3, false, 0]);
});

test("invalid metadata receives deterministic safe defaults and duplicate keys are ignored", () => {
    const calls = [];
    injectStructuredPromptSections((...args) => calls.push(args), [{ key: "x", content: "a", placement: 9, role: 8, depth: -2 }, { key: "x", content: "duplicate", order: 1 }]);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(2), [1, 1, true, 0]);
});

test("hidden undiscovered entries are redacted from sections and overflow diagnostics", () => {
    const secret = { id: "opaque-secret-id", title: "Opaque Secret Title", content: "Opaque Secret Body", hidden: true };
    const assembly = { sections: [{ key: "activatedLore", content: "[Opaque Secret Title]\nOpaque Secret Body", entries: [{ id: secret.id, title: secret.title }] }],
        overflowReport: { droppedEntries: [{ id: secret.id, title: secret.title, section: "activatedLore", reason: "prompt-budget" },], guidance: "generic warning" }, omittedIds: [secret.id] };
    const safe = redactPromptAssembly(assembly, { lorePieces: [secret] }, { activated: [secret] }, []);
    const report = buildPromptPreviewReport(safe);
    for (const forbidden of [secret.id, secret.title, secret.content]) assert.equal(report.includes(forbidden), false);
    assert.match(report, /redacted/);
});

test("discovered hidden entries remain visible and concealed sections remain scan-disabled", () => {
    const secret = { id: "discovered-secret", title: "Discovered", content: "Visible body", hidden: true };
    const assembly = { sections: [{ key: "concealedNotes", content: "[Discovered]\nVisible body", scan: false, entries: [{ id: secret.id, title: secret.title }] }],
        overflowReport: { actual: { chars: 20, tokens: 5, isTokenEstimate: true }, droppedEntries: [] } };
    const safe = redactPromptAssembly(assembly, { lorePieces: [secret] }, { concealed: [secret] }, [secret.id]);
    const report = buildPromptPreviewReport(safe);
    assert.match(report, /Visible body/);
    assert.match(report, /scan=false/);
});

test("preview reports per-section accounting, budgets, and overflow without truncating content", () => {
    const body = "complete-section-body";
    const report = buildPromptPreviewReport({ sections: [{ key: "activatedLore", name: "Activated", order: 5, content: body, entries: [{ id: "a" }], tokenAccounting: { tokens: 7, isEstimate: true } }],
        overflowReport: { actual: { chars: body.length, tokens: 7, isTokenEstimate: true }, hasOverflow: true, droppedEntries: [{ id: "b", title: "Dropped", section: "activatedLore", reason: "prompt-budget" }], guidance: "Raise the budget.", limits: { effectivePromptTokenLimit: 9 } } },
        { contextLimitTokens: 100, reservedTokens: 20, userCap: 0 });
    assert.match(report, /complete-section-body/);
    assert.match(report, /characters=21; tokens=7; tokenCountEstimated=true/);
    assert.match(report, /Provider context limit: 100/);
    assert.match(report, /Reserved output\/context tokens: 20/);
    assert.match(report, /unlimited \(0\)/);
    assert.match(report, /OMITTED \[activatedLore\] Dropped/);
});


import { applyProviderTokenBudget, injectStructuredPromptSectionsAtomic } from "../inspect-ui.js";

function budgetFixture(source, result, options) {
    const sections = ["concealedNotes","activatedLore"].map((key,order) => { const records=(key==="concealedNotes"?(result.concealed||[]):(result.activated||[])); return { key,order,content:records.map(row=>row.text).join("\n"),entries:records,tokenAccounting:{tokens:0,isEstimate:true} }; });
    const chars=sections.reduce((n,row)=>n+row.content.length,0);
    return { sections,overflowReport:{hasOverflow:false,droppedEntries:[],actual:{chars,tokens:Math.ceil(chars/4),isTokenEstimate:true},limits:{}},budget:{cap:options.cap||0,unit:options.capUnit||"characters"},trimmedIds:[],omittedIds:[] };
}
const rec=(id,score,pinned=false)=>({id,title:"entry-"+id,text:"body-"+id,score,pinned});

test("provider counts prune complete low-priority entries until the final prompt fits",async()=>{
 const result={activated:[rec("a",1),rec("b",2),rec("c",3)]};
 const out=await applyProviderTokenBudget({result,assemble:budgetFixture,context:{getTokenCountAsync:async text=>text.split("body-").length-1>1?9:4},options:{contextLimitTokens:5}});
 assert.deepEqual(out.sections[1].entries.map(row=>row.id),["c"]); assert.equal(out.overflowReport.actual.tokens,4); assert.equal(out.overflowReport.hasOverflow,false); assert.deepEqual(out.overflowReport.droppedEntries.map(row=>row.id),["a","b"]);
});
test("provider counts that fit retain entries and zero user cap remains unlimited",async()=>{
 const out=await applyProviderTokenBudget({result:{activated:[rec("a",1),rec("b",2)]},assemble:budgetFixture,context:{getTokenCountAsync:async()=>3},options:{contextLimitTokens:5,cap:0}});
 assert.equal(out.sections[1].entries.length,2); assert.equal(out.overflowReport.userConfiguredBudget.cap,0); assert.equal(out.overflowReport.hasOverflow,false);
});
test("provider tokenizer rejection uses deterministic explicitly estimated fallback",async()=>{
 const out=await applyProviderTokenBudget({result:{activated:[rec("a",1)]},assemble:budgetFixture,context:{getTokenCountAsync:async()=>{throw Error("offline")}},options:{contextLimitTokens:5}});
 assert.equal(out.overflowReport.actual.isEstimate,true); assert.equal(out.sections[1].tokenAccounting.isEstimate,true);
});
test("pinned entries remain and pinned overflow is reported",async()=>{
 const out=await applyProviderTokenBudget({result:{activated:[rec("p",1,true)]},assemble:budgetFixture,context:{getTokenCountAsync:async()=>12},options:{contextLimitTokens:5}});
 assert.equal(out.sections[1].entries[0].id,"p"); assert.equal(out.overflowReport.hasOverflow,true); assert.equal(out.overflowReport.pinnedOverflow,true);
});
test("atomic injection rolls back partial failure and preserves previous snapshot",()=>{
 const state={sections:[{key:"old",content:"old-body",placement:1,depth:2,scan:true,role:0}]}; let fail=true; const values=new Map([["FictionLab:old","old-body"]]);
 const setter=(key,content)=>{if(fail&&key==="FictionLab:new"){fail=false;throw Error("host failure");}values.set(key,content);};
 assert.equal(injectStructuredPromptSectionsAtomic(setter,[{key:"new",content:"new-body"}],"FictionLab",state),false); assert.equal(values.get("FictionLab:old"),"old-body"); assert.equal(values.get("FictionLab:new"),""); assert.equal(state.sections[0].key,"old");
 fail=false; assert.equal(injectStructuredPromptSectionsAtomic(setter,[{key:"new",content:"new-body"}],"FictionLab",state),true); assert.equal(values.get("FictionLab:new"),"new-body");
});
test("stale provider result is abandoned when request becomes obsolete",async()=>{
 let resolve;const pending=new Promise(r=>resolve=r);let current=true;
 const work=applyProviderTokenBudget({result:{activated:[rec("a",1)]},assemble:budgetFixture,context:{getTokenCountAsync:()=>pending},options:{contextLimitTokens:5},isCurrent:()=>current});
 current=false;resolve(2);assert.equal(await work,null);
});
test("preview reflects provider-aware final accounting and whole-entry omissions",async()=>{
 const out=await applyProviderTokenBudget({result:{activated:[rec("a",1),rec("b",2)]},assemble:budgetFixture,context:{getTokenCountAsync:async text=>text.includes("body-a")&&text.includes("body-b")?8:4},options:{contextLimitTokens:5}});
 const report=buildPromptPreviewReport(out,{contextLimitTokens:5}); assert.match(report,/tokens=4; tokenCountEstimated=false/); assert.match(report,/omitted entries: 1/); assert.match(report,/provider-token-budget/);
});

test("provider reassembles with the exact original options on every pruning pass", async () => {
    const options = { cap: 1234, capUnit: "characters", contextLimitTokens: 6, reservedTokens: 1, customFlag: "preserve-me" };
    const seen = [];
    const result = { activated: [rec("a", 1), rec("b", 2)] };
    const out = await applyProviderTokenBudget({
        result, options,
        assemble(source, current, passedOptions) {
            seen.push(passedOptions);
            return budgetFixture(source, current, passedOptions);
        },
        context: { getTokenCountAsync: async text => text.includes("body-a") && text.includes("body-b") ? 9 : 4 }
    });
    assert.ok(seen.length > 1);
    assert.ok(seen.every(value => value === seen[0]));
    assert.equal(seen[0].customFlag, "preserve-me");
    assert.equal(seen[0].cap, 1234);
    assert.equal(out.overflowReport.limits.reservedTokens, 1);
});

test("provider budgeting repeats whole-entry pruning until the measured prompt fits", async () => {
    const result = { activated: [rec("a", 1), rec("b", 2), rec("c", 3), rec("d", 4)] };
    let totalMeasurements = 0;
    const out = await applyProviderTokenBudget({
        result, assemble: budgetFixture, options: { contextLimitTokens: 5 },
        context: { getTokenCountAsync: async text => {
            if (text.includes("body-")) {
                totalMeasurements++;
                const count = (text.match(/body-/g) || []).length;
                return count > 1 ? 10 : 3;
            }
            return 0;
        } }
    });
    assert.equal(out.sections[1].entries.length, 1);
    assert.equal(out.overflowReport.actual.tokens, 3);
    assert.equal(out.overflowReport.hasOverflow, false);
    assert.equal(out.overflowReport.droppedEntries.length, 3);
    assert.ok(totalMeasurements >= 4);
});

test("provider budget leaves fixed content intact and reports overflow when no lore is eligible", async () => {
    const out = await applyProviderTokenBudget({
        result: { activated: [] }, assemble: () => ({
            sections: [{ key: "scenarioRules", content: "fixed", entries: [] }],
            overflowReport: { hasOverflow: false, droppedEntries: [], actual: {} }, budget: {}
        }),
        context: { getTokenCountAsync: async () => 9 }, options: { contextLimitTokens: 5 }
    });
    assert.equal(out.sections[0].content, "fixed");
    assert.equal(out.overflowReport.hasOverflow, true);
    assert.equal(out.overflowReport.pinnedOverflow, true);
});

test("provider fallback reports deterministic estimates when the tokenizer is absent", async () => {
    const out = await applyProviderTokenBudget({
        result: { activated: [rec("a", 1)] }, assemble: budgetFixture,
        context: {}, options: { contextLimitTokens: 2 }
    });
    assert.equal(out.overflowReport.actual.tokens, Math.ceil(out.overflowReport.actual.chars / 4));
    assert.equal(out.overflowReport.actual.isTokenEstimate, true);
    assert.equal(out.sections[1].tokenAccounting.isEstimate, true);
});

test("chat-switch invalidation abandons a pending provider measurement", async () => {
    let resolve;
    const pending = new Promise(done => { resolve = done; });
    let currentChat = "chat-a";
    const work = applyProviderTokenBudget({
        result: { activated: [rec("a", 1)] }, assemble: budgetFixture,
        context: { getTokenCountAsync: () => pending }, options: { contextLimitTokens: 5 },
        isCurrent: () => currentChat === "chat-a"
    });
    currentChat = "chat-b";
    resolve(3);
    assert.equal(await work, null);
});

test("atomic injection reports missing host APIs without changing the prior snapshot", () => {
    const state = { sections: [{ key: "old", content: "kept", placement: 1, depth: 1, scan: true, role: 0 }] };
    assert.equal(injectStructuredPromptSectionsAtomic(null, [{ key: "new", content: "new" }], "FictionLab", state), false);
    assert.equal(state.sections[0].content, "kept");
});

test("atomic injection attempts restoration for every affected key and reports failed restoration honestly", () => {
    const state = { sections: [{ key: "old", content: "old-body" }] };
    const calls = [], errors = [], warnings = [];
    const originalError = console.error, originalWarn = console.warn;
    const setter = (key, content) => {
        calls.push([key, content]);
        if (key === "FictionLab:new") throw new Error("host unavailable");
    };
    try {
        console.error = (...args) => errors.push(args);
        console.warn = (...args) => warnings.push(args);
        assert.equal(injectStructuredPromptSectionsAtomic(setter, [{ key: "new", content: "new-body" }], "FictionLab", state), false);
    } finally { console.error = originalError; console.warn = originalWarn; }
    assert.deepEqual(calls.map(row => row[0]), ["FictionLab:old", "FictionLab:new", "FictionLab:old", "FictionLab:new"]);
    assert.equal(state.sections[0].content, "old-body");
    assert.ok(errors.some(args => String(args[0]).includes("Prompt rollback failed for section new")));
    assert.ok(warnings.some(args => String(args[0]).includes("host state may be partially changed")));
});

test("successful retry after a one-shot host failure updates the injected snapshot", () => {
    const state = { sections: [{ key: "old", content: "old-body" }] };
    let shouldFail = true;
    const values = new Map([["FictionLab:old", "old-body"]]);
    const setter = (key, content) => {
        if (key === "FictionLab:new" && shouldFail) { shouldFail = false; throw new Error("transient host failure"); }
        values.set(key, content);
    };
    assert.equal(injectStructuredPromptSectionsAtomic(setter, [{ key: "new", content: "new-body" }], "FictionLab", state), false);
    assert.equal(injectStructuredPromptSectionsAtomic(setter, [{ key: "new", content: "new-body" }], "FictionLab", state), true);
    assert.equal(state.sections[0].key, "new");
    assert.equal(values.get("FictionLab:new"), "new-body");
});


test("inspect diagnostics redact undiscovered hidden lore IDs, titles, and omitted metadata", () => {
    const hidden = { id: "hidden-diagnostic-id", title: "Secret Diagnostic Title", hidden: true };
    const visible = { id: "visible-diagnostic-id", title: "Visible Diagnostic Title", hidden: false };
    const evaluation = { trace: [
        { id: hidden.id, title: hidden.title, reason: "secret trigger", activated: true, concealed: true, score: 99 },
        { id: visible.id, title: visible.title, reason: "matched", activated: true, concealed: false, score: 10 }
    ] };
    const prompt = { omittedIds: [hidden.id, visible.id], budget: {} };
    const report = formatInspectTrace(evaluation, prompt, { lorePieces: [hidden, visible] }, []);
    assert.equal(report.includes(hidden.id), false);
    assert.equal(report.includes(hidden.title), false);
    assert.match(report, /visible-diagnostic-id/);
    assert.match(report, /Visible Diagnostic Title/);
    assert.match(report, /OMITTED BY CAP \(1\): visible-diagnostic-id/);
    const discoveredReport = formatInspectTrace(evaluation, prompt, { lorePieces: [hidden, visible] }, [hidden.id]);
    assert.match(discoveredReport, /hidden-diagnostic-id/);
    assert.match(discoveredReport, /Secret Diagnostic Title/);
});


test("provider-discovered overflow produces a user warning decision", () => {
    const decision = getPromptOverflowNotice({
        overflowReport: { hasOverflow: true, droppedEntries: [{ id: "entry-a" }], actual: { chars: 40, tokens: 12 } }
    });
    assert.equal(decision.shouldNotify, true);
    assert.ok(decision.signature);
});

test("identical overflow state suppresses duplicate warnings", () => {
    const assembly = { overflowReport: { hasOverflow: true, droppedEntries: [{ id: "entry-a" }], actual: { chars: 40, tokens: 12 } } };
    const first = getPromptOverflowNotice(assembly);
    const duplicate = getPromptOverflowNotice(assembly, first.signature);
    assert.equal(first.shouldNotify, true);
    assert.equal(duplicate.shouldNotify, false);
    assert.equal(duplicate.signature, first.signature);
});

test("overflow warning becomes eligible again after resolution and later reactivation", () => {
    const overflow = { overflowReport: { hasOverflow: true, droppedEntries: [{ id: "entry-a" }], actual: { chars: 40, tokens: 12 } } };
    const first = getPromptOverflowNotice(overflow);
    const cleared = getPromptOverflowNotice({ overflowReport: { hasOverflow: false, droppedEntries: [], actual: { chars: 20, tokens: 5 } } }, first.signature);
    const reactivated = getPromptOverflowNotice(overflow, cleared.signature);
    assert.equal(cleared.signature, "");
    assert.equal(reactivated.shouldNotify, true);
});

test("concurrent provider requests cannot let an older tokenizer result win", async () => {
    let resolveOlder, resolveNewer;
    const olderToken = new Promise(done => { resolveOlder = done; });
    const newerToken = new Promise(done => { resolveNewer = done; });
    let epoch = 0;
    const run = token => {
        const request = ++epoch;
        return applyProviderTokenBudget({
            result: { activated: [rec("a", 1)] },
            assemble: budgetFixture,
            options: { contextLimitTokens: 5 },
            context: { getTokenCountAsync: text => text ? token : Promise.resolve(0) },
            isCurrent: () => request === epoch
        });
    };
    const older = run(olderToken);
    const newer = run(newerToken);
    resolveOlder(4);
    assert.equal(await older, null);
    resolveNewer(4);
    const final = await newer;
    assert.ok(final);
    assert.equal(final.overflowReport.actual.tokens, 4);
});

test("both legacy slash commands remain registered", () => {
    const registered = [];
    const parser = {
        commands: {},
        addCommandObject(command) {
            this.commands[command.name] = command;
            registered.push(command);
        }
    };
    registerInspectCommand({ SlashCommandParser: parser, SlashCommand: { fromProps: props => props } });
    assert.deepEqual(registered.map(command => command.name), ["fl-inspect", "fl-preview"]);
    assert.equal(typeof registered[0].callback, "function");
    assert.equal(typeof registered[1].callback, "function");
    assert.deepEqual(registered[0].aliases, ["functionlab-inspect"]);
});


test("lastEvaluation remains unchanged when prompt injection fails", () => {
    const previous = { id: "last-good-evaluation" };
    let lastEvaluation = previous;
    const state = { sections: [{ key: "old", content: "old-body" }] };
    const setter = (key, content) => {
        if (key === "FictionLab:new") throw new Error("host injection failed");
    };
    const injected = injectPromptAndCommit(setter, [{ key: "new", content: "new-body" }], state, () => {
        lastEvaluation = { id: "should-not-commit" };
    });
    assert.equal(injected, false);
    assert.equal(lastEvaluation, previous);
    assert.equal(state.sections[0].key, "old");
});

test("preview accounting is based on the prompt snapshot committed after successful injection", () => {
    const state = { sections: [] };
    const values = new Map();
    let lastEvaluation = null;
    const sections = [{
        key: "activatedLore", order: 0, content: "body-final",
        entries: [{ id: "final-entry" }],
        tokenAccounting: { tokens: 7, isEstimate: false }
    }];
    const assembly = {
        sections,
        overflowReport: {
            actual: { chars: 10, tokens: 7, isTokenEstimate: false },
            hasOverflow: false, droppedEntries: [],
            limits: { effectivePromptTokenLimit: 20 }
        },
        budget: { approximateTokens: 7, tokenCountIsEstimate: false }
    };
    const injected = injectPromptAndCommit((key, content) => values.set(key, content), sections, state, () => {
        lastEvaluation = { prompt: assembly };
    });
    assert.equal(injected, true);
    assert.equal(values.get("FictionLab:activatedLore"), "body-final");
    const report = buildPromptPreviewReport(lastEvaluation.prompt, { contextLimitTokens: 25, reservedTokens: 5 });
    assert.match(report, /Total tokens: 7 \(provider-counted\)/);
    assert.match(report, /body-final/);
});


test("provider tokenizer failure after a pruning pass restores the original prompt before estimated fallback", async () => {
    const source = {};
    const result = {
        activated: [
            { id: "keep-a", title: "Keep A", content: "A".repeat(20), score: 10, sourceIndex: 0 },
            { id: "drop-b", title: "Drop B", content: "B".repeat(20), score: 1, sourceIndex: 1 }
        ],
        concealed: []
    };
    let calls = 0;
    const assembly = await applyProviderTokenBudget({
        source, result, options: { contextLimitTokens: 100 },
        context: { getTokenCountAsync: async text => {
            calls++;
            if (calls <= 8) return 200;
            throw new Error("provider tokenizer became unavailable during remeasurement");
        } },
        assemble: (input, evaluated, options) => assemblePrompt(input, evaluated, options)
    });
    assert.ok(calls > 8, "the test must fail after provider pruning has started");
    assert.deepEqual(
        assembly.sections.find(section => section.key === "activatedLore").entries.map(entry => entry.id),
        ["keep-a", "drop-b"],
        "fallback must restore every entry from the original assembly"
    );
    assert.equal(assembly.overflowReport.actual.isTokenEstimate, true);
    assert.deepEqual(assembly.overflowReport.droppedEntries, []);
    assert.deepEqual(assembly.omittedIds, []);
});
test("provider output reservation is deducted before whole-entry pruning", async () => {
    const out = await applyProviderTokenBudget({ result: { activated: [rec("low", 1), rec("high", 2)] }, assemble: budgetFixture,
        options: { contextLimitTokens: 20, reservedTokens: 10 },
        context: { getTokenCountAsync: async text => text.includes("body-low") && text.includes("body-high") ? 15 : 8 } });
    assert.deepEqual(out.sections[1].entries.map(row => row.id), ["high"]);
    assert.equal(out.overflowReport.limits.reservedTokens, 10);
    assert.equal(out.overflowReport.limits.effectivePromptTokenLimit, 10);
    assert.deepEqual(out.overflowReport.droppedEntries.map(row => [row.id, row.reason]), [["low", "provider-token-budget"]]);
});

test("missing or invalid provider context limits do not create a fabricated hard limit", async () => {
    for (const options of [{}, { contextLimitTokens: "unknown", reservedTokens: "invalid" }, { contextLimitTokens: -1 }]) {
        const out = await applyProviderTokenBudget({ result: { activated: [rec("a", 1), rec("b", 2)] }, assemble: budgetFixture, options, context: { getTokenCountAsync: async () => 50 } });
        assert.equal(out.sections[1].entries.length, 2);
        assert.equal(out.overflowReport.limits.effectivePromptTokenLimit, 0);
        assert.equal(out.overflowReport.providerTokenBudget, 0);
    }
});

test("atomic injection applies mixed placement groups separately and restores every prior group", () => {
    const state = { sections: [
        { key: "activatedLore__p0-r1-d4", content: "old-zero", placement: 0, role: 1, depth: 4, scan: true },
        { key: "activatedLore__p1-r0-d2", content: "old-one", placement: 1, role: 0, depth: 2, scan: true }
    ] };
    const calls = [];
    const values = new Map(state.sections.map(row => [`FictionLab:${row.key}`, row.content]));
    const sections = [{ key: "activatedLore", order: 5, injectionGroups: [
        { key: "p0-r1-d4", order: 0, content: "new-zero", placement: 0, role: 1, depth: 4, scan: true },
        { key: "p1-r0-d2", order: 1, content: "new-one", placement: 1, role: 0, depth: 2, scan: true }
    ] }];
    let fail = true;
    const setter = (key, content, ...meta) => { calls.push([key, content, ...meta]); if (key.endsWith("p1-r0-d2") && content === "new-one" && fail) { fail = false; throw new Error("second group failed"); } values.set(key, content); };
    assert.equal(injectStructuredPromptSectionsAtomic(setter, sections, "FictionLab", state), false);
    assert.equal(values.get("FictionLab:activatedLore__p0-r1-d4"), "old-zero");
    assert.equal(values.get("FictionLab:activatedLore__p1-r0-d2"), "old-one");
    assert.deepEqual(state.sections.map(row => row.content), ["old-zero", "old-one"]);
    assert.ok(calls.some(row => row[0] === "FictionLab:activatedLore__p0-r1-d4" && row[1] === "old-zero"));
    assert.ok(calls.some(row => row[0] === "FictionLab:activatedLore__p1-r0-d2" && row[1] === "old-one"));
});
