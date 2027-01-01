import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryProfileAdapter } from "../conversation-memory-profile.js";
import { collectConversationSources, resolveConversationMemoryIdentity, createEmptyConversationMemory } from "../conversation-memory.js";
import { createConversationMemoryController } from "../conversation-memory-ui.js";
import { planConversationMemoryChunks, validateConversationMemoryManifest } from "../conversation-memory-chunk-planner.js";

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

async function requestSuccess(h, profileId) {
    await h.adapter.selectProfile(profileId);
    const collected = await h.ready;
    return h.adapter.requestMemory({ prompt: "return claims", identity: h.identity,
        sources: collected.sources, sourceFingerprint: collected.sourceFingerprint });
}

function lastPayload(h) { return h.calls[h.calls.length - 1][4]; }
function lastMaxTokens(h) { return h.calls[h.calls.length - 1][2]; }

test("makersuite and vertexai apply BLOCK_NONE / OFF / default safety settings and omit them when generation parameters are disabled", async () => {
    for (const source of ["makersuite", "vertexai"]) {
        const profile = chatProfile("gemini-" + source, source, "gemini-3.5-flash-lite",
            source === "vertexai" ? { "api-url": "https://vertex.example.com/" } : {});
        const h = harness({ profiles: [profile] });
        await h.adapter.selectProfile("gemini-" + source);
        const collected = await h.ready;

        // Default safety mode: no safetySettings are forced.
        await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint + "-default" });
        assert.equal(lastPayload(h).safetySettings, undefined, source + " default safety mode must not force safetySettings");

        // BLOCK_NONE is sent as BLOCK_NONE thresholds.
        h.adapter.updateGenerationSettings({ geminiSafetyMode: "block-none", reasoningMode: "none" });
        await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint + "-block-none" });
        const blockNone = lastPayload(h);
        assert.equal(blockNone.safetySettings.length, 4, source + " BLOCK_NONE must send four safety settings");
        assert.ok(blockNone.safetySettings.every(item => item.threshold === "BLOCK_NONE"), source + " BLOCK_NONE thresholds");

        // OFF is sent as OFF thresholds.
        h.adapter.updateGenerationSettings({ geminiSafetyMode: "off", reasoningMode: "none" });
        await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint + "-off" });
        const off = lastPayload(h);
        assert.equal(off.safetySettings.length, 4, source + " OFF must send four safety settings");
        assert.ok(off.safetySettings.every(item => item.threshold === "OFF"), source + " OFF thresholds");

        // Disabled generation parameters omit safetySettings entirely while maxTokens is still sent.
        h.adapter.updateGenerationSettings({ useGenerationParameters: false, geminiSafetyMode: "block-none" });
        await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: collected.sourceFingerprint + "-noparams" });
        const noParams = lastPayload(h);
        assert.equal(noParams.safetySettings, undefined, source + " must omit safetySettings when generation parameters are disabled");
        assert.equal(noParams.reasoning_effort, undefined, source + " must omit reasoning_effort when generation parameters are disabled");
        assert.equal(lastMaxTokens(h), 8192, source + " maxTokens must still be sent when generation parameters are disabled");
    }
});

test("OpenRouter routing overrides: valid, empty, malformed and active-chat isolation", async () => {
    const h = harness({ profiles: [
        chatProfile("router-valid", "openrouter", "router-model", { "openrouter-providers": "[\"openai\",\"groq\"]" }),
        chatProfile("router-empty", "openrouter", "router-model", { "openrouter-providers": "" }),
        chatProfile("router-malformed", "openrouter", "router-model", { "openrouter-providers": "not-json" }),
        chatProfile("router-nonarray", "openrouter", "router-model", { "openrouter-providers": "[\"openai\", 5]" })
    ] });

    await h.adapter.selectProfile("router-valid");
    const collected = await h.ready;
    await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: "fp-valid" });
    assert.deepEqual(lastPayload(h).provider, ["openai", "groq"], "valid routing override is passed through");

    await h.adapter.selectProfile("router-empty");
    const collectedEmpty = await h.ready;
    await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collectedEmpty.sources, sourceFingerprint: "fp-empty" });
    assert.equal(lastPayload(h).provider, undefined, "empty routing override must not add a provider field");

    await assert.rejects(h.adapter.selectProfile("router-malformed"), error => error.code === "unsupported-profile",
        "malformed routing override must be rejected fail-closed at selection");
    await assert.rejects(h.adapter.selectProfile("router-nonarray"), error => error.code === "unsupported-profile",
        "non-array routing override must be rejected fail-closed at selection");

    // The active chat connection profile is never changed to the OpenRouter profile.
    assert.equal(h.context.extensionSettings.connectionManager.selectedProfile, "active-chat-profile",
        "active chat profile must remain isolated from Memory profile selection");
});

