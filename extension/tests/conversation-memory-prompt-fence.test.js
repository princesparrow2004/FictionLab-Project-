import test from "node:test";
import assert from "node:assert/strict";
import {
    canonicalPromptFenceSerialization, hashPromptFenceDependencies,
    createPromptGenerationFence, verifyPromptGenerationFence
} from "../conversation-memory-prompt-fence.js";

const dependencies = () => ({
    chatId: "chat-a", branchId: "branch-a", promptMode: "world", viewpoint: "narrator",
    storyTime: "2026-12-31", summaries: [{ id: "s1", hash: "a".repeat(64) }],
    claims: [{ id: "c1", hash: "b".repeat(64) }], sourceFingerprint: "c".repeat(64),
    erasureLedgerRevision: 4, visibility: [{ claimId: "c1", value: "public" }],
    budget: { maxTokens: 1200, recentTurns: 8 },
    tokenizer: { identity: "host-counter-1", version: "unreported", configuration: null },
    compactionPromptVersion: "r4c-compaction-prompt-1",
    compactionModel: { profileId: "memory-a", model: "model-a", provider: "openai", generationSettings: { maxTokens: 1200 } },
    pipelineVersion: "r4c-prompt-fence-1"
});

test("canonical fence serialization is independent of object insertion order", async () => {
    const left = { z: 1, nested: { b: 2, a: 3 }, a: 4 };
    const right = { a: 4, nested: { a: 3, b: 2 }, z: 1 };
    assert.equal(canonicalPromptFenceSerialization(left), canonicalPromptFenceSerialization(right));
    assert.equal(await hashPromptFenceDependencies(dependencies()), await hashPromptFenceDependencies(dependencies()));
});

test("every required dependency independently changes the generation fence", async () => {
    const baseline = await hashPromptFenceDependencies(dependencies());
    const mutations = [
        x => x.chatId = "chat-b", x => x.branchId = "branch-b",
        x => x.promptMode = "character", x => x.viewpoint = "character:mira",
        x => x.storyTime = "2027-01-01", x => x.summaries[0].hash = "d".repeat(64),
        x => x.claims[0].hash = "e".repeat(64), x => x.sourceFingerprint = "f".repeat(64),
        x => x.erasureLedgerRevision++, x => x.visibility[0].value = "private",
        x => x.budget.maxTokens++, x => x.tokenizer.version = "changed",
        x => x.compactionPromptVersion = "r4c-compaction-prompt-2", x => x.compactionModel.model = "model-b",
        x => x.pipelineVersion = "r4c-prompt-fence-2"
    ];
    for (const mutate of mutations) {
        const changed = dependencies();
        mutate(changed);
        assert.notEqual(await hashPromptFenceDependencies(changed), baseline);
    }
});

test("missing dependencies, candidate mutation and superseded generations fail closed", async () => {
    const deps = dependencies();
    const fence = await createPromptGenerationFence(deps, "safe context", 9);
    assert.equal(await verifyPromptGenerationFence(fence, deps, "safe context", 9), true);
    assert.equal(await verifyPromptGenerationFence(fence, deps, "changed context", 9), false);
    assert.equal(await verifyPromptGenerationFence(fence, deps, "safe context", 10), false);
    const missing = dependencies();
    delete missing.tokenizer;
    await assert.rejects(() => hashPromptFenceDependencies(missing));
});
