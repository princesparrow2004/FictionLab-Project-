import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryProfileAdapter } from "../conversation-memory-profile.js";
import { collectConversationSources, resolveConversationMemoryIdentity, createEmptyConversationMemory } from "../conversation-memory.js";

function makeProfile(id = "memory-profile", overrides = {}) {
    return {
        id, name: "Memory profile", api: "openai", model: "gpt-4.1-mini",
        "secret-id": "host-secret-reference", "additional-parameters": "{\"temperature\":1.9,\"custom_field\":\"must-not-leak\"}",
        "prompt-post-processing": "impersonate", apiMap: { selected: "openai", source: "openai" },
        ...overrides
    };
}

function harness({ profiles = [makeProfile()], disabled = false, sendRequest, timeoutMs = 100 } = {}) {
    const context = {
        extensionSettings: {
            disabledExtensions: disabled ? ["connection-manager"] : [],
            connectionManager: { selectedProfile: "active-chat-profile", profiles },
            fictionlab: {}
        },
        saveCount: 0,
        saveSettingsDebounced() { this.saveCount++; }
    };
    const calls = [];
    const service = {
        getSupportedProfiles: () => {
            if (context.extensionSettings.disabledExtensions.includes("connection-manager")) throw new Error("Connection Manager is not available");
            if (!context.extensionSettings.connectionManager) throw new Error("Saved profiles unavailable");
            return profiles;
        },
        getProfile: id => {
            const profile = profiles.find(item => item.id === id);
            if (!profile) throw new Error("Profile not found");
            return profile;
        },
        validateProfile: profile => profile.apiMap || { selected: "openai", source: "openai" },
        sendRequest: (...args) => {
            calls.push(args);
            return sendRequest ? sendRequest(...args) : Promise.resolve({ content: JSON.stringify({ claims: [{
                id: "claim-1", kind: "fact", text: "Alice lives in Oslo.",
                supportGroups: [[{ messageId: "m1", sourceHash: sourceHash, chatId: identity.chatId, branchId: identity.branchId, evidenceQuote: "Alice lives in Oslo." }]]
            }] }) });
        }
    };
    const adapter = createMemoryProfileAdapter({ getContext: () => context, loadService: async () => ({ ConnectionManagerRequestService: service }), timeoutMs });
    const identity = resolveConversationMemoryIdentity({ chatId: "chat-1", characterId: 0, characters: [{ avatar: "a.png" }], chatMetadata: { integrity: "branch-a" } });
    const chat = [{ mes: "Alice lives in Oslo.", is_user: true, extra: { fictionlabMemorySourceId: "m1" } }];
    let sourceHash = "";
    const ready = collectConversationSources(chat, identity).then(result => { sourceHash = result.sources[0].sourceHash; return result; });
    return { adapter, context, service, calls, identity, chat, ready };
}

test("enumerates supported saved profiles and persists only the selected profile ID", async () => {
    const profile = makeProfile("mem-a");
    const h = harness({ profiles: [profile] });
    const listed = await h.adapter.listProfiles();
    assert.equal(listed[0].supported, true);
    assert.equal(listed[0].id, "mem-a");
    await h.adapter.selectProfile("mem-a");
    assert.equal(h.adapter.getSelection(), "mem-a");
    assert.equal(h.context.extensionSettings.connectionManager.selectedProfile, "active-chat-profile");
    assert.deepEqual(Object.keys(h.context.extensionSettings.fictionlab).sort(), ["memoryProfileId"]);
    assert.equal(JSON.stringify(h.context.extensionSettings.fictionlab).includes("host-secret-reference"), false);
    assert.equal(JSON.stringify(h.context.extensionSettings.fictionlab).includes("custom_field"), false);
});


test("Memory generation settings survive adapter recreation after explicit Save", async () => {
    let persistedSettings = null;
    const context = {
        extensionSettings: {
            connectionManager: { selectedProfile: "active-chat-profile", profiles: [makeProfile()] },
            fictionlab: { memoryProfileId: "memory-profile" }
        },
        saveSettingsDebounced() {
            persistedSettings = structuredClone(this.extensionSettings);
        }
    };
    const first = createMemoryProfileAdapter({ getContext: () => context });
    first.updateGenerationSettings({ temperature: 0.45, maxTokens: 2048, reasoningMode: "none", geminiSafetyMode: "off" });
    first.updateGenerationSettings({ maxTokens: 64000 });
    const expected = first.saveGenerationSettings();
    assert.ok(persistedSettings, "Save must invoke SillyTavern's persistence hook");
    assert.deepEqual(persistedSettings.fictionlab.memoryGeneration, expected);
    assert.equal(expected.maxTokens, 64000, "explicit Save must preserve user-configured values above the default");
    assert.equal(persistedSettings.fictionlab.memoryProfileId, "memory-profile");

    // Simulate a full SillyTavern restart: construct a new adapter against the
    // settings snapshot written by the host persistence hook.
    const restartedContext = { extensionSettings: structuredClone(persistedSettings), saveSettingsDebounced() {} };
    const restarted = createMemoryProfileAdapter({ getContext: () => restartedContext });
    assert.equal(restarted.getSelection(), "memory-profile");
    assert.deepEqual(restarted.getGenerationSettings(), expected);
    assert.equal(restarted.getGenerationSettings().maxTokens, 64000);
});

test("Memory runtime settings survive adapter recreation and enforce lease safety", () => {
    let persistedSettings = null;
    const context = {
        extensionSettings: { fictionlab: {} },
        saveSettingsDebounced() { persistedSettings = structuredClone(this.extensionSettings); }
    };
    const adapter = createMemoryProfileAdapter({ getContext: () => context });
    const expected = adapter.saveRuntimeSettings({
        workerConcurrency: 4, providerTimeoutMs: 210000, workerLeaseMs: 300000, maxPromptCharacters: 84000
    });
    assert.deepEqual(expected, {
        workerConcurrency: 4, providerTimeoutMs: 210000, workerLeaseMs: 300000, maxPromptCharacters: 84000
    });
    assert.deepEqual(persistedSettings.fictionlab.memoryRuntime, expected);
    const restarted = createMemoryProfileAdapter({
        getContext: () => ({ extensionSettings: structuredClone(persistedSettings), saveSettingsDebounced() {} })
    });
    assert.deepEqual(restarted.getRuntimeSettings(), expected);
    const bounded = restarted.saveRuntimeSettings({
        workerConcurrency: 99, providerTimeoutMs: 300000, workerLeaseMs: 1000, maxPromptCharacters: 999999
    });
    assert.equal(bounded.workerConcurrency, 6);
    assert.equal(bounded.providerTimeoutMs, 300000);
    assert.equal(bounded.workerLeaseMs, 301000, "lease must remain longer than provider timeout");
    assert.equal(bounded.maxPromptCharacters, 250000);
});

test("Memory runtime settings Save requires the SillyTavern persistence hook", () => {
    const adapter = createMemoryProfileAdapter({ getContext: () => ({ extensionSettings: { fictionlab: {} } }) });
    assert.throws(() => adapter.saveRuntimeSettings({ workerConcurrency: 3 }), error =>
        error.code === "settings-save-unavailable");
});

test("explicit Memory settings Save reports a missing SillyTavern persistence hook", () => {
    const context = { extensionSettings: { fictionlab: {} } };
    const adapter = createMemoryProfileAdapter({ getContext: () => context });
    assert.throws(() => adapter.saveGenerationSettings({ temperature: 0.4 }), error =>
        error.code === "settings-save-unavailable");
});

test("deleted profile selection is rejected and missing selected profiles are classified", async () => {
    const h = harness({ profiles: [] });
    await assert.rejects(h.adapter.selectProfile("deleted-id"), error => error.code === "missing-profile");
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: [], sourceFingerprint: "fingerprint" });
    assert.equal(result.status, "missing-profile");
});

test("unsupported profile families are visible but cannot be selected", async () => {
    const h = harness({ profiles: [makeProfile("unknown", { apiMap: { selected: "unsupported-family" } })] });
    const listed = await h.adapter.listProfiles();
    assert.equal(listed[0].supported, false);
    await assert.rejects(h.adapter.selectProfile("unknown"), error => error.code === "unsupported-profile");
});

test("Memory request uses explicit isolated sampler values and disables preset/instruct inheritance", async () => {
    const h = harness();
    await h.adapter.selectProfile("memory-profile");
    h.adapter.updateGenerationSettings({ temperature: 0.35, topP: 0.82, topK: 91, minP: 0.12,
        repetitionPenalty: 1.2, frequencyPenalty: 0.15, presencePenalty: 0.1, maxTokens: 700 });
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "return structured claims", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success");
    assert.equal(h.calls.length, 1);
    const [profileId, prompt, maxTokens, custom, payload] = h.calls[0];
    assert.equal(profileId, "memory-profile");
    assert.equal(prompt, "return structured claims");
    assert.equal(maxTokens, 700);
    assert.equal(custom.includePreset, false);
    assert.equal(custom.includeInstruct, false);
    assert.equal(custom.stream, false);
    assert.equal(custom.extractData, false);
    assert.equal(payload.temperature, 0.35);
    assert.equal(payload.top_p, 0.82);
    assert.equal(payload.frequency_penalty, 0.15);
    assert.equal(payload.presence_penalty, 0.1);
    assert.equal(payload.top_k, undefined);
    assert.equal(payload.min_p, undefined);
    assert.deepEqual(payload.additional_parameters, {});
    assert.equal(payload.custom_prompt_post_processing, "");
});

test("invalid optional knowledge field reports its exact field name", async () => {
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({ claims: [], observations: "not-an-array" }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "return structured claims", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "invalid-response");
    assert.match(result.diagnostic.message, /field 'observations' must be an array or null/i);
});

test("null optional knowledge arrays normalize to empty arrays", async () => {
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({
            claims: [], observations: null, disclosures: null, knowledgeTransitions: null
        }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "return structured claims", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success");
    assert.deepEqual(result.knowledge, { observations: [], disclosures: [], transitions: [] });
});

test("Mnemos-compatible Connection Profile defaults and Gemini controls are sent independently", async () => {
    const h = harness();
    assert.deepEqual(h.adapter.getGenerationSettings(), {
        temperature: 0.2, topP: 1, topK: 0, minP: 0, repetitionPenalty: 1,
        frequencyPenalty: 0, presencePenalty: 0, maxTokens: 8192,
        reasoningMode: "none", geminiSafetyMode: "default", useGenerationParameters: true
    });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success");
    const payload = h.calls[0][4];
    assert.equal(h.calls[0][2], 8192);
    assert.equal(payload.temperature, 0.2);
    assert.equal(payload.top_p, 1);
    assert.equal(payload.frequency_penalty, 0);
    assert.equal(payload.presence_penalty, 0);
    assert.equal(payload.reasoning_effort, "none", "default reasoning mode is none and is sent as reasoning_effort");
    h.adapter.updateGenerationSettings({ useGenerationParameters: false });
    const providerDefaults = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint + "-defaults" });
    assert.equal(providerDefaults.status, "success");
    const defaultsPayload = h.calls[1][4];
    assert.equal(h.calls[1][2], 8192, "disabling sampler overrides must not replace the configured response-token limit");
    assert.equal(defaultsPayload.temperature, undefined);
    assert.equal(defaultsPayload.top_p, undefined);
    assert.equal(defaultsPayload.reasoning_effort, undefined);
    assert.equal(defaultsPayload.safetySettings, undefined);
    assert.deepEqual(defaultsPayload.additional_parameters, {});
});

