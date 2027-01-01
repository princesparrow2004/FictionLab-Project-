import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { createConversationMemoryStore } from "../conversation-memory-store.js";
import { createConversationMemoryJobStore } from "../conversation-memory-jobs.js";
import { createConversationMemoryChunkStore } from "../conversation-memory-chunk-store.js";
import { planConversationMemoryChunks } from "../conversation-memory-chunk-planner.js";
import { collectConversationSources, createEmptyConversationMemory, resolveConversationMemoryIdentity } from "../conversation-memory.js";
import { sha256Hex } from "../runtime-contract.js";
import { validateProposedKnowledgeRecords, validateKnowledgeChunkRecords } from "../conversation-memory-knowledge.js";
import { validateStructuredMemoryClaims } from "../conversation-memory-structured.js";
import { createMemoryProfileAdapter } from "../conversation-memory-profile.js";
import { createConversationMemoryChunkWorker, MEMORY_CHUNK_PIPELINE_VERSION } from "../conversation-memory-chunk-worker.js";

const PIPELINE = "r4b-chunk-2";

function transactionDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = tx.onerror = () => reject(tx.error || new Error("test transaction failed"));
    });
}

async function makeHarness(options = {}) {
    const indexedDB = new IDBFactory();
    let clock = Date.parse("2026-12-30T00:00:00.000Z");
    const now = () => new Date(clock).toISOString();
    const context = {
        chatId: "publication-chat", characterId: 0,
        characters: options.crossChunkAcquisition ? [{ avatar: "mira.png", name: "Mira" }] : [{ avatar: "publication.png" }],
        chatMetadata: { integrity: "publication-branch" },
        chat: [{
            mes: options.text || ("Mira promised to return the silver key tomorrow. ").repeat(100),
            is_user: true, extra: { fictionlabMemorySourceId: "publication-source-1" }
        }]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const captured = await collectConversationSources(context.chat, identity,
        options.crossChunkAcquisition ? { characters: context.characters, characterId: context.characterId } : undefined);
    const memory = createConversationMemoryStore({ indexedDB, now });
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const chunks = createConversationMemoryChunkStore({ indexedDB, now });
    const initial = createEmptyConversationMemory(identity);
    initial.sourceFingerprint = captured.sourceFingerprint;
    if (options.manualClaim !== false) {
        initial.claims.push({
            id: "manual-claim", kind: "decision", text: "The user manually retained this decision.",
            groundingStatus: "manual", supportGroups: [[{
                messageId: captured.sources[0].messageId, sourceHash: captured.sources[0].sourceHash,
                chatId: identity.chatId, branchId: identity.branchId
            }]]
        });
    }
    await memory.write(identity, initial, 0);
    if (options.tombstoneFirst) {
        const claimHash = await sha256Hex(JSON.stringify({ text: "extracted fact for chunk 0" }));
        const db = await chunks.openDatabase();
        const tx = db.transaction("memoryErasureLedger", "readwrite");
        tx.objectStore("memoryErasureLedger").put({
            storageKey: identity.storageKey, scopeKey: identity.scopeKey,
            scopeKind: identity.scopeKind, scopeId: identity.scopeId,
            chatId: identity.chatId, branchId: identity.branchId,
            schemaVersion: 1, revision: 1,
            tombstones: [{ claimHash, sourceHashes: [], evidenceHashes: [] }],
            updatedAt: now()
        });
        await transactionDone(tx);
    }
    const memoryRead = await memory.read(identity);
    const ledgerRead = await memory.readLedger(identity);
    await jobs.enqueue(identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint, pipelineVersion: PIPELINE
    });
    const claimed = await jobs.claimNext(identity, { owner: "publication-test", leaseMs: 12000, kind: "extract", pipelineVersion: PIPELINE });
    assert.equal(claimed.status, "claimed");
    const planned = await planConversationMemoryChunks(captured.sources, identity, captured.sourceFingerprint, {
        maxPromptCharacters: options.maxPromptCharacters || 1800
    });
    const created = await chunks.createGeneration(identity, claimed.job, planned.manifest, {
        baseMemoryRevision: memoryRead.record.revision,
        baseErasureLedgerRevision: ledgerRead.record.revision
    });
    assert.equal(created.status, "created");
    const sourceTexts = new Map(captured.sources.map(source => [source.messageId, {
        text: source.text, role: source.role, speaker: source.speaker,
        speakerId: source.speakerId ?? null, speakerStatus: source.speakerStatus || "unresolved-host-identity",
        recipientId: source.recipientId ?? null, characterRegistry: source.characterRegistry || [],
        characterRegistryTrusted: source.characterRegistryTrusted === true
    }]));
    const knowledgeSources = captured.sources.map((source, index) => ({
        ...source, ...sourceTexts.get(source.messageId), sourceOrdinal: index, text: source.text
    }));
    let firstAcquisitionQuote = null;
    for (const plannedChunk of planned.chunks) {
        const next = await chunks.claimChunk(identity, claimed.job, created.generation.generationId, {
            owner: "publication-chunk-test", leaseMs: 12000
        });
        assert.equal(next.status, "claimed");
        const range = next.chunk.ownedRanges[0];
        const source = captured.sources.find(item => item.messageId === range.messageId);
        let quote;
        if (options.crossChunkAcquisition) {
            const match = source.text.indexOf("Mira opened vault segment ", range.start);
            assert.ok(match >= range.start && match < range.end, "each test chunk must own a unique Mira evidence anchor");
            const end = Math.min(range.end, match + 34);
            quote = source.text.slice(match, end);
        } else {
            quote = source.text.slice(range.start, Math.min(range.end, range.start + 12));
        }
        const evidenceRef = {
            messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: identity.chatId, branchId: identity.branchId,
            start: options.crossChunkAcquisition ? source.text.indexOf(quote, range.start) : range.start,
            end: (options.crossChunkAcquisition ? source.text.indexOf(quote, range.start) : range.start) + quote.length,
            sourceOrdinal: 0, sourceRole: source.role,
            sourceSpeaker: source.speaker || "",
            sourceSpeakerId: source.speakerId ?? null,
            sourceSpeakerStatus: source.speakerStatus || "unresolved-host-identity",
            recipientId: null, evidenceQuote: quote
        };
        const claim = {
            id: options.crossChunkAcquisition ? "event-cross-chunk-publication" :
                (options.duplicateClaimIds ? "duplicate-claim" : "chunk-claim-" + next.chunk.ordinal),
            kind: options.crossChunkAcquisition ? "event" : "fact",
            text: options.crossChunkAcquisition ? "Mira opened the vault." :
                (options.contradictory && next.chunk.ordinal < 2
                    ? (next.chunk.ordinal === 0 ? "Mira returned the key." : "Mira did not return the key.")
                    : (options.sharedSemanticClaim ? "Mira returned the key." : "Extracted fact for chunk " + next.chunk.ordinal)),
            supportGroups: [[evidenceRef]]
        };
        let knowledge = { observations: [], disclosures: [], transitions: [] };
        if (options.crossChunkAcquisition && next.chunk.ordinal === 0) {
            firstAcquisitionQuote = quote;
            const checked = await validateProposedKnowledgeRecords({
                observations: [{
                    claimId: claim.id, characterCandidate: "Mira", mode: "saw",
                    scope: "Mira opened vault", limitations: [],
                    supportGroups: [[{ messageId: source.messageId, evidenceQuote: quote }]]
                }],
                disclosures: [], knowledgeTransitions: []
            }, [claim], identity, knowledgeSources, next.chunk.ownedRanges);
            assert.equal(checked.rejected.length, 0, JSON.stringify(checked.rejected));
            assert.equal(checked.accepted.observations.length, 1);
            knowledge = checked.accepted;
        } else if (options.crossChunkAcquisition && next.chunk.ordinal === 1) {
            assert.ok(firstAcquisitionQuote, "the earlier acquisition candidate must be created before the later transition");
            const checked = await validateProposedKnowledgeRecords({
                observations: [], disclosures: [],
                knowledgeTransitions: [{
                    claimId: claim.id, state: "believes", characterCandidate: "Mira",
                    acquisition: {
                        kind: "observation", characterCandidate: "Mira",
                        supportGroups: [[{ messageId: source.messageId, evidenceQuote: firstAcquisitionQuote }]]
                    },
                    supportGroups: [[{ messageId: source.messageId, evidenceQuote: quote }]]
                }]
            }, [claim], identity, knowledgeSources, next.chunk.ownedRanges);
            assert.equal(checked.rejected.length, 0);
            assert.equal(checked.accepted.transitions.length, 1);
            knowledge = checked.accepted;
        }
        if (options.crossChunkAcquisition) {
            const durableClaim = structuredClone(claim);
            durableClaim.groundingStatus = "verified";
            for (const group of durableClaim.supportGroups) for (const ref of group) {
                ref.evidenceHash = await sha256Hex(ref.evidenceQuote.normalize("NFKC").trim().replace(/\\s+/g, " ").toLowerCase());
                ref.ownerChunkId = next.chunk.chunkId;
            }
            const durableCheck = validateKnowledgeChunkRecords(knowledge, [durableClaim], identity,
                knowledgeSources, next.chunk.ownedRanges);
            assert.equal(durableCheck.valid, true, JSON.stringify(durableCheck.errors));
        }
        const written = await chunks.writeChunkResult(identity, claimed.job, created.generation.generationId,
            next.chunk.chunkId, next.chunk.leaseToken, [claim], sourceTexts, knowledge);
        assert.equal(written.status, "updated");
    }
    return {
        indexedDB, identity, context, captured, memory, jobs, chunks, claimed: claimed.job,
        generation: created.generation, planned, sourceTexts, now,
        advance: ms => { clock += ms; }
    };
}

