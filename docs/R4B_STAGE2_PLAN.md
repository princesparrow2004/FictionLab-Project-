# R4B Stage 2 — Durable chunked extraction and publication

**Status:** Gates 1–4 implemented and independently audited; Gate 4 approved on the exact tested tree. R4B Stage 2 automated work is complete.  
**Baseline:** `813ca89762d4dac6d34b5bac78e0a6836461b0fe` on `main`. Preserve `backup/pre-r3-prompt-assembler` at `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`.  
**Scope:** Replace the one-request extraction path with deterministic, restart-safe chunk processing. Do not start R5. Live SillyTavern/provider/Android verification remains deferred until all R1–R6 implementation is complete.

## Verified implementation state

The shared IndexedDB schema is v5. The additive v4→v5 migration and the `conversationMemoryGenerations` / `conversationMemoryChunks` stores are implemented. Existing stores and parent-job records remain in place. The deterministic planner, per-chunk leases and result validation, bounded independent provider requests, retry-only-incomplete behavior, recovery, cancellation fencing and worker shutdown handling are implemented.

Gates 1 and 2 were previously accepted. Gate 3 was independently approved after worker-level deterministic coverage for bounded concurrency, retry retention, cancellation with an abort-ignoring provider, shutdown during asynchronous preparation, multi-chat fairness/identity isolation, and replacement-worker restart/resume against shared IndexedDB-backed stores. Final exact-SHA verification is recorded in `docs/PROJECT_CHECKPOINT.md`.

**Gate 4 implementation and independent audit are complete.** Production publication is performed by `publishGeneration()` in one IndexedDB readwrite transaction spanning `conversationMemoryJobs`, `conversationMemoryGenerations`, `conversationMemoryChunks`, `conversationMemories` and `memoryErasureLedger`. The transaction re-reads and fences the parent lease, generation, exact chunk set, memory revision and erasure-ledger revision; applies current tombstones; validates evidence against owned source ranges; atomically writes memory and terminal lifecycle state; and scrubs intermediate claims. `markReadyToPublish()` remains a compatibility/lifecycle helper and is not treated as successful publication by the production worker.

## Architecture

### 1. Schema v5 and persistence

Upgrade `FictionLabBlueprints` v4→v5 additively. Add:
- `conversationMemoryGenerations`, key path `generationId`.
- `conversationMemoryChunks`, key path `chunkId`.

Preserve all existing stores, indexes, records, jobs, backups and erasure tombstones. Every module opening the shared DB uses the same version/upgrader. Upgrade code creates missing stores/indexes only; no destructive migration.

Generation records contain generation/parent-job IDs, full chat/branch/storage identity, pipeline version, source fingerprint, base memory revision, base erasure-ledger revision, immutable deterministic ordered manifest, expected chunk count, manifest hash and bounded lifecycle metadata. No raw source text, prompt, provider response, credentials, endpoint or raw provider error.

Chunk records contain generation/chunk IDs, ordinal, plan hash, owned/context ranges, source IDs/hashes, status, attempts, lease owner/token/expiry and validated result claims. Do not persist copied raw messages or prompts. Intermediate claim/evidence payloads are sensitive: delete them after successful publication and terminal cleanup; define bounded retention for non-sensitive metadata.

### 2. Deterministic bounded chunk planner

Identical ordered source snapshots, planner version and limits must produce identical chunk IDs, manifest and hash.

- Bound serialized provider prompt size, including JSON escaping and fixed prompt framing, not only raw message characters.
- Preserve message boundaries where possible. Split oversized messages into deterministic UTF-16 offsets and never bisect surrogate pairs. Define offset semantics consistently.
- Owned ranges partition the complete source stream exactly once, in order, with no gaps or overlaps. Empty messages/zero-length boundaries cannot create phantom coverage.
- Optional context overlap is explicitly non-owned; it cannot satisfy coverage or serve as evidence authority.
- Every owned segment records message ID, source hash and exact start/end offsets.
- An oversized message is split or fails with a typed planning error. Never truncate or silently omit it.
- Hash canonical manifest serialization including planner version, limits, ordered source identities/hashes and owned/context ranges.

