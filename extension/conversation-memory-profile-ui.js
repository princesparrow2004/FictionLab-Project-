const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);

const FIELDS = [
    ["temperature", "Temperature", 0, 2, 0.05],
    ["topP", "Top-p", 0, 1, 0.05],
    ["topK", "Top-k", 0, 1000, 1],
    ["minP", "Min-p", 0, 1, 0.01],
    ["repetitionPenalty", "Repetition penalty", 0, 3, 0.05],
    ["frequencyPenalty", "Frequency penalty", -2, 2, 0.05],
    ["presencePenalty", "Presence penalty", -2, 2, 0.05],
    ["maxTokens", "Maximum response tokens", 16, 1000000, 16]
];

const INJECTION_DEFAULTS = {
    memoryMaxPromptTokens: 1200,
    memoryRecentWindow: 8,
    memoryExtractGreeting: false,
    memoryCompactionEnabled: false
};

let injectionValues = { ...INJECTION_DEFAULTS };

export function mountMemoryProfileUI(root, adapter) {
    if (!root || !adapter) throw new Error("Memory profile UI requires a root element and adapter.");
    root.innerHTML = `
        <section class="fl-memory-profile" aria-label="Independent Memory generation profile">
            <h4>Independent Memory connection</h4>
            <p>Uses a saved SillyTavern profile without changing the active chat connection. Only the profile ID is stored by FictionLab; credentials remain in SillyTavern.</p>
            <label>Memory profile <select data-memory-profile><option value="">Loading saved profiles…</option></select></label>
            <p data-memory-profile-status role="status" aria-live="polite"></p>
            <details>
                <summary>Memory-only generation settings</summary>
                <label><input type="checkbox" data-memory-generation-enabled /> Use Memory Generation Parameters</label>
                <div class="fl-memory-sampler-grid">
                    ${FIELDS.map(([key, label, min, max, step]) => `<label>${escapeHtml(label)} <input type="number" data-memory-sampler="${key}" min="${min}" max="${max}" step="${step}" /></label>`).join("")}
                    <label>Reasoning / Thinking Mode
                        <select data-memory-setting="reasoningMode">
                            <option value="auto">Auto / Provider Default</option>
                            <option value="none">None</option>
                            <option value="low">Low</option>
                            <option value="medium">Medium</option>
                            <option value="high">High</option>
                        </select>
                    </label>
                    <label>Gemini Safety Filters
                        <select data-memory-setting="geminiSafetyMode">
                            <option value="default">Auto (Provider Default)</option>
                            <option value="block-none">BLOCK_NONE (retain safety ratings)</option>
                            <option value="off">OFF (no safety ratings)</option>
                        </select>
                    </label>
                </div>
                <div class="fl-memory-profile-quick-modes">
                    <button type="button" class="menu_button" data-memory-quick-mode="gemini-block-none">Gemini BLOCK_NONE</button>
                    <button type="button" class="menu_button" data-memory-quick-mode="gemini-off">Gemini OFF</button>
                    <button type="button" class="menu_button" data-memory-quick-mode="reasoning-none">Reasoning: None</button>
                </div>
                <p>These settings do not inherit chat presets or chat sampler values. Unsupported fields are omitted for the selected provider. Gemini safety settings apply only to Google Gemini profiles.</p>
                <button type="button" class="menu_button" data-memory-save-settings>Save Memory Settings</button>
            </details>
            <details>
                <summary>Memory worker and extraction limits</summary>
                <div class="fl-memory-sampler-grid">
                    <label>Concurrent Memory requests <input type="number" data-memory-runtime="workerConcurrency" min="1" max="6" step="1" /></label>
                    <label>Provider timeout (ms) <input type="number" data-memory-runtime="providerTimeoutMs" min="1000" max="300000" step="1000" /></label>
                    <label>Worker lease duration (ms) <input type="number" data-memory-runtime="workerLeaseMs" min="2000" max="3600000" step="1000" /></label>
                    <label>Maximum serialized extraction prompt characters <input type="number" data-memory-runtime="maxPromptCharacters" min="1000" max="250000" step="1000" /></label>
                </div>
                <p>Lease duration must exceed the provider timeout. Limits are persisted independently from Memory sampler settings and are applied to new extraction generations.</p>
                <button type="button" class="menu_button" data-memory-save-runtime>Save Memory Runtime Settings</button>
            </details>
            <details>
                <summary>Memory prompt injection settings</summary>
                <div class="fl-memory-sampler-grid">
                    <label>Max memory prompt tokens <input type="number" data-memory-injection="memoryMaxPromptTokens" min="0" max="8000" step="100" /></label>
                    <label>Recent verbatim turns kept <input type="number" data-memory-injection="memoryRecentWindow" min="2" max="40" step="1" /></label>
                    <label>Extract opening greeting (advanced) <input type="checkbox" data-memory-injection="memoryExtractGreeting" /></label>
                </div>
                <label>Experimental prompt compaction <input type="checkbox" data-memory-injection="memoryCompactionEnabled" /></label>
                <p class="fl-memory-injection-note">Only applies on hosts supporting raw-turn replacement. Off by default on stock SillyTavern.</p>
                <button type="button" class="menu_button" data-memory-save-injection>Save Memory Injection Settings</button>
            </details>
        </section>`;
    const select = root.querySelector("[data-memory-profile]");
    const status = root.querySelector("[data-memory-profile-status]");
    const controls = [...root.querySelectorAll("[data-memory-sampler]")];
    const settingControls = [...root.querySelectorAll("[data-memory-setting]")];
    const generationEnabled = root.querySelector("[data-memory-generation-enabled]");
    const quickModeButtons = [...root.querySelectorAll("[data-memory-quick-mode]")];
    const saveButton = root.querySelector("[data-memory-save-settings]");
    const runtimeControls = [...root.querySelectorAll("[data-memory-runtime]")];
    const saveRuntimeButton = root.querySelector("[data-memory-save-runtime]");
    const injectionControls = [...root.querySelectorAll("[data-memory-injection]")];
    const saveInjectionButton = root.querySelector("[data-memory-save-injection]");


    function showStatus(message) { status.textContent = String(message || ""); }

    function renderProfiles(profiles) {
        const selected = adapter.getSelection();
        select.replaceChildren(new Option("Select a saved Memory profile", ""));
        for (const profile of profiles) {
            const label = profile.supported
                ? `${profile.name} · ${profile.providerLabel || profile.provider} · ${profile.model || "model not specified"}`
                : `${profile.name} · unsupported: ${profile.reason}`;
            const option = new Option(label, profile.id);
            option.disabled = !profile.supported;
            select.add(option);
        }
        if (selected && !profiles.some(profile => profile.id === selected && profile.supported)) {
            select.add(new Option("Previously selected profile is missing or unsupported", selected));
        }
        select.value = selected;
    }

    function renderSettings() {
        const values = adapter.getGenerationSettings();
        for (const control of controls) control.value = String(values[control.dataset.memorySampler]);
        for (const control of settingControls) control.value = String(values[control.dataset.memorySetting]);
        if (generationEnabled) generationEnabled.checked = values.useGenerationParameters !== false;
        const runtime = adapter.getRuntimeSettings();
        for (const control of runtimeControls) control.value = String(runtime[control.dataset.memoryRuntime]);
        const enabled = values.useGenerationParameters !== false;
        for (const control of [...controls, ...settingControls, ...quickModeButtons]) control.disabled = !enabled;
        renderInjectionSettings();
    }

    function readInjectionValues() {
        try {
            const fetched = adapter.getInjectionSettings?.();
            if (fetched && typeof fetched === "object") injectionValues = { ...INJECTION_DEFAULTS, ...fetched };
        } catch { /* fall back to the defaults above */ }
    }

    function renderInjectionSettings() {
        readInjectionValues();
        for (const control of injectionControls) {
            const key = control.dataset.memoryInjection;
            if (control.type === "checkbox") control.checked = injectionValues[key] === true;
            else control.value = String(injectionValues[key] ?? INJECTION_DEFAULTS[key]);
        }
        const compaction = root.querySelector('[data-memory-injection="memoryCompactionEnabled"]');
        const availability = adapter.getCompactionAvailability?.();
        if (compaction && availability && availability.available !== true) {
            compaction.disabled = true;
            const note = root.querySelector(".fl-memory-injection-note");
            if (note) note.textContent = "Unavailable on this host: request-isolated raw-turn replacement is not supported. The setting is preserved, but stock SillyTavern continues using additive memory injection and keeps the original transcript prompt.";
        } else if (compaction) {
            compaction.disabled = false;
            const note = root.querySelector(".fl-memory-injection-note");
            if (note) note.textContent = "Requires a host with request-isolated raw-turn replacement. Original chat history remains visible and unchanged.";
        }
    }

    function saveInjectionSettings() {
        const next = { ...INJECTION_DEFAULTS };
        for (const control of injectionControls) {
            const key = control.dataset.memoryInjection;
            if (control.type === "checkbox") {
                // Preserve a saved preference while its host capability is unavailable.
                next[key] = control.disabled ? injectionValues[key] === true : control.checked === true;
            } else next[key] = Math.min(8000, Math.max(0, Number(control.value) || INJECTION_DEFAULTS[key]));
        }
        next.memoryRecentWindow = Math.min(40, Math.max(2, next.memoryRecentWindow));
        if (typeof adapter.saveInjectionSettings === "function") adapter.saveInjectionSettings(next);
        else {
            // Safe fallback: the plain host adapter does not expose injection
            // settings persistence. Values are kept in-memory for this session
            // and will be persisted when the adapter supports saveInjectionSettings.
        }
        injectionValues = next;
        renderInjectionSettings();
        showStatus("Memory injection settings saved.");
    }

    async function refresh() {
        try {
            const profiles = await adapter.listProfiles();
            renderProfiles(profiles);
            renderSettings();
            const selected = profiles.find(profile => profile.id === adapter.getSelection());
            showStatus(selected?.supported
                ? "Memory profile selected. Independent generation requests use this profile without changing the active chat connection."
                : adapter.getSelection() ? "Selected Memory profile is missing or unsupported." : "Select a saved profile for Memory generation.");
            return profiles;
        } catch (error) {
            renderProfiles([]);
            renderSettings();
            showStatus(error?.message || String(error));
            return [];
        }
    }

    select.addEventListener("change", async () => {
        try {
            if (!select.value) {
                await adapter.selectProfile("");
                showStatus("Memory profile selection cleared.");
            } else {
                const result = await adapter.selectProfile(select.value);
                showStatus("Selected " + result.profile.name + ". The active chat connection was not changed.");
            }
        } catch (error) {
            showStatus(error?.message || String(error));
            await refresh();
        }
    });

    for (const control of controls) {
        control.addEventListener("change", () => {
            const value = Number(control.value);
            if (!Number.isFinite(value)) return;
            const settings = adapter.updateGenerationSettings({ [control.dataset.memorySampler]: value });
            control.value = String(settings[control.dataset.memorySampler]);
            showStatus("Memory-only generation settings saved.");
        });
    }
    for (const control of settingControls) {
        control.addEventListener("change", () => {
            const key = control.dataset.memorySetting;
            const settings = adapter.updateGenerationSettings({ [key]: control.value });
            control.value = String(settings[key]);
            showStatus("Memory-only generation settings saved.");
        });
    }
    generationEnabled?.addEventListener("change", () => {
        const settings = adapter.updateGenerationSettings({ useGenerationParameters: generationEnabled.checked });
        renderSettings();
        showStatus(settings.useGenerationParameters
            ? "Memory-only generation parameters enabled."
            : "Memory-only generation parameters disabled; the saved profile uses provider defaults.");
    });
    saveButton?.addEventListener("click", () => {
        try {
            const values = Object.fromEntries(controls.map(control => [control.dataset.memorySampler, Number(control.value)]));
            for (const control of settingControls) values[control.dataset.memorySetting] = control.value;
            values.useGenerationParameters = generationEnabled?.checked !== false;
            const settings = adapter.saveGenerationSettings(values);
            renderSettings();
            showStatus("Memory settings saved to SillyTavern extension settings. They will be restored when SillyTavern restarts.");
        } catch (error) {
            showStatus(error?.message || String(error));
        }
    });

    saveRuntimeButton?.addEventListener("click", () => {
        try {
            const values = Object.fromEntries(runtimeControls.map(control => [control.dataset.memoryRuntime, Number(control.value)]));
            const settings = adapter.saveRuntimeSettings(values);
            for (const control of runtimeControls) control.value = String(settings[control.dataset.memoryRuntime]);
            showStatus("Memory runtime settings saved. New extraction generations will use these values.");
        } catch (error) { showStatus(error?.message || String(error)); }
    });

    saveInjectionButton?.addEventListener("click", () => {
        try { saveInjectionSettings(); } catch (error) { showStatus(error?.message || String(error)); }
    });

    for (const control of runtimeControls) {
        control.addEventListener("change", () => {
            const settings = adapter.updateRuntimeSettings({ [control.dataset.memoryRuntime]: Number(control.value) });
            for (const item of runtimeControls) item.value = String(settings[item.dataset.memoryRuntime]);
            showStatus("Memory runtime settings saved.");
        });
    }

    for (const button of quickModeButtons) {
        button.addEventListener("click", () => {
            const settings = adapter.updateGenerationSettings({
                ...(button.dataset.memoryQuickMode === "gemini-block-none" ? { geminiSafetyMode: "block-none" } : {}),
                ...(button.dataset.memoryQuickMode === "gemini-off" ? { geminiSafetyMode: "off" } : {}),
                ...(button.dataset.memoryQuickMode === "reasoning-none" ? { reasoningMode: "none" } : {})
            });
            renderSettings();
            showStatus("Memory-only generation settings saved.");
        });
    }

    void refresh();
    return Object.freeze({ refresh });
}
