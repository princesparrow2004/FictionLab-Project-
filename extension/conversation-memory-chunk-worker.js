import { collectConversationSources, resolveConversationMemoryIdentity } from "./conversation-memory.js";
import { planConversationMemoryChunks } from "./conversation-memory-chunk-planner.js";
import { buildModelGeneratedHierarchy } from "./conversation-memory-hierarchy.js";
import { mergeStructuredChunkClaims } from "./conversation-memory-structured.js";
import { sanitizeDiagnosticText, SUMMARY_PIPELINE_VERSION } from "./conversation-memory-shared.js";

export const MEMORY_CHUNK_PIPELINE_VERSION = "r4b-chunk-4";

const DEFAULT_RUNTIME_SETTINGS = Object.freeze({ concurrency: 2, leaseMs: 240000, timeoutMs: 180000, maxPromptCharacters: 12000 });
const PROFILE_BLOCKERS = new Set(["missing-profile", "unsupported-profile", "manager-disabled", "profile-unavailable", "unsupported-host-api", "provider-aborted"]);
const RETRYABLE = new Set(["timeout", "network-error", "rate-limited", "provider-server-error", "provider-error", "storage-error"]);
const PERMANENT_PROVIDER_ERRORS = new Set(["authentication-failed", "authorization-failed", "invalid-request", "unsupported-model", "provider-aborted", "post-response-validation-error"]);
const INVALID_RESULTS = new Set(["invalid-response", "invalid-chunk-result", "evidence-source-integrity",
    "evidence-outside-owned-range", "missing-source-snapshot", "evidence-hash-mismatch"]);
const ERROR_MAP = new Map([
    ["provider-error", "provider-error"], ["provider-server-error", "provider-error"], ["provider-aborted", "provider-error"],
    ["timeout", "timeout"], ["network-error", "network-error"], ["rate-limited", "rate-limited"],
    ["invalid-response", "invalid-response"], ["cancelled", "cancelled"],
    ["post-response-validation-error", "post-response-validation-error"],
    ["missing-profile", "provider-error"], ["unsupported-profile", "provider-error"],
    ["manager-disabled", "provider-error"], ["profile-unavailable", "provider-error"],
    ["unsupported-host-api", "provider-error"]
]);

function retryDelay(attempt) {
    return Math.min(300000, 1000 * (2 ** Math.min(8, Math.max(0, attempt - 1))));
}
function safeCode(value) {
    if (value === "post-response-validation-error") return "post-response-validation-error";
    if (INVALID_RESULTS.has(value)) return "invalid-response";
    // Preserve machine-readable permanent provider codes instead of collapsing
    // them into a generic "invalid-response" (R6G.7). All other codes fall
    // through to ERROR_MAP or "provider-error".
    if (value === "authentication-failed" || value === "authorization-failed" ||
        value === "unsupported-model" || value === "invalid-request") return value;
    return ERROR_MAP.get(value) || "provider-error";
}

// An error is retried only when it is not a permanent provider error and the
// adapter (or the raw code) explicitly permits retrying. safeCode() buckets may
// map non-retryable codes (for example unknown-provider-error) onto
// "provider-error", so the mapped code must not decide retryability on its own.
function isRetryableError(rawCode, code, diagnostic) {
    const permanent = PERMANENT_PROVIDER_ERRORS.has(rawCode) || PERMANENT_PROVIDER_ERRORS.has(code);
    if (permanent) return false;
    if (diagnostic && typeof diagnostic.retryable === "boolean") {
        return diagnostic.retryable === true && RETRYABLE.has(code);
    }
    return RETRYABLE.has(rawCode);
}
function chunkSourceSubset(sources, chunk) {
    const ids = new Set(chunk.ownedRanges.map(range => range.messageId));
    return sources.filter(source => ids.has(source.messageId));
}
function sourceTextMap(sources) {
    return new Map(sources.map(source => [source.messageId, {
        text: source.text, role: source.role ?? "", speaker: source.speaker ?? "",
        speakerId: source.speakerId ?? null, speakerStatus: source.speakerStatus ?? "unresolved-host-identity",
        recipientId: source.recipientId ?? null, characterRegistry: source.characterRegistry || [],
        characterRegistryTrusted: source.characterRegistryTrusted === true
    }]));
}

