import {
    collectConversationSources, createEmptyConversationMemory,
    reconcileConversationMemory, resolveConversationMemoryIdentity
} from "./conversation-memory.js";

import { MEMORY_CHUNK_PIPELINE_VERSION } from "./conversation-memory-chunk-worker.js";
import { reconcileDialogueSources } from "./conversation-memory-dialogue.js";

const MEMORY_EVENTS = [
    "CHAT_CHANGED", "GROUP_CHAT_CHANGED", "CHAT_CREATED", "CHAT_LOADED",
    "MESSAGE_SENT", "MESSAGE_RECEIVED", "MESSAGE_EDITED", "MESSAGE_UPDATED",
    "MESSAGE_DELETED", "MESSAGE_SWIPED", "MESSAGE_SWIPE_DELETED"
];

/**
 * Binds source provenance and memory reconciliation to the host's public
 * context/event APIs. Event callbacks only enqueue background work; they do
 * not invoke a model or block the normal chat generation path.
 */
export function createConversationMemoryRuntime(options = {}) {
    const getContext = options.getContext;
    const store = options.store;
    const jobs = options.jobs || null;
    const worker = options.worker || null;
    const now = options.now || (() => new Date().toISOString());
    const getPreserveDeleted = options.getPreserveDeleted || (() => false);
    const getAutomaticGeneration = options.getAutomaticGeneration || (() => true);
    const setAutomaticGeneration = options.setAutomaticGeneration || (() => { throw new Error("Automatic generation persistence is not configured."); });
    const onError = options.onError || (() => {});
    const queues = new Map();
    const listeners = [];
    const debounceTimers = new Map();
    const debounceMs = Number.isFinite(options.debounceMs) && options.debounceMs > 0 ? Math.round(options.debounceMs) : 1500;
    const DEBOUNCED_EVENTS = new Set(["MESSAGE_RECEIVED", "MESSAGE_UPDATED", "MESSAGE_EDITED", "MESSAGE_SENT"]);
    const previousSourceHashes = new Map();
    let started = false;
    let lifecycleEpoch = 0;
    let activeStorageKey = null;
    let automaticGeneration = null;

    if (typeof getContext !== "function") throw new Error("Conversation memory runtime requires getContext().");
    if (!store || typeof store.read !== "function" || typeof store.write !== "function") {
        throw new Error("Conversation memory runtime requires a durable memory store.");
    }

    function resolveAutomaticGeneration() {
        try { automaticGeneration = getAutomaticGeneration() === true; } catch { automaticGeneration = true; }
        return automaticGeneration;
    }

    function currentIdentity(context) {
        return resolveConversationMemoryIdentity(context || {});
    }

    async function processCurrentChat(expectedStorageKey, reason, expectedEpoch, attempt = 0) {
        const currentEpoch = () => expectedEpoch === lifecycleEpoch && activeStorageKey === expectedStorageKey;
        if (!currentEpoch()) return { status: "cancelled" };
        let context = getContext();
        let identity = currentIdentity(context);
        if (!identity.valid || identity.storageKey !== expectedStorageKey) return { status: "stale-chat" };
        if (!Array.isArray(context.chat)) return { status: "chat-unavailable" };

        let collected = await collectConversationSources(context.chat, identity, context);
        if (!currentEpoch()) return { status: "cancelled" };
        const loaded = await store.read(identity);
        if (loaded.status === "corrupt") return { status: "corrupt-memory", error: loaded.error };
        if (!["valid", "missing"].includes(loaded.status)) {
            return { status: loaded.status || "storage-unavailable", error: loaded.error };
        }
        if (loaded.status === "missing" && collected.sources.length === 0) return { status: "empty-chat-no-memory" };

        const sourceChanged = loaded.status === "missing" ||
            loaded.record.memory.sourceFingerprint !== collected.sourceFingerprint;
        if (collected.provenanceChanged || sourceChanged) {
            if (typeof context.saveChat !== "function") {
                return { status: "source-save-unavailable", error: "Host context does not expose saveChat()." };
            }
            context = getContext();
            identity = currentIdentity(context);
            if (!identity.valid || identity.storageKey !== expectedStorageKey) return { status: "stale-chat" };
            await context.saveChat();
            context = getContext();
            identity = currentIdentity(context);
            if (!identity.valid || identity.storageKey !== expectedStorageKey || !Array.isArray(context.chat)) {
                return { status: "stale-chat" };
            }
            collected = await collectConversationSources(context.chat, identity, context);
        }
        if (!currentEpoch()) return { status: "cancelled" };

        const memory = loaded.status === "valid" ? loaded.record.memory : createEmptyConversationMemory(identity);
        let preserveDeleted = false;
        try { preserveDeleted = getPreserveDeleted() === true; } catch { /* fail closed to default deletion policy */ }
        const result = reconcileConversationMemory(memory, collected.sources, {
            identity, preserveDeleted, sourceFingerprint: collected.sourceFingerprint, now
        });
        const previousHashes = previousSourceHashes.get(identity.storageKey) || new Map();
        const changedMessageIds = new Set();
        for (const source of collected.sources) {
            const previousHash = previousHashes.get(source.messageId);
            if (previousHash === undefined || previousHash !== source.sourceHash) changedMessageIds.add(source.messageId);
        }
        for (const messageId of previousHashes.keys()) {
            if (!collected.sources.some(source => source.messageId === messageId)) changedMessageIds.add(messageId);
        }
        previousSourceHashes.set(identity.storageKey, new Map(collected.sources.map(source => [source.messageId, source.sourceHash])));
        const dialogue = await reconcileDialogueSources(result.memory.dialoguePlane, identity, collected.sources, { changedMessageIds });
        if (!["reconciled", "capacity-review-required"].includes(dialogue.status)) {
            return { status: "dialogue-reconciliation-failed", dialogueStatus: dialogue.status, dialogueDiagnostics: dialogue.diagnostics || null };
        }
        result.memory.dialoguePlane = dialogue.plane;
        const dialogueChanged = dialogue.changed;
        const dialogueDiagnostics = dialogue.diagnostics || { capacityReviewRequired: false, omittedCount: 0, reviewItems: [] };
        if (!currentEpoch()) return { status: "cancelled" };
        const extractionEnabled = resolveAutomaticGeneration();
        if (!result.needsRegeneration && !dialogueChanged && loaded.status === "valid") {
            const pending = loaded.record.memory.pendingGeneration;
            if (jobs) {
                await jobs.invalidate(identity, collected.sourceFingerprint);
                if (extractionEnabled && pending?.status === "pending" && pending.sourceFingerprint === collected.sourceFingerprint) {
                    await jobs.enqueue(identity, { kind: "extract", sourceFingerprint: collected.sourceFingerprint, pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION });
                    void worker?.wake?.(identity);
                }
                worker?.cancelObsolete?.(identity, collected.sourceFingerprint);
            }
            return dialogueDiagnostics.capacityReviewRequired ?
                { status: "capacity-review-required", dialogueStatus: dialogue.status, dialogueDiagnostics } :
                { status: "unchanged", dialogueStatus: dialogue.status, dialogueDiagnostics };
        }

        if (result.needsRegeneration && collected.sources.length > 0) {
            result.memory.pendingGeneration = {
                status: "pending", sourceFingerprint: collected.sourceFingerprint,
                reason: String(reason || "source-change"), updatedAt: now()
            };
        } else if (result.needsRegeneration) {
            result.memory.pendingGeneration = null;
        }

        const latestContext = getContext();
        const latestIdentity = currentIdentity(latestContext);
        if (!currentEpoch() || !latestIdentity.valid || latestIdentity.storageKey !== expectedStorageKey) return { status: "stale-chat" };
        const latestSources = await collectConversationSources(latestContext.chat, latestIdentity, latestContext);
        if (latestSources.sourceFingerprint !== collected.sourceFingerprint) return { status: "stale-source" };
        const expectedRevision = loaded.status === "valid" ? loaded.record.revision : 0;
        let saved;
        try {
            saved = await store.write(identity, result.memory, expectedRevision);
        } catch (error) {
            if (attempt < 3 && ["revision-conflict", "erasure-ledger-conflict"].includes(error?.code) && currentEpoch()) {
                return processCurrentChat(expectedStorageKey, reason, expectedEpoch, attempt + 1);
            }
            throw error;
        }
        if (jobs) {
            await jobs.invalidate(identity, collected.sourceFingerprint);
            if (extractionEnabled && result.memory.pendingGeneration?.status === "pending" && collected.sources.length > 0) {
                await jobs.enqueue(identity, { kind: "extract", sourceFingerprint: collected.sourceFingerprint, pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION });
            }
            worker?.cancelObsolete?.(identity, collected.sourceFingerprint);
            if (extractionEnabled && result.memory.pendingGeneration?.status === "pending") void worker?.wake?.(identity);
        }
        return {
            status: dialogueDiagnostics.capacityReviewRequired ? "capacity-review-required" : "saved",
            saveStatus: "saved", revision: saved.revision,
            removedClaimIds: result.removedClaimIds, changedClaimIds: result.changedClaimIds,
            summariesToRegenerate: result.summariesToRegenerate,
            pendingGeneration: result.memory.pendingGeneration,
            dialogueStatus: dialogue.status, dialogueDiagnostics
        };
    }

    /**
     * Forced manual generation. Captures a fresh canonical source snapshot and
     * fingerprint, then enqueues an extraction job for the current source even
     * when the fingerprint is unchanged (forced regeneration). Existing valid
     * memory is preserved until the chunk worker publishes a replacement
     * atomically. Duplicate concurrent requests reuse the in-flight job.
     */
    async function forceGenerate(reason = "manual") {
        const context = getContext();
        const identity = currentIdentity(context);
        if (!identity.valid) throw new Error(identity.error || "A valid chat and branch identity is required.");
        // Forced regeneration runs immediately and cancels any pending debounce
        // timer for this storageKey so it is not coalesced away.
        const debounce = debounceTimers.get(identity.storageKey);
        if (debounce) { clearTimeout(debounce.timer); debounceTimers.delete(identity.storageKey); }
        if (!Array.isArray(context.chat)) throw new Error("Chat transcript is unavailable.");
        const collected = await collectConversationSources(context.chat, identity, context);
        // Persist newly assigned fictionlabMemorySourceIds when message provenance
        // changed, mirroring processCurrentChat so source IDs survive across hosts.
        if (collected.provenanceChanged && typeof context.saveChat === "function") {
            const persistContext = getContext();
            const persistIdentity = currentIdentity(persistContext);
            if (!persistIdentity.valid || persistIdentity.storageKey !== identity.storageKey ||
                !Array.isArray(persistContext.chat)) {
                throw new Error(persistIdentity?.error || "Chat identity unavailable before persisting provenance.");
            }
            await persistContext.saveChat();
        }
        if (!jobs) throw new Error("Memory job store is unavailable.");
        // Invalidate any terminal jobs for this fingerprint so a forced
        // regeneration can enqueue a fresh pending job. Active in-flight work
        // is left untouched (deduplication prevents duplicate requests).
        await jobs.invalidate(identity, collected.sourceFingerprint);
        const enqueued = await jobs.enqueue(identity, {
            kind: "extract", sourceFingerprint: collected.sourceFingerprint,
            pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION, force: true, forceRegenerate: true
        });
        // The job is durably queued even if the worker cannot wake immediately.
        // Wake failures are reported but never fail a successful enqueue or are
        // silently discarded as unhandled promise rejections.
        try { await worker?.wake?.(identity); } catch (error) {
            try { onError(error, { reason, storageKey: identity.storageKey }); } catch { /* diagnostics cannot affect chat */ }
        }
        return {
            status: enqueued.status, job: enqueued.job,
            sourceFingerprint: collected.sourceFingerprint, sourceCount: collected.sources.length,
            identity
        };
    }

    function setAutomaticGenerationSetting(enabled) {
        const next = enabled === true;
        setAutomaticGeneration(next);
        automaticGeneration = next;
        const context = getContext();
        const identity = currentIdentity(context);
        if (identity.valid && worker) {
            void worker.wake(identity).catch(error => {
                try { onError(error, { storageKey: identity.storageKey }); } catch { /* diagnostics cannot affect chat */ }
            });
        }
        return { automaticGeneration: next };
    }

    function isAutomaticGenerationEnabled() {
        return resolveAutomaticGeneration();
    }

    async function getStatus(identity = null) {
        const context = getContext();
        const resolved = identity || currentIdentity(context);
        if (!resolved.valid) return { state: "identity-unavailable", error: resolved.error };
        // Capture the identity synchronously before any await so chat/branch
        // isolation is preserved even while the worker status resolves asynchronously.
        let workerStatus = { state: "idle", progress: null, error: null };
        if (worker && typeof worker.getStatus === "function") {
            try {
                const result = worker.getStatus(resolved);
                // Support both synchronous and asynchronous worker implementations.
                // Never interpret a pending Promise as an idle status object.
                const resolvedStatus = result && typeof result.then === "function"
                    ? await result.catch(() => ({ state: "idle", progress: null, error: null }))
                    : result;
                if (resolvedStatus && typeof resolvedStatus === "object" && !Array.isArray(resolvedStatus)) {
                    workerStatus = resolvedStatus;
                }
            } catch { workerStatus = { state: "idle", progress: null, error: null }; }
        }
        return {
            state: workerStatus.state || "idle",
            progress: workerStatus.progress || null,
            error: workerStatus.error || null,
            statusError: workerStatus.statusError || workerStatus.diagnostic?.message || workerStatus.diagnostic?.detail || null,
            errorCode: workerStatus.errorCode || workerStatus.diagnostic?.code || null,
            diagnostic: workerStatus.diagnostic || null,
            automaticGeneration: resolveAutomaticGeneration(),
            storageKey: resolved.storageKey
        };
    }

    function enqueue(storageKey, reason, epoch) {
        const previous = queues.get(storageKey) || Promise.resolve();
        const task = previous.catch(() => {}).then(() => processCurrentChat(storageKey, reason, epoch)).catch(error => {
            try { onError(error, { reason, storageKey }); } catch { /* diagnostics cannot affect chat */ }
            return { status: "error", error: error?.message || String(error) };
        });
        queues.set(storageKey, task);
        task.finally(() => { if (queues.get(storageKey) === task) queues.delete(storageKey); }).catch(() => {});
        return task;
    }

    function schedule(reason = "event") {
        const context = getContext();
        const identity = currentIdentity(context);
        if (!identity.valid) return Promise.resolve({ status: "identity-unavailable", error: identity.error });
        lifecycleEpoch++;
        activeStorageKey = identity.storageKey;
        worker?.activate?.(identity);
        const storageKey = identity.storageKey;
        if (DEBOUNCED_EVENTS.has(reason)) {
            // Trailing debounce: rapid back-to-back automatic events coalesce into
            // a single processCurrentChat call once the burst settles.
            const previous = debounceTimers.get(storageKey);
            if (previous) clearTimeout(previous.timer);
            let timerResolve;
            const promise = new Promise(resolve => { timerResolve = resolve; });
            const timer = setTimeout(() => {
                debounceTimers.delete(storageKey);
                timerResolve();
                enqueue(storageKey, reason, lifecycleEpoch);
            }, debounceMs);
            debounceTimers.set(storageKey, { timer, promise });
            return Promise.resolve({ status: "debounced" });
        }
        // Chat/structural events run immediately and cancel any pending debounce
        // for the old event so the latest authoritative state is not delayed.
        const previousTimer = debounceTimers.get(storageKey);
        if (previousTimer) { clearTimeout(previousTimer.timer); debounceTimers.delete(storageKey); }
        return enqueue(storageKey, reason, lifecycleEpoch);
    }

    function start() {
        if (started) return { status: "already-started" };
        const context = getContext();
        const eventSource = context.eventSource;
        const eventTypes = context.event_types || context.eventTypes || {};
        if (!eventSource || typeof eventSource.on !== "function") return { status: "events-unavailable" };
        for (const name of MEMORY_EVENTS) {
            const eventName = eventTypes[name] || name;
            const handler = () => { void schedule(name); };
            try {
                eventSource.on(eventName, handler);
                listeners.push({ eventSource, eventName, handler });
            } catch (error) {
                try { onError(error, { event: name }); } catch { /* ignore diagnostics */ }
            }
        }
        started = true;
        void schedule("startup");
        return { status: "started", events: listeners.length };
    }

    function stop() {
        lifecycleEpoch++;
        activeStorageKey = null;
        for (const { eventSource, eventName, handler } of listeners.splice(0)) {
            try {
                if (typeof eventSource.off === "function") eventSource.off(eventName, handler);
                else if (typeof eventSource.removeListener === "function") eventSource.removeListener(eventName, handler);
            } catch { /* event API varies by host version */ }
        }
        started = false;
    }

    async function flush() {
        while (queues.size) await Promise.all([...queues.values()]);
        if (debounceTimers.size) {
            await Promise.all([...debounceTimers.values()].map(entry => entry.promise));
            while (queues.size) await Promise.all([...queues.values()]);
        }
    }

    return Object.freeze({ start, stop, schedule, flush, forceGenerate, setAutomaticGenerationSetting, isAutomaticGenerationEnabled, getStatus });
}
