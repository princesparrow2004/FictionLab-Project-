# R4B Slice 2 — Gate 2B production integration handoff

**Status:** Historical auditor-authored implementation contract. Production integration and Gate 2B are now independently accepted at code/test SHA `71f77c093d5d34cd102e01e2ba57fb366a98181d`; see the final disposition below and `docs/PROJECT_CHECKPOINT.md`. 
**Required implementation base:** `main` at `9c736ab80e907f6157cb3679905190077255fc75`. If `main` advances before implementation, stop and re-run the complete preflight; do not rebase assumptions from this document.  
**Protected backup:** `backup/pre-r3-prompt-assembler` must remain exactly `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`.  
**Authoritative design:** `docs/R4B_NARRATIVE_KNOWLEDGE_PLAN.md`, `docs/R4B_SLICE2_PLAN.md`, `docs/R4B_STAGE2_PLAN.md`, and `docs/BUILD_PLAN.md`. This handoff refines their production-integration requirements; it does not replace or relax them.

## 1. Verified live baseline and scope correction

The live repository was independently inspected at the required SHA. The protected backup branch is unchanged. The latest push workflow run is [#988](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52797925700), run ID `52797925700`, job ID `163427691449`. The workflow's checkout input, `git log -1`, and explicit checkout-verification step all identify `9c736ab80e907f6157cb3679905190077255fc75`. All execution steps passed: focused R3 suites 16/16, 1/1, 32/32 and 8/8; chunk worker 7/7; structured extraction 49/49; atomic publication 15/15; focused Conversation Memory 206/206; R4 integration 159/159; complete extension suite 644/644; configured syntax checks passed. Every suite reported zero failures, cancellations, skips and todos.

The live code is further along than the older Slice 2 plan's original baseline notes imply:

- `extension/conversation-memory-knowledge.js` already defines the version-1 knowledge-plane schema, proposal validation, structural validation, reconciliation and erasure helpers.
- `extension/conversation-memory.js` creates an empty knowledge plane, validates a present plane, and includes knowledge records in claim erasure and erasure-ledger filtering.
- The current pure-validator tests are in `extension/tests/conversation-memory-knowledge.test.js`.
- This is **not** production extraction integration. `conversation-memory-chunk-worker.js` currently accepts and persists claims only. `conversation-memory-chunk-store.js` merges and atomically publishes claims only. `reconcileConversationMemory()` currently reconciles claims/summaries/dialogue but does not invoke `reconcileKnowledgePlane()`. No runtime lifecycle path creates observations, disclosures or knowledge transitions.
- The existing final publication transaction already fences parent/generation/chunk state, memory revision and erasure-ledger revision, and scrubs chunk claim payloads. Gate 2B must extend this barrier; it must not create a second or weaker publication path.
- At the time this handoff was authored, the checkpoint had no independent Gate 2A acceptance entry. This historical status is superseded by the final independent review and exact-SHA evidence recorded below. Gate 2A and Gate 2C were subsequently reviewed and accepted within their explicitly bounded criteria.

### Non-negotiable admission limitation

The current proposal validator intentionally emits observations as `source-grounded-review-required`; disclosures are only `addressed-only` or `unresolved`. It rejects `knows` unless its acquisition record is deterministically established and, for disclosure, delivery/read status is deterministically established. The persisted-plane validator also rejects deterministically established observation/disclosure records. Consequently, there is currently no valid production route to a `knows` transition.

Do not “fix” this by trusting provider booleans, model confidence, scene presence, host recipient/addressee metadata, speaker labels, group membership, message order alone, or a model's assertion that someone saw/heard/read something. The source collector explicitly treats recipient metadata as an addressee hint, not delivery/read proof. Gate 2B must preserve this fail-closed behavior and must not grant `knows` automatically. If a trustworthy deterministic acquisition signal is not available in the existing host contract, persist the evidence as review-required/addressed-only/unresolved and record the limitation. Do not fabricate a receipt or invent a sensory proof mechanism. Slice 2 cannot claim full epistemic admission until a separately justified, testable trusted-acquisition mechanism exists. Gate 2C may nevertheless pass its narrower independent firewall criterion when no unresolved/review-required knowledge path is consumed by prompt or POV code; that firewall-only acceptance grants no character-POV permission.

## 2. Objective

Integrate the existing knowledge-plane validators into the actual R4B chunk extraction, durable chunk storage, cross-chunk merge, atomic publication, source reconciliation, erasure and recovery path.

A published memory generation must contain one coherent snapshot of:
- validated world/event claims;
- the complete validated knowledge plane (observations, disclosures and append-only transitions);
- summaries linked only to surviving claims;
- extraction coverage;
- current identity, source fingerprint and revisions.

A generation either publishes all of that derived state atomically or publishes none of it. The last valid memory remains readable after provider, validation, storage, cancellation, lease, source-change or publication failure.

No Slice 3, hierarchy/retrieval, prompt assembly, R4C, R5, UI redesign, workflow change, schema-version bump, live host/device testing or transcript mutation is part of this assignment.

## 3. Production files and ownership

Builder may change only the production files required for this integration, expected to be:

- `extension/conversation-memory-profile.js` — extend the bounded provider response contract and prompt instructions; no profile switching, private host imports, credentials or endpoint persistence.
- `extension/conversation-memory-chunk-worker.js` — pass the extended bounded proposal result through the existing source revalidation, parent lease and chunk write path.
- `extension/conversation-memory-chunk-store.js` — validate/store bounded chunk knowledge results, merge them after deterministic claim merge, extend the existing single publication transaction and scrub intermediate knowledge payloads.
- `extension/conversation-memory-knowledge.js` — only if the existing pure validation API must be extended for cross-chunk acquisition references or deterministic normalization. Preserve its fail-closed defaults.
- `extension/conversation-memory.js` — invoke knowledge reconciliation from the canonical source reconciliation path and keep claim/knowledge erasure cascading.
- `extension/conversation-memory-runtime.js` — only if needed to ensure the existing serialized lifecycle passes the same canonical snapshot and preserves last-valid-memory behavior.
- `extension/conversation-memory-store.js` — only if needed for a demonstrated backup/restore/erasure gap; preserve current transaction and ledger fencing.

Do not change `extension/storage-schema.js`, database version, IndexedDB store definitions, `.github/workflows/extension-tests.yml`, unrelated UI, prompt assembly, dialogue attribution or other files without identifying a concrete requirement and stopping for auditor review. No dependency or package changes. No test-file, plan, checkpoint or workflow edits by Builder; auditor owns those.

## 4. Provider response contract

Extend the existing structured chunk response additively:

```json
{
  "claims": [],
  "observations": [],
  "disclosures": [],
  "knowledgeTransitions": []
}
```

All four properties must be arrays when the provider reports success. A missing, wrong-type, oversized or malformed required property is an invalid chunk response, not an empty success. Preserve compatibility only where the existing adapter has an explicit legacy response contract; do not silently treat a malformed knowledge payload as an empty plane.

Provider proposals may contain only bounded semantic candidates:
- observation: accepted claim reference, character name candidate, mode, exact scope, limitations, and support groups;
- disclosure: accepted claim reference, provider candidate, explicit recipient candidates, channel, and support groups;
- transition: accepted claim reference, character candidate, state, acquisition descriptor and support groups.

Provider output must not author stable IDs, source hashes, message IDs, offsets, source ordinals, chat/branch identity, registry IDs, evidence hashes, chronology, admission status, reason codes, verification booleans, delivery/read receipts, or permission flags. Ignore or reject these fields; never persist them. Resolve every proposal against the immutable chunk source snapshot, trusted registry and owned ranges using deterministic code.

No raw provider envelope, prompt, endpoint, credential, profile object, raw error or unbounded provider output may be stored or logged. Bound per-array, per-record, string, support-group, recipient, per-chunk and per-generation totals before cloning or persisting. Reject over-limit responses atomically for that chunk.

## 5. Claim linkage, chunk-local validation and cross-chunk merge

1. Validate claims first using the existing structured-claim validator. Knowledge proposals may refer only to claims accepted in the same chunk response; reject dangling, rejected, duplicate or ambiguous claim references. Do not permit a proposal to attach itself to a similarly worded claim from another chat, branch or generation.
2. Validate every observation/disclosure/transition against the exact immutable source snapshot and that chunk's owned ranges. Context-overlap ranges are not evidence authority. Reject evidence that crosses ownership boundaries unless an explicit deterministic adjacent-range policy is implemented and tested.
3. Preserve conjunctive support groups as AND groups and alternatives as OR groups. A child knowledge record may not weaken, split, merge, duplicate or silently discard the accepted claim's support groups. Every invalid child record and its dependent transition must be rejected as a unit; unrelated valid claims and unrelated valid knowledge records may survive.
4. Provider IDs are never persisted. If proposals need temporary references to connect a transition to an observation/disclosure, use bounded chunk-local temporary keys, validate uniqueness, and replace them with deterministic record IDs before persistence. Do not rely on provider array ordering as a durable identity.
5. Cross-chunk transitions must be resolved in a deterministic second phase after all chunk outputs have been validated. The resolver must bind a transition to exactly one previously validated acquisition record by stable claim ID, stable character ID, acquisition kind and exact canonical evidence reference(s), with source ordinal/offset ordering. Zero or multiple matches reject the transition. A later chunk cannot fabricate an earlier acquisition; an acquisition cannot be backdated. If a safe unique cross-chunk resolver cannot be implemented, reject cross-chunk transitions rather than guessing.
6. Merge duplicate observations/disclosures only when their canonical deterministic IDs and all provenance/identity/scope fields agree. Conflicting duplicates fail publication; do not “last writer wins”. Merge order is independent of provider completion order and deterministic across retries.
7. Merge claims first, then remap every knowledge claim/acquisition reference to the final merged stable claim/record IDs. Verify no dangling IDs, cycles, cross-chat/branch/generation references or duplicate stable IDs remain.
8. Run full persisted-plane validation against the final merged claims and identity before publication. Corrupt prior persisted planes fail closed; never silently replace a malformed existing plane with an empty one.

## 6. Temporal and epistemic invariants

- Source ordinal and UTF-16 offsets are authoritative transcript order. Timestamps and model-proposed story-time strings are descriptive only.
- Exact source slices must match byte-for-byte/code-unit-for-code-unit at the stored offsets, including punctuation, casing, Unicode, combining marks, emoji, CRLF/LF and repeated phrases. Reject unpaired surrogates and offsets inside surrogate pairs.
- Observation scope and limitations must be supported by the cited exact source spans; seeing an action does not establish hidden motive, private intent or unobserved consequences.
- A self-report such as “I saw X” remains the speaker's report unless independently corroborated; it does not establish that the speaker witnessed X.
- Presence, group membership, being named, being addressed, host recipient metadata, host message role, active character, or an adjacent message does not prove witnessing or receipt.
- A disclosure must identify one or more uniquely resolved recipients. Group broadcast is never inferred. Addressed-only does not grant knowledge.
- A lie may create a recipient's attributed belief only if the actual receipt and belief are independently supported; it never changes world truth or transfers the provider's knowledge automatically.
- `believes`, `suspects`, `mistaken`, `unaware` and `unknown` remain distinct. `unaware` is rejected absent an explicit deterministic evidence rule. Absence of a record means unknown, not unaware.
- `knows` is rejected unless a trusted deterministic acquisition record exists. No such source signal is currently established; Gate 2B must not create one from model output or host addressee metadata.
- Transitions are append-only. A correction adds a later transition and does not rewrite prior belief. Repeated timestamps are ordered by source ordinal/offset. No later evidence may backdate an earlier state.
- No transition is eligible for future character POV merely because it is persisted. Only a separately accepted deterministic admission status may grant that capability; review-required/unresolved records are excluded.

## 7. Durable chunk state and privacy

Extend the current chunk record with bounded, validated intermediate knowledge payloads (for example separate observation/disclosure/transition arrays). Store only normalized deterministic records, not raw provider responses or temporary provider IDs. Evidence quotes in these intermediate records are sensitive and must be treated like existing chunk claim evidence.

- Chunk result write is transactional and fenced by the same live parent lease, generation identity, chunk lease token, manifest hash, source fingerprint and owned ranges as claims.
- Replaced/expired lease, cancellation, source mutation or superseding generation rejects late knowledge writes exactly as it rejects late claim writes.
- Successful publication scrubs both claim and knowledge intermediate payloads in the same final transaction that writes memory and terminal generation/job/chunk state.
- Retryable failure retains only completed validated chunks; retry reuses completed chunks and processes only eligible incomplete chunks. A failed or cancelled chunk cannot leave partial knowledge records.
- Terminal cleanup is idempotent, generation-scoped and removes sensitive intermediate payloads without deleting the last valid memory or unrelated generation data.
- Never log quote contents, knowledge scope, private belief, provider payload or character secrets. Logs contain only bounded error codes and opaque identifiers.

## 8. Reconciliation, erasure, backup and restore

- `reconcileConversationMemory()` must reconcile the knowledge plane against the same canonical source snapshot used for claims/dialogue. Invoke `reconcileKnowledgePlane()` (or a stricter equivalent) and remove every observation/disclosure whose exact support range/source hash/ordinal is stale, every transition whose acquisition record disappears, and all descendants. Never shift offsets heuristically.
- Preserve-deleted manual claims must not preserve a witness/disclosure/transition path whose source evidence is gone. Manual claim retention is not proof of character knowledge.
- When source edits/swipes/reorders/truncates/deletes/regenerates, invalidate the complete affected dependent knowledge path. If the knowledge plane is malformed, report corruption and fail closed; do not silently reset it.
- Erasing a claim/event must cascade to linked observations, disclosures and transitions, plus summaries/references and every backup. Erasing one observation/disclosure cascades to dependent transitions. A record tombstone must not broaden to source-wide/evidence-wide deletion.
- Apply the current erasure ledger to all newly assembled knowledge records before publication and to backup restore. Content/evidence hash binding must be verified; malformed or mismatched tombstones cannot erase unrelated records.
- The existing atomic publication transaction must still re-read and fence parent lease, generation, exact chunk set, current memory revision and erasure-ledger revision. Add knowledge-plane validation and write to this same transaction. A ledger change after extraction begins must prevent resurrection.
- Do not await asynchronous hashing or other promises after opening the final IndexedDB readwrite transaction unless the transaction's lifetime is explicitly kept alive by a proven supported mechanism. Precompute deterministic merge/filter material outside the transaction from a captured snapshot, then compare the captured memory/ledger revisions and all leases again inside the final transaction. The transaction must remain the sole commit point.
- Backup creation preserves the full validated plane. Erasure scrubs all backups. Restore re-applies the current ledger and validates the complete restored plane before commit. Restore failure leaves current memory unchanged.
- The host transcript and IndexedDB cannot be one atomic transaction. Recollect and compare the latest full source fingerprint immediately before publication and document the residual race; do not claim cross-system atomicity.

## 9. Regression coverage owned by auditor

The auditor will add executable tests in the existing test files after reviewing the concrete production API shape. Builder must not create or modify test files. These cases are acceptance requirements, not optional examples:

### Provider and chunk validation
1. Successful response with all four arrays; empty arrays are valid.
2. Missing, wrong-type, null, oversized or malformed knowledge arrays reject the whole chunk result; no silent empty fallback.
3. Provider-supplied stable IDs, character IDs, hashes, offsets, ordinals, chronology, statuses, verification/delivery flags and permission fields are ignored/rejected.
4. Knowledge record references a rejected claim, unknown claim, duplicate claim ID or other chunk/generation/chat/branch: rejected.
5. Observation/disclosure support outside owned ranges, in context overlap only, crossing a boundary, stale source hash, wrong exact quote, wrong offset or surrogate split: rejected.
6. Invalid support alternative or duplicate reference cannot be silently dropped while a dependent transition survives.
7. Bounded record/recipient/string/support-group/per-generation limits reject atomically before persistence.

### Narrative/privacy semantics
8. Secret witnessed only by A/B never creates C's observation/transition.
9. Scene presence, group membership, name mention, host recipient/addressee, role, active character and adjacency alone create no observation or disclosure.
10. Behind closed door, distracted, distant, masked, language barrier and limited visibility/audio fixtures do not widen scope.
11. Partial overhearing supports only the exact heard fragment.
12. Self-report “I saw X” does not become objective witness proof.
13. Selective A→B disclosure never broadcasts to C or a group.
14. Addressed-only/no receipt remains no-knowledge.
15. Narrator-only stage direction/internal monologue does not become character knowledge.
16. Lies, rumours, suspicion, mistaken belief and world truth remain separate.
17. Hidden motive and unobserved consequence are not inferred from an observed action.
18. Ambiguous/duplicate aliases, identity snapshot conflicts and recipient ambiguity fail closed.

### Cross-chunk, determinism and temporal behavior
19. Acquisition in chunk N and later transition in chunk N+1 resolves only through one unique exact acquisition reference.
20. Zero/multiple cross-chunk acquisition matches reject; reordered provider completion produces identical merged IDs/order.
21. Duplicate/replayed proposals are idempotent; conflicting duplicates fail publication.
22. Later evidence cannot backdate knowledge; same timestamp uses ordinal/offset order.
23. Correction preserves earlier transition and appends a later state.
24. Identical source snapshot and pipeline version produce identical normalized knowledge plane and validation results.
25. Two concurrent generations cannot mix claim IDs, acquisition IDs, branch, source fingerprint or leases.

### Publication, persistence, erasure and recovery
26. One chunk fails/cancels/retries: completed chunks remain resumable but no partial knowledge plane publishes.
27. Injected failure after memory write is queued rolls back memory, ledger, parent, generation and chunk state together.
28. Stale parent/chunk lease, ignored abort, replaced lease and superseded generation reject late knowledge writes.
29. Source edit during provider request and immediately before publication blocks stale publication.
30. Memory revision and erasure-ledger revision races block publication.
31. Erasure racing publish/retry/restore in both queue orders never resurrects erased knowledge.
32. Claim erase cascades to all knowledge descendants and all backups; record erase cascades only to dependent transitions.
33. Malformed or digest-mismatched tombstones cannot erase unrelated knowledge; verified tombstones filter all matching records.
34. Backup/restore round-trip preserves valid plane; corrupt plane or stale acquisition fails closed without changing live memory.
35. Legacy documents without `knowledgePlane` remain readable and unchanged on unrelated writes; no destructive migration.
36. Source edit/delete/swipe/reorder/truncation invalidates all dependent records and never shifts offsets.
37. Persisted chunk records contain no raw provider envelope, prompt, credentials, endpoint, raw error or unbounded payload.
38. Logs/diagnostics contain no quote, scope, secret, private belief or raw provider response.
39. Cleanup is idempotent and generation-scoped; unrelated chats/generations and last-valid memory survive.
40. Complete extension suite preserves all existing R3/R4/R4B regressions with zero skipped/cancelled/todo tests.

Tests must assert persisted IndexedDB state, chunk result scrubbing, backup contents, provider call counts and exact state after injected transaction failures—not only returned in-memory objects. Use controlled promises and deterministic clocks for races, not timing-only sleeps.

## 10. Required GitHub Actions verification

GitHub Actions is the only permitted test/syntax execution environment. Do not run tests, syntax checks, Node or browser runtime locally and do not ask the user to do so.

After the production implementation commit:
- Run the existing workflow against the exact resulting commit SHA.
- Verify workflow `head_sha`, checkout input, `git rev-parse HEAD` and the explicit “Verified checkout SHA” log all match that exact SHA.
- Inspect every job, step and full log, including the focused chunk worker, structured extraction, atomic publication, focused Conversation Memory and complete extension suite.
- Record exact counts and zero failures/cancellations/skips/todos. Confirm the configured syntax checks pass and that `conversation-memory-knowledge.js` is parsed/imported by the focused/full tests.
- Auditor then adds the executable integration regressions and runs a second exact-SHA GitHub Actions verification. Do not claim Gate 2B acceptance before that second run and independent diff/source audit.
- If any test fails, fix only the failing scope, rerun on the new exact SHA and inspect all logs again. Never cite an earlier passing run for a later SHA.

## 11. Builder assignment boundary and stop conditions

Implement only the production integration described above on `main`, starting from the verified baseline. Do not implement Slice 3, hierarchy/retrieval, prompt/POV injection, R4C, R5, UI changes, workflow changes, database schema upgrades, transcript mutation or unrelated cleanup.

Do not change the current fail-closed epistemic admission rule. No `knows` transition may be admitted without a separately demonstrated trusted deterministic acquisition source. If implementation appears to require relaxing this rule, stop and report the exact missing host/source capability and proposed alternatives; do not guess or substitute model output.

Before committing, inspect the full diff and report changed production files, invariants implemented, unresolved limitations, and the exact starting SHA. Commit only the authorized production files. Do not edit plan/checkpoint/test/workflow files. Run GitHub Actions only on the exact final commit SHA and provide run ID, job IDs, checked-out SHA, per-step logs and test counts. Do not claim Gate 2B acceptance. The auditor owns executable integration tests, independent source/diff audit, checkpoint updates and Gate 2C decision.

## 12. Gate decision

Gate 2B is not accepted until:
- production provider/chunk/runtime integration is complete;
- cross-chunk records and acquisition references are deterministic and bounded;
- knowledge and claims publish atomically in the existing barrier;
- reconciliation, erasure, backups, restore, tombstones, leases and recovery cover the complete knowledge plane;
- auditor-owned executable regressions pass on exact SHA;
- independent audit confirms unresolved/review-required records cannot enter any POV path;
- all exact-SHA GitHub Actions jobs/logs are independently inspected.

Even after Gate 2B, Gate 2C remains a separate independent audit. Slice 2 remains incomplete until Gate 2C and all applicable build-plan requirements pass.

## Final Gate 2B disposition (2026-12-30)

**Gate 2B ACCEPTED** at code/test SHA `71f77c093d5d34cd102e01e2ba57fb366a98181d`. The real Memory profile adapter and chunk worker now pass a single provider response with non-empty claims, observations, disclosures and a later belief transition through exact-quote grounding, canonical character/recipient resolution, stable claim-ID remapping, chunk validation, atomic publication and intermediate-payload scrubbing. A separate regression proves stale canonical evidence prevents backup restore without changing the current memory or source backup.

The final exact-SHA GitHub Actions run is [#1109](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52821431978), run ID `52821431978`, job ID `163507895428`, push event. Its checkout-verification step confirmed `71f77c093d5d34cd102e01e2ba57fb366a98181d`; focused suites and the complete 654/654 extension suite passed, with zero failures, cancellations, skips or todo tests; configured syntax checks passed.

Gate 2A and the firewall-only Gate 2C criterion are also accepted. Slice 2 is complete as a non-permissioning evidence ledger. It does not establish deterministic sensory observation or disclosure receipt, and it does not authorize `knows`/`unaware` or character-POV injection. The detailed decision and remaining epistemic limitation are in `docs/PROJECT_CHECKPOINT.md`.