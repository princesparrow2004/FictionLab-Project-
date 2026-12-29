import test from "node:test";
import assert from "node:assert/strict";
import { injectStructuredPromptSections, redactPromptAssembly, buildPromptPreviewReport } from "../inspect-ui.js";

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
\n
import { applyProviderTokenBudget, injectStructuredPromptSectionsAtomic } from "../inspect-ui.js";\n\nfunction budgetFixture(source, result, options) {\n    const sections = ["concealedNotes","activatedLore"].map((key,order) => { const records=(key==="concealedNotes"?(result.concealed||[]):(result.activated||[])); return { key,order,content:records.map(row=>row.text).join("\n"),entries:records,tokenAccounting:{tokens:0,isEstimate:true} }; });\n    const chars=sections.reduce((n,row)=>n+row.content.length,0);\n    return { sections,overflowReport:{hasOverflow:false,droppedEntries:[],actual:{chars,tokens:Math.ceil(chars/4),isTokenEstimate:true},limits:{}},budget:{cap:options.cap||0,unit:options.capUnit||"characters"},trimmedIds:[],omittedIds:[] };\n}\nconst rec=(id,score,pinned=false)=>({id,title:"entry-"+id,text:"body-"+id,score,pinned});\n\ntest("provider counts prune complete low-priority entries until the final prompt fits",async()=>{\n const result={activated:[rec("a",1),rec("b",2),rec("c",3)]};\n const out=await applyProviderTokenBudget({result,assemble:budgetFixture,context:{getTokenCountAsync:async text=>text.split("body-").length-1>1?9:4},options:{contextLimitTokens:5}});\n assert.deepEqual(out.sections[1].entries.map(row=>row.id),["c"]); assert.equal(out.overflowReport.actual.tokens,4); assert.equal(out.overflowReport.hasOverflow,false); assert.deepEqual(out.overflowReport.droppedEntries.map(row=>row.id),["a","b"]);\n});\ntest("provider counts that fit retain entries and zero user cap remains unlimited",async()=>{\n const out=await applyProviderTokenBudget({result:{activated:[rec("a",1),rec("b",2)]},assemble:budgetFixture,context:{getTokenCountAsync:async()=>3},options:{contextLimitTokens:5,cap:0}});\n assert.equal(out.sections[1].entries.length,2); assert.equal(out.overflowReport.userConfiguredBudget.cap,0); assert.equal(out.overflowReport.hasOverflow,false);\n});\ntest("provider tokenizer rejection uses deterministic explicitly estimated fallback",async()=>{\n const out=await applyProviderTokenBudget({result:{activated:[rec("a",1)]},assemble:budgetFixture,context:{getTokenCountAsync:async()=>{throw Error("offline")}},options:{contextLimitTokens:5}});\n assert.equal(out.overflowReport.actual.isEstimate,true); assert.equal(out.sections[1].tokenAccounting.isEstimate,true);\n});\ntest("pinned entries remain and pinned overflow is reported",async()=>{\n const out=await applyProviderTokenBudget({result:{activated:[rec("p",1,true)]},assemble:budgetFixture,context:{getTokenCountAsync:async()=>12},options:{contextLimitTokens:5}});\n assert.equal(out.sections[1].entries[0].id,"p"); assert.equal(out.overflowReport.hasOverflow,true); assert.equal(out.overflowReport.pinnedOverflow,true);\n});\ntest("atomic injection rolls back partial failure and preserves previous snapshot",()=>{\n const state={sections:[{key:"old",content:"old-body",placement:1,depth:2,scan:true,role:0}]}; let fail=true; const values=new Map([["FictionLab:old","old-body"]]);\n const setter=(key,content)=>{if(fail&&key==="FictionLab:new")throw Error("host failure");values.set(key,content);};\n assert.equal(injectStructuredPromptSectionsAtomic(setter,[{key:"new",content:"new-body"}],"FictionLab",state),false); assert.equal(values.get("FictionLab:old"),"old-body"); assert.equal(values.get("FictionLab:new"),""); assert.equal(state.sections[0].key,"old");\n fail=false; assert.equal(injectStructuredPromptSectionsAtomic(setter,[{key:"new",content:"new-body"}],"FictionLab",state),true); assert.equal(values.get("FictionLab:new"),"new-body");\n});\ntest("stale provider result is abandoned when request becomes obsolete",async()=>{\n let resolve;const pending=new Promise(r=>resolve=r);let current=true;\n const work=applyProviderTokenBudget({result:{activated:[rec("a",1)]},assemble:budgetFixture,context:{getTokenCountAsync:()=>pending},options:{contextLimitTokens:5},isCurrent:()=>current});\n current=false;resolve(2);assert.equal(await work,null);\n});\ntest("preview reflects provider-aware final accounting and whole-entry omissions",async()=>{\n const out=await applyProviderTokenBudget({result:{activated:[rec("a",1),rec("b",2)]},assemble:budgetFixture,context:{getTokenCountAsync:async text=>text.includes("body-b")?4:8},options:{contextLimitTokens:5}});\n const report=buildPromptPreviewReport(out,{contextLimitTokens:5}); assert.match(report,/tokens=4; tokenCountEstimated=false/); assert.match(report,/omitted entries: 1/); assert.match(report,/provider-token-budget/);\n});