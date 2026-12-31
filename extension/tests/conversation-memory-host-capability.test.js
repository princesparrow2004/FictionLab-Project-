import test from "node:test";
import assert from "node:assert/strict";
import { inspectGenerationDispatchContract, validateHostPromptCount } from "../conversation-memory-host-capability.js";

function supportedContract() {
    return {
        version: 1, ordinaryGeneration: true, rawGeneration: true,
        generationCorrelation: true, generationType: true, dryRun: true,
        awaitedReplacement: true, atomicAbort: true,
        countPrompt: async payload => ({ tokens: payload.length, isEstimate: false,
            tokenizerId: "host-model-tokenizer", tokenizerVersion: "v1" }),
        abortDispatch: async () => true,
        tokenizer: { id: "host-model-tokenizer", version: "v1" }
    };
}

test("missing host contract disables strict generation replacement", () => {
    assert.equal(inspectGenerationDispatchContract(null).available, false);
});
test("complete ordinary and raw generation contract is accepted", () => {
    const result = inspectGenerationDispatchContract(supportedContract());
    assert.equal(result.available, true);
    assert.equal(result.tokenizer.id, "host-model-tokenizer");
});
test("partial generation contract is rejected", () => {
    const contract = supportedContract(); contract.rawGeneration = false;
    assert.deepEqual(inspectGenerationDispatchContract(contract),
        { available: false, reason: "host-generation-dispatch-contract-incomplete" });
});
test("incompatible tokenizer identity is rejected", () => {
    const contract = supportedContract(); contract.tokenizer.version = "";
    assert.equal(inspectGenerationDispatchContract(contract).reason,
        "host-tokenizer-or-abort-capability-unavailable");
});
test("estimate-only and malformed host counts cannot authorize replacement", () => {
    for (const result of [
        { tokens: 12, isEstimate: true, tokenizerId: "t", tokenizerVersion: "1" },
        { tokens: 12.5, isEstimate: false, tokenizerId: "t", tokenizerVersion: "1" },
        { tokens: 12, tokenizerId: "t", tokenizerVersion: "1" },
        { tokens: -1, isEstimate: false, tokenizerId: "t", tokenizerVersion: "1" }
    ]) assert.equal(validateHostPromptCount(result).valid, false);
});
test("authoritative host count retains tokenizer identity", () => {
    assert.deepEqual(validateHostPromptCount({
        tokens: 17, isEstimate: false, tokenizerId: "host-model-tokenizer", tokenizerVersion: "v1"
    }), { valid: true, tokens: 17, tokenizerId: "host-model-tokenizer", tokenizerVersion: "v1" });
});