A chunk may cite evidence only when the quote is wholly contained in its owned ranges. Full-source grounding validation remains necessary but insufficient: reject overlap-only evidence and evidence belonging to another chunk. Quotes crossing owned-range boundaries must be rejected or handled by an explicit deterministic adjacent-range policy; never silently broaden evidence authority.

### 3. Generation, parent and chunk lifecycle

Keep `conversationMemoryJobs` as the parent lifecycle. A parent is incomplete until every expected chunk is durably complete and publication succeeds.

Suggested generation states: `planned`, `running`, `ready_to_publish`, `completed`, `cancelled`, `stale`, `failed`.  
Suggested chunk states: `pending`, `running`, `retry_wait`, `completed`, `failed`, `cancelled`, `stale`.

Each chunk gets a distinct random lease token. Every chunk claim and result-write transaction validates parent identity/status/token/expiry, generation identity/status and chunk token/expiry. An earlier `ownsLease()` read is not sufficient. Stale workers cannot persist after lease replacement, parent lease loss, invalidation, supersession or cancellation.

Different chunks may run concurrently within bounded configured concurrency. Enforce one active generation per parent job and prevent two generations for the same storage identity/source/pipeline from publishing concurrently. Do not let one chat starve unrelated chats.

Successful chunk results are durable and reusable across transient retries. Retry only incomplete eligible chunks; never re-request completed chunks because another chunk failed. Bound attempts/backoff. Permanent source, manifest, schema and unsupported-provider errors must not retry indefinitely.

### 4. Recovery and cancellation

At startup/wake and after later lease-expiry windows: recover expired parent and chunk leases; revalidate active chat/branch identity and complete source fingerprint; verify manifest hash and exact expected chunk set; reclaim only expired/retry-eligible chunks; revoke publication authority when source changes, parent is cancelled/stale or generation is superseded.

Cancellation transactionally revokes parent and child leases. Abort provider requests where possible, but correctness cannot depend on AbortSignal delivery. An abort-ignoring response must still fail the transactional fence.

Cleanup of cancelled, stale, corrupt and retry-exhausted generations is idempotent and scoped to that generation/chat. Never delete last valid memory or unrelated generations. Remove sensitive intermediate result payloads on terminal cleanup.

### 5. Completion barrier and atomic publication

Chunk count alone is insufficient. Verify generation/parent/identity/source fingerprint/pipeline version; manifest hash and exact expected IDs/ordinals; no missing, duplicate, unexpected or corrupt chunks; every expected chunk completed and bound to the same manifest; exact owned-range partition; valid schema/source hashes/message IDs/chat/branch/owned-range evidence; and valid, unexpired parent/chunk leases with no cancellation/supersession.

Final publication is one IndexedDB readwrite transaction spanning `conversationMemoryGenerations`, `conversationMemoryChunks`, `conversationMemoryJobs`, `conversationMemories` and `memoryErasureLedger`. Re-read/validate all records inside it; compare memory and ledger revisions; apply current tombstones; preserve manual claims and contradictory supported claims; merge deterministic chunk output; write memory; complete parent/generation; delete sensitive intermediate chunk results. Any failed check aborts and preserves last valid memory.

SillyTavern transcript storage and FictionLab IndexedDB cannot share an atomic transaction. Recollect and compare the full source fingerprint immediately before the final IndexedDB transaction and document the residual host-side race. Do not claim transcript locking or cross-database atomicity without a verified host mutation-version/serialization API.

### 6. Migration and compatibility

- v4→v5 preserves existing v4 jobs exactly; never reinterpret a single-request job as chunked.
- Use a new explicit pipeline version. Old jobs finish under old semantics or are explicitly invalidated/requeued under a documented policy; never silently orphan them.
- Migration is idempotent across all modules opening the database.
- Test upgrade from a populated v4 database, including jobs, backups and tombstones.
- Keep the public-but-undocumented Memory profile adapter boundary; no private host imports or active-profile switching.