test("Gemini compatibility is model-gated and Gemini safety controls are applied only when selected", async () => {
    const profile = makeProfile("gemini", { api: "google", model: "gemini-2.5-pro", apiMap: { selected: "openai", source: "makersuite" } });
    const h = harness({ profiles: [profile] });
    await h.adapter.selectProfile("gemini");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success");
    const payload = h.calls[0][4];
    assert.equal(payload.temperature, 0.2);
    assert.equal(payload.top_p, 1);
    assert.equal(payload.top_k, undefined);
    assert.equal(payload.safetySettings, undefined);
    assert.equal(payload.safety_settings, undefined);
    h.adapter.updateGenerationSettings({ reasoningMode: "low", geminiSafetyMode: "block-none" });
    const configured = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint + "-safety" });
    assert.equal(configured.status, "success");
    const safetyPayload = h.calls[1][4];
    assert.equal(safetyPayload.reasoning_effort, "low");
    assert.equal(safetyPayload.safetySettings.length, 4);
    assert.ok(safetyPayload.safetySettings.every(item => item.threshold === "BLOCK_NONE"));
});

test("Google profile with a non-Gemini model is rejected", async () => {
    const profile = makeProfile("google-other", { api: "google", model: "text-bison", apiMap: { selected: "openai", source: "makersuite" } });
    const h = harness({ profiles: [profile] });
    await assert.rejects(h.adapter.selectProfile("google-other"), error => error.code === "unsupported-profile");
});