async function publish(h, lease = h.claimed, overrides = {}) {
    return h.chunks.publishGeneration(h.identity, lease, h.generation.generationId, {
        pipelineVersion: overrides.pipelineVersion || PIPELINE,
        sourceFingerprint: overrides.sourceFingerprint || h.captured.sourceFingerprint,
        sourceTexts: h.sourceTexts
    });
}

async function readRaw(h, storeName, key) {
    const db = await h.chunks.openDatabase();
    const tx = db.transaction(storeName, "readonly");
    const done = transactionDone(tx);
    const request = tx.objectStore(storeName).get(key);
    const value = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    await done;
    return value;
}


test("generation initialization rejects fabricated reused ranges absent from committed coverage", async () => {
    const h = await makeHarness({ manualClaim: false });
    await h.jobs.enqueue(h.identity, {
        kind: "extract", sourceFingerprint: h.captured.sourceFingerprint, pipelineVersion: PIPELINE + "-coverage-check"
    });
    const parent = await h.jobs.claimNext(h.identity, {
        owner: "coverage-check", leaseMs: 12000, kind: "extract", pipelineVersion: PIPELINE + "-coverage-check"
    });
    assert.equal(parent.status, "claimed");
    const fakeCoverage = h.planned.manifest.chunks.flatMap(chunk => chunk.ownedRanges).map(range => ({
        ...range, schemaHash: h.planned.manifest.schemaHash, plannerVersion: h.planned.manifest.plannerVersion
    }));
    const reused = await planConversationMemoryChunks(h.captured.sources, h.identity, h.captured.sourceFingerprint, {
        maxPromptCharacters: 1800, reusedRanges: fakeCoverage
    });
    assert.equal(reused.chunks.length, 0);
    await assert.rejects(h.chunks.createGeneration(h.identity, parent.job, reused.manifest, {
        baseMemoryRevision: 1, baseErasureLedgerRevision: 0
    }), error => error.code === "stale-extraction-coverage");
});