test("all five reasoning modes across Google, OpenAI-compatible, Custom and Text Completion backends", async () => {
    const modes = ["auto", "none", "low", "medium", "high"];
    const customConnection = {
        version: 1, excluded: false,
        provider: { id: "third-party/example", label: "Example" },
        settings: { custom_url: "https://integrate.api.example.com/v1/chat/completions", custom_model: "example-model", custom_prompt_post_processing: "" },
        auth: { mode: "none", required: false },
        credential: { mode: "none" },
        models: { mode: "discover", suggestions: [] }
    };
    const cases = [
        { kind: "makersuite (Google AI Studio)", profile: chatProfile("rs-ms", "makersuite", "gemini-3.5-flash-lite") },
        { kind: "vertexai (Google Vertex AI)", profile: chatProfile("rs-vx", "vertexai", "gemini-3.5-flash-lite", { "api-url": "https://vertex.example.com/" }) },
        { kind: "openai-compatible", profile: chatProfile("rs-oa", "openai", "gpt-4.1-mini") },
        { kind: "custom", profile: makeProfile("rs-custom", { api: "custom", apiMap: { selected: "openai", source: "custom" }, "custom-connection": customConnection }) },
        { kind: "koboldcpp (Text Completion)", profile: textProfile("rs-tc", "koboldcpp", "text-model") }
    ];
    for (const mode of modes) {
        for (const { kind, profile } of cases) {
            const h = harness({ profiles: [profile] });
            await h.adapter.selectProfile(profile.id);
            h.adapter.updateGenerationSettings({ reasoningMode: mode });
            const collected = await h.ready;
            await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: kind + "-" + mode });
            const payload = lastPayload(h);
            if (kind.startsWith("koboldcpp")) {
                // Text Completion backends do not support reasoning_effort.
                assert.equal(payload.reasoning_effort, undefined, kind + " must not send reasoning_effort for mode " + mode);
            } else {
                assert.equal(payload.reasoning_effort, mode === "auto" ? "" : mode,
                    kind + " must send reasoning_effort for mode " + mode);
            }
        }
    }
});

test("maxTokens remains effective independently of useGenerationParameters", async () => {
    const h = harness();
    await h.adapter.selectProfile("memory-profile");
    const collected = await h.ready;

    h.adapter.updateGenerationSettings({ maxTokens: 2048, useGenerationParameters: true });
    await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: "fp-params" });
    assert.equal(lastMaxTokens(h), 2048, "maxTokens is sent to the provider");
    assert.equal(lastPayload(h).temperature, 0.2, "sampler fields are sent when generation parameters are enabled");

    h.adapter.updateGenerationSettings({ useGenerationParameters: false });
    await h.adapter.requestMemory({ prompt: "x", identity: h.identity, sources: collected.sources, sourceFingerprint: "fp-noparams" });
    assert.equal(lastMaxTokens(h), 2048, "maxTokens is still sent when generation parameters are disabled");
    assert.equal(lastPayload(h).temperature, undefined, "sampler fields are omitted when generation parameters are disabled");
    assert.equal(lastPayload(h).reasoning_effort, undefined, "reasoning_effort is omitted when generation parameters are disabled");
});