test("legacy and excluded Custom profiles are rejected, but complete v1 snapshots are supported", async () => {
    const legacy = makeProfile("legacy-custom", { api: "custom", apiMap: { selected: "openai", source: "custom" } });
    const h = harness({ profiles: [legacy] });
    await assert.rejects(h.adapter.selectProfile("legacy-custom"), error => error.code === "unsupported-profile");
    const safe = makeProfile("safe-custom", { api: "custom", apiMap: { selected: "openai", source: "custom" },
        "custom-connection": {
            version: 1, excluded: false,
            provider: { id: "third-party/nvidia", label: "NVIDIA" },
            settings: { custom_url: "https://integrate.api.nvidia.com/v1/chat/completions", custom_model: "meta/llama-3.1-70b-instruct", custom_prompt_post_processing: "" },
            auth: { mode: "bearer", required: true },
            credential: { mode: "reference", key: "api_key_custom", id: "host-only-secret", endpoint: "https://integrate.api.nvidia.com/v1" },
            models: { mode: "discover", suggestions: [] }
        } });
    const h2 = harness({ profiles: [safe] });
    const listed = await h2.adapter.listProfiles();
    assert.equal(listed[0].supported, true);
    assert.equal(listed[0].providerLabel, "NVIDIA");
    await h2.adapter.selectProfile("safe-custom");
    const collected = await h2.ready;
    const result = await h2.adapter.requestMemory({ prompt: "x", identity: h2.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success");
    assert.equal(h2.calls[0][0], "safe-custom");
    assert.equal(h2.calls[0][4].temperature, 0.2);
    assert.equal(h2.calls[0][4].top_p, 1);
    assert.equal(JSON.stringify(h2.context.extensionSettings.fictionlab).includes("host-only-secret"), false);
    const excluded = makeProfile("excluded-custom", { api: "custom", apiMap: { selected: "openai", source: "custom" },
        "custom-connection": { version: 1, excluded: true } });
    const h3 = harness({ profiles: [excluded] });
    assert.equal((await h3.adapter.listProfiles())[0].supported, false);
    const unbound = makeProfile("unbound-custom", { api: "custom", apiMap: { selected: "openai", source: "custom" },
        "custom-connection": {
            version: 1, excluded: false, provider: { id: "third-party/sarvam", label: "Sarvam AI" },
            settings: { custom_url: "https://api.sarvam.ai/v1/chat/completions", custom_model: "sarvam-model" },
            auth: { mode: "bearer", required: true },
            credential: { mode: "legacy-custom", id: "legacy-key-id" }, models: { mode: "discover", suggestions: [] }
        } });
    const h4 = harness({ profiles: [unbound] });
    assert.equal((await h4.adapter.listProfiles())[0].supported, false,
        "a custom provider requiring authentication must have an endpoint-bound stored credential; legacy Custom keys are not isolated");
});

test("disabled Connection Manager is classified without changing active chat settings", async () => {
    const h = harness();
    await h.adapter.selectProfile("memory-profile");
    h.context.extensionSettings.disabledExtensions.push("connection-manager");
    const listed = await h.adapter.listProfiles().catch(error => error);
    assert.equal(listed.code, "manager-disabled");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "manager-disabled");
    assert.equal(h.context.extensionSettings.connectionManager.selectedProfile, "active-chat-profile");
});

test("timeout, cancellation, and provider failures are classified", async () => {
    const timeoutHarness = harness({ sendRequest: () => new Promise(() => {}), timeoutMs: 5 });
    await timeoutHarness.adapter.selectProfile("memory-profile");
    const collected = await timeoutHarness.ready;
    const timeout = await timeoutHarness.adapter.requestMemory({ prompt: "x", identity: timeoutHarness.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(timeout.status, "timeout");

    const cancelHarness = harness({ sendRequest: (_id, _prompt, _tokens, custom) => new Promise((_resolve, reject) => {
        custom.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    }) });
    await cancelHarness.adapter.selectProfile("memory-profile");
    const cancelSources = await cancelHarness.ready;
    const abort = new AbortController();
    const pending = cancelHarness.adapter.requestMemory({ prompt: "x", identity: cancelHarness.identity,
        sources: cancelSources.sources, sourceFingerprint: cancelSources.sourceFingerprint, signal: abort.signal });
    abort.abort();
    assert.equal((await pending).status, "cancelled");

    const failed = harness({ sendRequest: () => Promise.reject(new Error("provider unavailable")) });
    await failed.adapter.selectProfile("memory-profile");
    const failedSources = await failed.ready;
    const provider = await failed.adapter.requestMemory({ prompt: "x", identity: failed.identity,
        sources: failedSources.sources, sourceFingerprint: failedSources.sourceFingerprint });
    assert.equal(provider.status, "unknown-provider-error");
});


test("provider errors are classified conservatively by structured status and code", async () => {
    const cases = [
        [{ status: 429 }, "rate-limited"],
        [{ status: 503 }, "provider-server-error"],
        [{ code: "ECONNRESET" }, "network-error"],
        [{ status: 401 }, "authentication-failed"],
        [{ status: 403 }, "authorization-failed"],
        [{ status: 400 }, "invalid-request"],
        [{ code: "model_not_found", status: 404 }, "unsupported-model"],
        [{ code: "opaque-provider-failure" }, "unknown-provider-error"]
    ];
    for (const [failure, expected] of cases) {
        const h = harness({ sendRequest: () => Promise.reject(Object.assign(new Error("redacted provider failure"), failure)) });
        await h.adapter.selectProfile("memory-profile");
        const collected = await h.ready;
        const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
            sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
        assert.equal(result.status, expected, JSON.stringify(failure));
        assert.equal(JSON.stringify(result).includes("redacted provider failure"), false);
    }
});

test("provider diagnostics carry a structured code, HTTP status, phase, provider and human message", async () => {
    const h = harness({ sendRequest: () => Promise.reject(Object.assign(new Error("upstream failure"), { status: 503 })) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "provider-server-error");
    assert.equal(result.code, "provider-server-error");
    assert.equal(result.diagnostic.code, "provider-server-error");
    assert.equal(result.diagnostic.httpStatus, 503);
    assert.equal(result.diagnostic.phase, "transport");
    assert.equal(result.diagnostic.provider, "OpenAI");
    assert.equal(result.diagnostic.retryable, true);
    assert.ok(/provider server error/i.test(result.diagnostic.message));
    assert.ok(/HTTP 503/.test(result.diagnostic.message));
    assert.equal(JSON.stringify(result.diagnostic).includes("upstream failure"), false, "raw provider message must not leak");
});

test("provider diagnostics redact credentials and never expose private content", async () => {
    const h = harness({ sendRequest: () => Promise.reject(Object.assign(new Error("Bearer sk-1234567890abcdef rejected; api_key=secret-token"), { status: 401 })) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "authentication-failed");
    const serialized = JSON.stringify(result.diagnostic);
    assert.equal(serialized.includes("sk-1234567890abcdef"), false, "API key must be redacted");
    assert.equal(serialized.includes("Bearer"), false, "Bearer token must be redacted");
    assert.equal(serialized.includes("secret-token"), false, "credential URL param must be redacted");
    assert.equal(serialized.includes("upstream"), false, "raw provider message must not leak");
});

test("provider diagnostics are length-bounded and control characters are stripped", async () => {
    const long = "x".repeat(400) + "\u0001\u0002\ntrailing   ";
    const h = harness({ sendRequest: () => Promise.reject(Object.assign(new Error(long), { status: 500 })) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    const message = result.diagnostic.message;
    assert.ok(message.length <= 220 + 40, "diagnostic message must be bounded");
    assert.equal(message.includes("\u0001"), false, "control characters must be stripped");
    assert.equal(message.endsWith("\u2026") || !message.includes("x".repeat(400)), true, "long messages must be truncated");
});

test("extraction-phase failures report the parsing/extraction phase", async () => {
    // The provider returns a 200 with unparseable content: failure is in parsing.
    const h = harness({ sendRequest: () => Promise.resolve({ content: "not-json" }) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "invalid-response");
    assert.equal(result.diagnostic.phase, "parsing");
    assert.equal(result.diagnostic.code, "invalid-response");
});

test("before-dispatch failures report the before-dispatch phase", async () => {
    const h = harness({ sendRequest: () => Promise.resolve({ content: JSON.stringify({ claims: [] }) }) });
    await h.adapter.selectProfile("memory-profile");
    h.context.extensionSettings.connectionManager.profiles.length = 0;
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "missing-profile");
    assert.equal(result.diagnostic.phase, "before-dispatch");
    assert.equal(result.diagnostic.code, "missing-profile");
});

test("host-originated operation-aborted errors are classified as cancellation, not invalid response", async () => {
    const h = harness({ sendRequest: () => Promise.reject(new Error("The operation was aborted.")) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "cancelled");
    assert.equal(result.diagnostic.code, "cancelled");
});

test("SillyTavern Generation failed operation-aborted wrapper is classified as a host server abort", async () => {
    const h = harness({ sendRequest: () => Promise.reject(new Error("Generation failed The operation was aborted.")) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "provider-aborted");
    assert.equal(result.diagnostic.code, "provider-aborted");
    assert.match(result.diagnostic.message, /Generation failed.*operation was aborted/i);
});

test("worker-supplied provider timeout overrides the adapter default", async () => {
    const h = harness({ sendRequest: () => new Promise(() => {}), timeoutMs: 30000 });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint, timeoutMs: 1000 });
    assert.equal(result.status, "timeout");
});

test("caller cancellation settles even when the host provider ignores its abort signal", async () => {
    const h = harness({ sendRequest: () => new Promise(() => {}), timeoutMs: 1000 });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const abort = new AbortController();
    const pending = h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint, signal: abort.signal });
    await new Promise(resolve => setImmediate(resolve));
    abort.abort();
    const result = await pending;
    assert.equal(result.status, "cancelled");
    assert.equal(h.calls[0][3].signal.aborted, true);
});

test("duplicate requests for the same chat/source fingerprint share one provider request", async () => {
    const gate = {};
    gate.promise = new Promise(resolve => { gate.resolve = resolve; });
    const h = harness({ sendRequest: async () => gate.promise });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const args = { prompt: "same", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint };
    const first = h.adapter.requestMemory(args);
    const second = h.adapter.requestMemory(args);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.calls.length, 1);
    gate.resolve({ content: JSON.stringify({ claims: [{ id: "claim-1", kind: "fact", text: "Alice lives in Oslo.",
        supportGroups: [[{ messageId: "m1", sourceHash: collected.sources[0].sourceHash,
            chatId: h.identity.chatId, branchId: h.identity.branchId, evidenceQuote: "Alice lives in Oslo." }]] }] }) });
    assert.equal((await first).status, "success");
    assert.equal((await second).status, "success");
});

function structuredOwnedRanges(collected, identity) {
    return collected.sources.map(source => ({
        messageId: source.messageId, sourceHash: source.sourceHash,
        chatId: identity.chatId, branchId: identity.branchId,
        start: 0, end: source.text.length, sourceOrdinal: source.sourceOrdinal
    }));
}

function structuredClaim(source, identity, overrides = {}) {
    return {
        id: "claim-1", kind: "fact", text: "Alice lives in Oslo.",
        certainty: "explicit", polarity: "affirmative",
        supportGroups: [[{ messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: identity.chatId, branchId: identity.branchId,
            evidenceQuote: "Alice lives in Oslo." }]],
        ...overrides
    };
}

test("adapter generates deterministic fallback sceneKey/chapterKey when provider omits them (structured)", async () => {
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({ claims: [structuredClaim(collected.sources[0], h.identity)] }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const ownedRanges = structuredOwnedRanges(collected, h.identity);
    const result = await h.adapter.requestMemory({
        prompt: "return claims", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint, structured: true, ownedRanges
    });
    assert.equal(result.status, "success");
    assert.equal(result.claims.length, 1);
    assert.ok(result.claims[0].sceneKey, "fallback sceneKey must be generated");
    assert.ok(result.claims[0].chapterKey, "fallback chapterKey must be generated");
    assert.match(result.claims[0].sceneKey, /^fl-scene:[0-9a-f]{32}$/);
    assert.match(result.claims[0].chapterKey, /^fl-chapter:[0-9a-f]{32}$/);
});

test("adapter preserves explicitly supplied sceneKey/chapterKey (structured)", async () => {
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({ claims: [structuredClaim(collected.sources[0], h.identity, {
            sceneKey: "explicit-scene", chapterKey: "explicit-chapter"
        })] }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const ownedRanges = structuredOwnedRanges(collected, h.identity);
    const result = await h.adapter.requestMemory({
        prompt: "return claims", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint, structured: true, ownedRanges
    });
    assert.equal(result.status, "success");
    assert.equal(result.claims[0].sceneKey, "explicit-scene");
    assert.equal(result.claims[0].chapterKey, "explicit-chapter");
});

test("adapter normalizes malformed explicitly supplied sceneKey instead of rejecting (structured)", async () => {
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({ claims: [structuredClaim(collected.sources[0], h.identity, {
            sceneKey: "x".repeat(200), chapterKey: "explicit-chapter"
        })] }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const ownedRanges = structuredOwnedRanges(collected, h.identity);
    const result = await h.adapter.requestMemory({
        prompt: "return claims", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint, structured: true, ownedRanges
    });
    assert.equal(result.status, "success", JSON.stringify(result.error));
    // Malformed sceneKey (>120 chars) is normalized to null instead of rejecting the claim
    assert.equal(result.claims[0].sceneKey, "");
    assert.equal(result.claims[0].chapterKey, "explicit-chapter");
});

test("adapter fallback keys are isolated across conversations (structured)", async () => {
    const makeHarnessForChat = (chatId, branchId) => {
        const h = harness();
        h.identity = resolveConversationMemoryIdentity({ chatId, characterId: 0, characters: [{ avatar: "a.png" }], chatMetadata: { integrity: branchId } });
        h.chat = [{ mes: "Alice lives in Oslo.", is_user: true, extra: { fictionlabMemorySourceId: "m1" } }];
        h.ready = collectConversationSources(h.chat, h.identity).then(result => { h.sourceHash = result.sources[0].sourceHash; return result; });
        return h;
    };
    const hA = makeHarnessForChat("chat-A", "branch-A");
    const hB = makeHarnessForChat("chat-B", "branch-B");
    await hA.adapter.selectProfile("memory-profile");
    await hB.adapter.selectProfile("memory-profile");
    const [collectedA, collectedB] = await Promise.all([hA.ready, hB.ready]);
    const ownedRangesA = structuredOwnedRanges(collectedA, hA.identity);
    const ownedRangesB = structuredOwnedRanges(collectedB, hB.identity);
    hA.service.sendRequest = async () => ({ content: JSON.stringify({ claims: [structuredClaim(collectedA.sources[0], hA.identity)] }) });
    hB.service.sendRequest = async () => ({ content: JSON.stringify({ claims: [structuredClaim(collectedB.sources[0], hB.identity)] }) });
    const resultA = await hA.adapter.requestMemory({
        prompt: "return claims", identity: hA.identity, sources: collectedA.sources,
        sourceFingerprint: collectedA.sourceFingerprint, structured: true, ownedRanges: ownedRangesA
    });
    const resultB = await hB.adapter.requestMemory({
        prompt: "return claims", identity: hB.identity, sources: collectedB.sources,
        sourceFingerprint: collectedB.sourceFingerprint, structured: true, ownedRanges: ownedRangesB
    });
    assert.equal(resultA.status, "success");
    assert.equal(resultB.status, "success");
    assert.notEqual(resultA.claims[0].sceneKey, resultB.claims[0].sceneKey, "cross-conversation sceneKey isolation");
    assert.notEqual(resultA.claims[0].chapterKey, resultB.claims[0].chapterKey, "cross-conversation chapterKey isolation");
});

test("adapter fallback keys are deterministic and retry-stable across repeated requests (structured)", async () => {
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({ claims: [structuredClaim(collected.sources[0], h.identity)] }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const ownedRanges = structuredOwnedRanges(collected, h.identity);
    const args = { prompt: "return claims", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint, structured: true, ownedRanges };
    const result1 = await h.adapter.requestMemory(args);
    const result2 = await h.adapter.requestMemory(args);
    assert.equal(result1.status, "success");
    assert.equal(result2.status, "success");
    assert.equal(result1.claims[0].sceneKey, result2.claims[0].sceneKey, "retry-stable sceneKey");
    assert.equal(result1.claims[0].chapterKey, result2.claims[0].chapterKey, "retry-stable chapterKey");
});

test("malformed or stale-evidence responses are rejected before any memory commit", async () => {
    const h = harness({ sendRequest: () => Promise.resolve({ content: "not-json" }) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "invalid-response");
    assert.equal(typeof h.adapter.commit, "undefined", "the adapter cannot write or replace persisted memory");
});

test("Text Completion profile maps only backend-allowed Memory sampler fields", async () => {
    const profile = makeProfile("kobold", { api: "koboldcpp", model: "kobold-model",
        apiMap: { selected: "textgenerationwebui", type: "koboldcpp" }, "api-url": "http://127.0.0.1:5001" });
    const h = harness({ profiles: [profile] });
    await h.adapter.selectProfile("kobold");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success");
    const payload = h.calls[0][4];
    assert.equal(payload.temperature, 0.2);
    assert.equal(payload.top_p, 1);
    assert.equal(payload.top_k, undefined);
    assert.equal(payload.min_p, undefined);
    assert.equal(payload.rep_pen, undefined);
    assert.equal(payload.frequency_penalty, undefined);
});


test("provider-specific sampler controls are sent only when explicitly enabled", async () => {
    const profile = makeProfile("kobold-opt-in", { api: "koboldcpp", model: "kobold-model",
        apiMap: { selected: "textgenerationwebui", type: "koboldcpp" }, "api-url": "http://127.0.0.1:5001" });
    const h = harness({ profiles: [profile] });
    await h.adapter.selectProfile("kobold-opt-in");
    h.adapter.updateGenerationSettings({ topK: 91, minP: 0.12, repetitionPenalty: 1.2 });
    const result = await requestSuccess(h, "kobold-opt-in");
    assert.equal(result.status, "success");
    const payload = h.calls[h.calls.length - 1][4];
    assert.equal(payload.top_k, 91);
    assert.equal(payload.min_p, 0.12);
    assert.equal(payload.rep_pen, 1.2);
});

test("a profile deleted after selection is reported as missing and unavailable manager data is distinct", async () => {
    const h = harness();
    await h.adapter.selectProfile("memory-profile");
    h.context.extensionSettings.connectionManager.profiles.length = 0;
    const collected = await h.ready;
    const deleted = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint });
    assert.equal(deleted.status, "missing-profile");

    const unavailable = harness();
    await unavailable.adapter.selectProfile("memory-profile");
    delete unavailable.context.extensionSettings.connectionManager;
    const listed = await unavailable.adapter.listProfiles().catch(error => error);
    assert.equal(listed.code, "profile-unavailable");
    const request = await unavailable.adapter.requestMemory({ prompt: "x", identity: unavailable.identity,
        sources: [], sourceFingerprint: "source" });
    assert.equal(request.status, "profile-unavailable");
});


test("missing or incompatible host request service fails closed", async () => {
    const h = harness();
    const adapter = createMemoryProfileAdapter({ getContext: () => h.context, loadService: async () => ({}) });
    const result = await adapter.listProfiles().catch(error => error);
    assert.equal(result.code, "unsupported-host-api");
    assert.equal(h.context.extensionSettings.connectionManager.selectedProfile, "active-chat-profile");
});


test("Vertex AI and Azure profiles without saved endpoint settings are rejected", async () => {
    const vertex = makeProfile("vertex", { api: "vertexai", model: "gemini-2.5-pro",
        apiMap: { selected: "openai", source: "vertexai" } });
    const azure = makeProfile("azure", { api: "azure_openai", model: "gpt-4.1-mini",
        apiMap: { selected: "openai", source: "azure_openai" } });
    const h = harness({ profiles: [vertex, azure] });
    await assert.rejects(h.adapter.selectProfile("vertex"), error => error.code === "unsupported-profile");
    await assert.rejects(h.adapter.selectProfile("azure"), error => error.code === "unsupported-profile");
});
test("AI compaction adapter sends only the validated segment payload and keeps the response transient", async () => {
    const h = harness({ sendRequest: async (...args) => {
        const input = JSON.parse(args[1].split("\n").at(-1));
        return { content: JSON.stringify({ segments: input.segments.map(segment => ({
            ...segment, text: "Alice is in Oslo."
        })) }) };
    } });
    await h.adapter.selectProfile("memory-profile");
    const profileIdentity = await h.adapter.getCompactionProfileIdentity();
    assert.equal(profileIdentity.profileId, "memory-profile");
    assert.equal(profileIdentity.model, "gpt-4.1-mini");
    const input = { status: "ok", identity: { chatId: h.identity.chatId, branchId: h.identity.branchId },
        sourceFingerprint: "a".repeat(64), segments: [{
            claimId: "c1", text: "Alice is currently residing in Oslo.",
            summaryIds: ["s1"], sourceRefs: [{ messageId: "m1", sourceHash: "b".repeat(64),
                chatId: h.identity.chatId, branchId: h.identity.branchId, start: 0, end: 8, sourceOrdinal: 0 }],
            chronology: { sourceOrdinal: 0, sourceOffset: 0 }, certainty: "explicit", polarity: "affirmative",
            sourceContentStatus: "source-attested-truth-not-established",
            relation: { type: "none", targetClaimId: null }, attribution: { sourceSpeakers: ["Alice"] },
            visibility: null, circulationOrigin: null, visibilityLocation: null
        }] };
    const result = await h.adapter.requestCompaction({ input, identity: h.identity,
        sourceFingerprint: input.sourceFingerprint, fenceHash: "c".repeat(64), generation: 1 });
    assert.equal(result.status, "success");
    assert.equal(result.record.segments[0].claimId, "c1");
    assert.equal(h.calls.length, 1);
    assert.match(h.calls[0][1], /validated claim segments/);
    assert.equal(h.calls[0][3].includePreset, false);
    assert.equal(h.calls[0][3].includeInstruct, false);
});

test("AI compaction adapter aborts before dispatch when its generation is cancelled", async () => {
    const h = harness();
    await h.adapter.selectProfile("memory-profile");
    const controller = new AbortController();
    controller.abort("generation-superseded");
    const result = await h.adapter.requestCompaction({
        input: { status: "ok", identity: { chatId: h.identity.chatId, branchId: h.identity.branchId },
            sourceFingerprint: "a".repeat(64), segments: [{ claimId: "c1" }] },
        identity: h.identity, sourceFingerprint: "a".repeat(64),
        fenceHash: "b".repeat(64), generation: 2, signal: controller.signal
    });
    assert.equal(result.status, "cancelled");
    assert.equal(h.calls.length, 0);
});

function chatProfile(id, source, model, extra = {}) {
    return makeProfile(id, {
        api: source === "makersuite" ? "google" : source,
        model,
        apiMap: { selected: "openai", source },
        ...extra
    });
}

function textProfile(id, type, model, extra = {}) {
    return makeProfile(id, {
        api: type,
        model,
        apiMap: { selected: "textgenerationwebui", type },
        "api-url": "http://127.0.0.1:5001",
        ...extra
    });
}

async function requestSuccess(harnessObj, profileId) {
    await harnessObj.adapter.selectProfile(profileId);
    const collected = await harnessObj.ready;
    return harnessObj.adapter.requestMemory({ prompt: "return claims", identity: harnessObj.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
}

test("every declared Chat Completion provider mapping is enumerated as supported", async () => {
    const providers = [
        "openai", "openrouter", "deepseek", "mistralai", "groq", "xai", "claude",
        "makersuite", "vertexai", "azure_openai", "nanogpt"
    ];
    const profiles = providers.map((source, index) => {
        const model = source === "claude" ? "claude-3-5-sonnet" :
            (source === "makersuite" || source === "vertexai") ? "gemini-3.5-flash-lite" :
            (source === "azure_openai" || source === "openai") ? "gpt-4.1-mini" :
            "model-" + source;
        const extra = (source === "vertexai" || source === "azure_openai")
            ? { "api-url": "https://endpoint.example.com/" } : {};
        return chatProfile("chat-" + source, source, model, extra);
    });
    const h = harness({ profiles });
    const listed = await h.adapter.listProfiles();
    assert.equal(listed.length, providers.length);
    for (const item of listed) {
        assert.equal(item.supported, true, item.id + " should be supported: " + item.reason);
        assert.equal(item.family, "chat-completion");
    }
});

test("every declared Text Completion backend mapping is enumerated as supported", async () => {
    const backends = ["koboldcpp", "ooba", "tabby", "aphrodite", "vllm"];
    const profiles = backends.map((type, index) => textProfile("text-" + type, type, "text-model"));
    const h = harness({ profiles });
    const listed = await h.adapter.listProfiles();
    assert.equal(listed.length, backends.length);
    for (const item of listed) {
        assert.equal(item.supported, true, item.id + " should be supported: " + item.reason);
        assert.equal(item.family, "text-completion");
    }
});

test("Chat Completion sampler payloads include only allowed fields per provider", async () => {
    const cases = [
        { source: "openai", model: "gpt-4.1-mini", expected: { temperature: 0.2, top_p: 1, frequency_penalty: 0, presence_penalty: 0 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen"] },
        { source: "openrouter", model: "openrouter-model", expected: { temperature: 0.2, top_p: 1, frequency_penalty: 0, presence_penalty: 0 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen"] },
        { source: "deepseek", model: "deepseek-chat", expected: { temperature: 0.2, top_p: 1, frequency_penalty: 0, presence_penalty: 0 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen"] },
        { source: "mistralai", model: "mistral-large", expected: { temperature: 0.2, top_p: 1, frequency_penalty: 0, presence_penalty: 0 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen"] },
        { source: "groq", model: "groq-model", expected: { temperature: 0.2, top_p: 1, frequency_penalty: 0, presence_penalty: 0 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen"] },
        { source: "xai", model: "grok-beta", expected: { temperature: 0.2, top_p: 1, frequency_penalty: 0, presence_penalty: 0 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen"] },
        { source: "claude", model: "claude-3-5-sonnet", expected: { temperature: 0.2, top_p: 1 },
            excluded: ["top_k", "frequency_penalty", "presence_penalty", "min_p", "repetition_penalty", "rep_pen"] },
        { source: "makersuite", model: "gemini-3.5-flash-lite", expected: { temperature: 0.2, top_p: 1 },
            excluded: ["top_k", "frequency_penalty", "presence_penalty", "repetition_penalty", "rep_pen", "min_p"] },
        { source: "vertexai", model: "gemini-3.5-flash-lite", expected: { temperature: 0.2, top_p: 1 },
            excluded: ["top_k", "frequency_penalty", "presence_penalty", "repetition_penalty", "rep_pen", "min_p"] },
        { source: "azure_openai", model: "gpt-4.1-mini", expected: { temperature: 0.2, top_p: 1, frequency_penalty: 0, presence_penalty: 0 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen"] }
    ];
    for (const { source, model, expected, excluded } of cases) {
        const extra = (source === "vertexai" || source === "azure_openai")
            ? { "api-url": "https://endpoint.example.com/" } : {};
        const h = harness({ profiles: [chatProfile("sc-" + source, source, model, extra)] });
        const result = await requestSuccess(h, "sc-" + source);
        assert.equal(result.status, "success", source + " request should succeed");
        const payload = h.calls[h.calls.length - 1][4];
        for (const [key, value] of Object.entries(expected)) {
            assert.equal(payload[key], value, source + " should send " + key + "=" + value);
        }
        for (const key of excluded) {
            assert.equal(payload[key], undefined, source + " should not send " + key);
        }
        assert.deepEqual(payload.additional_parameters, {});
        assert.equal(payload.custom_prompt_post_processing, "");
        assert.equal(h.calls[h.calls.length - 1][3].includePreset, false);
        assert.equal(h.calls[h.calls.length - 1][3].includeInstruct, false);
    }
});

test("NanoGPT is an isolated OpenAI-compatible chat backend with no saved-endpoint requirement", async () => {
    const h = harness({ profiles: [chatProfile("nanogpt", "nanogpt", "nano-model")] });
    const listed = await h.adapter.listProfiles();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].supported, true, listed[0].reason);
    assert.equal(listed[0].provider, "nanogpt");
    assert.equal(listed[0].family, "chat-completion");
    await h.adapter.selectProfile("nanogpt");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success");
    const payload = h.calls[h.calls.length - 1][4];
    // Neutral provider-specific samplers are omitted by default; explicit opt-in remains supported.
    assert.equal(payload.temperature, 0.2);
    assert.equal(payload.top_p, 1);
    assert.equal(payload.top_k, undefined);
    assert.equal(payload.min_p, undefined);
    assert.equal(payload.repetition_penalty, undefined);
    assert.equal(payload.frequency_penalty, undefined);
    assert.equal(payload.presence_penalty, undefined);
    // No api-url is required: NanoGPT uses a fixed provider endpoint.
    assert.equal(listed[0].model, "nano-model");
    assert.equal(JSON.stringify(h.context.extensionSettings.fictionlab).includes("nano-model"), false);
});

test("Text Completion sampler payloads include only backend-allowed fields per provider", async () => {
    const cases = [
        { type: "koboldcpp", expected: { temperature: 0.2, top_p: 1 },
            excluded: ["top_k", "min_p", "rep_pen", "frequency_penalty", "presence_penalty", "repetition_penalty"] },
        { type: "ooba", expected: { temperature: 0.2, top_p: 1 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen", "frequency_penalty", "presence_penalty"] },
        { type: "tabby", expected: { temperature: 0.2, top_p: 1 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen", "frequency_penalty", "presence_penalty"] },
        { type: "aphrodite", expected: { temperature: 0.2, top_p: 1 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen", "frequency_penalty", "presence_penalty"] },
        { type: "vllm", expected: { temperature: 0.2, top_p: 1 },
            excluded: ["top_k", "min_p", "repetition_penalty", "rep_pen", "frequency_penalty", "presence_penalty"] }
    ];
    for (const { type, expected, excluded } of cases) {
        const h = harness({ profiles: [textProfile("tc-" + type, type, "text-model")] });
        const result = await requestSuccess(h, "tc-" + type);
        assert.equal(result.status, "success", type + " request should succeed");
        const payload = h.calls[h.calls.length - 1][4];
        for (const [key, value] of Object.entries(expected)) {
            assert.equal(payload[key], value, type + " should send " + key + "=" + value);
        }
        for (const key of excluded) {
            assert.equal(payload[key], undefined, type + " should not send " + key);
        }
    }
});

test("Gemini profiles require a gemini-* model ID on makersuite and vertexai", async () => {
    const h = harness({ profiles: [
        chatProfile("gemini-ok", "makersuite", "gemini-3.5-flash-lite"),
        chatProfile("gemini-bad", "makersuite", "text-bison"),
        chatProfile("vertex-ok", "vertexai", "gemini-3.5-flash-lite", { "api-url": "https://vertex.example.com/" }),
        chatProfile("vertex-bad", "vertexai", "text-bison", { "api-url": "https://vertex.example.com/" })
    ] });
    await h.adapter.selectProfile("gemini-ok");
    const collected = await h.ready;
    const ok = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(ok.status, "success");
    await assert.rejects(h.adapter.selectProfile("gemini-bad"), error => error.code === "unsupported-profile");
    await h.adapter.selectProfile("vertex-ok");
    const vertexOk = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(vertexOk.status, "success");
    await assert.rejects(h.adapter.selectProfile("vertex-bad"), error => error.code === "unsupported-profile");
});

test("Claude profiles require a Claude model ID", async () => {
    const h = harness({ profiles: [
        chatProfile("claude-ok", "claude", "claude-3-5-sonnet"),
        chatProfile("claude-bad", "claude", "gpt-4.1-mini")
    ] });
    await h.adapter.selectProfile("claude-ok");
    const collected = await h.ready;
    const ok = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(ok.status, "success");
    await assert.rejects(h.adapter.selectProfile("claude-bad"), error => error.code === "unsupported-profile");
});

test("Vertex AI and Azure require a saved endpoint", async () => {
    const h = harness({ profiles: [
        chatProfile("vertex-no-endpoint", "vertexai", "gemini-3.5-flash-lite"),
        chatProfile("vertex-endpoint", "vertexai", "gemini-3.5-flash-lite", { "api-url": "https://vertex.example.com/" }),
        chatProfile("azure-no-endpoint", "azure_openai", "gpt-4.1-mini"),
        chatProfile("azure-endpoint", "azure_openai", "gpt-4.1-mini", { "api-url": "https://azure.example.com/" })
    ] });
    await assert.rejects(h.adapter.selectProfile("vertex-no-endpoint"), error => error.code === "unsupported-profile");
    await assert.rejects(h.adapter.selectProfile("azure-no-endpoint"), error => error.code === "unsupported-profile");
    await h.adapter.selectProfile("vertex-endpoint");
    const collected = await h.ready;
    const v = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(v.status, "success");
    await h.adapter.selectProfile("azure-endpoint");
    const a = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(a.status, "success");
});

test("OpenRouter profiles pass provider-routing overrides through isolated per-request", async () => {
    const h = harness({ profiles: [
        chatProfile("openrouter-ok", "openrouter", "openrouter-model"),
        chatProfile("openrouter-route", "openrouter", "openrouter-model", { "openrouter-providers": "[\"openai\",\"groq\"]" })
    ] });
    await h.adapter.selectProfile("openrouter-ok");
    const collected = await h.ready;
    const ok = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(ok.status, "success");
    assert.equal(h.calls[h.calls.length - 1][4].provider, undefined, "no routing override when profile has none");
    await h.adapter.selectProfile("openrouter-route");
    const routed = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(routed.status, "success");
    assert.deepEqual(h.calls[h.calls.length - 1][4].provider, ["openai", "groq"], "provider routing override passed through");
    // The active chat profile is never changed to the OpenRouter profile.
    assert.equal(h.context.extensionSettings.connectionManager.selectedProfile, "active-chat-profile");
    // No credential or endpoint from the profile leaks into fictionlab storage.
    assert.equal(JSON.stringify(h.context.extensionSettings.fictionlab).includes("openrouter-model"), false);
});

test("OpenRouter profiles with malformed provider-routing overrides are rejected fail-closed", async () => {
    const h = harness({ profiles: [
        chatProfile("openrouter-bad-route", "openrouter", "openrouter-model", { "openrouter-providers": "not-json" })
    ] });
    await assert.rejects(h.adapter.selectProfile("openrouter-bad-route"), error => error.code === "unsupported-profile");
});

test("Custom profiles are rejected as an intentional isolation safeguard", async () => {
    const legacy = chatProfile("legacy-custom", "custom", "custom-model", { apiMap: { selected: "openai", source: "custom" } });
    const h = harness({ profiles: [legacy] });
    await assert.rejects(h.adapter.selectProfile("legacy-custom"), error => error.code === "unsupported-profile");
    assert.deepEqual(h.context.extensionSettings.fictionlab, {});
});

test("selecting a Memory profile never changes the active chat profile", async () => {
    const h = harness();
    await h.adapter.selectProfile("memory-profile");
    assert.equal(h.context.extensionSettings.connectionManager.selectedProfile, "active-chat-profile");
    const listed = await h.adapter.listProfiles();
    const ids = listed.map(item => item.id);
    assert.ok(ids.includes("memory-profile"));
});

test("unsupported provider families are listed but cannot be selected", async () => {
    const h = harness({ profiles: [
        chatProfile("weird-family", "openai", "model", { apiMap: { selected: "unsupported-family", source: "unsupported-family" } })
    ] });
    const listed = await h.adapter.listProfiles();
    assert.equal(listed[0].supported, false);
    await assert.rejects(h.adapter.selectProfile("weird-family"), error => error.code === "unsupported-profile");
});

test("Memory response parser unwraps SillyTavern OpenAI-compatible choices", async () => {
    const h = harness({ sendRequest: () => Promise.resolve({ id: "response-1", choices: [{ finish_reason: "stop",
        message: { role: "assistant", content: JSON.stringify({ claims: [], observations: [], disclosures: [], knowledgeTransitions: [] }) } }] }) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success");
    assert.deepEqual(result.claims, []);
});

test("Memory response parser ignores reasoning blocks and extracts fenced JSON after prose", async () => {
    const json = JSON.stringify({ claims: [], observations: [], disclosures: [], knowledgeTransitions: [] });
    const h = harness({ sendRequest: () => Promise.resolve({ content: "Reasoning omitted.\n<think>not JSON { or }</think>\n```json\n" + json + "\n```" }) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success");
});

test("Memory response parser extracts fenced JSON from raw Google AI Studio Gemini candidates and ignores thought signatures", async () => {
    const json = JSON.stringify({ claims: [], observations: [], disclosures: [], knowledgeTransitions: [] });
    const h = harness({ sendRequest: () => Promise.resolve({
        candidates: [{
            content: { role: "model", parts: [{
                text: "```json\n" + json + "\n```",
                thoughtSignature: "opaque-provider-metadata-that-is-not-text"
            }] },
            finishReason: "STOP",
            index: 0
        }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40, totalTokenCount: 140 },
        modelVersion: "gemini-3.5-flash-lite",
        responseId: "gemini-response-test"
    }) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success", JSON.stringify(result.error));
    assert.deepEqual(result.claims, []);
});

test("Memory response parser recognizes Gemini candidate finishReason truncation", async () => {
    const h = harness({ sendRequest: () => Promise.resolve({
        candidates: [{
            content: { parts: [{ text: '{"claims":[' }] },
            finishReason: "MAX_TOKENS"
        }]
    }) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "invalid-response");
    assert.match(result.error, /truncated.*finish_reason=MAX_TOKENS/i);
});

test("Memory response parser reports token-limit truncation distinctly", async () => {
    const h = harness({ sendRequest: () => Promise.resolve({ choices: [{ finish_reason: "length",
        message: { content: '{"claims":[' } }] }) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "invalid-response");
    assert.match(result.error, /truncated.*finish_reason=length/i);
});

test("provider errors carry safe classifications without raw provider payloads or credentials", async () => {
    const h = harness({ sendRequest: () => Promise.reject(Object.assign(new Error("API key sk-1234567890 rejected"), { status: 401 })) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "authentication-failed");
    assert.equal(JSON.stringify(result).includes("sk-1234567890"), false);
    assert.equal(JSON.stringify(result).includes("API key"), false);
});

test("duplicate in-flight requests for the same chat and source fingerprint share one provider call", async () => {
    const gate = {};
    gate.promise = new Promise(resolve => { gate.resolve = resolve; });
    const h = harness({ sendRequest: async () => gate.promise });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const args = { prompt: "same", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint };
    const first = h.adapter.requestMemory(args);
    const second = h.adapter.requestMemory(args);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.calls.length, 1, "duplicate requests must share one provider call");
    gate.resolve({ content: JSON.stringify({ claims: [{ id: "claim-1", kind: "fact", text: "Alice lives in Oslo.",
        supportGroups: [[{ messageId: "m1", sourceHash: collected.sources[0].sourceHash,
            chatId: h.identity.chatId, branchId: h.identity.branchId, evidenceQuote: "Alice lives in Oslo." }]] }] }) });
    assert.equal((await first).status, "success");
    assert.equal((await second).status, "success");
});

test("adapter skips unresolved knowledge-plane records instead of failing the chunk (issue 2)", async () => {
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({
            claims: [{
                id: "claim-1", kind: "event", text: "Alice lives in Oslo.",
                certainty: "explicit", polarity: "affirmative",
                sceneKey: "scene-oslo", chapterKey: "chapter-oslo",
                relation: { type: "none", targetClaimId: null },
                supportGroups: [[{ messageId: "m1", evidenceQuote: "Alice lives in Oslo." }]]
            }],
            observations: [], disclosures: [{
                claimId: "claim-1", providerCandidate: "Attendant",
                recipientCandidates: ["Attendant"], channel: "spoken",
                supportGroups: [[{ messageId: "m1", evidenceQuote: "Alice lives in Oslo." }]]
            }], knowledgeTransitions: []
        }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const identity = h.identity;
    const ownedRanges = structuredOwnedRanges(collected, identity);
    const result = await h.adapter.requestMemory({
        prompt: "return claims", identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint, structured: true, ownedRanges
    });
    assert.equal(result.status, "success",
        "unresolved NPC disclosure must not fail the chunk: " + JSON.stringify(result.error));
    assert.equal(result.claims.length, 1, "valid core claim must still commit");
    assert.ok(Array.isArray(result.knowledgeSkipped) && result.knowledgeSkipped.length === 1,
        "unresolved NPC disclosure must be recorded as skipped: " + JSON.stringify(result.knowledgeSkipped));
    assert.equal(result.knowledgeSkipped[0].kind, "disclosure");
    assert.match(result.knowledgeSkipped[0].reason, /identity-unresolved/);
});

test("adapter fails closed on corrupted knowledge-plane structural record (issue 2c)", async () => {
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({
            claims: [{
                id: "claim-1", kind: "event", text: "Alice lives in Oslo.",
                certainty: "explicit", polarity: "affirmative",
                sceneKey: "scene-oslo", chapterKey: "chapter-oslo",
                relation: { type: "none", targetClaimId: null },
                supportGroups: [[{ messageId: "m1", evidenceQuote: "Alice lives in Oslo." }]]
            }],
            observations: [], disclosures: [{
                claimId: "claim-1", providerCandidate: "Alice",
                recipientCandidates: ["Alice"], channel: "spoken",
                supportGroups: [[{ messageId: "m1", evidenceQuote: "never happened in this source." }]]
            }], knowledgeTransitions: []
        }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const identity = h.identity;
    const ownedRanges = structuredOwnedRanges(collected, identity);
    const result = await h.adapter.requestMemory({
        prompt: "return claims", identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint, structured: true, ownedRanges
    });
    assert.equal(result.status, "success",
        "corrupted structural knowledge record is skipped, not fatal: " + JSON.stringify(result.error));
    assert.ok(Array.isArray(result.extractionSkipped) && result.extractionSkipped.length >= 1,
        "corrupted disclosure must be recorded as skipped");
    const disclosureSkip = result.extractionSkipped.find(item => item.kind === "disclosure");
    assert.ok(disclosureSkip, "disclosure skip must be present in extractionSkipped");
});

function buildLongAmbiguousHistory(totalTurns, setupTurnText, currentTurnText, { currentRecipientId = null, extraSetup = {} } = {}) {
    const registry = [
        { id: "character:mira-vance", name: "Mira Vance", aliases: ["Mira", "Mira Vance", "Dr. Vance"] },
        { id: "character:mira-chen", name: "Mira Chen", aliases: ["Mira", "Mira Chen", "Agent Chen"] }
    ];
    const identity = resolveConversationMemoryIdentity({
        chatId: "chat-disambig", characterId: 0, characters: [{ avatar: "mira-vance.png" }],
        chatMetadata: { integrity: "branch-disambig" }
    });
    const sources = [];
    for (let i = 0; i < totalTurns; i++) {
        let text = "Filler corridor ambience turn " + i + ".";
        let speaker = "Narrator";
        let speakerId = null;
        let recipientId = null;
        if (i === 0) text = setupTurnText;
        if (i === totalTurns - 1) {
            text = currentTurnText;
            speaker = "Mira";
            recipientId = currentRecipientId;
        }
        if (extraSetup[i]) text = extraSetup[i];
        sources.push({
            messageId: "m-" + i,
            text,
            sourceOrdinal: i,
            sourceHash: "sha256:m-" + i,
            chatId: identity.chatId,
            branchId: identity.branchId,
            role: "assistant",
            speaker,
            speakerId,
            speakerStatus: speakerId ? "unique-host-name" : "unresolved-host-identity",
            recipientId,
            characterRegistry: registry,
            characterRegistryTrusted: true
        });
    }
    const current = sources[sources.length - 1];
    const ownedRanges = [{
        messageId: current.messageId,
        sourceHash: current.sourceHash,
        chatId: identity.chatId,
        branchId: identity.branchId,
        start: 0,
        end: current.text.length,
        sourceOrdinal: current.sourceOrdinal
    }];
    return { identity, sources, current, ownedRanges };
}

test("adapter resolves ambiguous alias backward across >50 turns while preserving core claims", async () => {
    const fixture = buildLongAmbiguousHistory(62, "Mira Vance arrived at the archive.", "Mira opened the ledger.");
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({
            claims: [
                {
                    id: "c1", kind: "event", text: "Mira opened the ledger.",
                    certainty: "explicit", polarity: "affirmative",
                    sceneKey: "s1", chapterKey: "ch1",
                    relation: { type: "none", targetClaimId: null },
                    supportGroups: [[{ messageId: fixture.current.messageId, evidenceQuote: fixture.current.text }]]
                }
            ],
            observations: [{
                claimId: "c1", characterCandidate: "Mira", mode: "saw",
                scope: "Mira opening the ledger", limitations: [],
                supportGroups: [[{ messageId: fixture.current.messageId, evidenceQuote: fixture.current.text }]]
            }],
            disclosures: [], knowledgeTransitions: []
        }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const result = await h.adapter.requestMemory({
        prompt: "extract", identity: fixture.identity, sources: fixture.sources,
        sourceFingerprint: "fp-62", structured: true, ownedRanges: fixture.ownedRanges
    });
    assert.equal(result.status, "success", JSON.stringify(result.error));
    assert.equal(result.claims.length, 1);
    assert.equal(result.knowledge.observations.length, 1);
    assert.equal(result.knowledge.observations[0].characterId, "character:mira-vance");
    assert.equal(result.knowledgeSkipped, undefined);
});

test("adapter isolates unresolvable same-turn alias tie as knowledgeSkipped and keeps valid claims c1..c4", async () => {
    const fixture = buildLongAmbiguousHistory(
        56,
        "Mira Vance and Mira Chen entered the hall together.",
        "Mira opened the ledger."
    );
    const makeClaim = (id, text) => ({
        id, kind: "event", text,
        certainty: "explicit", polarity: "affirmative",
        sceneKey: "s1", chapterKey: "ch1",
        relation: { type: "none", targetClaimId: null },
        supportGroups: [[{ messageId: fixture.current.messageId, evidenceQuote: fixture.current.text }]]
    });
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({
            claims: [
                makeClaim("c1", "Mira opened the ledger."),
                makeClaim("c2", "The ledger was opened."),
                makeClaim("c3", "The archive held the ledger."),
                makeClaim("c4", "The ledger action was witnessed.")
            ],
            observations: [{
                claimId: "c1", characterCandidate: "Mira", mode: "saw",
                scope: "Mira opening the ledger", limitations: [],
                supportGroups: [[{ messageId: fixture.current.messageId, evidenceQuote: fixture.current.text }]]
            }],
            disclosures: [], knowledgeTransitions: []
        }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const result = await h.adapter.requestMemory({
        prompt: "extract", identity: fixture.identity, sources: fixture.sources,
        sourceFingerprint: "fp-tie", structured: true, ownedRanges: fixture.ownedRanges
    });
    assert.equal(result.status, "success", JSON.stringify(result.error));
    assert.equal(result.claims.length, 4, "all four valid core claims must still commit");
    assert.equal(result.knowledge.observations.length, 0);
    assert.equal(result.knowledgeSkipped?.length, 1);
    assert.equal(result.knowledgeSkipped[0].kind, "observation");
    assert.equal(result.knowledgeSkipped[0].candidate, "Mira");
    assert.equal(result.knowledgeSkipped[0].disambiguation, "ambiguous-same-turn-tie");
    assert.deepEqual(result.knowledgeSkipped[0].matchedCandidates, ["character:mira-chen", "character:mira-vance"]);
});

test("adapter still fails closed on falsely claimed known character ID in disclosure", async () => {
    const registry = [
        { id: "character:julian", name: "Julian Cross", aliases: ["Julian Cross"] },
        { id: "character:celeste", name: "Celeste", aliases: ["Celeste"] }
    ];
    const identity = resolveConversationMemoryIdentity({
        chatId: "chat-mismatch", characterId: 0, characters: [{ avatar: "julian.png" }],
        chatMetadata: { integrity: "branch-mismatch" }
    });
    const sources = [
        {
            messageId: "m-0", text: "Celeste told Julian Cross the vault is open.", sourceOrdinal: 0,
            sourceHash: "sha256:m-0", chatId: identity.chatId, branchId: identity.branchId,
            role: "assistant", speaker: "Celeste", speakerId: "character:celeste",
            speakerStatus: "unique-host-name", recipientId: "character:julian",
            characterRegistry: registry, characterRegistryTrusted: true
        }
    ];
    const ownedRanges = [{
        messageId: "m-0", sourceHash: "sha256:m-0", chatId: identity.chatId,
        branchId: identity.branchId, start: 0, end: sources[0].text.length, sourceOrdinal: 0
    }];
    const h = harness({
        sendRequest: async () => ({ content: JSON.stringify({
            claims: [{
                id: "c1", kind: "event", text: "Celeste told Julian Cross the vault is open.",
                reportedSpeaker: "Celeste",
                certainty: "reported", polarity: "affirmative",
                sceneKey: "s1", chapterKey: "ch1",
                relation: { type: "none", targetClaimId: null },
                supportGroups: [[{ messageId: "m-0", evidenceQuote: sources[0].text }]]
            }],
            observations: [],
            disclosures: [{
                claimId: "c1", providerCandidate: "Julian Cross",
                recipientCandidates: ["Julian Cross"], channel: "spoken",
                supportGroups: [[{ messageId: "m-0", evidenceQuote: sources[0].text }]]
            }],
            knowledgeTransitions: []
        }) })
    });
    await h.adapter.selectProfile("memory-profile");
    const result = await h.adapter.requestMemory({
        prompt: "extract", identity, sources, sourceFingerprint: "fp-mismatch",
        structured: true, ownedRanges
    });
    assert.equal(result.status, "success",
        "falsely claimed character ID disclosure is skipped, not fatal: " + JSON.stringify(result.error));
    assert.ok(Array.isArray(result.extractionSkipped) && result.extractionSkipped.length >= 1,
        "falsely claimed disclosure must be recorded as skipped");
    const disclosureSkip = result.extractionSkipped.find(item => item.kind === "disclosure");
    assert.ok(disclosureSkip, "disclosure skip must be present in extractionSkipped");
    assert.ok(disclosureSkip.reason.includes("identity-mismatch"),
        "skip reason must indicate identity mismatch: " + disclosureSkip.reason);
    // The valid claim is still committed
    assert.equal(result.claims.length, 1, "valid claim must still commit");
});

test("getCompactionProfileIdentity returns provider and requestCompaction handles transport errors without ReferenceError", async () => {
    const h = harness({
        sendRequest: () => Promise.reject(Object.assign(new Error("boom"), { status: 502 }))
    });
    await h.adapter.selectProfile("memory-profile");
    const profileIdentity = await h.adapter.getCompactionProfileIdentity();
    assert.equal(profileIdentity.provider, "openai");
    assert.equal(profileIdentity.providerFamily, "chat-completion");
    const result = await h.adapter.requestCompaction({
        input: { status: "ok", identity: { chatId: h.identity.chatId, branchId: h.identity.branchId },
            sourceFingerprint: "a".repeat(64), segments: [{ claimId: "c1" }] },
        identity: h.identity, sourceFingerprint: "a".repeat(64),
        fenceHash: "b".repeat(64), generation: 1
    });
    assert.equal(result.status, "provider-server-error");
    assert.equal(result.diagnostic.httpStatus, 502);
    assert.equal(result.diagnostic.provider, "OpenAI");
});

test("buildDiagnostic does not coerce null or empty error status to HTTP 0", async () => {
    for (const status of [null, ""]) {
        const h = harness({
            sendRequest: () => Promise.reject(Object.assign(new Error("unknown error"), { status }))
        });
        await h.adapter.selectProfile("memory-profile");
        const collected = await h.ready;
        const result = await h.adapter.requestMemory({
            prompt: "x", identity: h.identity, sources: collected.sources,
            sourceFingerprint: collected.sourceFingerprint + "-" + String(status)
        });
        assert.equal(result.status, "unknown-provider-error");
        assert.equal(result.diagnostic.httpStatus, null);
        assert.equal(/HTTP 0/.test(result.diagnostic.message), false);
    }
});

test("adapter isolates incidental 'Attendant' disclosure from finishReason STOP response while keeping claims and sibling observation", async () => {
    const registry = [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross", "Julian"] }];
    const sources = [
        { messageId: "65ca5043-c0e2-45b6-a245-84b2c23f1742", sourceOrdinal: 0, chatId: "chat-a", branchId: "branch-a", sourceHash: "h0", role: "user", speaker: "Julian Cross", speakerId: "character:julian.png", speakerStatus: "resolved-from-host-registry", recipientId: null, characterRegistry: registry, characterRegistryTrusted: true, text: "Name: Julian Cross\nAge: 18\nTaking a standard war scholarship to Lunmere, he arrives on the island with 40 crowns saved from odd jobs." },
        { messageId: "30f77b2e-cf2b-49dc-a908-ae476a331ddf", sourceOrdinal: 1, chatId: "chat-a", branchId: "branch-a", sourceHash: "h1", role: "assistant", speaker: "Julian Cross", speakerId: "character:julian.png", speakerStatus: "resolved-from-host-registry", recipientId: null, characterRegistry: registry, characterRegistryTrusted: true, text: "A porter seized his single trunk before he could object and hefted it toward the funicular steps" },
        { messageId: "ddf1a951-6c3f-4294-83a7-41e206b0cbc2", sourceOrdinal: 2, chatId: "chat-a", branchId: "branch-a", sourceHash: "h2", role: "user", speaker: "Julian Cross", speakerId: "character:julian.png", speakerStatus: "resolved-from-host-registry", recipientId: null, characterRegistry: registry, characterRegistryTrusted: true, text: "\"How much?\" Julian asked, while pulling out his papers and handed them to the attendant." },
        { messageId: "28eb0953-fddb-4745-8510-57908dff91bc", sourceOrdinal: 3, chatId: "chat-a", branchId: "branch-a", sourceHash: "h3", role: "assistant", speaker: "Attendant", speakerId: null, speakerStatus: "unresolved-host-identity", recipientId: "character:julian.png", characterRegistry: registry, characterRegistryTrusted: true, text: "[Attendant] (Bored, squinting at the page): \"Two bits the head, one bit a trunk. Scholarship letters ride same as anyone else.\"" }
    ];
    const ownedRanges = sources.map(s => ({ messageId: s.messageId, chatId: "chat-a", branchId: "branch-a", sourceHash: s.sourceHash, start: 0, end: s.text.length }));
    const identity = { valid: true, scopeKind: "chat", scopeId: "chat-a", chatId: "chat-a", branchId: "branch-a", storageKey: "chat-a:branch-a" };
    const h = harness({
        sendRequest: () => Promise.resolve({
            finishReason: "STOP",
            content: JSON.stringify({
                claims: [
                    { id: "claim_1", kind: "fact", text: "Julian Cross is 18.", subject: "Julian Cross", certainty: "explicit", polarity: "affirmative", supportGroups: [[{ messageId: sources[0].messageId, evidenceQuote: "Name: Julian Cross\nAge: 18" }]] },
                    { id: "claim_2", kind: "event", text: "Julian Cross arrives with 40 crowns.", subject: "Julian Cross", certainty: "explicit", polarity: "affirmative", supportGroups: [[{ messageId: sources[0].messageId, evidenceQuote: "Taking a standard war scholarship to Lunmere, he arrives on the island with 40 crowns saved from odd jobs." }]] },
                    { id: "claim_3", kind: "event", text: "A porter seizes Julian's trunk.", subject: "Julian Cross", certainty: "explicit", polarity: "affirmative", supportGroups: [[{ messageId: sources[1].messageId, evidenceQuote: sources[1].text }]] },
                    { id: "claim_4", kind: "event", text: "Julian hands his papers to the attendant and asks about the fare.", subject: "Julian Cross", certainty: "explicit", polarity: "affirmative", supportGroups: [[{ messageId: sources[2].messageId, evidenceQuote: sources[2].text }]] },
                    { id: "claim_5", kind: "fact", text: "The attendant states the funicular fare.", subject: "Attendant", certainty: "explicit", polarity: "affirmative", supportGroups: [[{ messageId: sources[3].messageId, evidenceQuote: sources[3].text }]] }
                ],
                observations: [{
                    claimId: "claim_4", characterCandidate: "Julian", mode: "participated",
                    scope: "Julian hands his papers to the attendant and speaks to him.",
                    limitations: [], supportGroups: [[{ messageId: sources[2].messageId, evidenceQuote: sources[2].text }]]
                }],
                disclosures: [{
                    claimId: "claim_5", providerCandidate: "Attendant", recipientCandidates: ["Julian Cross"],
                    channel: "spoken", supportGroups: [[{ messageId: sources[3].messageId, evidenceQuote: sources[3].text }]]
                }],
                knowledgeTransitions: []
            })
        })
    });
    await h.adapter.selectProfile("memory-profile");
    const result = await h.adapter.requestMemory({
        prompt: "extract", identity, sources, sourceFingerprint: "fp-attendant-live",
        structured: true, ownedRanges
    });
    assert.equal(result.status, "success", JSON.stringify(result));
    assert.equal(result.claims.length, 5);
    assert.equal(result.knowledge.observations.length, 1);
    assert.equal(result.knowledge.disclosures.length, 0);
    assert.equal(result.knowledgeSkipped?.length, 1);
    assert.equal(result.knowledgeSkipped[0].kind, "disclosure");
    assert.equal(result.knowledgeSkipped[0].candidate, "Attendant");
    assert.equal(result.knowledgeSkipped[0].diagnosticReason, "unresolved_character_candidate");
});

test("post-response validation/extraction error is never misclassified as unknown-provider-error", async () => {
    const h = harness({
        sendRequest: () => Promise.resolve({
            finishReason: "STOP",
            // Valid JSON root with a claims array containing a non-object element triggers
            // a runtime TypeError inside extraction (proposal.sceneKey) without an error code.
            content: JSON.stringify({ claims: [null], observations: [], disclosures: [], knowledgeTransitions: [] })
        })
    });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const ownedRanges = collected.sources.map(s => ({
        messageId: s.messageId, chatId: h.identity.chatId, branchId: h.identity.branchId,
        sourceHash: s.sourceHash, start: 0, end: s.text.length
    }));
    const result = await h.adapter.requestMemory({
        prompt: "extract", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint + "-post-resp-err",
        structured: true, ownedRanges
    });
    assert.notEqual(result.status, "unknown-provider-error");
    assert.equal(result.status, "post-response-validation-error");
    assert.equal(result.diagnostic.phase, "extraction");
    assert.equal(result.diagnostic.code, "post-response-validation-error");
    assert.equal(result.diagnostic.details?.validation, "post-response-extraction");
    assert.match(result.diagnostic.message, /Post-response validation failed/i);
});


test("requestHierarchy extracts JSON from ```json fenced provider response", async () => {
    let capturedPrompt = "";
    const h = harness({
        sendRequest: (_profileId, prompt) => {
            capturedPrompt = prompt;
            return Promise.resolve({ content: "```json\n{\"summary\":\"scene summary\",\"claimIds\":[\"c1\"],\"sourceRanges\":[],\"childIds\":[],\"chronology\":{\"startOrdinal\":1,\"endOrdinal\":1},\"unresolvedThreads\":[],\"uncertainty\":[],\"speakerAttribution\":[],\"contradictions\":[],\"dialogueReferences\":[]}\n```" });
        }
    });
    await h.adapter.selectProfile("memory-profile");
    const identity = h.identity;
    const input = {
        schemaVersion: 1, kind: "scene", key: "scene-1",
        identity: { chatId: identity.chatId, branchId: identity.branchId },
        sourceFingerprint: "fp-hierarchy-fenced",
        expectedClaimIds: ["c1"],
        expectedChildIds: [],
        claims: [{ id: "c1", kind: "event", text: "Claim 1", subject: null, certainty: "reported", polarity: "affirmative", relation: { type: "none", targetClaimId: null }, supportGroups: [] }],
        children: [],
        sourceRanges: []
    };
    const result = await h.adapter.requestHierarchy({ kind: "scene", input, identity, sourceFingerprint: "fp-hierarchy-fenced" });
    assert.ok(capturedPrompt.startsWith("Generate one grounded "), "prompt must keep the grounded prefix");
    assert.equal(capturedPrompt.indexOf("\n"), capturedPrompt.lastIndexOf("\n"), "exactly one newline before JSON input");
    assert.equal(result.status, "success", JSON.stringify(result));
    assert.equal(result.record.summary, "scene summary");
    assert.deepEqual(result.record.claimIds, ["c1"]);
});

test("requestHierarchy extracts JSON from prose-wrapped provider response without fences", async () => {
    let capturedPrompt = "";
    const h = harness({
        sendRequest: (_profileId, prompt) => {
            capturedPrompt = prompt;
            return Promise.resolve({ content: "The model generated this hierarchy record: {\"summary\":\"prose summary\",\"claimIds\":[\"c1\",\"c2\"],\"sourceRanges\":[],\"childIds\":[],\"chronology\":{\"startOrdinal\":1,\"endOrdinal\":2},\"unresolvedThreads\":[],\"uncertainty\":[],\"speakerAttribution\":[],\"contradictions\":[],\"dialogueReferences\":[]} end of response." });
        }
    });
    await h.adapter.selectProfile("memory-profile");
    const identity = h.identity;
    const input = {
        schemaVersion: 1, kind: "chapter", key: "chapter-1",
        identity: { chatId: identity.chatId, branchId: identity.branchId },
        sourceFingerprint: "fp-hierarchy-prose",
        expectedClaimIds: ["c1", "c2"],
        expectedChildIds: [],
        claims: [
            { id: "c1", kind: "event", text: "Claim 1", subject: null, certainty: "reported", polarity: "affirmative", relation: { type: "none", targetClaimId: null }, supportGroups: [] },
            { id: "c2", kind: "event", text: "Claim 2", subject: null, certainty: "reported", polarity: "affirmative", relation: { type: "none", targetClaimId: null }, supportGroups: [] }
        ],
        children: [],
        sourceRanges: []
    };
    const result = await h.adapter.requestHierarchy({ kind: "chapter", input, identity, sourceFingerprint: "fp-hierarchy-prose" });
    assert.ok(capturedPrompt.startsWith("Generate one grounded "), "prompt must keep the grounded prefix");
    assert.equal(result.status, "success", JSON.stringify(result));
    assert.equal(result.record.summary, "prose summary");
    assert.deepEqual(result.record.claimIds, ["c1", "c2"]);
});

test("requestHierarchy returns invalid-response with error detail when no JSON object is found", async () => {
    const h = harness({
        sendRequest: () => Promise.resolve({ content: "No JSON here at all, just plain text." })
    });
    await h.adapter.selectProfile("memory-profile");
    const identity = h.identity;
    const input = {
        schemaVersion: 1, kind: "scene", key: "scene-1",
        identity: { chatId: identity.chatId, branchId: identity.branchId },
        sourceFingerprint: "fp-hierarchy-nojson",
        expectedClaimIds: [],
        expectedChildIds: [],
        claims: [],
        children: [],
        sourceRanges: []
    };
    const result = await h.adapter.requestHierarchy({ kind: "scene", input, identity, sourceFingerprint: "fp-hierarchy-nojson" });
    assert.equal(result.status, "invalid-response", JSON.stringify(result));
    assert.ok(result.error, "error detail must be preserved");
    assert.match(result.error, /no JSON object/i);
});

test("requestHierarchy returns invalid-response with error detail when JSON is malformed", async () => {
    const h = harness({
        sendRequest: () => Promise.resolve({ content: "{ \"summary\": \"broken\", \"claimIds\": [\"c1\"], , \"sourceRanges\": [] }" })
    });
    await h.adapter.selectProfile("memory-profile");
    const identity = h.identity;
    const input = {
        schemaVersion: 1, kind: "scene", key: "scene-1",
        identity: { chatId: identity.chatId, branchId: identity.branchId },
        sourceFingerprint: "fp-hierarchy-malformed",
        expectedClaimIds: [],
        expectedChildIds: [],
        claims: [],
        children: [],
        sourceRanges: []
    };
    const result = await h.adapter.requestHierarchy({ kind: "scene", input, identity, sourceFingerprint: "fp-hierarchy-malformed" });
    assert.equal(result.status, "invalid-response", JSON.stringify(result));
    assert.ok(result.error, "error detail must be preserved");
    assert.match(result.error, /JSON syntax error|malformed/i);
});


test("requestHierarchy returns invalid-response with error detail when provider content is empty", async () => {
    const h = harness({
        sendRequest: () => Promise.resolve({ content: "" })
    });
    await h.adapter.selectProfile("memory-profile");
    const identity = h.identity;
    const input = {
        schemaVersion: 1, kind: "scene", key: "scene-1",
        identity: { chatId: identity.chatId, branchId: identity.branchId },
        sourceFingerprint: "fp-hierarchy-empty",
        expectedClaimIds: [],
        expectedChildIds: [],
        claims: [],
        children: [],
        sourceRanges: []
    };
    const result = await h.adapter.requestHierarchy({ kind: "scene", input, identity, sourceFingerprint: "fp-hierarchy-empty" });
    assert.equal(result.status, "invalid-response", JSON.stringify(result));
    assert.ok(result.error, "error detail must be preserved");
    assert.match(result.error, /empty|non-text|oversized/i);
});

test("requestCompaction extracts JSON from ```json fenced provider response", async () => {
    let capturedPrompt = "";
    const h = harness({
        sendRequest: (_profileId, prompt) => {
            capturedPrompt = prompt;
            return Promise.resolve({ content: "```json\n{\"segments\":[{\"claimId\":\"c1\",\"summary\":\"compacted summary\"}]}\n```" });
        }
    });
    await h.adapter.selectProfile("memory-profile");
    const identity = h.identity;
    const sourceFingerprint = "a".repeat(64);
    const input = {
        status: "ok",
        sourceFingerprint,
        identity: { chatId: identity.chatId, branchId: identity.branchId },
        segments: [{ claimId: "c1", summary: "original summary", summaryIds: [], summaryMaterial: [], sourceRefs: [], chronology: { startOrdinal: 1, endOrdinal: 2 }, certainty: "explicit", polarity: "affirmative", sourceContentStatus: "source-attested-truth-not-established", relation: { type: "none", targetClaimId: null }, attribution: {}, visibility: null, circulationOrigin: null, visibilityLocation: null }]
    };
    const fenceHash = "b".repeat(64);
    const result = await h.adapter.requestCompaction({ input, identity, sourceFingerprint, fenceHash, generation: 1 });
    assert.equal(result.status, "success", JSON.stringify(result));
    assert.ok(Array.isArray(result.record.segments), "segments must be an array");
    assert.equal(result.record.segments.length, 1);
    assert.equal(result.record.segments[0].claimId, "c1");
});

test("requestCompaction extracts JSON from prose-wrapped provider response without fences", async () => {
    let capturedPrompt = "";
    const h = harness({
        sendRequest: (_profileId, prompt) => {
            capturedPrompt = prompt;
            return Promise.resolve({ content: "Here is the compaction result: {\"segments\":[{\"claimId\":\"c1\",\"summary\":\"prose compacted\"}]} done." });
        }
    });
    await h.adapter.selectProfile("memory-profile");
    const identity = h.identity;
    const sourceFingerprint = "c".repeat(64);
    const input = {
        status: "ok",
        sourceFingerprint,
        identity: { chatId: identity.chatId, branchId: identity.branchId },
        segments: [{ claimId: "c1", summary: "original summary", summaryIds: [], summaryMaterial: [], sourceRefs: [], chronology: { startOrdinal: 1, endOrdinal: 2 }, certainty: "explicit", polarity: "affirmative", sourceContentStatus: "source-attested-truth-not-established", relation: { type: "none", targetClaimId: null }, attribution: {}, visibility: null, circulationOrigin: null, visibilityLocation: null }]
    };
    const fenceHash = "d".repeat(64);
    const result = await h.adapter.requestCompaction({ input, identity, sourceFingerprint, fenceHash, generation: 1 });
    assert.equal(result.status, "success", JSON.stringify(result));
    assert.ok(Array.isArray(result.record.segments), "segments must be an array");
    assert.equal(result.record.segments.length, 1);
    assert.equal(result.record.segments[0].claimId, "c1");
    assert.equal(result.record.segments[0].summary, "prose compacted");
});

test("requestCompaction returns invalid-response with error detail when no JSON object is found", async () => {
    const h = harness({
        sendRequest: () => Promise.resolve({ content: "No JSON here at all, just plain text." })
    });
    await h.adapter.selectProfile("memory-profile");
    const identity = h.identity;
    const sourceFingerprint = "e".repeat(64);
    const input = {
        status: "ok",
        sourceFingerprint,
        identity: { chatId: identity.chatId, branchId: identity.branchId },
        segments: [{ claimId: "c1", summary: "original summary", summaryIds: [], summaryMaterial: [], sourceRefs: [], chronology: { startOrdinal: 1, endOrdinal: 2 }, certainty: "explicit", polarity: "affirmative", sourceContentStatus: "source-attested-truth-not-established", relation: { type: "none", targetClaimId: null }, attribution: {}, visibility: null, circulationOrigin: null, visibilityLocation: null }]
    };
    const fenceHash = "f".repeat(64);
    const result = await h.adapter.requestCompaction({ input, identity, sourceFingerprint, fenceHash, generation: 1 });
    assert.equal(result.status, "invalid-response", JSON.stringify(result));
    assert.ok(result.error, "error detail must be preserved");
    assert.match(result.error, /no JSON object/i);
});

test("requestCompaction returns invalid-response with error detail when JSON is malformed", async () => {
    const h = harness({
        sendRequest: () => Promise.resolve({ content: "{ \"segments\": [{\"claimId\": \"c1\", }, ] }" })
    });
    await h.adapter.selectProfile("memory-profile");
    const identity = h.identity;
    const sourceFingerprint = "1".repeat(64);
    const input = {
        status: "ok",
        sourceFingerprint,
        identity: { chatId: identity.chatId, branchId: identity.branchId },
        segments: [{ claimId: "c1", summary: "original summary", summaryIds: [], summaryMaterial: [], sourceRefs: [], chronology: { startOrdinal: 1, endOrdinal: 2 }, certainty: "explicit", polarity: "affirmative", sourceContentStatus: "source-attested-truth-not-established", relation: { type: "none", targetClaimId: null }, attribution: {}, visibility: null, circulationOrigin: null, visibilityLocation: null }]
    };
    const fenceHash = "2".repeat(64);
    const result = await h.adapter.requestCompaction({ input, identity, sourceFingerprint, fenceHash, generation: 1 });
    assert.equal(result.status, "invalid-response", JSON.stringify(result));
    assert.ok(result.error, "error detail must be preserved");
    assert.match(result.error, /JSON syntax error|malformed/i);
});