test("completion barrier resolves an earlier observation into a later cross-chunk transition", async () => {
    const text = Array.from({ length: 120 }, (_, index) =>
        "Mira opened vault segment " + String(index).padStart(3, "0") +
        "; Mira still remembers the silver key and the eastern passage. ").join("");
    const h = await makeHarness({
        manualClaim: false, text, crossChunkAcquisition: true, maxPromptCharacters: 8000
    });
    assert.equal(h.planned.chunks.length, 2,
        "this fixture intentionally spans exactly two owner chunks");
    const result = await publish(h);
    assert.equal(result.status, "published");
    const saved = await h.memory.read(h.identity);
    assert.equal(saved.status, "valid");
    const plane = saved.record.memory.knowledgePlane;
    assert.equal(plane.observations.length, 1);
    assert.equal(plane.transitions.length, 1);
    assert.deepEqual(plane.transitions[0].acquisition, {
        kind: "observation", recordId: plane.observations[0].id
    });
    assert.equal(plane.transitions[0].state, "believes");
    assert.equal(Object.hasOwn(plane.transitions[0], "acquisitionDescriptor"), false);
    const generation = await h.chunks.getGeneration(h.identity, h.generation.generationId);
    assert.equal(generation.generation.status, "completed");
});

test("completion barrier atomically publishes every chunk and scrubs intermediate claims", async () => {
    const h = await makeHarness();
    assert.ok(h.planned.chunks.length > 1);
    const result = await publish(h);
    assert.equal(result.status, "published");
    const saved = await h.memory.read(h.identity);
    assert.equal(saved.status, "valid");
    assert.equal(saved.record.revision, 2);
    assert.ok(saved.record.memory.claims.some(claim => claim.id === "manual-claim"));
    assert.equal(saved.record.memory.claims.filter(claim => claim.id.startsWith("chunk-claim-")).length, h.planned.chunks.length);
    const generation = await h.chunks.getGeneration(h.identity, h.generation.generationId);
    const children = await h.chunks.listChunks(h.identity, h.generation.generationId);
    const jobs = await h.jobs.list(h.identity);
    assert.equal(generation.generation.status, "completed");
    assert.equal(children.chunks.length, h.planned.chunks.length);
    assert.ok(children.chunks.every(chunk => chunk.status === "completed" && chunk.resultClaims === null));
    assert.equal(jobs.jobs[0].status, "completed");
});

