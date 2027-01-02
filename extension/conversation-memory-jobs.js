import { ensureFictionLabDatabaseSchema, FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION } from "./storage-schema.js";

const ACTIVE = new Set(["pending", "running", "retry_wait", "ready_to_publish"]);
const TERMINAL = new Set(["completed", "failed", "cancelled", "stale"]);
const ERROR_CODES = new Set([
    "provider-error", "timeout", "rate-limited", "network-error", "invalid-response",
    "unsupported-profile", "missing-profile", "manager-disabled", "profile-unavailable",
    "unsupported-host-api", "source-changed", "storage-error", "cancelled", "unknown",
    "provider-server-error", "authentication-failed", "authorization-failed", "invalid-request",
    "unsupported-model", "unknown-provider-error", "post-response-validation-error",
    "provider-aborted"
]);

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
    });
}

function transactionDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error || new Error("Memory job transaction failed."));
    });
}

function validIdentity(identity) {
    return Boolean(identity?.valid && typeof identity.storageKey === "string" && identity.storageKey &&
        typeof identity.scopeKey === "string" && typeof identity.chatId === "string" &&
        typeof identity.branchId === "string");
}

function identityFields(identity) {
    return {
        storageKey: identity.storageKey, scopeKey: identity.scopeKey,
        scopeKind: identity.scopeKind, scopeId: identity.scopeId,
        chatId: identity.chatId, branchId: identity.branchId
    };
}

function validJob(job, identity) {
    return Boolean(job && typeof job === "object" && !Array.isArray(job) &&
        job.storageKey === identity.storageKey && job.scopeKey === identity.scopeKey &&
        job.scopeKind === identity.scopeKind && job.scopeId === identity.scopeId &&
        job.chatId === identity.chatId && job.branchId === identity.branchId &&
        typeof job.jobId === "string" && typeof job.sourceFingerprint === "string" &&
        job.sourceFingerprint.length > 0 && typeof job.pipelineVersion === "string" &&
        ["extract", "summarize"].includes(job.kind) &&
        ["pending", "running", "retry_wait", "ready_to_publish", "completed", "failed", "cancelled", "stale"].includes(job.status) &&
        Number.isSafeInteger(job.attempts) && job.attempts >= 0 &&
        Number.isSafeInteger(job.maxAttempts) && job.maxAttempts >= 1 &&
        typeof job.createdAt === "string" && Number.isFinite(Date.parse(job.createdAt)) &&
        typeof job.updatedAt === "string" && Number.isFinite(Date.parse(job.updatedAt)) &&
        (job.lastErrorMessage === undefined || job.lastErrorMessage === null ||
            (typeof job.lastErrorMessage === "string" && job.lastErrorMessage.length <= 220)) &&
        (job.status !== "retry_wait" || Number.isFinite(Date.parse(job.nextRunAt))) &&
        (job.status !== "running" || (typeof job.leaseToken === "string" && typeof job.leaseUntil === "string" &&
            Number.isFinite(Date.parse(job.leaseUntil)) && typeof job.leaseOwner === "string")));
}

function createToken() {
    if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
    return "flm-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
}

function deterministicJitter(jobId, ratio) {
    let hash = 2166136261;
    for (let index = 0; index < jobId.length; index++) {
        hash ^= jobId.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    const unit = (hash >>> 0) / 0xffffffff;
    return 1 - ratio + unit * ratio * 2;
}

function normalizeErrorCode(value) {
    const code = String(value || "unknown").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 80);
    return ERROR_CODES.has(code) ? code : "unknown";
}

