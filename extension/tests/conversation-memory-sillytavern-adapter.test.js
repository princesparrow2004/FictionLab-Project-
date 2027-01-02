import test from "node:test";
import assert from "node:assert/strict";
import { inspectLegacySillyTavernHooks } from "../conversation-memory-sillytavern-adapter.js";

function context(events = {}) {
    return { version: "1.20.2",
        eventSource: { on() {}, removeListener() {}, emit: async () => {} },
        eventTypes: { GENERATE_AFTER_DATA:"generate_after_data",
            CHAT_COMPLETION_PROMPT_READY:"chat_completion_prompt_ready",
            GENERATE_AFTER_COMBINE_PROMPTS:"generate_after_combine_prompts",
            GENERATION_STARTED:"generation_started", GENERATION_ENDED:"generation_ended",
            GENERATION_STOPPED:"generation_stopped", ...events } };
}

test("detects awaited ordinary final-payload and raw prompt hooks", () => {
    const r=inspectLegacySillyTavernHooks(context(),{structuredChatCounter:async()=>10});
    assert.equal(r.versionVerified,true); assert.equal(r.ordinaryFinalPayloadMutation,true);
    assert.equal(r.rawChatPromptMutation,true); assert.equal(r.rawTextPromptMutation,true);
    assert.equal(r.structuredChatCounterAvailable,true);
});
test("partial hooks never satisfy the complete dispatch contract", () => {
    const r=inspectLegacySillyTavernHooks(context({GENERATE_AFTER_DATA:undefined,CHAT_COMPLETION_PROMPT_READY:undefined}));
    assert.equal(r.ordinaryFinalPayloadMutation,false); assert.equal(r.rawChatPromptMutation,false);
    assert.equal(r.strictReplacementAvailable,false); assert.equal(r.crossPathGenerationCorrelation,false);
    assert.equal(r.perGenerationAtomicAbort,false);
});
test("version gate accepts 1.20.0 and newer reviewed-range minors, flags unreviewed minors", () => {
    assert.equal(inspectLegacySillyTavernHooks(context(),{hostVersion:"1.19.1"}).versionVerified,false);
    assert.equal(inspectLegacySillyTavernHooks(context(),{hostVersion:"1.20.0"}).versionVerified,true);
    const reviewed = inspectLegacySillyTavernHooks(context(),{hostVersion:"1.20.2"});
    assert.equal(reviewed.versionVerified,true); assert.equal(reviewed.unverifiedMinorVersion,false);
    assert.equal(reviewed.testedThroughVersion,"1.20.2");
    // Newer 1.20.x releases remain compatible but are marked unreviewed.
    const unreviewed = inspectLegacySillyTavernHooks(context(),{hostVersion:"1.20.5"});
    assert.equal(unreviewed.versionVerified,true); assert.equal(unreviewed.unverifiedMinorVersion,true);
    assert.equal(unreviewed.testedThroughVersion,"1.20.2");
    assert.equal(inspectLegacySillyTavernHooks(context(),{hostVersion:null}).versionVerified,false);
});
test("missing event source fails closed", () => {
    const r=inspectLegacySillyTavernHooks({version:"1.20.2",eventTypes:context().eventTypes});
    assert.equal(r.ordinaryFinalPayloadMutation,false); assert.equal(r.strictReplacementAvailable,false);
});
test("text counting is never treated as reliability-qualified", () => {
    const r=inspectLegacySillyTavernHooks(context());
    assert.equal(r.textCounterReliabilityAvailable,false);
    assert.ok(r.blockers.includes("text-tokenizer-reliability-indicator-unavailable"));
});