test("user generation settings persist across adapter recreation and are not overwritten by the initial fallback defaults", async () => {
    let persisted = null;
    const context = {
        extensionSettings: {
            connectionManager: { selectedProfile: "active-chat-profile", profiles: [makeProfile()] },
            fictionlab: { memoryProfileId: "memory-profile" }
        },
        saveSettingsDebounced() { persisted = structuredClone(this.extensionSettings); }
    };
    const first = createMemoryProfileAdapter({ getContext: () => context });
    first.updateGenerationSettings({ maxTokens: 4096, reasoningMode: "low", temperature: 0.7 });
    first.saveGenerationSettings();
    assert.equal(persisted.fictionlab.memoryGeneration.maxTokens, 4096, "user maxTokens is persisted");
    assert.equal(persisted.fictionlab.memoryGeneration.reasoningMode, "low", "user reasoningMode is persisted");
    assert.equal(persisted.fictionlab.memoryGeneration.temperature, 0.7, "user temperature is persisted");

    // Simulate a full SillyTavern restart against the persisted settings snapshot.
    const restarted = createMemoryProfileAdapter({
        getContext: () => ({ extensionSettings: structuredClone(persisted), saveSettingsDebounced() {} })
    });
    assert.deepEqual(restarted.getGenerationSettings(), {
        temperature: 0.7, topP: 1, topK: 0, minP: 0, repetitionPenalty: 1,
        frequencyPenalty: 0, presencePenalty: 0, maxTokens: 4096, reasoningMode: "low",
        geminiSafetyMode: "default", useGenerationParameters: true
    });
    assert.equal(restarted.getGenerationSettings().maxTokens, 4096, "recreated adapter restores user maxTokens instead of the default");
    assert.equal(restarted.getGenerationSettings().reasoningMode, "low", "recreated adapter restores user reasoningMode instead of the default");

    // A fresh adapter with no saved settings uses the new initial fallback defaults.
    const fresh = createMemoryProfileAdapter({ getContext: () => ({ extensionSettings: { fictionlab: {} }, saveSettingsDebounced() {} }) });
    assert.equal(fresh.getGenerationSettings().maxTokens, 8192, "fresh adapter uses the new maxTokens default");
    assert.equal(fresh.getGenerationSettings().reasoningMode, "none", "fresh adapter uses the new reasoningMode default");
});

test("planner falls back to 12000 characters and honors explicit custom chunk limits", async () => {
    const identity = resolveConversationMemoryIdentity({ chatId: "chat-1", characterId: 0, characters: [{ avatar: "a.png" }], chatMetadata: { integrity: "branch-a" } });
    const chat = [{ mes: "The quick brown fox jumps over the lazy dog. ", is_user: true, extra: { fictionlabMemorySourceId: "m1" } }];
    const collected = await collectConversationSources(chat, identity);
    const source = { ...collected.sources[0], text: collected.sources[0].text.repeat(3000) };

    const fallback = await planConversationMemoryChunks([source], identity, collected.sourceFingerprint);
    assert.equal(fallback.manifest.limits.maxPromptCharacters, 12000, "initial fallback limit is 12000 characters");
    assert.ok(fallback.chunks.length > 1, "a long source is split into multiple chunks under the fallback limit");
    for (const chunk of fallback.chunks) {
        assert.ok(chunk.prompt.length <= 12000, "fallback chunk prompt must not exceed 12000 characters: " + chunk.prompt.length);
    }
    assert.equal(await validateConversationMemoryManifest(fallback.manifest), true, "fallback manifest passes integrity validation");

    const custom = await planConversationMemoryChunks([source], identity, collected.sourceFingerprint + "-custom", { maxPromptCharacters: 2500 });
    assert.equal(custom.manifest.limits.maxPromptCharacters, 2500, "explicit custom limit is preserved in the manifest");
    assert.ok(custom.chunks.length > fallback.chunks.length, "a lower explicit limit produces more chunks");
    for (const chunk of custom.chunks) {
        assert.ok(chunk.prompt.length <= 2500, "custom chunk prompt must not exceed the explicit limit: " + chunk.prompt.length);
    }
    assert.equal(await validateConversationMemoryManifest(custom.manifest), true, "custom-limit manifest passes integrity validation");
});

test("planner splits Unicode text safely without breaking surrogate pairs", async () => {
    const identity = resolveConversationMemoryIdentity({ chatId: "chat-unicode", characterId: 0, characters: [{ avatar: "a.png" }], chatMetadata: { integrity: "branch-unicode" } });
    const text = "😀".repeat(4000) + " plain ascii " + "🎉".repeat(4000) + " end.";
    const source = {
        messageId: "m-unicode", sourceHash: "h-unicode", text, chatId: identity.chatId, branchId: identity.branchId
    };
    const result = await planConversationMemoryChunks([source], identity, "fp-unicode", { maxPromptCharacters: 4000 });
    assert.ok(result.chunks.length > 1, "Unicode source is split into multiple chunks");
    for (const chunk of result.chunks) {
        assert.ok(chunk.prompt.length <= 4000, "Unicode chunk prompt must not exceed the limit: " + chunk.prompt.length);
        for (const range of chunk.ownedRanges) {
            const slice = text.slice(range.start, range.end);
            for (let i = 0; i < slice.length; i++) {
                const unit = slice.charCodeAt(i);
                if (unit >= 0xD800 && unit <= 0xDBFF) {
                    const next = slice.charCodeAt(i + 1);
                    assert.ok(next >= 0xDC00 && next <= 0xDFFF, "owned range must not split a UTF-16 surrogate pair: range=" + JSON.stringify(range));
                    i++; // skip the low surrogate of the pair
                } else if (unit >= 0xDC00 && unit <= 0xDFFF) {
                    assert.fail("owned range must not contain an unpaired low surrogate: range=" + JSON.stringify(range));
                }
            }
        }
    }
    assert.equal(await validateConversationMemoryManifest(result.manifest), true, "Unicode-split manifest passes integrity validation");
});

