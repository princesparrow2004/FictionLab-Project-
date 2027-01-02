import { collectConversationSources, resolveConversationMemoryIdentity } from "./conversation-memory.js";
import { createConversationMemoryChunkWorker } from "./conversation-memory-chunk-worker.js";

const MAX_SOURCE_CHARACTERS = 60000;
const DEFAULT_LEASE_MS = 90000;
const DEFAULT_TIMEOUT_MS = 60000;

function normalizedText(value) {
    return String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function buildExtractionPrompt(sources, identity, fingerprint) {
    const captured = sources.map(source => ({
        messageId: source.messageId, sourceHash: source.sourceHash,
        chatId: source.chatId, branchId: source.branchId,
        role: source.role, speaker: source.speaker, text: source.text
    }));
    const sourceJson = JSON.stringify(captured);
    if (sourceJson.length > MAX_SOURCE_CHARACTERS) {
        throw Object.assign(new Error("Captured source range exceeds the bounded extraction limit."), { code: "source-too-large" });
    }
    return [
        "Extract durable, evidence-grounded conversation memories from the complete source range below.",
        "Return only a JSON object with this shape: { \"claims\": [{ \"id\": string, \"kind\": string, \"text\": string, \"supportGroups\": [[{ \"messageId\": string, \"sourceHash\": string, \"chatId\": string, \"branchId\": string, \"evidenceQuote\": string }]] }] }.",
        "Every claim must be directly supported by one or more exact verbatim evidenceQuote substrings from the supplied messages.",
        "Use only supplied messageId, sourceHash, chatId and branchId values. Do not invent attribution, identity, chronology, motivations or facts.",
        "Preserve contradictions as separate claims. Do not resolve conflicting accounts. Do not infer facts from silence.",
        "Exclude transient chatter, speculation, unsupported details and redundant paraphrases. An empty claims array is valid only when no durable supported information exists.",
        "Chat identity: " + JSON.stringify({ chatId: identity.chatId, branchId: identity.branchId }),
        "Source fingerprint: " + fingerprint,
        "Complete captured source range (JSON):",
        sourceJson
    ].join("\n\n");
}

function mergeExtractedClaims(memory, extracted, job, now) {
    const claims = memory.claims.map(claim => ({
        ...claim, supportGroups: claim.supportGroups.map(group => group.map(ref => ({ ...ref })))
    }));
    const byText = new Map(claims.map((claim, index) => [normalizedText(claim.text), index]));
    const usedIds = new Set(claims.map(claim => claim.id));
    for (const proposal of extracted) {
        const key = normalizedText(proposal.text);
        const existingIndex = byText.get(key);
        if (existingIndex !== undefined) {
            const existing = claims[existingIndex];
            if (existing.groundingStatus === "manual") continue;
            if (existing.groundingStatus === "verified") {
                const groups = new Map(existing.supportGroups.map(group => [JSON.stringify(group), group]));
                for (const group of proposal.supportGroups) groups.set(JSON.stringify(group), group);
                claims[existingIndex] = { ...existing, supportGroups: [...groups.values()] };
                continue;
            }
        }
        const baseId = "auto-" + job.jobId.slice(0, 48) + "-" +
            String(proposal.id).replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 48);
        let id = baseId, suffix = 1;
        while (usedIds.has(id)) id = baseId + "-" + suffix++;
        usedIds.add(id);
        claims.push({ ...proposal, id, groundingStatus: "verified" });
        if (!byText.has(key)) byText.set(key, claims.length - 1);
    }
    return {
        ...memory, claims,
        summaries: memory.summaries.map(summary => ({ ...summary, claimIds: [...summary.claimIds] })),
        sourceFingerprint: job.sourceFingerprint, pendingGeneration: null, updatedAt: now()
    };
}

function retryPolicy(status) {
    if (["timeout", "network-error", "rate-limited", "provider-server-error", "storage-error"].includes(status)) return { code: status, retryable: true };
    if (status === "cancelled") return { code: "cancelled", retryable: false };
    if (["source-changed", "revision-conflict", "erasure-ledger-conflict"].includes(status)) return { code: "source-changed", retryable: true };
    if (["missing-profile", "unsupported-profile", "unsupported-host-api", "manager-disabled", "profile-unavailable",
        "authentication-failed", "authorization-failed", "invalid-request", "unsupported-model", "unknown-provider-error",
        "invalid-response", "source-too-large", "post-response-validation-error"].includes(status)) return { code: status === "source-too-large" ? "invalid-response" : status, retryable: false };
    return { code: "unknown-provider-error", retryable: false };
}