## Privacy and non-goals

Never persist raw source text, prompts, full provider responses, credentials, profile objects, endpoint URLs or raw provider errors in job/generation/chunk metadata. Do not log claim text/evidence quotes; diagnostics use bounded codes and opaque IDs. Intermediate validated claims/evidence are sensitive and require explicit cleanup.

Erasure tombstones are authoritative at publication. A tombstone added after extraction starts prevents resurrection even if a chunk completed earlier. Manual claims remain intact. Contradictory supported claims remain separate.

This stage does not implement chapter/arc/volume summaries, semantic entailment, retrieval/prompt injection, R4C compaction, preservation-policy UI or off-device backup revocation.

## Acceptance criteria

1. Populated v4→v5 migration preserves all existing stores, indexes and records.
2. Migration is idempotent across database-opening adapters.
3. Existing v4 jobs are neither silently converted nor orphaned.
4. Identical source/configuration produces identical manifest/hash.
5. Manifest hash changes for changed order, source hash, range, planner version or limits.
6. Owned ranges cover the entire source stream exactly once, without gaps/overlaps.
7. Context overlap is never counted as owned coverage.
8. Unicode splitting never bisects surrogate pairs.
9. Oversized messages split or fail explicitly; no truncation/drop.
10. Prompt bounds include JSON escaping and fixed framing.
11. Evidence cannot cite overlap-only or out-of-chunk text.
12. Successful chunks persist when another chunk transiently fails.
13. Retry resumes only incomplete eligible chunks.
14. Expired chunk leases recover after restart.
15. Expired parent lease invalidates child publication attempts.
16. Replaced chunk lease rejects late writes transactionally.
17. Parent cancellation blocks writes even if provider abort is ignored.
18. Two workers cannot claim the same live chunk lease.
19. Different chunks run concurrently within configured bounds.
20. Unrelated chats progress independently without identity leakage.
21. Concurrent generations for one source cannot both publish.
22. Source edit/delete/swipe/reorder/branch change invalidates generation.
23. Memory revision change blocks stale publication.
24. Erasure-ledger revision/tombstone change blocks resurrection.
25. Barrier rejects missing, duplicate, unexpected and corrupt chunks.
26. Coverage is verified from exact ranges, not count.
27. Invalid schema/evidence/attribution blocks publication.
28. Manual claims and contradictory supported claims are preserved.
29. Publication is atomic across generation/chunks/parent/memory/ledger.
30. Failed publication preserves prior valid memory and recoverable lifecycle state.
31. Sensitive intermediate results are deleted after publication/terminal cleanup.
32. Raw source, prompts, credentials, provider payloads and raw errors are not persisted/logged.
33. Final available source snapshot detects mutation; residual cross-system race is documented.
34. Normal chat generation is not blocked by background extraction.

## Required deterministic regression suite

Use `extension/tests/conversation-memory-indexeddb.test.js` for fake-IndexedDB transactions/migration and `extension/tests/conversation-memory-worker.test.js` for provider/worker lifecycle. Add a dedicated planner test file only if the planner is a separately exported pure module.

Cover populated v4 migration/idempotent reopen/old data preservation; deterministic manifest/hash and changed inputs; JSON-escape boundaries; empty/exact/one-over/giant messages; emoji/surrogate pairs/combining marks/newlines; owned coverage and overlap exclusion; cross-boundary/overlap-only evidence; multi-chunk transient failure and retry-only-incomplete; termination/restart; expired/replaced chunk and parent leases; ignored abort/cancellation races; concurrent claims and bounded fairness; source mutation during request and before publication; memory/ledger CAS and tombstone races; missing/duplicate/unexpected/reordered/corrupt chunks and manifest tampering; invalid attribution/manual/contradiction preservation; injected publication transaction failures; cleanup idempotence/no cross-chat deletion; and serialized-record/diagnostic privacy assertions.