function makeContext(chatId, chat) {
    return {
        chatId, characterId: 0, characters: [{ avatar: "char.png" }],
        chatMetadata: { integrity: "branch-" + chatId },
        chat: Array.isArray(chat) ? [...chat] : [],
        eventSource: { on() {}, off() {} },
        event_types: {}, eventTypes: {}
    };
}

test("profile selection and clearing are synchronized immediately, and stale in-flight loads never restore old profile state", async () => {
    const context = makeContext("race-chat", [{ mes: "Hello.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const memory = createEmptyConversationMemory(identity);
    let releaseRead = null;
    const readGate = new Promise(resolve => { releaseRead = resolve; });
    const store = {
        async read(identity) {
            await readGate;
            return { status: "valid", record: { storageKey: identity.storageKey, revision: 1, memory: structuredClone(memory), updatedAt: "now" } };
        },
        async write() { return { revision: 2 }; }
    };
    let selectedId = "";
    const profileAdapter = { getSelection: () => selectedId };
    const published = [];
    const controller = createConversationMemoryController({
        getContext: () => context, store, runtime: undefined, profileAdapter,
        onStatus: (state) => { published.push(structuredClone(state)); }
    });
    assert.equal(controller.getState().profileSupported, false, "no profile selected initially");

    // load() is in flight and blocked on the gate while the selection changes.
    const loadPromise = controller.load();
    await new Promise(resolve => setImmediate(resolve));

    // Selecting a profile while load() is in flight syncs profileSupported immediately.
    selectedId = "mem-profile";
    controller.onProfileSelectionChanged();
    assert.equal(controller.getState().profileSupported, true, "selection must sync immediately during an in-flight load");

    // Clearing while load() is in flight syncs immediately too.
    selectedId = "";
    controller.onProfileSelectionChanged();
    assert.equal(controller.getState().profileSupported, false, "clearing must sync immediately during an in-flight load");

    // Resolve the stale load: it started before both selection changes, so it
    // must not publish or restore the old profile state.
    releaseRead();
    await loadPromise;
    assert.equal(controller.getState().profileSupported, false, "stale load must not restore old profile state");
    // Every published state while the load was in flight reflects the live
    // selection at publish time, never the state that existed when load() began.
    const supportedSequence = published.map(p => p.profileSupported);
    assert.ok(supportedSequence.includes(true), "immediate selection sync must be published: " + JSON.stringify(supportedSequence));
    assert.equal(supportedSequence[supportedSequence.length - 1], false, "final published state reflects the cleared selection");
});

test("load() reports profileSupported from the current selection on each reload", async () => {
    const context = makeContext("reload-chat", [{ mes: "Hello.", is_user: true }]);
    const identity = resolveConversationMemoryIdentity(context);
    const store = {
        async read(identity) {
            return { status: "valid", record: { storageKey: identity.storageKey, revision: 1, memory: structuredClone(createEmptyConversationMemory(identity)), updatedAt: "now" } };
        },
        async write() { return { revision: 2 }; }
    };
    let selectedId = "mem-profile";
    const profileAdapter = { getSelection: () => selectedId };
    const controller = createConversationMemoryController({ getContext: () => context, store, runtime: undefined, profileAdapter });

    const first = await controller.load();
    assert.equal(first.profileSupported, true, "load reports a selected profile");
    assert.equal(controller.getState().profileSupported, true);

    selectedId = "";
    const second = await controller.load();
    assert.equal(second.profileSupported, false, "load reports a cleared profile");
    assert.equal(controller.getState().profileSupported, false);
});