export function createConversationMemoryWorker(options = {}) {
    if (options.chunkStore) return createConversationMemoryChunkWorker(options);
    const getContext = options.getContext;
    const memoryStore = options.store;
    const jobs = options.jobs;
    const profileAdapter = options.profileAdapter;
    const now = options.now || (() => new Date().toISOString());
    const concurrency = Math.max(1, Math.min(3, Number(options.concurrency) || 2));
    const leaseMs = Number(options.leaseMs) || DEFAULT_LEASE_MS;
    const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;
    const owner = options.owner || "fictionlab-r4b-worker";
    const onError = options.onError || (() => {});
    const active = new Map(), pumps = new Map(), recovery = new Map(), retryTimers = new Map();
    const recoveredAt = new Map();
    let stopped = false;

    if (typeof getContext !== "function" || !memoryStore?.read || !memoryStore?.readLedger ||
        !memoryStore?.writeFromJob || !jobs?.claimNext || !jobs?.recoverExpired ||
        !jobs?.ownsLease || !profileAdapter?.requestMemory) {
        throw new Error("Conversation memory worker requires durable stores, lease fencing and the independent Memory profile adapter.");
    }
    if (leaseMs <= timeoutMs || leaseMs > 3600000) throw new Error("Worker lease must exceed the bounded provider timeout.");

    function report(code, identity) {
        try { onError(Object.assign(new Error("Memory extraction worker operation failed."), { code }), {
            code, storageKey: identity?.storageKey || null
        }); } catch { /* diagnostics cannot affect chat */ }
    }

    async function ensureRecovery(identity, force = false) {
        const last = recoveredAt.get(identity.storageKey) || 0;
        if (!force && Date.parse(now()) - last < 30000) return;
        if (recovery.has(identity.storageKey)) return recovery.get(identity.storageKey);
        const task = jobs.recoverExpired(identity).then(result => {
            if (result?.status === "recovered") recoveredAt.set(identity.storageKey, Date.parse(now()));
            return result;
        }).catch(error => {
            report(error?.code || "storage-error", identity);
            return { status: "unavailable", recovered: 0 };
        }).finally(() => recovery.delete(identity.storageKey));
        recovery.set(identity.storageKey, task);
        return task;
    }

    async function failClaim(identity, job, status) {
        const policy = retryPolicy(status);
        try {
            await jobs.fail(identity, job.jobId, job.leaseToken, policy.code, {
                retryable: policy.retryable, baseDelayMs: 5000, maxDelayMs: 300000
            });
        } catch { report("storage-error", identity); }
    }

    async function runClaimed(identity, job, controller) {
        let monitor = null, monitoring = false;
        try {
            const initialContext = getContext();
            const initialIdentity = resolveConversationMemoryIdentity(initialContext || {});
            if (!initialIdentity.valid || initialIdentity.storageKey !== identity.storageKey || !Array.isArray(initialContext.chat)) {
                await failClaim(identity, job, "source-changed");
                return;
            }
            const captured = await collectConversationSources(initialContext.chat, identity, initialContext);
            if (captured.sourceFingerprint !== job.sourceFingerprint) {
                await jobs.invalidate(identity, captured.sourceFingerprint);
                return;
            }
            const memoryRead = await memoryStore.read(identity);
            if (!["valid", "missing"].includes(memoryRead.status)) {
                await failClaim(identity, job, "storage-error");
                return;
            }
            const ledgerRead = await memoryStore.readLedger(identity);
            if (!["valid", "missing"].includes(ledgerRead.status)) {
                await failClaim(identity, job, "storage-error");
                return;
            }
            const expectedRevision = memoryRead.status === "valid" ? memoryRead.record.revision : 0;
            const expectedLedgerRevision = ledgerRead.record?.revision || 0;
            const prompt = buildExtractionPrompt(captured.sources, identity, captured.sourceFingerprint);

            monitor = setInterval(async () => {
                if (monitoring || controller.signal.aborted) return;
                monitoring = true;
                try {
                    if (!(await jobs.ownsLease(identity, job.jobId, job.leaseToken))) controller.abort("lease-lost");
                } catch { controller.abort("lease-check-failed"); }
                finally { monitoring = false; }
            }, 1200);

            const response = await profileAdapter.requestMemory({
                prompt, identity, sources: captured.sources,
                sourceFingerprint: captured.sourceFingerprint, signal: controller.signal,
                timeoutMs
            });
            if (controller.signal.aborted) {
                const reason = controller.signal.reason;
                if (reason === "chat-changed" || reason === "worker-stopped") await failClaim(identity, job, "network-error");
                else if (reason !== "source-changed" && reason !== "lease-lost" && reason !== "lease-check-failed") {
                    await failClaim(identity, job, "cancelled");
                }
                return;
            }
            if (response.status !== "success") {
                await failClaim(identity, job, response.status || "provider-error");
                return;
            }
            if (!Array.isArray(response.claims)) {
                await failClaim(identity, job, "invalid-response");
                return;
            }
            if (!(await jobs.ownsLease(identity, job.jobId, job.leaseToken))) return;

            const liveContext = getContext();
            const liveIdentity = resolveConversationMemoryIdentity(liveContext || {});
            if (!liveIdentity.valid || liveIdentity.storageKey !== identity.storageKey || !Array.isArray(liveContext.chat)) {
                await failClaim(identity, job, "source-changed");
                return;
            }
            const live = await collectConversationSources(liveContext.chat, identity, liveContext);
            if (live.sourceFingerprint !== job.sourceFingerprint) {
                await jobs.invalidate(identity, live.sourceFingerprint);
                return;
            }
            const latestMemory = await memoryStore.read(identity);
            const latestLedger = await memoryStore.readLedger(identity);
            if (!["valid", "missing"].includes(latestMemory.status) ||
                !["valid", "missing"].includes(latestLedger.status)) {
                await failClaim(identity, job, "storage-error");
                return;
            }
            const latestRevision = latestMemory.status === "valid" ? latestMemory.record.revision : 0;
            if (latestRevision !== expectedRevision) {
                await failClaim(identity, job, "revision-conflict");
                return;
            }
            if ((latestLedger.record?.revision || 0) !== expectedLedgerRevision) {
                await failClaim(identity, job, "erasure-ledger-conflict");
                return;
            }
            const finalContext = getContext();
            const finalIdentity = resolveConversationMemoryIdentity(finalContext || {});
            if (!finalIdentity.valid || finalIdentity.storageKey !== identity.storageKey || !Array.isArray(finalContext.chat)) {
                await failClaim(identity, job, "source-changed");
                return;
            }
            const finalSources = await collectConversationSources(finalContext.chat, identity, finalContext);
            if (finalSources.sourceFingerprint !== job.sourceFingerprint) {
                await jobs.invalidate(identity, finalSources.sourceFingerprint);
                return;
            }
            if (!(await jobs.ownsLease(identity, job.jobId, job.leaseToken))) return;

            const baseMemory = latestMemory.status === "valid" ? latestMemory.record.memory : {
                schemaVersion: 1,
                identity: { scopeKind: identity.scopeKind, scopeId: identity.scopeId,
                    chatId: identity.chatId, branchId: identity.branchId },
                sourceFingerprint: job.sourceFingerprint, claims: [], summaries: [],
                updatedAt: null, pendingGeneration: null
            };
            const merged = mergeExtractedClaims(baseMemory, response.claims, job, now);
            await memoryStore.writeFromJob(identity, merged, expectedRevision, {
                jobId: job.jobId, leaseToken: job.leaseToken, sourceFingerprint: job.sourceFingerprint,
                expectedLedgerRevision
            });
        } catch (error) {
            const code = error?.code || "provider-error";
            if (!controller.signal.aborted) await failClaim(identity, job, code);
            else if (controller.signal.reason === "chat-changed" || controller.signal.reason === "worker-stopped") {
                await failClaim(identity, job, "network-error");
            } else if (controller.signal.reason === "source-changed" || controller.signal.reason === "lease-lost") {
                // Source invalidation or lease replacement already revoked this publication fence.
            } else await failClaim(identity, job, "cancelled");
            report(retryPolicy(code).code, identity);
        } finally {
            if (monitor !== null) clearInterval(monitor);
        }
    }

    function scheduleRetry(identity, jobsList) {
        const retry = (jobsList || []).filter(job => job.status === "retry_wait")
            .map(job => Date.parse(job.nextRunAt)).filter(Number.isFinite).sort((a, b) => a - b)[0];
        if (!Number.isFinite(retry)) return;
        const previous = retryTimers.get(identity.storageKey);
        if (previous) clearTimeout(previous);
        const delay = Math.max(250, Math.min(300000, retry - Date.parse(now())));
        const timer = setTimeout(() => {
            retryTimers.delete(identity.storageKey);
            void wake(identity);
        }, delay);
        retryTimers.set(identity.storageKey, timer);
    }

    async function pump(identity) {
        if (stopped || pumps.has(identity.storageKey)) return pumps.get(identity.storageKey);
        let startedAny = false;
        const task = (async () => {
            await ensureRecovery(identity);
            if (typeof profileAdapter.getSelection === "function" && !profileAdapter.getSelection()) {
                const pending = await jobs.list?.(identity);
                if (pending?.status === "valid") scheduleRetry(identity, pending.jobs);
                return;
            }
            while (!stopped && active.size < concurrency) {
                const claimed = await jobs.claimNext(identity, { owner, leaseMs });
                if (claimed.status !== "claimed" || !claimed.job) break;
                startedAny = true;
                const controller = new AbortController();
                const entry = { identity, job: claimed.job, controller, task: null };
                active.set(claimed.job.jobId, entry);
                entry.task = runClaimed(identity, claimed.job, controller).finally(() => {
                    if (active.get(claimed.job.jobId) === entry) active.delete(claimed.job.jobId);
                    void wake(identity);
                });
            }
            const listed = await jobs.list?.(identity);
            if (listed?.status === "valid") scheduleRetry(identity, listed.jobs);
        })().catch(error => report(error?.code || "storage-error", identity)).finally(() => {
            if (pumps.get(identity.storageKey) === task) pumps.delete(identity.storageKey);
            if (startedAny && !stopped && active.size < concurrency) queueMicrotask(() => void pump(identity));
        });
        pumps.set(identity.storageKey, task);
        return task;
    }

    async function wake(identity, { profileChanged = false, forceRecovery = false } = {}) {
        if (!identity?.valid || stopped) return { status: "unavailable" };
        await ensureRecovery(identity, forceRecovery);
        if (profileChanged && typeof profileAdapter.getSelection === "function" && profileAdapter.getSelection()) {
            const listed = await jobs.list?.(identity);
            if (listed?.status === "valid") {
                for (const job of listed.jobs) {
                    if (job.status === "failed" && ["missing-profile", "unsupported-profile", "manager-disabled",
                        "profile-unavailable", "unsupported-host-api"].includes(job.lastErrorCode)) await jobs.requeue?.(identity, job.jobId);
                }
            }
        }
        const currentPump = pumps.get(identity.storageKey);
        if (currentPump) await currentPump;
        return pump(identity);
    }

    function profileChanged(identity) {
        return wake(identity, { profileChanged: true, forceRecovery: true });
    }

    function activate(identity) {
        for (const entry of active.values()) {
            if (entry.identity.storageKey === identity?.storageKey) continue;
            entry.controller.abort("chat-changed");
        }
        return wake(identity, { forceRecovery: true });
    }

    async function cancel(identity, jobId) {
        const entry = active.get(jobId);
        if (!entry || entry.identity.storageKey !== identity?.storageKey) return false;
        entry.controller.abort("cancelled");
        try { await jobs.cancel(identity, jobId, "cancelled"); } catch { report("storage-error", identity); }
        return true;
    }

    function cancelObsolete(identity, fingerprint) {
        for (const entry of active.values()) {
            if (entry.identity.storageKey === identity?.storageKey && entry.job.sourceFingerprint !== fingerprint) {
                entry.controller.abort("source-changed");
            }
        }
    }

    async function getStatus(identity) {
        if (!identity?.valid) return { state: "identity-unavailable", progress: null, error: null };
        if (stopped) return { state: "cancelled", progress: null, error: null };
        if (typeof profileAdapter.getSelection === "function" && !profileAdapter.getSelection()) {
            return { state: "waiting-for-profile", progress: null, error: null };
        }
        const activeJobs = [...active.values()].filter(entry => entry.identity.storageKey === identity.storageKey);
        if (activeJobs.length > 0) {
            const job = activeJobs[0].job;
            return { state: "extracting-chunks", progress: { jobId: job.jobId, attempts: job.attempts, sourceFingerprint: job.sourceFingerprint }, error: null };
        }
        if (retryTimers.has(identity.storageKey)) return { state: "retry-scheduled", progress: null, error: null };
        if (pumps.has(identity.storageKey)) return { state: "queued", progress: null, error: null };
        return { state: "idle", progress: null, error: null };
    }

    async function flush() {
        while (pumps.size || active.size) {
            const tasks = [...pumps.values(), ...[...active.values()].map(entry => entry.task).filter(Boolean)];
            if (!tasks.length) break;
            await Promise.allSettled(tasks);
        }
    }

    function stop() {
        stopped = true;
        for (const entry of active.values()) entry.controller.abort("worker-stopped");
        for (const timer of retryTimers.values()) clearTimeout(timer);
        retryTimers.clear();
    }

    return Object.freeze({ wake, activate, profileChanged, cancel, cancelObsolete, flush, stop, getStatus });
}