test("missing, duplicate-ordinal and unexpected chunks fail the barrier without changing memory", async () => {
    for (const damage of ["missing", "duplicate-ordinal", "unexpected"]) {
        const h = await makeHarness();
        const db = await h.chunks.openDatabase();
        const tx = db.transaction("conversationMemoryChunks", "readwrite");
        const store = tx.objectStore("conversationMemoryChunks");
        const all = await new Promise((resolve, reject) => {
            const request = store.index("byGeneration").getAll(h.generation.generationId);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        if (damage === "missing") store.delete(all[0].chunkId);
        if (damage === "duplicate-ordinal") store.put({ ...all[1], ordinal: all[0].ordinal });
        if (damage === "unexpected") store.put({ ...all[0], chunkId: h.generation.generationId + ":unexpected" });
        await transactionDone(tx);
        const result = await publish(h);
        assert.equal(result.status, "corrupt-chunk-set", damage);
        assert.equal((await h.memory.read(h.identity)).record.revision, 1);
        assert.equal((await h.jobs.list(h.identity)).jobs[0].status, "running");
    }
});

test("corrupt manifest and corrupt persisted evidence fail closed", async () => {
    const h = await makeHarness();
    const db = await h.chunks.openDatabase();
    const tx = db.transaction("conversationMemoryGenerations", "readwrite");
    const store = tx.objectStore("conversationMemoryGenerations");
    const generation = await new Promise((resolve, reject) => {
        const request = store.get(h.generation.generationId);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    store.put({ ...generation, manifestHash: "0".repeat(64) });
    await transactionDone(tx);
    assert.equal((await publish(h)).status, "corrupt");
    assert.equal((await h.memory.read(h.identity)).record.revision, 1);

    const second = await makeHarness();
    const db2 = await second.chunks.openDatabase();
    const tx2 = db2.transaction("conversationMemoryChunks", "readwrite");
    const first = await new Promise((resolve, reject) => {
        const request = tx2.objectStore("conversationMemoryChunks").index("byGeneration").getAll(second.generation.generationId);
        request.onsuccess = () => resolve(request.result[0]);
        request.onerror = () => reject(request.error);
    });
    tx2.objectStore("conversationMemoryChunks").put({ ...first, resultClaims: [{ id: "bad" }] });
    await transactionDone(tx2);
    await assert.rejects(() => publish(second));
    assert.equal((await second.memory.read(second.identity)).record.revision, 1);
});

test("memory and erasure-ledger revision changes reject stale publication", async () => {
    const memoryRace = await makeHarness();
    const current = await memoryRace.memory.read(memoryRace.identity);
    await memoryRace.memory.write(memoryRace.identity, current.record.memory, current.record.revision);
    assert.equal((await publish(memoryRace)).status, "memory-revision-conflict");
    assert.equal((await memoryRace.memory.read(memoryRace.identity)).record.revision, 2);

    const ledgerRace = await makeHarness();
    const db = await ledgerRace.chunks.openDatabase();
    const tx = db.transaction("memoryErasureLedger", "readwrite");
    tx.objectStore("memoryErasureLedger").put({
        storageKey: ledgerRace.identity.storageKey, scopeKey: ledgerRace.identity.scopeKey,
        scopeKind: ledgerRace.identity.scopeKind, scopeId: ledgerRace.identity.scopeId,
        chatId: ledgerRace.identity.chatId, branchId: ledgerRace.identity.branchId,
        schemaVersion: 1, revision: 1, tombstones: [], updatedAt: ledgerRace.now()
    });
    await transactionDone(tx);
    assert.equal((await publish(ledgerRace)).status, "erasure-ledger-conflict");
    assert.equal((await ledgerRace.memory.read(ledgerRace.identity)).record.revision, 1);
});

test("cancellation revokes publication authority even when all chunks completed", async () => {
    const h = await makeHarness();
    assert.equal((await h.jobs.cancel(h.identity, h.claimed.jobId)).status, "cancelled");
    assert.equal((await publish(h)).status, "parent-lease-lost");
    assert.equal((await h.memory.read(h.identity)).record.revision, 1);
});

test("an aborted publication transaction rolls back an earlier memory write and preserves retryable chunks", async () => {
    const h = await makeHarness();
    const db = await h.chunks.openDatabase();
    const prototype = Object.getPrototypeOf(db.transaction("conversationMemoryGenerations", "readonly").objectStore("conversationMemoryGenerations"));
    const originalPut = prototype.put;
    prototype.put = function (...args) {
        // publishGeneration queues the memory write first. Fail on the next
        // store write so the transaction must roll that earlier request back.
        if (this.name === "conversationMemoryGenerations") throw new DOMException("injected publication failure", "DataError");
        return originalPut.apply(this, args);
    };
    try {
        await assert.rejects(() => publish(h));
    } finally {
        prototype.put = originalPut;
    }
    assert.equal((await h.memory.read(h.identity)).record.revision, 1);
    assert.equal((await h.jobs.list(h.identity)).jobs[0].status, "running");
    assert.equal((await h.chunks.getGeneration(h.identity, h.generation.generationId)).generation.status, "running");
    const children = await h.chunks.listChunks(h.identity, h.generation.generationId);
    assert.ok(children.chunks.every(chunk => Array.isArray(chunk.resultClaims)));
});

test("concurrent publication attempts commit once and subsequent retry is idempotent", async () => {
    const h = await makeHarness();
    const results = await Promise.all([publish(h), publish(h)]);
    assert.equal(results.filter(item => item.status === "published").length, 1);
    assert.equal(results.filter(item => item.status === "already-published").length, 1);
    assert.equal((await h.memory.read(h.identity)).record.revision, 2);
    assert.ok((await h.chunks.listChunks(h.identity, h.generation.generationId)).chunks.every(chunk => chunk.resultClaims === null));
});

test("expired parent lease can be reclaimed and completed chunks publish after restart", async () => {
    const h = await makeHarness();
    h.advance(13000);
    assert.equal((await h.jobs.recoverExpired(h.identity)).recovered, 1);
    const replacement = await h.jobs.claimNext(h.identity, {
        owner: "replacement-worker", leaseMs: 12000, kind: "extract", pipelineVersion: PIPELINE
    });
    assert.equal(replacement.status, "claimed");
    const result = await publish(h, replacement.job);
    assert.equal(result.status, "published");
    assert.equal((await h.memory.read(h.identity)).record.revision, 2);
});

test("source fingerprint and pipeline mismatches cannot cross the publication barrier", async () => {
    const h = await makeHarness();
    assert.equal((await publish(h, h.claimed, { sourceFingerprint: "changed-source-fingerprint" })).status, "generation-invalid");
    assert.equal((await publish(h, h.claimed, { pipelineVersion: "obsolete-pipeline" })).status, "generation-invalid");
    assert.equal((await h.memory.read(h.identity)).record.revision, 1);
});

test("completed chunks with residual lease authority are rejected", async () => {
    const h = await makeHarness();
    const db = await h.chunks.openDatabase();
    const tx = db.transaction("conversationMemoryChunks", "readwrite");
    const store = tx.objectStore("conversationMemoryChunks");
    const first = await new Promise((resolve, reject) => {
        const request = store.index("byGeneration").getAll(h.generation.generationId);
        request.onsuccess = () => resolve(request.result[0]);
        request.onerror = () => reject(request.error);
    });
    store.put({ ...first, leaseToken: "stale-chunk-token" });
    await transactionDone(tx);
    assert.equal((await publish(h)).status, "completion-barrier-failed");
    assert.equal((await h.memory.read(h.identity)).record.revision, 1);
});

test("authoritative erasure tombstones suppress extracted claims during publication", async () => {
    const h = await makeHarness({ tombstoneFirst: true });
    const result = await publish(h);
    assert.equal(result.status, "published");
    const saved = await h.memory.read(h.identity);
    assert.ok(!saved.record.memory.claims.some(claim => claim.id === "chunk-claim-0"));
    assert.ok(saved.record.memory.claims.some(claim => claim.id === "chunk-claim-1"));
});

test("contradictory supported claims remain separate after atomic publication", async () => {
    const h = await makeHarness({ contradictory: true });
    const result = await publish(h);
    assert.equal(result.status, "published");
    const claims = (await h.memory.read(h.identity)).record.memory.claims;
    assert.ok(claims.some(claim => claim.text === "Mira returned the key."));
    assert.ok(claims.some(claim => claim.text === "Mira did not return the key."));
});


test("cross-chunk evidence is visible only after every independent support chunk passes the barrier", async () => {
    const h = await makeHarness({ duplicateClaimIds: true, sharedSemanticClaim: true, manualClaim: false });
    const firstMemory = await h.memory.read(h.identity);
    assert.equal(firstMemory.record.memory.claims.length, 0);
    const published = await publish(h);
    assert.equal(published.status, "published");
    const after = await h.memory.read(h.identity);
    const merged = after.record.memory.claims.find(item => item.id === "duplicate-claim");
    assert.ok(merged);
    assert.equal(merged.supportGroups.length, 1);
    assert.equal(merged.supportGroups[0].length, h.planned.chunks.length);
    assert.equal(new Set(merged.supportGroups[0].map(ref => ref.ownerChunkId)).size, h.planned.chunks.length);
});

test("duplicate claim IDs across chunks are rejected without partial publication", async () => {
    const h = await makeHarness({ duplicateClaimIds: true });
    assert.equal((await publish(h)).status, "cross-chunk-claim-conflict");
    assert.equal((await h.memory.read(h.identity)).record.revision, 1);
});


test("real profile adapter and chunk worker validate and atomically publish provider knowledge", async t => {
    const indexedDB = new IDBFactory();
    const context = {
        chatId: "provider-worker-chat", characterId: 0,
        characters: [
            { avatar: "mira.png", name: "Mira" },
            { avatar: "celeste.png", name: "Celeste" }
        ],
        chatMetadata: { integrity: "provider-worker-branch" },
        chat: [
            { name: "Mira", mes: "Mira told Celeste the vault is open.", is_user: false,
                extra: { fictionlabMemorySourceId: "provider-worker-source", recipient_character_id: "celeste.png" } },
            { name: "Mira", mes: "Mira says Celeste believes the vault is open.", is_user: false,
                extra: { fictionlabMemorySourceId: "provider-worker-source-later" } },
            { name: "Celeste", mes: "Celeste entered the eastern archive.", is_user: false,
                extra: { fictionlabMemorySourceId: "provider-worker-source-third" } },
            { name: "Mira", mes: "Mira sealed the archive door.", is_user: false,
                extra: { fictionlabMemorySourceId: "provider-worker-source-fourth" } }
        ]
    };
    const identity = resolveConversationMemoryIdentity(context);
    const canonical = async () => (await collectConversationSources(context.chat, identity, context)).sources;
    const memory = createConversationMemoryStore({ indexedDB, getCanonicalSources: canonical });
    const jobs = createConversationMemoryJobStore({ indexedDB });
    const chunks = createConversationMemoryChunkStore({ indexedDB });
    const profile = {
        id: "memory-profile", name: "Memory", api: "openai", model: "gpt-4.1-mini",
        apiMap: { selected: "openai", source: "openai" }
    };
    let providerCalls = 0;
    const hierarchyKinds = [];
    let malformedHierarchyKind = null;
    let malformedHierarchyCalls = 0;
    const runtimeContext = {
        ...context, extensionSettings: { disabledExtensions: [], connectionManager: {}, fictionlab: {} }
    };
    const adapter = createMemoryProfileAdapter({
        getContext: () => runtimeContext,
        setTimer: () => 1,
        clearTimer: () => {},
        loadService: async () => ({
            ConnectionManagerRequestService: {
                getSupportedProfiles: () => [profile],
                getProfile: () => profile,
                validateProfile: value => value.apiMap,
                sendRequest: async (_profileId, prompt) => {
                    providerCalls++;
                    const text = String(prompt);
                    if (text.startsWith("Generate one grounded ")) {
                        const kind = text.slice("Generate one grounded ".length).split(" ", 1)[0];
                        hierarchyKinds.push(kind);
                        const input = JSON.parse(text.slice(text.indexOf("\n") + 1));
                        if (malformedHierarchyKind === kind) {
                            malformedHierarchyCalls++;
                            return { content: JSON.stringify({
                                summary: "Malformed response must not publish.",
                                claimIds: input.expectedClaimIds,
                                sourceRanges: input.sourceRanges,
                                childIds: input.expectedChildIds,
                                chronology: { startOrdinal: 999, endOrdinal: 999 },
                                unresolvedThreads: [], uncertainty: [], speakerAttribution: [],
                                contradictions: [], dialogueReferences: []
                            }) };
                        }
                        return { content: JSON.stringify({
                            summary: kind + " summary grounded in its own provider request.",
                            claimIds: input.expectedClaimIds,
                            sourceRanges: input.sourceRanges,
                            childIds: input.expectedChildIds,
                            chronology: {
                                startOrdinal: Math.min(...input.sourceRanges.map(item => item.sourceOrdinal)),
                                endOrdinal: Math.max(...input.sourceRanges.map(item => item.sourceOrdinal))
                            },
                            unresolvedThreads: [], uncertainty: [], speakerAttribution: [],
                            contradictions: [], dialogueReferences: []
                        }) };
                    }
                                    const sources = context.chat.map(item => [
                        item.extra.fictionlabMemorySourceId, item.mes
                    ]);
                    const claims = sources.map(([messageId, evidenceQuote], index) => ({
                        id: "provider-claim-" + (index + 1),
                        kind: "event",
                        text: [
                            "Mira told Celeste the vault is open.",
                            "Mira reported that Celeste believes the vault is open.",
                            "Celeste entered the eastern archive.",
                            "Mira sealed the archive door.",
                            "The corridor clock chimed once."
                        ][index],
                        reportedSpeaker: index === 2 ? "Celeste" : "Mira",
                        certainty: "reported", polarity: "affirmative",
                        eventTime: null, temporalQualifier: null,
                        sceneKey: "scene-" + (index + 1),
                        chapterKey: "chapter-" + (index + 1),
                        arcKey: "archive-arc",
                        volumeKey: "archive-volume",
                        relation: { type: "none", targetClaimId: null },
                        supportGroups: index === 0 ? [
                            [{ messageId: sources[0][0], evidenceQuote: sources[0][1] }],
                            [{ messageId: sources[1][0], evidenceQuote: sources[1][1] }]
                        ] : [[{ messageId, evidenceQuote }]]
                    }));
                    return { content: JSON.stringify({
                        claims,
                        observations: context.chat.length > 4 ? [] : [{
                            claimId: "provider-claim-1", characterCandidate: "Mira", mode: "participated",
                            scope: "Mira told Celeste the vault is open.", limitations: [],
                            supportGroups: [[{ messageId: sources[0][0], evidenceQuote: sources[0][1] }]]
                        }],
                        disclosures: context.chat.length > 4 ? [] : [{
                            claimId: "provider-claim-1", providerCandidate: "Mira",
                            recipientCandidates: ["Celeste"], channel: "spoken",
                            supportGroups: [[{ messageId: sources[0][0], evidenceQuote: sources[0][1] }]]
                        }],
                        knowledgeTransitions: context.chat.length > 4 ? [] : [{
                            claimId: "provider-claim-1", characterCandidate: "Celeste", state: "believes",
                            acquisition: {
                                kind: "disclosure", characterCandidate: "Celeste",
                                supportGroups: [[{ messageId: sources[0][0], evidenceQuote: sources[0][1] }]]
                            },
                            supportGroups: [[{ messageId: sources[1][0], evidenceQuote: sources[1][1] }]]
                        }]
                    }) };
                }
            }
        })
    });
    await adapter.selectProfile("memory-profile");
    const captured = await collectConversationSources(context.chat, identity, context);
    await jobs.enqueue(identity, {
        kind: "extract", sourceFingerprint: captured.sourceFingerprint,
        pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION
    });
    const workerErrors = [];
    const worker = createConversationMemoryChunkWorker({
        getContext: () => context, store: memory, jobs, chunkStore: chunks,
        profileAdapter: adapter, concurrency: 1, leaseMs: 90000, timeoutMs: 60000,
        onError: (_error, metadata) => workerErrors.push(metadata.code)
    });
    t.after(() => worker.stop());
    await worker.wake(identity);
    await worker.flush();

    assert.deepEqual(workerErrors, []);
    const jobState = await jobs.list(identity);
    const chunkState = await chunks.listChunks(identity, jobState.jobs[0]?.generationId);
    assert.ok(providerCalls >= 7, "the real adapter must dispatch extraction and all scene/chapter/arc/volume hierarchy requests: " + JSON.stringify({ providerCalls, hierarchyKinds, workerErrors, jobs: jobState.jobs, chunks: chunkState }));
    assert.deepEqual([...new Set(hierarchyKinds)].sort(), ["arc", "chapter", "scene", "volume"]);
    assert.equal(hierarchyKinds.filter(kind => kind === "scene").length, 4,
        "the real worker must request each independently grouped scene");
    assert.equal(hierarchyKinds.filter(kind => kind === "chapter").length, 4,
        "the real worker must request each independently grouped chapter");
    const saved = await memory.read(identity);
    assert.equal(saved.status, "valid");
    assert.equal(saved.record.memory.claims.length, 4);
    const summaries = saved.record.memory.summaries;
    for (const kind of ["scene", "chapter", "arc", "volume"]) {
        assert.ok(summaries.some(item => item.kind === kind), "published hierarchy must include " + kind);
    }
    assert.equal(summaries.filter(item => item.kind === "scene").length, 4);
    assert.equal(summaries.filter(item => item.kind === "chapter").length, 4);
    assert.equal(summaries.filter(item => item.kind === "arc").length, 1);
    assert.equal(summaries.filter(item => item.kind === "volume").length, 1);
    const acceptedClaimIds = saved.record.memory.claims.map(item => item.id).sort();
    for (const kind of ["scene", "chapter"]) {
        assert.deepEqual(summaries.filter(item => item.kind === kind).flatMap(item => item.claimIds).sort(), acceptedClaimIds,
            kind + " provider responses must retain only their own validated claim references");
    }
    const arc = summaries.find(item => item.kind === "arc");
    const volume = summaries.find(item => item.kind === "volume");
    assert.ok(summaries.filter(item => item.kind === "chapter").every(item => item.parentId === arc.id),
        "each chapter must be attached to the generated arc node");
    assert.equal(arc.parentId, volume.id, "the generated arc must be attached to its volume node");
    assert.ok(summaries.filter(item => item.kind === "scene").every(item =>
        summaries.some(parent => parent.kind === "chapter" && parent.id === item.parentId)),
        "each scene must be attached to its own generated chapter");
    const plane = saved.record.memory.knowledgePlane;
    assert.equal(plane.observations.length, 1);
    assert.equal(plane.disclosures.length, 1);
    assert.equal(plane.transitions.length, 1);
    assert.equal(plane.observations[0].claimId, saved.record.memory.claims[0].id);
    assert.equal(plane.disclosures[0].claimId, saved.record.memory.claims[0].id);
    assert.equal(plane.transitions[0].claimId, saved.record.memory.claims[0].id,
        "all provider-local claim references must be replaced by the accepted stable claim ID");
    assert.equal(plane.disclosures[0].deliveryStatus, "addressed-only");
    assert.deepEqual(plane.disclosures[0].recipientCharacterIds, ["character:celeste.png"]);
    assert.equal(plane.transitions[0].state, "believes");
    assert.equal(plane.transitions[0].admissionStatus, "source-grounded-review-required");
    assert.deepEqual(plane.transitions[0].acquisition, {
        kind: "disclosure", recordId: plane.disclosures[0].id
    });

    const listed = await jobs.list(identity);
    assert.equal(listed.jobs.length, 1);
    assert.equal(listed.jobs[0].status, "completed");
    const db = await chunks.openDatabase();
    const generationTx = db.transaction("conversationMemoryGenerations", "readonly");
    const generationRows = await new Promise((resolve, reject) => {
        const request = generationTx.objectStore("conversationMemoryGenerations").index("byStorageKey").getAll(identity.storageKey);
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
    });
    await transactionDone(generationTx);
    assert.equal(generationRows.length, 1);
    assert.equal(generationRows[0].status, "completed");
    const chunkTx = db.transaction("conversationMemoryChunks", "readonly");
    const chunkRows = await new Promise((resolve, reject) => {
        const request = chunkTx.objectStore("conversationMemoryChunks").index("byGeneration").getAll(generationRows[0].generationId);
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
    });
    await transactionDone(chunkTx);
    assert.ok(chunkRows.length >= 1);
    assert.ok(chunkRows.every(chunk => chunk.status === "completed" && chunk.resultClaims === null && chunk.resultKnowledge === null),
        "atomic publication must scrub all intermediate provider evidence");
    assert.equal((await memory.read(identity)).record.revision, 1,
        "the first durable publication must commit exactly one memory revision");

    // Re-run against this same chat and the same stores after changing its
    // canonical source. The previous non-empty publication is the preservation
    // baseline; the real adapter must reject the next generation's hierarchy.
    const committedMemory = await memory.read(identity);
    assert.equal(committedMemory.status, "valid");
    assert.equal(committedMemory.record.revision, 1);
    assert.ok(committedMemory.record.memory.claims.length > 0);
    assert.ok(committedMemory.record.memory.summaries.length > 0);
    const publishedEnvelopeTx = db.transaction("conversationMemories", "readonly");
    const publishedEnvelope = await new Promise((resolve, reject) => {
        const request = publishedEnvelopeTx.objectStore("conversationMemories").get(identity.storageKey);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
    });
    await transactionDone(publishedEnvelopeTx);
    assert.ok(publishedEnvelope);
    const publishedMemorySnapshot = structuredClone(publishedEnvelope);
    const publishedDependenciesSnapshot = structuredClone({
        claims: publishedEnvelope.memory.claims,
        summaries: publishedEnvelope.memory.summaries,
        knowledgePlane: publishedEnvelope.memory.knowledgePlane
    });
    const generationSnapshot = structuredClone(generationRows);
    const stableChunkDependencies = rows => rows.map(item => ({
        generationId: item.generationId, chunkId: item.chunkId, ordinal: item.ordinal,
        planHash: item.planHash, ownedRanges: item.ownedRanges, contextRanges: item.contextRanges,
        status: item.status, resultClaims: item.resultClaims, resultKnowledge: item.resultKnowledge
    }));
    const completedChunkSnapshot = structuredClone(stableChunkDependencies(chunkRows));

    context.chat.forEach(message => {
        message.mes += " The lamps are still lit.";
    });
    const changedSources = await collectConversationSources(context.chat, identity, context);
    assert.notEqual(changedSources.sourceFingerprint, captured.sourceFingerprint,
        "the canonical source mutation must require a genuinely new generation");
    malformedHierarchyKind = "chapter";
    const callsBeforeMalformedRun = malformedHierarchyCalls;
    await jobs.enqueue(identity, {
        kind: "extract", sourceFingerprint: changedSources.sourceFingerprint,
        pipelineVersion: MEMORY_CHUNK_PIPELINE_VERSION
    });
    await worker.stop();
    const failingWorkerErrors = [];
    const failingWorker = createConversationMemoryChunkWorker({
        getContext: () => context, store: memory, jobs, chunkStore: chunks,
        profileAdapter: adapter, concurrency: 1, leaseMs: 90000, timeoutMs: 60000,
        onError: (_error, metadata) => failingWorkerErrors.push(metadata.code)
    });
    t.after(() => failingWorker.stop());
    await failingWorker.activate(identity);
    await failingWorker.flush();

    assert.equal(malformedHierarchyCalls, callsBeforeMalformedRun + 1,
        "the malformed provider payload must traverse the mocked transport, real adapter parser, hierarchy validator, and worker; " +
        JSON.stringify({ hierarchyKinds, providerCalls, workerErrors: failingWorkerErrors,
            jobs: (await jobs.list(identity)).jobs.map(item => ({ status: item.status, sourceFingerprint: item.sourceFingerprint, lastErrorCode: item.lastErrorCode })) }));
    assert.equal(hierarchyKinds.at(-1), "chapter");
    const failedJobs = await jobs.list(identity);
    assert.equal(failedJobs.status, "valid");
    assert.equal(failedJobs.jobs.length, 2);
    const failedJob = failedJobs.jobs.find(item => item.sourceFingerprint === changedSources.sourceFingerprint);
    assert.ok(failedJob);
    assert.equal(failedJob.status, "failed", "the malformed hierarchy job must be durably recorded as failed");

    const afterFailure = await memory.read(identity);
    assert.equal(afterFailure.status, "valid");
    const finalDb = await chunks.openDatabase();
    const finalEnvelopeTx = finalDb.transaction("conversationMemories", "readonly");
    const finalEnvelope = await new Promise((resolve, reject) => {
        const request = finalEnvelopeTx.objectStore("conversationMemories").get(identity.storageKey);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
    });
    await transactionDone(finalEnvelopeTx);
    assert.deepEqual(finalEnvelope, publishedMemorySnapshot,
        "the complete previously published non-empty IndexedDB memory envelope must remain unchanged");
    assert.deepEqual({
        claims: finalEnvelope.memory.claims,
        summaries: finalEnvelope.memory.summaries,
        knowledgePlane: finalEnvelope.memory.knowledgePlane
    }, publishedDependenciesSnapshot, "published claim, hierarchy, and knowledge dependency records must remain unchanged");

    const finalGenerationTx = finalDb.transaction("conversationMemoryGenerations", "readonly");
    const finalGenerationRows = await new Promise((resolve, reject) => {
        const request = finalGenerationTx.objectStore("conversationMemoryGenerations")
            .index("byStorageKey").getAll(identity.storageKey);
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
    });
    await transactionDone(finalGenerationTx);
    assert.equal(finalGenerationRows.length, generationSnapshot.length + 1);
    const previousGeneration = finalGenerationRows.find(item => item.generationId === generationSnapshot[0].generationId);
    const stableGenerationMetadata = item => ({
        generationId: item.generationId, parentJobId: item.parentJobId,
        storageKey: item.storageKey, chatId: item.chatId, branchId: item.branchId,
        sourceFingerprint: item.sourceFingerprint, pipelineVersion: item.pipelineVersion,
        manifestHash: item.manifestHash, expectedChunkCount: item.expectedChunkCount,
        status: item.status, completedAt: item.completedAt, manifest: item.manifest
    });
    assert.deepEqual(stableGenerationMetadata(previousGeneration), stableGenerationMetadata(generationSnapshot[0]),
        "the prior completed generation identity, completion state, and dependency manifest must remain unchanged");
    const replacementGenerations = finalGenerationRows.filter(item =>
        item.generationId !== generationSnapshot[0].generationId);
    assert.equal(replacementGenerations.length, 1);
    assert.equal(replacementGenerations[0].status, "failed",
        "the replacement generation must be terminally failed, never partially or fully published");
    assert.equal(finalGenerationRows.filter(item => item.status === "completed").length, 1,
        "only the original completed generation may remain visible");

    const finalChunkTx = finalDb.transaction("conversationMemoryChunks", "readonly");
    const finalChunkRows = await new Promise((resolve, reject) => {
        const request = finalChunkTx.objectStore("conversationMemoryChunks")
            .index("byGeneration").getAll(generationSnapshot[0].generationId);
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
    });
    await transactionDone(finalChunkTx);
    assert.deepEqual(stableChunkDependencies(finalChunkRows), completedChunkSnapshot,
        "all previously completed chunk source/dependency records must remain unchanged");


});