export function createConversationMemoryChunkWorker(options = {}) {
    const getContext = options.getContext;
    const memoryStore = options.store;
    const jobs = options.jobs;
    const chunkStore = options.chunkStore;
    const profileAdapter = options.profileAdapter;
    const now = options.now || (() => new Date().toISOString());
    const getRuntimeSettings = typeof options.getRuntimeSettings === "function" ? options.getRuntimeSettings : () => ({
        workerConcurrency: options.concurrency ?? DEFAULT_RUNTIME_SETTINGS.concurrency,
        workerLeaseMs: options.leaseMs ?? DEFAULT_RUNTIME_SETTINGS.leaseMs,
        providerTimeoutMs: options.timeoutMs ?? DEFAULT_RUNTIME_SETTINGS.timeoutMs,
        maxPromptCharacters: options.maxPromptCharacters ?? DEFAULT_RUNTIME_SETTINGS.maxPromptCharacters
    });
    const readRuntimeSettings = () => {
        const value = getRuntimeSettings() || {};
        const concurrency = Math.max(1, Math.min(6, Math.round(Number(value.workerConcurrency ?? value.concurrency) || DEFAULT_RUNTIME_SETTINGS.concurrency)));
        const timeoutMs = Math.max(1000, Math.min(300000, Math.round(Number(value.providerTimeoutMs ?? value.timeoutMs) || DEFAULT_RUNTIME_SETTINGS.timeoutMs)));
        const leaseMs = Math.max(timeoutMs + 1000, Math.min(3600000, Math.round(Number(value.workerLeaseMs ?? value.leaseMs) || DEFAULT_RUNTIME_SETTINGS.leaseMs)));
        const maxPromptCharacters = Math.max(1000, Math.min(250000, Math.round(Number(value.maxPromptCharacters) || DEFAULT_RUNTIME_SETTINGS.maxPromptCharacters)));
        return { concurrency, leaseMs, timeoutMs, maxPromptCharacters };
    };
    const initialSettings = readRuntimeSettings();
    const { leaseMs, timeoutMs } = initialSettings;
    const owner = options.owner || "fictionlab-r4b-chunk-worker";
    const onError = options.onError || (() => {});
    const sessions = new Map();
    const active = new Map();
    const queued = new Set();
    const preparing = new Set();
    const queue = [];
    const retryTimers = new Map();
    const recovery = new Map();
    const recoveredAt = new Map();
    // Terminal outcome observed by this worker instance for an identity, so
    // getStatus can report completed/failed/cancelled after the session closes.
    const lastTerminal = new Map();
    let sessionSequence = 0;
    let pumpTask = null;
    let stopped = false;

    if (typeof getContext !== "function" || !memoryStore?.read || !memoryStore?.readLedger ||
        !jobs?.list || !jobs?.claimNext || !jobs?.recoverExpired || !jobs?.ownsLease || !jobs?.renew ||
        !jobs?.fail || !jobs?.cancel || !jobs?.invalidate || !jobs?.invalidateObsoletePipelines || !jobs?.requeue ||
        !chunkStore?.createGeneration || !chunkStore?.claimChunk || !chunkStore?.writeChunkResult ||
        !chunkStore?.failChunk || !chunkStore?.renewChunkLease || !chunkStore?.listChunks ||
        !chunkStore?.invalidateGenerations || !chunkStore?.recoverExpiredChunks ||
        !chunkStore?.fenceGeneration || !chunkStore?.fenceParentGenerations ||
        (!chunkStore?.publishGeneration && !chunkStore?.markReadyToPublish) || !chunkStore?.cleanupGeneration ||
        !profileAdapter?.requestMemory) {
        throw new Error("Chunk worker requires durable parent/chunk stores, recovery, lease renewal and the independent Memory profile adapter.");
    }
    if (leaseMs <= timeoutMs || leaseMs > 3600000) throw new Error("Worker lease must exceed the bounded provider timeout.");

    function report(code, identity) {
        try {
            onError(Object.assign(new Error("Memory chunk worker operation failed."), { code }), {
                code, storageKey: identity?.storageKey || null
            });
        } catch { /* diagnostics cannot affect orchestration */ }
    }

    async function ensureRecovery(identity, force = false) {
        const last = recoveredAt.get(identity.storageKey) || 0;
        if (!force && Date.parse(now()) - last < 30000) return;
        if (recovery.has(identity.storageKey)) return recovery.get(identity.storageKey);
        const task = (async () => {
            const parent = await jobs.recoverExpired(identity);
            if (stopped) return { status: "stopped" };
            const chunks = await chunkStore.recoverExpiredChunks(identity);
            if (stopped) return { status: "stopped" };
            recoveredAt.set(identity.storageKey, Date.parse(now()));
            return { parent, chunks };
        })().catch(error => {
            report(error?.code || "storage-error", identity);
            return { status: "unavailable" };
        }).finally(() => recovery.delete(identity.storageKey));
        recovery.set(identity.storageKey, task);
        return task;
    }

    function enqueue(identity) {
        if (!identity?.valid || stopped) return;
        // New work supersedes any previously observed terminal outcome unless
        // the currently active session has already claimed a terminal failure.
        const current = sessions.get(identity.storageKey);
        if (!current || !current.terminal) {
            lastTerminal.delete(identity.storageKey);
        }
        if (!queued.has(identity.storageKey)) {
            queued.add(identity.storageKey);
            queue.push(identity);
        }
        void pump().catch(error => report(error?.code || "storage-error", identity));
    }

    async function prepareSession(identity) {
        if (stopped) return null;
        const runtimeSettings = readRuntimeSettings();
        const context = getContext(identity);
        const resolved = resolveConversationMemoryIdentity(context || {});
        if (!resolved.valid || resolved.storageKey !== identity.storageKey || !Array.isArray(context.chat)) return null;
        const captured = await collectConversationSources(context.chat, identity, context);
        if (stopped) return null;
        const obsolete = await jobs.invalidateObsoletePipelines(identity, MEMORY_CHUNK_PIPELINE_VERSION, "extract");
        if (stopped) return null;
        if (obsolete.invalidated > 0) {
            await chunkStore.recoverExpiredChunks(identity);
            if (stopped) return null;
        }
        const listed = await jobs.list(identity);
        if (stopped) return null;
        const claimed = await jobs.claimNext(identity, { owner, leaseMs: runtimeSettings.leaseMs, kind: "extract", pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION });
        if (stopped) return null;
        if (claimed.status === "exhausted") {
            await chunkStore.recoverExpiredChunks(identity);
            return null;
        }
        if (claimed.status !== "claimed" || !claimed.job) return null;
        const job = claimed.job;
        if (job.sourceFingerprint !== captured.sourceFingerprint) {
            await jobs.invalidate(identity, captured.sourceFingerprint);
            return null;
        }
        const memoryRead = await memoryStore.read(identity);
        if (stopped) return null;
        const ledgerRead = await memoryStore.readLedger(identity);
        if (stopped) return null;
        if (!["valid", "missing"].includes(memoryRead.status) ||
            !["valid", "missing"].includes(ledgerRead.status)) {
            await jobs.fail(identity, job.jobId, job.leaseToken, "storage-error", { retryable: true });
            return null;
        }
        const baseMemoryRevision = memoryRead.status === "valid" ? memoryRead.record.revision : 0;
        const baseErasureLedgerRevision = ledgerRead.record?.revision || 0;
        const priorClaims = (memoryRead.status === "valid" ? memoryRead.record.memory.claims : []).slice(-80).map(claim => ({
            id: String(claim.id || "").slice(0, 160), kind: String(claim.kind || "fact").slice(0, 40),
            text: String(claim.text || "").slice(0, 500), sceneKey: String(claim.sceneKey || "").slice(0, 120),
            chapterKey: String(claim.chapterKey || "").slice(0, 120)
        })).filter(claim => claim.id && claim.text);
        let planned;
        try {
            // Canonical sources retain complete transcript text for reconciliation
            // and evidence validation. Only eligible sources may be sent to the AI.
            const extractionSources = captured.sources.filter(source => source.extractionEligible !== false);
            planned = await planConversationMemoryChunks(extractionSources, identity, captured.sourceFingerprint, {
                priorClaims,
                maxPromptCharacters: runtimeSettings.maxPromptCharacters,
                reusedRanges: memoryRead.status === "valid" ? memoryRead.record.memory.extractionCoverage || [] : [],
                ignoreReusedRanges: job.forceRegenerate === true
            });
        } catch (error) {
            if (stopped) return null;
            const code = error?.code === "crypto-unavailable" ? "storage-error" : "invalid-response";
            await jobs.fail(identity, job.jobId, job.leaseToken, code, {
                retryable: code === "storage-error",
                diagnosticMessage: sanitizeDiagnosticText(error?.message || String(error))
            });
            report(code, identity);
            return null;
        }
        if (stopped) return null;
        const beforeInitialize = await collectConversationSources(context.chat, identity, context);
        if (stopped) return null;
        if (beforeInitialize.sourceFingerprint !== job.sourceFingerprint) {
            await jobs.invalidate(identity, beforeInitialize.sourceFingerprint);
            return null;
        }
        let created;
        try {
            created = await chunkStore.createGeneration(identity, job, planned.manifest, {
                baseMemoryRevision, baseErasureLedgerRevision,
                baseMemorySnapshot: memoryRead.status === "valid" ? memoryRead.record : null,
                baseErasureLedgerSnapshot: ledgerRead.status === "valid" ? ledgerRead.record : null,
                structuredSchemaVersion: 2
            });
        } catch (error) {
            if (stopped) return null;
            const retryable = ["storage-error", "unavailable", "blocked"].includes(error?.code);
            await jobs.fail(identity, job.jobId, job.leaseToken, retryable ? "storage-error" : "unknown-provider-error", { retryable });
            report(error?.code || "storage-error", identity);
            return null;
        }
        if (stopped) return null;
        if (!created.generation) throw Object.assign(new Error("Generation initialization did not return a generation."), { code: "generation-initialization-failed" });
        if (["completed", "cancelled", "stale", "failed"].includes(created.generation.status)) {
            await jobs.fail(identity, job.jobId, job.leaseToken, "unknown-provider-error", { retryable: false });
            return null;
        }
        if (stopped) return null;
        const session = {
            identity, context, job, runtimeSettings, generationId: created.generation.generationId,
            previousClaims: memoryRead.status === "valid" ? memoryRead.record.memory.claims : [],
            previousSummaries: memoryRead.status === "valid" ? memoryRead.record.memory.summaries : [],
            planned: planned.chunks, sources: captured.sources, sourceTexts: sourceTextMap(captured.sources),
            priorClaims, phase: "extracting", publishing: false,
            parentRenewal: null, lost: false,
            terminal: null, terminalPromise: null, sessionEpoch: ++sessionSequence
        };
        session.parentRenewal = setInterval(async () => {
            if (session.lost || stopped) return;
            try {
                const renewed = await jobs.renew(identity, job.jobId, job.leaseToken, session.runtimeSettings.leaseMs);
                if (renewed?.status !== "updated") {
                    session.lost = true;
                    abortSession(session, "lease-lost");
                    closeSession(session);
                }
            } catch {
                session.lost = true;
                abortSession(session, "lease-lost");
                closeSession(session);
            }
        }, Math.max(1000, Math.floor(session.runtimeSettings.leaseMs / 3)));
        sessions.set(identity.storageKey, session);
        return session;
    }

    function abortSession(session, reason) {
        for (const entry of active.values()) {
            if (entry.session === session) entry.controller.abort(reason);
        }
    }

    async function invalidateSession(session, fingerprint) {
        session.lost = true;
        abortSession(session, "source-changed");
        try {
            await jobs.invalidate(session.identity, fingerprint);
            await chunkStore.invalidateGenerations(session.identity, fingerprint);
        } catch (error) { report(error?.code || "storage-error", session.identity); }
        closeSession(session);
    }

    function closeSession(session) {
        if (session.parentRenewal !== null) clearInterval(session.parentRenewal);
        if (sessions.get(session.identity.storageKey) === session) sessions.delete(session.identity.storageKey);
    }

    function buildTerminalRecord(code, retryable, diagnostic) {
        const normalizedCode = code || "unknown-provider-error";
        const safeDiagnostic = diagnostic ? {
            code: normalizedCode,
            httpStatus: Number.isFinite(diagnostic.httpStatus) ? diagnostic.httpStatus : null,
            httpStatusText: sanitizeDiagnosticText(diagnostic.httpStatusText, "", 80) || null,
            phase: sanitizeDiagnosticText(diagnostic.phase, "worker", 40),
            provider: sanitizeDiagnosticText(diagnostic.provider, "", 40) || null,
            message: sanitizeDiagnosticText(diagnostic.message || diagnostic.detail, normalizedCode),
            details: diagnostic.details || null,
            retryable: diagnostic.retryable === true
        } : null;
        return {
            state: normalizedCode === "cancelled" ? "cancelled" : (retryable ? "retry-scheduled" : "failed"),
            progress: null,
            error: safeDiagnostic?.message || normalizedCode,
            statusError: safeDiagnostic?.message || normalizedCode,
            errorCode: normalizedCode,
            diagnostic: safeDiagnostic
        };
    }

    function publicTerminal(record) {
        if (!record) return null;
        const { sessionEpoch, ...pub } = record;
        return pub;
    }

    function claimSessionTerminal(session, code, retryable = false, diagnostic = null) {
        if (session.terminal) return session.terminal;
        const record = buildTerminalRecord(code, retryable, diagnostic);
        session.terminal = record;
        session.lost = true;
        // Publish synchronously so concurrent inspectSession/getStatus calls
        // observe the authoritative diagnostic immediately, fenced by session epoch.
        const current = sessions.get(session.identity.storageKey);
        if (!current || current === session || current.sessionEpoch <= session.sessionEpoch) {
            const previous = lastTerminal.get(session.identity.storageKey);
            if (!previous || (previous.sessionEpoch ?? 0) <= session.sessionEpoch) {
                lastTerminal.set(session.identity.storageKey, { ...record, sessionEpoch: session.sessionEpoch });
            }
        }
        return record;
    }

    async function failSession(session, code, retryable = false, diagnostic = null) {
        if (session.terminalPromise) return session.terminalPromise;
        const record = claimSessionTerminal(session, code, retryable, diagnostic);
        const task = (async () => {
            abortSession(session, record.errorCode === "cancelled" ? "cancelled" : "generation-failed");
            try {
                await chunkStore.fenceGeneration(session.identity, session.generationId,
                    record.errorCode === "cancelled" ? "cancelled" : "failed", record.errorCode);
            } catch { /* parent lease remains the publication fence */ }
            try { await chunkStore.cleanupGeneration(session.identity, session.generationId); }
            catch (error) { report(error?.code || "storage-error", session.identity); }
            try {
                await jobs.fail(session.identity, session.job.jobId, session.job.leaseToken, record.errorCode, {
                    retryable, diagnosticMessage: record.diagnostic?.message || null
                });
            } catch (error) { report(error?.code || "storage-error", session.identity); }
            // Only update lastTerminal and clear retry timers if no newer session
            // epoch owns this identity.
            const current = sessions.get(session.identity.storageKey);
            if (!current || current === session || current.sessionEpoch <= session.sessionEpoch) {
                const previous = lastTerminal.get(session.identity.storageKey);
                if (!previous || (previous.sessionEpoch ?? 0) <= session.sessionEpoch) {
                    lastTerminal.set(session.identity.storageKey, { ...record, sessionEpoch: session.sessionEpoch });
                }
                const timer = retryTimers.get(session.identity.storageKey);
                if (timer) {
                    clearTimeout(timer);
                    retryTimers.delete(session.identity.storageKey);
                }
                queued.delete(session.identity.storageKey);
                for (let index = queue.length - 1; index >= 0; index--) {
                    if (queue[index]?.storageKey === session.identity.storageKey) queue.splice(index, 1);
                }
            }
            closeSession(session);
            return record;
        })();
        session.terminalPromise = task;
        return task;
    }

    async function recoverParent(identity) {
        recoveredAt.delete(identity.storageKey);
        await ensureRecovery(identity, true);
        try { await scheduleParentRetry(identity); }
        catch (error) { report(error?.code || "storage-error", identity); }
    }

    function scheduleChunkRetry(session, chunks) {
        if (stopped) return false;
        const due = chunks.filter(chunk => chunk.status === "retry_wait")
            .map(chunk => Date.parse(chunk.nextRunAt)).filter(Number.isFinite).sort((a, b) => a - b)[0];
        if (!Number.isFinite(due)) return false;
        const previous = retryTimers.get(session.identity.storageKey);
        if (previous) clearTimeout(previous);
        const delay = Math.max(250, Math.min(300000, due - Date.parse(now())));
        const timer = setTimeout(() => {
            retryTimers.delete(session.identity.storageKey);
            enqueue(session.identity);
        }, delay);
        retryTimers.set(session.identity.storageKey, timer);
        return true;
    }

    async function processChunk(session, chunk, plannedChunk) {
        const identity = session.identity;
        const parentLease = session.job;
        const controller = new AbortController();
        const activeKey = identity.storageKey + ":" + chunk.chunkId;
        const entry = { session, chunk, controller, task: null };
        active.set(activeKey, entry);
        let renewing = false;
        const renewal = setInterval(async () => {
            if (stopped || renewing || controller.signal.aborted || session.lost) return;
            renewing = true;
            try {
                const result = await chunkStore.renewChunkLease(identity, parentLease, session.generationId,
                    chunk.chunkId, chunk.leaseToken, session.runtimeSettings.leaseMs);
                if (result?.status !== "updated") controller.abort("lease-lost");
            } catch { controller.abort("lease-lost"); }
            finally { renewing = false; }
        }, Math.max(1000, Math.floor(session.runtimeSettings.leaseMs / 3)));
        entry.renewal = renewal;
        try {
            if (stopped || session.lost || controller.signal.aborted) return;
            const response = await profileAdapter.requestMemory({
                prompt: plannedChunk.prompt, identity, sources: session.sources,
                sourceFingerprint: parentLease.sourceFingerprint, signal: controller.signal, timeoutMs: session.runtimeSettings.timeoutMs,
                generationId: session.generationId, chunkId: chunk.chunkId, chunkLeaseToken: chunk.leaseToken,
                chunkOrdinal: chunk.ordinal, structured: true,
                ownedRanges: chunk.ownedRanges, priorClaims: session.priorClaims
            });
            if (controller.signal.aborted || session.lost) return;
            if (response?.status !== "success" || !Array.isArray(response.claims) || !response.knowledge ||
                !Array.isArray(response.knowledge.observations) || !Array.isArray(response.knowledge.disclosures) ||
                !Array.isArray(response.knowledge.transitions)) {
                const rawCode = response?.status === "success" ? "invalid-response" : (response?.status || "provider-error");
                const code = safeCode(rawCode);
                const diagnostic = response?.diagnostic || null;
                // Prefer the adapter's structured classification (e.g.
                // authentication-failed) over the generic transport code so the
                // specific diagnostic reaches the UI instead of being replaced
                // by a generic status code (R6G.7).
                const sessionCode = (diagnostic && diagnostic.code) || code;
                if (PROFILE_BLOCKERS.has(rawCode)) {
                    claimSessionTerminal(session, sessionCode, false, diagnostic);
                    abortSession(session, sessionCode === "cancelled" ? "cancelled" : "generation-failed");
                    try {
                        await chunkStore.failChunk(identity, parentLease, session.generationId, chunk.chunkId,
                            chunk.leaseToken, code, { retryable: false });
                    } catch (failure) { report(failure?.code || "storage-error", identity); }
                    await failSession(session, sessionCode, false, diagnostic);
                    return;
                }
                const retryable = isRetryableError(rawCode, code, diagnostic);
                if (!retryable) {
                    claimSessionTerminal(session, sessionCode, false, diagnostic);
                    abortSession(session, sessionCode === "cancelled" ? "cancelled" : "generation-failed");
                    try {
                        await chunkStore.failChunk(identity, parentLease, session.generationId, chunk.chunkId,
                            chunk.leaseToken, code, { retryable: false });
                    } catch (failure) { report(failure?.code || "storage-error", identity); }
                    await failSession(session, sessionCode, false, diagnostic);
                    return;
                }
                await chunkStore.failChunk(identity, parentLease, session.generationId, chunk.chunkId,
                    chunk.leaseToken, code, { retryable, retryAt: retryable
                        ? new Date(Date.parse(now()) + retryDelay(chunk.attempts)).toISOString() : null });
                return;
            }
            const liveContext = getContext(session.identity);
            const liveIdentity = resolveConversationMemoryIdentity(liveContext || {});
            if (!liveIdentity.valid || liveIdentity.storageKey !== identity.storageKey || !Array.isArray(liveContext.chat)) {
                await invalidateSession(session, "");
                return;
            }
            const live = await collectConversationSources(liveContext.chat, identity, liveContext);
            if (live.sourceFingerprint !== parentLease.sourceFingerprint) {
                await invalidateSession(session, live.sourceFingerprint);
                return;
            }
            if (!(await jobs.ownsLease(identity, parentLease.jobId, parentLease.leaseToken))) {
                session.lost = true;
                abortSession(session, "lease-lost");
                closeSession(session);
                void recoverParent(identity);
                return;
            }
            if (controller.signal.aborted || session.lost) return;
            const written = await chunkStore.writeChunkResult(identity, parentLease, session.generationId,
                chunk.chunkId, chunk.leaseToken, response.claims, session.sourceTexts, response.knowledge);
            if (written?.status === "parent-lease-lost" || written?.status === "generation-invalid") {
                session.lost = true;
                abortSession(session, "lease-lost");
                closeSession(session);
                if (written?.status === "parent-lease-lost") void recoverParent(identity);
                return;
            }
            if (written?.status !== "updated") return;
        } catch (error) {
            if (controller.signal.aborted || session.lost) return;
            const serverAbort = !controller.signal.aborted && !session.lost &&
                (error?.name === "AbortError" || error?.code === "ABORT_ERR" ||
                    /generation failed\s*[:：-]?\s*(?:the )?operation was aborted/i.test(String(error?.message || "")));
            const code = serverAbort ? "invalid-response" : safeCode(error?.code || "provider-error");
            const retryable = !serverAbort && isRetryableError(error?.code || "provider-error", code, error?.diagnostic);
            if (serverAbort) {
                const abortDiagnostic = {
                    code: "provider-aborted", message: String(error?.message || "Provider request was aborted by the host server."),
                    phase: "transport", provider: null, retryable: false
                };
                claimSessionTerminal(session, "provider-aborted", false, abortDiagnostic);
                abortSession(session, "generation-failed");
                try {
                    await chunkStore.failChunk(identity, parentLease, session.generationId, chunk.chunkId,
                        chunk.leaseToken, code, { retryable: false, retryAt: null });
                } catch (failure) { report(failure?.code || "storage-error", identity); }
                report("provider-aborted", identity);
                await failSession(session, "provider-aborted", false, abortDiagnostic);
            } else if (!retryable) {
                const sessionCode = error?.diagnostic?.code || code;
                const fallbackMessage = "Chunk validation or publication failed (" + sessionCode + ").";
                // Only durable-store validation messages are known to be static,
                // source-free diagnostics. Unknown exceptions may contain raw
                // provider text or private chat content and are never persisted.
                const errDiagnostic = error?.diagnostic || {
                    code: sessionCode,
                    message: error?.code === "invalid-chunk-result"
                        ? sanitizeDiagnosticText(error?.message, fallbackMessage)
                        : fallbackMessage,
                    phase: error?.code === "invalid-chunk-result" ? "persistence" : "worker",
                    provider: null, retryable: false, details: null
                };
                claimSessionTerminal(session, sessionCode, false, errDiagnostic);
                abortSession(session, sessionCode === "cancelled" ? "cancelled" : "generation-failed");
                try {
                    await chunkStore.failChunk(identity, parentLease, session.generationId, chunk.chunkId,
                        chunk.leaseToken, code, { retryable: false, retryAt: null });
                } catch (failure) { report(failure?.code || "storage-error", identity); }
                report(code, identity);
                await failSession(session, sessionCode, false, errDiagnostic);
            } else {
                try {
                    await chunkStore.failChunk(identity, parentLease, session.generationId, chunk.chunkId,
                        chunk.leaseToken, code, { retryable, retryAt: new Date(Date.parse(now()) + retryDelay(chunk.attempts)).toISOString() });
                } catch (failure) { report(failure?.code || "storage-error", identity); }
                report(code, identity);
            }
        } finally {
            clearInterval(renewal);
            active.delete(activeKey);
            if (!stopped && !session.lost && !session.terminal) enqueue(identity);
        }
    }

    async function inspectSession(session) {
        if (session.terminalPromise) {
            await session.terminalPromise;
            return;
        }
        if (session.lost) return;
        const listed = await chunkStore.listChunks(session.identity, session.generationId);
        if (stopped || session.terminalPromise) {
            if (session.terminalPromise) await session.terminalPromise;
            return;
        }
        if (listed.status !== "valid") {
            await failSession(session, "unknown-provider-error", false);
            return;
        }
        const chunks = listed.chunks;
        if (chunks.every(chunk => chunk.status === "completed")) {
            if (session.publishing) return;
            session.publishing = true;
            try {
                const context = getContext(session.identity);
                const resolved = resolveConversationMemoryIdentity(context || {});
                if (!resolved.valid || resolved.storageKey !== session.identity.storageKey || !Array.isArray(context.chat)) {
                    await invalidateSession(session, "");
                    return;
                }
                const finalSources = await collectConversationSources(context.chat, session.identity, context);
                if (stopped || session.lost) return;
                if (finalSources.sourceFingerprint !== session.job.sourceFingerprint) {
                    await invalidateSession(session, finalSources.sourceFingerprint);
                    return;
                }
                const finalizePublication = async (publication) => {
                    if (publication?.status === "published" || publication?.status === "already-published" ||
                        (typeof chunkStore.publishGeneration !== "function" && publication?.status === "ready_to_publish")) {
                        const current = sessions.get(session.identity.storageKey);
                        if (!current || current === session || current.sessionEpoch <= session.sessionEpoch) {
                            const previous = lastTerminal.get(session.identity.storageKey);
                            if (!previous || (previous.sessionEpoch ?? 0) <= session.sessionEpoch) {
                                lastTerminal.set(session.identity.storageKey, { state: "completed", progress: null, error: null, sessionEpoch: session.sessionEpoch });
                            }
                            const timer = retryTimers.get(session.identity.storageKey);
                            if (timer) {
                                clearTimeout(timer);
                                retryTimers.delete(session.identity.storageKey);
                            }
                        }
                        closeSession(session);
                        return true;
                    }
                    if (publication?.status === "parent-lease-lost" || publication?.status === "generation-invalid") {
                        session.lost = true;
                        closeSession(session);
                        if (publication.status === "parent-lease-lost") void recoverParent(session.identity);
                        return true;
                    }
                    if (publication?.status === "memory-revision-conflict" ||
                        publication?.status === "erasure-ledger-conflict") {
                        await failSession(session, "storage-error", true);
                        await scheduleParentRetry(session.identity);
                        return true;
                    }
                    await failSession(session, "invalid-response", false, { code: "invalid-response", message: "Memory publication was not accepted by the host store.", phase: "publishing", provider: null, retryable: false, details: null, httpStatus: null, httpStatusText: null });
                    return true;
                };
                if (chunks.length === 0) {
                    const hasEligible = finalSources.sources.some(source => source.extractionEligible !== false);
                    if (session.job.forceRegenerate === true && hasEligible) {
                        await failSession(session, "invalid-response", false, {
                            code: "invalid-response",
                            message: "Forced regeneration planned zero chunks despite eligible sources.",
                            phase: "extracting", provider: null, retryable: false, details: null,
                            httpStatus: null, httpStatusText: null
                        });
                        return;
                    }
                    // No eligible sources to extract: complete cleanly with empty
                    // claims/summaries (manual claims are preserved by the store).
                    session.phase = "publishing";
                    await finalizePublication(await chunkStore.publishGeneration(session.identity, session.job, session.generationId, {
                        pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION,
                        sourceFingerprint: finalSources.sourceFingerprint,
                        sourceTexts: sourceTextMap(finalSources.sources),
                        generatedHierarchy: []
                    }));
                    return;
                }
                session.phase = "summarizing";
                const merged = mergeStructuredChunkClaims(chunks.map(item => item.resultClaims || []));
                if (merged.conflicts.length) {
                    const diagnostic = { code: "invalid-response", message: "Cross-chunk claim merge conflict: " + merged.conflicts.map(c => c.reason || "conflict").join("; "), phase: "extraction", provider: null, retryable: false, details: { conflicts: merged.conflicts.slice(0, 5) }, httpStatus: null, httpStatusText: null };
                    await failSession(session, "invalid-response", false, diagnostic);
                    return;
                }
                const currentSources = new Map(finalSources.sources.map(item => [item.messageId, item.sourceHash]));
                const reusable = (session.previousClaims || []).filter(claim =>
                    (claim.supportGroups || []).some(group => group.length && group.every(ref => currentSources.get(ref.messageId) === ref.sourceHash)));
                const combined = mergeStructuredChunkClaims([reusable, merged.claims]);
                if (combined.conflicts.length) {
                    const diagnostic = { code: "invalid-response", message: "Cross-chunk claim merge conflict with prior claims: " + combined.conflicts.map(c => c.reason || "conflict").join("; "), phase: "extraction", provider: null, retryable: false, details: { conflicts: combined.conflicts.slice(0, 5) }, httpStatus: null, httpStatusText: null };
                    await failSession(session, "invalid-response", false, diagnostic);
                    return;
                }
                const hierarchy = typeof profileAdapter.requestHierarchy === "function"
                    ? await buildModelGeneratedHierarchy({claims:combined.claims,identity:session.identity,
                        sourceFingerprint:finalSources.sourceFingerprint,profileAdapter,
                        previousSummaries:session.previousSummaries,
                        pipelineVersion: SUMMARY_PIPELINE_VERSION,
                        forceRegenerate: session.job.forceRegenerate === true})
                    : {status:"success",summaries:[]};
                if (stopped || session.lost || hierarchy.status !== "success") {
                    const hierarchyDiagnostic = hierarchy.error ? {
                        code: hierarchy.status || "invalid-response",
                        message: String(hierarchy.error),
                        phase: "extraction",
                        provider: null,
                        retryable: ["timeout","provider-error","network-error","rate-limited"].includes(hierarchy.status),
                        details: null, httpStatus: null, httpStatusText: null
                    } : null;
                    if (!stopped && !session.lost) await failSession(session, hierarchy.status || "invalid-response",
                        ["timeout","provider-error","network-error","rate-limited"].includes(hierarchy.status), hierarchyDiagnostic);
                    return;
                }
                session.phase = "publishing";
                let publication;
                try {
                    if (typeof chunkStore.publishGeneration === "function") {
                        publication = await chunkStore.publishGeneration(session.identity, session.job, session.generationId, {
                            pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION,
                            sourceFingerprint: finalSources.sourceFingerprint,
                            sourceTexts: sourceTextMap(finalSources.sources),
                            generatedHierarchy: hierarchy.summaries
                        });
                    } else {
                        // Compatibility for Gate 3 unit doubles; the production store
                        // always provides Gate 4 atomic publication.
                        publication = await chunkStore.markReadyToPublish(session.identity, session.job, session.generationId);
                    }
                } catch (error) {
                    report(error?.code || "storage-error", session.identity);
                    // A transaction/storage interruption leaves the complete chunk
                    // generation durable. Lease expiry lets a replacement worker
                    // reclaim the parent and retry this barrier without provider work.
                    closeSession(session);
                    await scheduleParentRetry(session.identity);
                    return;
                }
                await finalizePublication(publication);
            } finally {
                if (!session.lost && !session.terminal) session.publishing = false;
            }
        }
        if (chunks.some(chunk => chunk.status === "failed" || chunk.status === "cancelled" || chunk.status === "stale")) {
            // If an owning processChunk task already claimed a terminal outcome or is
            // finalizing, wait for it instead of racing with a generic fallback.
            if (session.terminalPromise) {
                await session.terminalPromise;
                return;
            }
            if (session.terminal) {
                await failSession(session, session.terminal.errorCode, false, session.terminal.diagnostic || null);
                return;
            }
            // Otherwise prefer the machine-readable error code persisted on the
            // failed chunk record over a generic unknown-provider-error fallback.
            const failedChunk = chunks.find(chunk => chunk.status === "failed" || chunk.status === "cancelled" || chunk.status === "stale");
            const chunkCode = failedChunk?.lastErrorCode && failedChunk.lastErrorCode !== "unknown"
                ? failedChunk.lastErrorCode
                : null;
            const terminal = lastTerminal.get(session.identity.storageKey);
            const derivedCode = (terminal && terminal.sessionEpoch === session.sessionEpoch && terminal.errorCode)
                || chunkCode
                || "unknown-provider-error";
            const derivedDiagnostic = (terminal && terminal.sessionEpoch === session.sessionEpoch && terminal.diagnostic) || null;
            await failSession(session, derivedCode, false, derivedDiagnostic);
            return;
        }
        if (scheduleChunkRetry(session, chunks)) return;
        const runningExpiry = chunks.filter(chunk => chunk.status === "running")
            .map(chunk => Date.parse(chunk.leaseUntil)).filter(Number.isFinite).sort((a, b) => a - b)[0];
        if (Number.isFinite(runningExpiry)) {
            const previous = retryTimers.get(session.identity.storageKey);
            if (previous) clearTimeout(previous);
            const timer = setTimeout(() => {
                retryTimers.delete(session.identity.storageKey);
                enqueue(session.identity);
            }, Math.max(250, Math.min(300000, runningExpiry - Date.parse(now()))));
            retryTimers.set(session.identity.storageKey, timer);
        }
    }

    async function scheduleParentRetry(identity) {
        if (stopped) return;
        const listed = await jobs.list(identity);
        if (stopped || listed?.status !== "valid") return;
        const due = listed.jobs.filter(job => job.status === "retry_wait" || job.status === "running")
            .map(job => Date.parse(job.status === "retry_wait" ? job.nextRunAt : job.leaseUntil))
            .filter(Number.isFinite).sort((a, b) => a - b)[0];
        if (!Number.isFinite(due)) return;
        const previous = retryTimers.get(identity.storageKey);
        if (previous) clearTimeout(previous);
        const timer = setTimeout(() => {
            retryTimers.delete(identity.storageKey);
            enqueue(identity);
        }, Math.max(250, Math.min(300000, due - Date.parse(now()))));
        retryTimers.set(identity.storageKey, timer);
    }

    async function pump() {
        if (pumpTask) return pumpTask;
        pumpTask = (async () => {
            while (!stopped && active.size < readRuntimeSettings().concurrency && queue.length) {
                const identity = queue.shift();
                queued.delete(identity.storageKey);
                preparing.add(identity.storageKey);
                try {
                let session = sessions.get(identity.storageKey);
                if (!session) {
                    await ensureRecovery(identity);
                    if (stopped) break;
                    if (typeof profileAdapter.getSelection === "function" && !profileAdapter.getSelection()) continue;
                    try { session = await prepareSession(identity); }
                    catch (error) { if (!stopped) report(error?.code || "storage-error", identity); }
                    if (stopped) {
                        if (session) { session.lost = true; closeSession(session); }
                        break;
                    }
                    if (!session) {
                        await scheduleParentRetry(identity);
                        if (stopped) break;
                        continue;
                    }
                }
                if (stopped) break;
                if (session.terminalPromise) { await session.terminalPromise; continue; }
                if (session.lost) { closeSession(session); continue; }
                let claimed;
                try {
                    claimed = await chunkStore.claimChunk(identity, session.job, session.generationId, { owner, leaseMs: session.runtimeSettings.leaseMs });
                } catch (error) {
                    if (stopped) break;
                    report(error?.code || "storage-error", identity);
                    if (["parent-lease-lost", "generation-invalid"].includes(error?.code)) {
                        session.lost = true;
                        abortSession(session, "lease-lost");
                        closeSession(session);
                        if (error?.code === "parent-lease-lost") await recoverParent(identity);
                    } else if (["storage-error", "unavailable", "blocked"].includes(error?.code)) {
                        try { await jobs.fail(identity, session.job.jobId, session.job.leaseToken, "storage-error", { retryable: true }); }
                        catch (failure) { report(failure?.code || "storage-error", identity); }
                        closeSession(session);
                        await scheduleParentRetry(identity);
                    } else {
                        await failSession(session, "unknown-provider-error", false);
                    }
                    continue;
                }
                if (stopped) break;
                if (claimed.status === "claimed" && claimed.chunk) {
                    const planned = session.planned[claimed.chunk.ordinal];
                    if (!planned || planned.ordinal !== claimed.chunk.ordinal || claimed.chunk.planHash !== planned.chunkId) {
                        await failSession(session, "unknown-provider-error", false);
                        continue;
                    }
                    const task = processChunk(session, claimed.chunk, planned);
                    const entry = active.get(identity.storageKey + ":" + claimed.chunk.chunkId);
                    if (entry) entry.task = task;
                    enqueue(identity);
                    continue;
                }
                await inspectSession(session);
                } finally {
                    preparing.delete(identity.storageKey);
                }
            }
        })().finally(() => {
            pumpTask = null;
            // A chunk can finish and enqueue more work while this pump is still
            // marked active. If that enqueue observed the old pumpTask, it did
            // not start another pump. Drain any work left in the queue now.
            if (!stopped && queue.length && active.size < readRuntimeSettings().concurrency) {
                queueMicrotask(() => {
                    if (!stopped && queue.length && active.size < readRuntimeSettings().concurrency) {
                        void pump().catch(error => report(error?.code || "storage-error", queue[0]));
                    }
                });
            }
        });
        return pumpTask;
    }

    async function revalidateActiveSession(identity) {
        const session = sessions.get(identity.storageKey);
        if (!session || session.lost) return;
        const context = getContext(identity);
        const resolved = resolveConversationMemoryIdentity(context || {});
        if (!resolved.valid || resolved.storageKey !== identity.storageKey || !Array.isArray(context.chat)) return;
        const current = await collectConversationSources(context.chat, identity, context);
        if (stopped || session.lost) return;
        if (current.sourceFingerprint !== session.job.sourceFingerprint) {
            await invalidateSession(session, current.sourceFingerprint);
        }
    }

    async function getStatus(identity) {
        if (!identity?.valid) return { state: "identity-unavailable", progress: null, error: null };
        if (stopped) return { state: "cancelled", progress: null, error: null };
        if (typeof profileAdapter.getSelection === "function" && !profileAdapter.getSelection()) {
            return { state: "waiting-for-profile", progress: null, error: null };
        }
        const session = sessions.get(identity.storageKey);
        if (!session) {
            if (preparing.has(identity.storageKey)) {
                return { state: "planning-extraction", progress: null, error: null };
            }
            if (queued.has(identity.storageKey) || queue.some(item => item.storageKey === identity.storageKey)) {
                return { state: "queued", progress: null, error: null };
            }
            if (retryTimers.has(identity.storageKey)) {
                return { state: "retry-scheduled", progress: null, error: null };
            }
            const terminal = lastTerminal.get(identity.storageKey);
            if (terminal) return publicTerminal(terminal);
            try {
                const listed = await jobs.list(identity);
                if (listed?.status === "valid" && Array.isArray(listed.jobs)) {
                    const failedJobs = listed.jobs
                        .filter(job => job.status === "failed" && (!job.pipelineVersion || job.pipelineVersion === MEMORY_CHUNK_PIPELINE_VERSION))
                        .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
                    if (failedJobs.length > 0) {
                        const latest = failedJobs[0];
                        const errorCode = latest.lastErrorCode || "unknown";
                        const message = sanitizeDiagnosticText(latest.lastErrorMessage, errorCode);
                        return { state: "failed", progress: null, error: message, statusError: message, errorCode,
                            diagnostic: { code: errorCode, message, phase: "persisted",
                                provider: null, retryable: RETRYABLE.has(errorCode), details: null,
                                httpStatus: null, httpStatusText: null } };
                    }
                }
            } catch { /* storage read cannot fail the status report */ }
            return { state: "idle", progress: null, error: null };
        }
        if (session.terminal) return publicTerminal(session.terminal);
        if (session.lost) return { state: "failed", progress: null, error: "session interrupted", errorCode: "session-interrupted" };
        try {
            const listed = await chunkStore.listChunks(identity, session.generationId);
            if (listed.status === "valid" && Array.isArray(listed.chunks)) {
                const chunks = listed.chunks;
                const total = chunks.length;
                const completed = chunks.filter(item => item.status === "completed").length;
                const failed = chunks.filter(item => item.status === "failed" || item.status === "cancelled" || item.status === "stale").length;
                const running = chunks.filter(item => item.status === "running").length;
                const waiting = chunks.filter(item => item.status === "retry_wait").length;
                const planned = chunks.filter(item => item.status === "planned").length;
                const progress = total > 0 ? { completed, total, running, waiting, failed, planned } : null;
                if (failed > 0) {
                    const failedChunk = chunks.find(item => item.status === "failed" || item.status === "cancelled" || item.status === "stale");
                    const terminal = lastTerminal.get(identity.storageKey);
                    const diagnosticMessage = (terminal && terminal.sessionEpoch === session.sessionEpoch && terminal.diagnostic?.message) || null;
                    return { state: "failed", progress,
                        error: diagnosticMessage || failedChunk?.lastErrorMessage || "one or more chunks failed",
                        errorCode: (failedChunk?.lastErrorCode && failedChunk.lastErrorCode !== "unknown") ? failedChunk.lastErrorCode : (terminal?.errorCode || "provider-error") };
                }
                if (waiting > 0) return { state: "retry-scheduled", progress, error: null };
                if (running > 0) return { state: "extracting-chunks", progress, error: null };
                if (planned > 0 || completed === 0) return { state: "planning-extraction", progress, error: null };
                if (completed === total && total > 0) return { state: session.phase === "summarizing" ? "generating-summaries" : "publishing", progress, error: null };
            }
        } catch { /* storage read cannot fail the status report */ }
        return { state: "idle", progress: null, error: null };
    }

    async function wake(identity, { profileChanged = false, forceRecovery = false } = {}) {
        if (!identity?.valid || stopped) return { status: "unavailable" };
        try {
            await revalidateActiveSession(identity);
            if (stopped) return { status: "unavailable" };
            if (forceRecovery) recoveredAt.delete(identity.storageKey);
            if (profileChanged && typeof profileAdapter.getSelection === "function" && profileAdapter.getSelection()) {
                const listed = await jobs.list(identity);
                if (stopped) return { status: "unavailable" };
                if (listed.status === "valid") {
                    for (const job of listed.jobs) {
                        if (job.status === "failed" && PROFILE_BLOCKERS.has(job.lastErrorCode)) {
                            await jobs.requeue(identity, job.jobId);
                            if (stopped) return { status: "unavailable" };
                        }
                    }
                }
            }
            if (stopped) return { status: "unavailable" };
            enqueue(identity);
            await pump();
            return { status: "scheduled" };
        } catch (error) {
            // Wakeup failures are reported to the host and returned as unavailable;
            // they are never silently discarded as unhandled rejections. The job
            // remains durably queued and recovery/retry paths own its outcome.
            report(error?.code || "storage-error", identity);
            return { status: "unavailable" };
        }
    }

    function activate(identity) {
        return wake(identity, { forceRecovery: true });
    }

    async function cancel(identity, jobId) {
        if (!identity?.valid || typeof jobId !== "string") return false;
        const current = sessions.get(identity.storageKey);
        const session = current?.job.jobId === jobId ? current : null;
        if (session) {
            claimSessionTerminal(session, "cancelled", false, null);
            abortSession(session, "cancelled");
        }
        try {
            const cancelled = await jobs.cancel(identity, jobId, "cancelled");
            if (cancelled?.status === "cancelled" ||
                (cancelled?.status === "already-terminal" && cancelled.job?.status === "cancelled")) {
                await chunkStore.fenceParentGenerations(identity, jobId, "cancelled", "cancelled");
                if (session) closeSession(session);
                return true;
            }
        } catch (error) { report(error?.code || "storage-error", identity); }
        if (session) closeSession(session);
        return false;
    }

    async function cancelObsolete(identity, fingerprint) {
        if (!identity?.valid || typeof fingerprint !== "string") return false;
        const session = sessions.get(identity.storageKey);
        if (session && session.job.sourceFingerprint !== fingerprint) {
            await invalidateSession(session, fingerprint);
            enqueue(identity);
            return true;
        }
        try {
            const result = await chunkStore.invalidateGenerations(identity, fingerprint);
            enqueue(identity);
            return result?.invalidated > 0;
        } catch (error) {
            report(error?.code || "storage-error", identity);
            return false;
        }
    }

    async function flush() {
        while (pumpTask || active.size) {
            const tasks = [...active.values()].map(entry => entry.task).filter(Boolean);
            if (pumpTask) tasks.push(pumpTask);
            if (!tasks.length) break;
            await Promise.allSettled(tasks);
        }
    }

    function stop() {
        stopped = true;
        for (const session of sessions.values()) {
            session.lost = true;
            abortSession(session, "worker-stopped");
            closeSession(session);
        }
        for (const timer of retryTimers.values()) clearTimeout(timer);
        retryTimers.clear();
        for (const entry of active.values()) {
            if (entry.renewal !== undefined) clearInterval(entry.renewal);
            entry.controller.abort("worker-stopped");
        }
        queue.length = 0;
        queued.clear();
    }

    return Object.freeze({
        wake, activate, profileChanged: identity => wake(identity, { profileChanged: true, forceRecovery: true }),
        cancel, cancelObsolete, flush, stop, getStatus
    });
}
