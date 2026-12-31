import test from "node:test";
import assert from "node:assert/strict";
import { inspectGenerationDispatchContract, validateHostPromptCount } from "../conversation-memory-host-capability.js";

function supportedContract() {
    return {
        version: 2,
        ordinaryGeneration: true, rawGeneration: true,
        generationCorrelation: true, generationType: true, dryRun: true,
        finalMutablePayload: true, atomicReplacement: true, requestLocalAbort: true,
        providerSnapshot: true, requestLocalPromptInjection: true,
        shapeAwareCounting: true, explicitCountReliability: true,
        deterministicCleanup: true,
        getGenerationId: () => "opaque-generation-id",
        captureProviderSnapshot: () => Object.freeze({ api: "test-provider" }),
        replacePayloadAtomically: async () => true,
        injectPromptSections: async () => true,
        countPayload: async payload => ({
            tokens: payload.length, isEstimate: false,
            reliability: "exact-provider-payload", payloadKind: "chat-messages",
            tokenizerId: "host-model-tokenizer", tokenizerVersion: "v1",
            tokenizerConfigurationHash: "sha256:tokenizer-config"
        }),
        abortDispatch: async () => true,
        releaseGeneration: () => {},
        tokenizer: {
            id: "host-model-tokenizer", version: "v1",
            configurationHash: "sha256:tokenizer-config",
            countReliability: "exact-provider-payload"
        }
    };
}

test("missing host contract disables strict generation replacement", () => {
    assert.equal(inspectGenerationDispatchContract(null).available, false);
});
test("complete version-2 ordinary and raw dispatch contract is accepted", () => {
    const result = inspectGenerationDispatchContract(supportedContract());
    assert.equal(result.available, true);
    assert.equal(result.version, 2);
    assert.equal(result.tokenizer.id, "host-model-tokenizer");
});
test("partial, malformed and incompatible generation contracts are rejected", () => {
    const partial = supportedContract(); partial.rawGeneration = false;
    assert.equal(inspectGenerationDispatchContract(partial).reason, "host-generation-dispatch-contract-incomplete");
    const missingFunction = supportedContract(); delete missingFunction.injectPromptSections;
    assert.equal(inspectGenerationDispatchContract(missingFunction).reason, "host-generation-dispatch-functions-incomplete");
    const incompatible = supportedContract(); incompatible.tokenizer.countReliability = "estimate";
    assert.equal(inspectGenerationDispatchContract(incompatible).reason, "host-tokenizer-or-abort-capability-unavailable");
    assert.equal(inspectGenerationDispatchContract({ ...supportedContract(), version: 1 }).available, false);
});
test("estimate-only, malformed, mismatched and untyped host counts cannot authorize replacement", () => {
    for (const result of [
        { tokens: 12, isEstimate: true, reliability: "exact-provider-payload", payloadKind: "chat-messages", tokenizerId: "t", tokenizerVersion: "1", tokenizerConfigurationHash: "h" },
        { tokens: 12.5, isEstimate: false, reliability: "exact-provider-payload", payloadKind: "chat-messages", tokenizerId: "t", tokenizerVersion: "1", tokenizerConfigurationHash: "h" },
        { tokens: 12, isEstimate: false, payloadKind: "chat-messages", tokenizerId: "t", tokenizerVersion: "1", tokenizerConfigurationHash: "h" },
        { tokens: -1, isEstimate: false, reliability: "exact-provider-payload", payloadKind: "chat-messages", tokenizerId: "t", tokenizerVersion: "1", tokenizerConfigurationHash: "h" },
        { tokens: 12, isEstimate: false, reliability: "exact-provider-payload", payloadKind: "text", tokenizerId: "t", tokenizerVersion: "1", tokenizerConfigurationHash: "h" }
    ]) assert.equal(validateHostPromptCount(result, { payloadKind: "chat-messages" }).valid, false);
    const valid = validateHostPromptCount({
        tokens: 17, isEstimate: false, reliability: "exact-provider-payload",
        payloadKind: "chat-messages", tokenizerId: "t", tokenizerVersion: "1",
        tokenizerConfigurationHash: "h"
    }, { payloadKind: "chat-messages", tokenizerId: "t", tokenizerVersion: "1", tokenizerConfigurationHash: "h" });
    assert.equal(valid.valid, true);
    assert.equal(validateHostPromptCount({
        tokens: 17, isEstimate: false, reliability: "exact-provider-payload",
        payloadKind: "text", tokenizerId: "t", tokenizerVersion: "1",
        tokenizerConfigurationHash: "h"
    }, { payloadKind: "chat-messages" }).valid, false);
});
