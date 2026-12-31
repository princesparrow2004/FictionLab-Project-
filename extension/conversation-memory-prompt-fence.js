import { sha256Hex } from "./runtime-contract.js";

function canonicalize(value, seen = new Set()) {
    if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
    if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new Error("Prompt fence contains a non-finite number.");
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        if (seen.has(value)) throw new Error("Prompt fence contains a cycle.");
        seen.add(value);
        const result = "[" + value.map(item => canonicalize(item, seen)).join(",") + "]";
        seen.delete(value);
        return result;
    }
    if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
        throw new Error("Prompt fence contains a non-JSON dependency.");
    }
    if (seen.has(value)) throw new Error("Prompt fence contains a cycle.");
    seen.add(value);
    const keys = Object.keys(value).sort();
    const result = "{" + keys.map(key => {
        if (value[key] === undefined) throw new Error("Prompt fence contains an undefined dependency.");
        return JSON.stringify(key) + ":" + canonicalize(value[key], seen);
    }).join(",") + "}";
    seen.delete(value);
    return result;
}

const REQUIRED = Object.freeze([
    "chatId", "branchId", "promptMode", "viewpoint", "storyTime",
    "summaries", "claims", "sourceFingerprint", "erasureLedgerRevision",
    "visibility", "budget", "tokenizer", "compactionPromptVersion", "compactionModel", "pipelineVersion"
]);

export function canonicalPromptFenceSerialization(value) {
    return canonicalize(value);
}

export async function hashPromptFenceDependencies(dependencies) {
    if (!dependencies || typeof dependencies !== "object" || Array.isArray(dependencies) ||
        REQUIRED.some(key => !Object.hasOwn(dependencies, key))) {
        throw new Error("Prompt generation fence is missing a required dependency.");
    }
    if (typeof dependencies.chatId !== "string" || !dependencies.chatId ||
        typeof dependencies.branchId !== "string" || !dependencies.branchId ||
        typeof dependencies.promptMode !== "string" || !dependencies.promptMode ||
        typeof dependencies.viewpoint !== "string" || !dependencies.viewpoint ||
        (dependencies.storyTime !== null && typeof dependencies.storyTime !== "string") ||
        !Array.isArray(dependencies.summaries) || !Array.isArray(dependencies.claims) ||
        typeof dependencies.sourceFingerprint !== "string" || !/^[a-f0-9]{64}$/i.test(dependencies.sourceFingerprint) ||
        !Number.isSafeInteger(dependencies.erasureLedgerRevision) || dependencies.erasureLedgerRevision < 0 ||
        !Array.isArray(dependencies.visibility) || !dependencies.budget || typeof dependencies.budget !== "object" ||
        !dependencies.tokenizer || typeof dependencies.tokenizer !== "object" ||
        typeof dependencies.pipelineVersion !== "string" || !dependencies.pipelineVersion) {
        throw new Error("Prompt generation fence contains invalid dependency values.");
    }
    return sha256Hex(canonicalize(dependencies));
}

export async function createPromptGenerationFence(dependencies, candidate, generation) {
    if (!Number.isSafeInteger(generation) || generation < 1 || typeof candidate !== "string") {
        throw new Error("Prompt candidate generation is invalid.");
    }
    const [dependencyHash, candidateHash] = await Promise.all([
        hashPromptFenceDependencies(dependencies), sha256Hex(candidate)
    ]);
    return Object.freeze({ generation, dependencyHash, candidateHash, pipelineVersion: dependencies.pipelineVersion });
}

export async function verifyPromptGenerationFence(fence, dependencies, candidate, currentGeneration) {
    if (!fence || !Number.isSafeInteger(currentGeneration) || fence.generation !== currentGeneration ||
        typeof candidate !== "string") return false;
    try {
        const [dependencyHash, candidateHash] = await Promise.all([
            hashPromptFenceDependencies(dependencies), sha256Hex(candidate)
        ]);
        return dependencyHash === fence.dependencyHash && candidateHash === fence.candidateHash &&
            fence.pipelineVersion === dependencies.pipelineVersion;
    } catch { return false; }
}