function sanitizeDiagnosticMessage(value) {
    if (typeof value !== "string") return null;
    let message = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");
    message = message.replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
        .replace(/Authorization\s*:\s*\S+/gi, "Authorization: [redacted]")
        .replace(/(?:sk-or-v1-|gsk-|sk-)[A-Za-z0-9_-]{16,}/g, "[redacted]")
        .replace(/AIza[A-Za-z0-9_-]{20,}/g, "[redacted]")
        .replace(/\b(api[_-]?key|apikey|access[_-]?token|secret|token|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
        .replace(/[?&](api_key|apikey|access_token|secret|token|password)=[^&\s]+/gi, "$1=[redacted]")
        .trim();
    if (!message) return null;
    return message.length > 220 ? message.slice(0, 219).replace(/\s+$/, "") + "…" : message;
}

function jobKey(identity, kind, sourceFingerprint, pipelineVersion) {
    return JSON.stringify([identity.storageKey, kind, pipelineVersion, sourceFingerprint]);
}

/**
 * Durable, privacy-minimal generation queue. Job records contain identifiers,
 * source fingerprints, state and a bounded sanitized diagnostic message only:
 * never prompts, chat text, raw provider output, credentials or endpoint URLs.
 *
 * Claims use IndexedDB readwrite transactions and lease tokens so two tabs
 * cannot own the same job concurrently and an expired worker cannot publish
 * after cancellation or reclamation.
 */
export function createConversationMemoryJobStore(options = {}) {
    const indexedDb = Object.hasOwn(options, "indexedDB") ? options.indexedDB : globalThis.indexedDB;
    const now = options.now || (() => new Date().toISOString());
    let databasePromise;

    function openDatabase() {
        if (!indexedDb) return Promise.reject(Object.assign(new Error("IndexedDB is unavailable."), { code: "unavailable" }));
        if (!databasePromise) {
            databasePromise = new Promise((resolve, reject) => {
                let request, wasBlocked = false;
                try { request = indexedDb.open(FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION); }
                catch (error) { reject(error); return; }
                request.onupgradeneeded = () => ensureFictionLabDatabaseSchema(request.result, request.transaction);
                request.onerror = () => reject(request.error || new Error("Could not open memory job storage."));
                request.onblocked = () => {
                    wasBlocked = true;
                    reject(Object.assign(new Error("Memory job storage upgrade is blocked."), { code: "blocked" }));
                };
                request.onsuccess = () => {
                    const db = request.result;
                    if (wasBlocked) { db.close(); return; }
                    db.onversionchange = () => { db.close(); databasePromise = null; };
                    resolve(db);
                };
            }).catch(error => { databasePromise = null; throw error; });
        }
        return databasePromise;
    }

    async function list(identity) {
        if (!validIdentity(identity)) return { status: "identity-unavailable", jobs: [] };
        try {
            const db = await openDatabase();
            const tx = db.transaction("conversationMemoryJobs", "readonly");
            const done = transactionDone(tx);
            const request = tx.objectStore("conversationMemoryJobs").index("byStorageKey").getAll(identity.storageKey);
            const [records] = await Promise.all([requestResult(request), done]);
            if (records.some(record => !validJob(record, identity))) {
                return { status: "corrupt", jobs: [], error: "A memory job failed identity or schema validation." };
            }
            return { status: "valid", jobs: records.map(record => structuredClone(record))
                .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))) };
        } catch (error) {
            return { status: error?.code || "unavailable", jobs: [], error: error?.message || String(error) };
        }
    }

    async function enqueue(identity, { kind = "extract", sourceFingerprint, pipelineVersion = "1", maxAttempts = 5, force = false } = {}) {
        if (!validIdentity(identity)) throw Object.assign(new Error("A valid chat identity is required."), { code: "identity-unavailable" });
        if (!["extract", "summarize"].includes(kind) || typeof sourceFingerprint !== "string" ||
            !sourceFingerprint.trim() || typeof pipelineVersion !== "string" || !pipelineVersion.trim() ||
            !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) {
            throw Object.assign(new Error("Invalid memory job parameters."), { code: "invalid-job" });
        }
        const timestamp = now();
        const jobId = jobKey(identity, kind, sourceFingerprint, pipelineVersion);
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryJobs", "readwrite");
        const done = transactionDone(tx);
        const store = tx.objectStore("conversationMemoryJobs");
        const request = store.get(jobId);
        let result;
        request.onsuccess = () => {
            const existing = request.result;
            if (existing) {
                if (!validJob(existing, identity)) {
                    try { tx.abort(); } catch {}
                    return;
                }
                // Active (non-terminal) work for this fingerprint is never duplicated:
    // a concurrent manual or automatic request reuses the in-flight job.
                if (ACTIVE.has(existing.status)) {
                    result = { status: "deduplicated", job: structuredClone(existing) };
                    return;
                }
                // A forced manual regeneration may replace a terminal record for the
                // same source fingerprint so unchanged sources can be re-extracted.
                if (force === true && TERMINAL.has(existing.status)) {
                    try { store.delete(jobId); } catch {}
                } else {
                    result = { status: "deduplicated", job: structuredClone(existing) };
                    return;
                }
            }
            const job = {
                ...identityFields(identity), jobId, kind, sourceFingerprint, pipelineVersion,
                status: "pending", attempts: 0, maxAttempts, nextRunAt: timestamp,
                leaseToken: null, leaseUntil: null, lastErrorCode: null, lastErrorMessage: null,
                createdAt: timestamp, updatedAt: timestamp, completedAt: null
            };
            store.put(job);
            result = { status: "queued", job: structuredClone(job) };
        };
        await done;
        if (!result) throw Object.assign(new Error("Memory job enqueue failed."), { code: "corrupt-job" });
        return result;
    }

    async function claimNext(identity, { owner = "worker", leaseMs = 120000, kind = null, pipelineVersion = null } = {}) {
        if (!validIdentity(identity)) return { status: "identity-unavailable", job: null };
        if (typeof owner !== "string" || !owner.trim() || owner.length > 80 || /[\r\n]/.test(owner) ||
            !Number.isFinite(leaseMs) || leaseMs < 1000 || leaseMs > 3600000) {
            throw Object.assign(new Error("Invalid memory job lease parameters."), { code: "invalid-lease" });
        }
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryJobs", "readwrite");
        const done = transactionDone(tx);
        const request = tx.objectStore("conversationMemoryJobs").index("byStorageKey").getAll(identity.storageKey);
        let result = { status: "empty", job: null };
        request.onsuccess = () => {
            const timestamp = now();
            const currentTime = Date.parse(timestamp);
            const records = request.result || [];
            if (records.some(record => !validJob(record, identity))) {
                try { tx.abort(); } catch {}
                return;
            }
            const eligible = records.filter(job =>
                (!kind || job.kind === kind) && (!pipelineVersion || job.pipelineVersion === pipelineVersion) &&
                ((job.status === "pending" || job.status === "ready_to_publish" ||
                    (job.status === "retry_wait" && Date.parse(job.nextRunAt) <= currentTime)) ||
                (job.status === "running" && Date.parse(job.leaseUntil) <= currentTime))
            ).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
            if (!eligible.length) return;
            const job = structuredClone(eligible[0]);
            if (job.attempts >= job.maxAttempts) {
                job.status = "failed";
                job.lastErrorCode ||= "unknown";
                job.leaseToken = null;
                job.leaseUntil = null;
                job.updatedAt = timestamp;
                tx.objectStore("conversationMemoryJobs").put(job);
                result = { status: "exhausted", job };
                return;
            }
            job.status = "running";
            job.attempts++;
            job.leaseOwner = owner;
            job.leaseToken = createToken();
            job.leaseUntil = new Date(currentTime + leaseMs).toISOString();
            job.updatedAt = timestamp;
            tx.objectStore("conversationMemoryJobs").put(job);
            result = { status: "claimed", job };
        };
        await done;
        return result;
    }

    async function updateOwned(identity, jobId, leaseToken, updater) {
        if (!validIdentity(identity) || typeof jobId !== "string" || typeof leaseToken !== "string" || !leaseToken) {
            return { status: "invalid-request", job: null };
        }
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryJobs", "readwrite");
        const done = transactionDone(tx);
        const store = tx.objectStore("conversationMemoryJobs");
        const request = store.get(jobId);
        let result = { status: "missing-or-stale", job: null };
        request.onsuccess = () => {
            const current = request.result;
            if (!current || !validJob(current, identity) || current.status !== "running" || current.leaseToken !== leaseToken ||
                Date.parse(current.leaseUntil) <= Date.parse(now())) return;
            const next = updater(structuredClone(current));
            store.put(next);
            result = { status: "updated", job: structuredClone(next) };
        };
        await done;
        return result;
    }

    async function ownsLease(identity, jobId, leaseToken) {
        if (!validIdentity(identity) || typeof jobId !== "string" || typeof leaseToken !== "string" || !leaseToken) return false;
        try {
            const db = await openDatabase();
            const tx = db.transaction("conversationMemoryJobs", "readonly");
            const done = transactionDone(tx);
            const request = tx.objectStore("conversationMemoryJobs").get(jobId);
            const [current] = await Promise.all([requestResult(request), done]);
            return Boolean(current && validJob(current, identity) && current.status === "running" &&
                current.leaseToken === leaseToken && Date.parse(current.leaseUntil) > Date.parse(now()));
        } catch { return false; }
    }

    async function renew(identity, jobId, leaseToken, leaseMs = 120000) {
        if (!Number.isFinite(leaseMs) || leaseMs < 1000 || leaseMs > 3600000) {
            throw Object.assign(new Error("Invalid memory job lease duration."), { code: "invalid-lease" });
        }
        return updateOwned(identity, jobId, leaseToken, job => ({
            ...job, leaseUntil: new Date(Date.parse(now()) + leaseMs).toISOString(), updatedAt: now()
        }));
    }

    async function complete(identity, jobId, leaseToken) {
        return updateOwned(identity, jobId, leaseToken, job => ({
            ...job, status: "completed", leaseToken: null, leaseUntil: null, leaseOwner: null,
            lastErrorCode: null, lastErrorMessage: null, completedAt: now(), updatedAt: now()
        }));
    }

    async function fail(identity, jobId, leaseToken, errorCode, {
        retryable = true, baseDelayMs = 5000, maxDelayMs = 300000, jitterRatio = 0.2,
        diagnosticMessage = null
    } = {}) {
        if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0 || !Number.isFinite(maxDelayMs) ||
            maxDelayMs < baseDelayMs || !Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 0.5) {
            throw Object.assign(new Error("Invalid memory retry policy."), { code: "invalid-retry-policy" });
        }
        return updateOwned(identity, jobId, leaseToken, job => {
            const timestamp = now(), code = normalizeErrorCode(errorCode);
            const shouldRetry = retryable === true && job.attempts < job.maxAttempts && code !== "cancelled";
            const exponent = Math.min(20, Math.max(0, job.attempts - 1));
            const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** exponent) * deterministicJitter(job.jobId, jitterRatio));
            return {
                ...job, status: shouldRetry ? "retry_wait" : "failed",
                nextRunAt: shouldRetry ? new Date(Date.parse(timestamp) + delay).toISOString() : job.nextRunAt,
                leaseToken: null, leaseUntil: null, leaseOwner: null,
                lastErrorCode: code, lastErrorMessage: sanitizeDiagnosticMessage(diagnosticMessage),
                updatedAt: timestamp
            };
        });
    }

    async function cancel(identity, jobId, reason = "cancelled") {
        if (!validIdentity(identity) || typeof jobId !== "string") return { status: "invalid-request", job: null };
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryJobs", "readwrite");
        const done = transactionDone(tx);
        const store = tx.objectStore("conversationMemoryJobs");
        const request = store.get(jobId);
        let result = { status: "missing", job: null };
        request.onsuccess = () => {
            const current = request.result;
            if (!current || !validJob(current, identity)) return;
            if (TERMINAL.has(current.status)) {
                result = { status: "already-terminal", job: structuredClone(current) };
                return;
            }
            const next = {
                ...current, status: "cancelled", leaseToken: null, leaseUntil: null, leaseOwner: null,
                lastErrorCode: normalizeErrorCode(reason), updatedAt: now()
            };
            store.put(next);
            result = { status: "cancelled", job: structuredClone(next) };
        };
        await done;
        return result;
    }

    async function invalidate(identity, currentFingerprint) {
        if (!validIdentity(identity) || typeof currentFingerprint !== "string") {
            return { status: "invalid-request", invalidated: 0 };
        }
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryJobs", "readwrite");
        const done = transactionDone(tx);
        const request = tx.objectStore("conversationMemoryJobs").index("byStorageKey").getAll(identity.storageKey);
        let invalidated = 0;
        request.onsuccess = () => {
            for (const current of request.result || []) {
                if (!validJob(current, identity) || !ACTIVE.has(current.status) || current.sourceFingerprint === currentFingerprint) continue;
                tx.objectStore("conversationMemoryJobs").put({
                    ...current, status: "stale", leaseToken: null, leaseUntil: null, leaseOwner: null,
                    lastErrorCode: "source-changed", updatedAt: now()
                });
                invalidated++;
            }
        };
        await done;
        return { status: "invalidated", invalidated };
    }

    async function invalidateObsoletePipelines(identity, pipelineVersion, kind = "extract") {
        if (!validIdentity(identity) || typeof pipelineVersion !== "string" || !pipelineVersion ||
            !["extract", "summarize"].includes(kind)) return { status: "invalid-request", invalidated: 0 };
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryJobs", "readwrite");
        const done = transactionDone(tx);
        const store = tx.objectStore("conversationMemoryJobs");
        const request = store.index("byStorageKey").getAll(identity.storageKey);
        let invalidated = 0, failure = null;
        request.onsuccess = () => {
            const records = request.result || [];
            if (records.some(record => !validJob(record, identity))) {
                failure = Object.assign(new Error("Memory job record is corrupt during pipeline migration."), { code: "corrupt-job" });
                try { tx.abort(); } catch {}
                return;
            }
            const timestamp = now();
            for (const job of records) {
                if (!ACTIVE.has(job.status) || job.kind !== kind || job.pipelineVersion === pipelineVersion) continue;
                store.put({ ...job, status: "stale", leaseToken: null, leaseUntil: null, leaseOwner: null,
                    nextRunAt: null, lastErrorCode: "source-changed", completedAt: timestamp, updatedAt: timestamp });
                invalidated++;
            }
        };
        request.onerror = () => {
            failure = Object.assign(new Error("Memory pipeline migration read failed."), { code: "storage-error" });
            try { tx.abort(); } catch {}
        };
        await done;
        if (failure) throw failure;
        return { status: "invalidated", invalidated };
    }

    async function recoverExpired(identity) {
        if (!validIdentity(identity)) return { status: "identity-unavailable", recovered: 0 };
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryJobs", "readwrite");
        const done = transactionDone(tx);
        const request = tx.objectStore("conversationMemoryJobs").index("byStorageKey").getAll(identity.storageKey);
        let recovered = 0;
        request.onsuccess = () => {
            const timestamp = now(), currentTime = Date.parse(timestamp);
            for (const current of request.result || []) {
                if (!validJob(current, identity) || current.status !== "running" || Date.parse(current.leaseUntil) > currentTime) continue;
                const exhausted = current.attempts >= current.maxAttempts;
                tx.objectStore("conversationMemoryJobs").put({
                    ...current, status: exhausted ? "failed" : "retry_wait",
                    nextRunAt: timestamp, leaseToken: null, leaseUntil: null, leaseOwner: null,
                    lastErrorCode: "unknown", updatedAt: timestamp
                });
                recovered++;
            }
        };
        await done;
        return { status: "recovered", recovered };
    }

    async function requeue(identity, jobId) {
        if (!validIdentity(identity) || typeof jobId !== "string") return { status: "invalid-request", job: null };
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryJobs", "readwrite");
        const done = transactionDone(tx);
        const store = tx.objectStore("conversationMemoryJobs");
        const request = store.get(jobId);
        let result = { status: "missing", job: null };
        request.onsuccess = () => {
            const current = request.result;
            if (!current || !validJob(current, identity)) return;
            if (current.status !== "failed" && current.status !== "cancelled") {
                result = { status: "not-retryable", job: structuredClone(current) };
                return;
            }
            const next = { ...current, status: "pending", attempts: 0, nextRunAt: now(),
                leaseToken: null, leaseUntil: null, leaseOwner: null, lastErrorCode: null, lastErrorMessage: null,
                completedAt: null, updatedAt: now() };
            store.put(next);
            result = { status: "requeued", job: structuredClone(next) };
        };
        await done;
        return result;
    }

    return Object.freeze({ enqueue, list, claimNext, ownsLease, renew, complete, fail, cancel, invalidate, invalidateObsoletePipelines, recoverExpired, requeue });
}