Tests assert persisted IndexedDB state and provider-call counts, not only in-memory results. Use controlled promises and deterministic clocks, not timing-only races.

## Implementation order and gates

1. **Schema and pure planner:** v5 migration, deterministic manifest, Unicode-safe owned-range partition and validator. No provider requests.
2. **Chunk store and leases:** transactional generation/chunk operations, parent+chunk fencing, recovery and cleanup.
3. **Worker orchestration:** bounded concurrent requests, chunk-scoped grounding, retry-only-incomplete, cancellation and restart.
4. **Completion/publication:** exact barrier and atomic multi-store publication with memory/erasure CAS.
5. **Integrated audit:** focused/full tests; inspect diffs, exact-SHA CI jobs/logs, migration and privacy invariants.

Do not advance while focused and full checks for the current gate are incomplete. Builder owns production implementation; auditor owns architecture, acceptance criteria, test design, test files and independent verification. Production source/workflow changes still require explicit user authorization. Live host/device testing remains deferred until R1–R6 are complete.

## Gate 4 — independent completion-barrier and publication audit (2026-12-30)

- **Reviewed production implementation:** `6a02cab2a3db270ba830f64b48b469a3da8a4335` on `main`. Reviewed the live `conversation-memory-chunk-store.js`, `conversation-memory-chunk-worker.js`, and `conversation-memory-jobs.js` implementations and the full change set from the Gate 3 verified tree.
- **Completion barrier:** publication rejects invalid generation/manifest identity, source fingerprint or pipeline mismatches; missing, duplicate, unexpected or malformed chunks; ordinal/manifest mismatches; incomplete chunks; and residual child lease/retry authority. Every claim is validated against the manifest's source hashes and exact owned ranges. Duplicate claim IDs fail closed.
- **Atomicity and revision fencing:** a single five-store IndexedDB readwrite transaction re-reads the parent, generation, full chunk set, current memory and erasure ledger. It checks the live parent lease and captured memory/ledger revisions before any writes. Memory, parent completion, generation completion and chunk-result scrubbing commit together; an abort preserves the prior memory and recoverable chunk results.
- **Erasure and preservation:** current claim/evidence tombstones suppress extracted claims at publication. Existing manual claims are retained across source revisions; automatically grounded claims are retained only for the same source fingerprint; supported contradictions remain separate. Summaries are filtered to surviving claim IDs.
- **Restart and concurrency:** the worker revalidates the available transcript snapshot before entering publication. A replacement worker can reclaim an expired parent and reuse completed chunks. Concurrent publication attempts commit once; the completed state makes subsequent calls idempotent. The unavoidable transcript/IndexedDB cross-system race is explicitly documented and is not represented as cross-database atomicity.
- **Auditor-owned test strengthening:** commit `1c4b23c05073612504e79761fcf4c460687da751` changes the injected transaction-failure test to throw on the generation write *after* the memory write has been queued, proving rollback of an earlier write rather than only failure before the first write.
- **Exact-SHA CI:** run [#680](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52700413108) checked out exact SHA `1c4b23c05073612504e79761fcf4c460687da751`; all jobs and steps succeeded. Gate 3 chunk-worker regressions 6/6; Gate 4 publication regressions 13/13; focused Conversation Memory 107/107; focused R4 integration 144/144; focused R3 suites 16/16, 1/1, 32/32 and 8/8; complete extension suite 474/474; configured JavaScript syntax checks passed. Zero failures, cancellations or skips. GitHub Actions only; no local execution is claimed.
- **Backup:** `backup/pre-r3-prompt-assembler` remains exactly `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`.
- **Decision:** Gate 4 independently approved. R4B Stage 2 is complete. R4B as a whole still has separately listed work; do not start R5 ahead of R4C/build-plan sequencing. Live SillyTavern/provider/Android testing remains deferred until all R1–R6 implementation is complete.
