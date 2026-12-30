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
    assert.equal(custom.extractData, true);
    assert.equal(payload.temperature, 0.35);
    assert.equal(payload.top_p, 0.82);
    assert.equal(payload.frequency_penalty, 0.15);
    assert.equal(payload.presence_penalty, 0.1);
    assert.equal(payload.top_k, undefined);
    assert.equal(payload.min_p, undefined);
    assert.deepEqual(payload.additional_parameters, {});
    assert.equal(payload.custom_prompt_post_processing, "");
});

test("Gemini compatibility is model-gated and no unverified safety options are sent", async () => {
    const profile = makeProfile("gemini", { api: "google", model: "gemini-2.5-pro", apiMap: { selected: "openai", source: "makersuite" } });
    const h = harness({ profiles: [profile] });
    await h.adapter.selectProfile("gemini");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "success");
    const payload = h.calls[0][4];
    assert.equal(payload.temperature, 0.2);
    assert.equal(payload.top_p, 0.9);
    assert.equal(payload.top_k, undefined);
    assert.equal(payload.safetySettings, undefined);
    assert.equal(payload.safety_settings, undefined);
});

test("Google profile with a non-Gemini model is rejected", async () => {
    const profile = makeProfile("google-other", { api: "google", model: "text-bison", apiMap: { selected: "openai", source: "makersuite" } });
    const h = harness({ profiles: [profile] });
    await assert.rejects(h.adapter.selectProfile("google-other"), error => error.code === "unsupported-profile");
});

test("legacy and versioned Custom profiles are rejected because host settings cannot be isolated", async () => {
    const legacy = makeProfile("legacy-custom", { api: "custom", apiMap: { selected: "openai", source: "custom" } });
    const h = harness({ profiles: [legacy] });
    await assert.rejects(h.adapter.selectProfile("legacy-custom"), error => error.code === "unsupported-profile");
    const safe = makeProfile("safe-custom", { api: "custom", apiMap: { selected: "openai", source: "custom" },
        "custom-connection": { version: 1, excluded: false, credential: { mode: "reference", id: "host-only-secret" } } });
    const h2 = harness({ profiles: [safe] });
    await assert.rejects(h2.adapter.selectProfile("safe-custom"), error => error.code === "unsupported-profile");
    assert.deepEqual(h2.context.extensionSettings.fictionlab, {});
    assert.equal(JSON.stringify(h2.context.extensionSettings.fictionlab).includes("host-only-secret"), false);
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

test("malformed or stale-evidence responses are rejected before any memory commit", async () => {
    const h = harness({ sendRequest: () => Promise.resolve({ content: "not-json" }) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "invalid-response");
    assert.equal(typeof h.adapter.commit, "undefined", "the adapter cannot write or replace persisted memory");
});


test("structured chunk requests require typed attribution and exact absolute source ranges", async () => {
    const sourceText = "Mira promised to return the silver key tomorrow.";
    let sourceHash = "";
    const h = harness({ sendRequest: async () => ({ content: JSON.stringify({ claims: [{
        id: "structured-claim", kind: "promise", text: "Mira promised to return the silver key tomorrow.",
        subject: "Mira", certainty: "explicit", polarity: "affirmative",
        eventTime: "tomorrow", temporalQualifier: "tomorrow",
        sceneKey: "scene-m1", chapterKey: "chapter-m1",
        relation: { type: "none", targetClaimId: null },
        supportGroups: [[{
            messageId: "m1", sourceHash, chatId: h.identity.chatId, branchId: h.identity.branchId,
            evidenceQuote: sourceText, start: 0, end: sourceText.length
        }]]
    }] }) }) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    sourceHash = collected.sources[0].sourceHash;
    const result = await h.adapter.requestMemory({
        prompt: "structured request", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint, structured: true,
        ownedRanges: [{ messageId: "m1", sourceHash, chatId: h.identity.chatId,
            branchId: h.identity.branchId, start: 0, end: sourceText.length }],
        priorClaims: []
    });
    assert.equal(result.status, "success");
    assert.equal(result.claims[0].modelVersion, 2);
    assert.equal(result.claims[0].kind, "promise");
    assert.deepEqual(result.claims[0].attribution.sourceSpeakers, ["user"]);
    assert.equal(result.claims[0].supportGroups[0][0].start, 0);
    assert.equal(result.claims[0].supportGroups[0][0].end, sourceText.length);
});

test("structured chunk requests reject incomplete or out-of-range provider claims", async () => {
    const h = harness({ sendRequest: async () => ({ content: JSON.stringify({ claims: [{
        id: "bad-structured", kind: "fact", text: "An ungrounded claim.",
        subject: null, certainty: "explicit", polarity: "affirmative",
        sceneKey: "scene", chapterKey: "chapter",
        relation: { type: "none", targetClaimId: null },
        supportGroups: [[{
            messageId: "m1", sourceHash: "stale", chatId: h.identity.chatId,
            branchId: h.identity.branchId, evidenceQuote: "not in source", start: 0, end: 14
        }]]
    }] }) }) });
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;
    const result = await h.adapter.requestMemory({
        prompt: "structured request", identity: h.identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint, structured: true,
        ownedRanges: [{ messageId: "m1", sourceHash: collected.sources[0].sourceHash,
            chatId: h.identity.chatId, branchId: h.identity.branchId, start: 0, end: collected.sources[0].text.length }],
        priorClaims: []
    });
    assert.equal(result.status, "invalid-response");
    assert.equal(result.claims, undefined);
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
    assert.equal(payload.top_p, 0.9);
    assert.equal(payload.top_k, 40);
    assert.equal(payload.min_p, 0);
    assert.equal(payload.rep_pen, 1);
    assert.equal(payload.frequency_penalty, undefined);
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
