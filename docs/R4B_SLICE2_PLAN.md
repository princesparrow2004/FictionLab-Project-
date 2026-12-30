# R4B Slice 2 — witness, disclosure and character-knowledge ledger

**Status:** Implemented and independently accepted (Gates 2A/2B/2C) at code/test SHA `71f77c093d5d34cd102e01e2ba57fb366a98181d`; see the final acceptance record in `docs/PROJECT_CHECKPOINT.md`. 
**Baseline:** `main` at `a7383345f43dc984ed251d4d929ea04a0f09cf60`.  
**Protected backup:** `backup/pre-r3-prompt-assembler` at `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`; do not modify.

## 1. Scope and boundaries

Slice 2 adds provenance-backed records for (a) world events, (b) what each character observed, (c) what information was disclosed to whom, and (d) time-ordered per-character epistemic states. It must use the accepted Slice 1 dialogue archive and the existing R4B structured-claim/chunk pipeline.

This slice does **not** implement scene/chapter POV summaries, hierarchy/retrieval, prompt assembly, cache fencing, UI redesign, R4C compaction, R5, or live SillyTavern/Android testing. It must not change host transcript content or message visibility.

The world ledger and character-knowledge ledger are separate. A validated world claim is not automatically known by any character. Mentioned, present, addressed, group-member, participant, speaker, witness and recipient are distinct roles and must never be conflated.

## 2. Existing baseline constraints

The current memory model stores structured claims and summaries plus a dialogue plane. Structured claims currently persist `participantCharacterIds: []`, `witnessCharacterIds: []`, and unresolved participant status. The validator derives speaker/subject metadata from source evidence but does not validate witness, disclosure or knowledge transitions. The source collector exposes host role/speaker/recipient metadata; recipient metadata is only an addressee hint and is not proof of delivery or reading. The v5 IndexedDB schema has memory, erasure, backup, job, generation and chunk stores; the chunk completion barrier atomically publishes memory and scrubs intermediate chunk claims.

Slice 2 must extend these paths rather than create an independent, weaker persistence route. Do not trust prior checkpoint claims in place of the current source and test files.

## 3. Record model

Add an optional, versioned `knowledgePlane` to the memory document. Legacy memory records without it remain readable as an empty plane and must not be silently rewritten merely by reading. New memory documents initialize:

```js
{
  schemaVersion: 1,
  revision: 0,
  observations: [],
  disclosures: [],
  transitions: []
}
```

Event records are represented by existing validated world claims of kind `event`; their stable claim IDs are the event IDs. Do not duplicate event truth in a second free-form store. A knowledge-plane reference to a world proposition must resolve to an accepted stable claim ID. Records are bounded, typed, identity-scoped, deterministic and source-backed.

### 3.1 Evidence references

Every observation, disclosure and transition carries one or more `supportGroups`. Groups are alternatives (OR); references within one group are conjunctive (AND). Each reference contains the existing exact provenance tuple: message ID, source hash, chat ID, branch ID, absolute UTF-16 start/end, source ordinal, exact evidence quote, source role, source speaker and resolved speaker ID/status where available.

The validator must re-derive source fields from the captured source snapshot. Provider-supplied identity, source hash, ordinal, role, speaker ID, recipient ID, offsets or verification flags are never authoritative. Every span must be an exact source slice inside the current chunk's owned range. Reject split surrogate pairs, malformed ranges, duplicate/conflicting source IDs, foreign branches, stale hashes and context-only evidence. No normalization of archived quote text.

### 3.2 Observation records

Each observation contains:
- stable observation ID and referenced event claim ID;
- one stable character ID, never a display-name-only identity;
- mode: `saw`, `heard`, `overheard`, `read`, `participated`, or `explicitly-narrated`;
- bounded perceived scope tied to exact evidence (not an unrestricted paraphrase);
- explicit limitations/partiality where evidenced;
- evidence support groups;
- an evidence status that distinguishes `source-grounded-review-required`, `deterministically-established`, and `unresolved`.

Presence in a scene, group membership, a character's name in a quote, or a message addressed to a character does not establish observation. A self-report such as “I saw it” is evidence that the character claimed to see it, not objective proof that they did. Do not label self-report as a verified witness. A closed door, distance, distraction, disguise, language barrier or partial hearing must constrain scope when supported; do not infer unseen details or motives.

Only deterministic, source-supported observation rules may produce `deterministically-established`. Model-only semantic interpretation remains review-required and cannot grant `knows`. If the evidence cannot distinguish asserted observation from actual observation, retain the assertion with unresolved/review-required status or reject it; never guess.

### 3.3 Disclosure records

Each disclosure contains:
- stable disclosure ID and referenced accepted claim/proposition ID;
- provider character ID and an explicit, bounded list of recipient character IDs;
- channel: spoken, written, observed-action, or explicitly-narrated;
- delivery status: `delivered`, `addressed-only`, `read-confirmed`, or `unresolved`;
- exact evidence support groups and source chronology.

A source message's host recipient metadata may support `addressed-only` only. It does not prove that the recipient read, heard or understood it. A recipient is admitted only when uniquely resolved from trusted identity plus source evidence. Group membership never broadcasts a disclosure. No implicit transitive disclosure: A→B does not create B→C. Partial disclosure grants only the supported scope. Rumour/second-hand speech remains reported information, not direct verification.

### 3.4 Knowledge transitions

Each transition contains:
- stable transition ID, stable claim/proposition ID and one stable character ID;
- epistemic state: `knows`, `believes`, `suspects`, `mistaken`, `unaware`, or `unknown`;
- acquisition kind and referenced observation/disclosure record ID;
- exact evidence support groups and effective source position (ordinal + offset);
- validation/admission status and a bounded reason code.

No transition may be created without an explicit acquisition path. `knows` requires a deterministically established observation or a disclosure whose delivery is deterministically established. `believes` and `suspects` must be attributed to the character and grounded in what they actually received/said; they do not change world truth. `mistaken` requires a separately grounded contradiction and remains attributed. `unaware` requires explicit source evidence; absence of a record is not proof of unawareness. `unknown` represents unresolved attribution/evidence and grants no prompt permission.

Transitions are append-only history. A correction or contradiction adds a later transition; it does not overwrite the earlier belief. Knowledge cannot flow backward. Use source ordinal/offset as authoritative transcript chronology; a model-proposed story-time string is descriptive metadata only and cannot backdate a transition. A later disclosure cannot change an earlier prompt-time state.

## 4. Provider contract and validation

Extend the existing structured chunk response with bounded `observations`, `disclosures`, and `knowledgeTransitions` arrays alongside `claims`. The provider may propose character name candidates, event/proposition links, mode, scope, channel and epistemic state, but it may not assign stable IDs, assert verification, invent delivery, or grant permissions.

- Resolve character candidates only through the trusted source-snapshot registry and exact source-grounded role attribution. Missing, duplicate or ambiguous aliases remain unresolved.
- Resolve each chunk-local claim proposal reference to the stable claim ID returned by the existing deterministic claim validator. Do not allow dangling IDs. Cross-chunk duplicates may merge only after each chunk's own evidence has independently passed validation and the final stable claim IDs agree.
- Validate complete record groups atomically. A bad observation/disclosure/transition must not leave a partial knowledge path. Invalid knowledge records may be rejected without discarding unrelated valid world claims, but a record's own invalid child path must not be silently dropped while retaining a transition that depends on it.
- Do not accept provider booleans such as `verified`, `witnessed`, `delivered` or `knows` as proof. Derive admission status from deterministic checks. Model-only semantic claims remain review-required and are excluded from any future character-POV admission.
- Enforce bounded array sizes, string lengths, IDs, evidence refs, group sizes, recipients, and per-generation totals. Reject duplicate IDs, dangling references, cycles, cross-chat/branch links and inconsistent chronology.
- Never persist provider envelopes, prompts, credentials, endpoints, raw errors or unbounded raw output. Do not log quotes, private knowledge or sensitive narrative details.

## 5. Reconciliation, erasure and concurrency

- Source edit, swipe change, reorder, truncation, regeneration or deletion invalidates every affected evidence reference. Remove dependent observation/disclosure/transition records and then cascade to records that reference them. Never shift offsets heuristically.
- Reconcile knowledge records on the same canonical source snapshot and per-chat serialized runtime path as claims/dialogue. A source change during processing invalidates the whole derived proposal.
- Preserve-deleted claim policy must not preserve a witness/disclosure path whose source evidence has disappeared. Manual claim retention does not confer character knowledge.
- Erasing a claim/event scrubs all linked observations, disclosures and transitions, plus summaries/references and backup copies. Erasing one knowledge record cascades to dependent transitions. Add tombstones that prevent backup restore, stale workers and retries from resurrecting erased records. Tombstones must be content/evidence-hash based and contain no raw quote.
- Apply the erasure ledger before publication and restore. Verify the current memory revision, erasure-ledger revision, parent job lease, generation lease, source fingerprint and identity inside the same atomic completion transaction.
- The chunk completion barrier must publish claims and the complete knowledge plane together, then scrub intermediate chunk payloads in that same transaction. No partial event/observation/disclosure/transition publication.
- Concurrent extraction, retry, cancellation, erasure, backup/restore and source mutation must preserve the last valid generation. Stale workers cannot resurrect erased or superseded knowledge.
- Cross-system host transcript and IndexedDB atomicity must not be claimed. Revalidate the latest source snapshot immediately before publication and document the residual race.

## 6. Compatibility and migration

Prefer an additive in-document migration: old records without `knowledgePlane` are interpreted as an empty plane. Keep the existing memory envelope, claim schema and IndexedDB stores unless a demonstrated requirement forces a version bump. If a database version bump is required, it must be additive, preserve every existing store/index/record, and include a populated v5→new-version migration test. Do not mutate or discard legacy claims, dialogue, backups or tombstones.

Existing tests and fixtures with legacy verified claims must continue to pass. Do not weaken existing exact-source, speaker, branch, erasure, CAS, lease or dialogue validation to gain compatibility.

## 7. Required adversarial regression matrix

1. A secret event observed by A and B only: C receives no witness or knowledge record.
2. Scene presence, group membership, character mention, message address or host recipient metadata alone creates no witness/knowledge.
3. A behind a closed door, distracted, distant, disguised or unable to understand the language does not receive unsupported observation details.
4. A overhears only a sentence fragment: only that fragment's proposition/scope can be attributed.
5. A self-reports “I saw X”: preserve it as A's claim; do not mark an established witness or objective fact.
6. A tells B a fact but not C: only B can receive the evidenced disclosure; no group broadcast.
7. A disclosure addressed to B but with no delivery/read evidence remains `addressed-only`; it grants no `knows`.
8. A explicitly reads/hears a supported disclosure: knowledge begins at the evidence position, not earlier.
9. A tells B; B later tells C: C learns only at the second independently evidenced disclosure.
10. A lies to B: B may believe the false claim; world truth remains separate and the lie does not grant A's knowledge to B.
11. A suspects X: suspicion is not knowledge or objective fact.
12. A witnesses an action but not hidden motive: motive is not added to A's knowledge.
13. Narrator-only stage direction/internal monologue does not become character knowledge.
14. A quote naming a character does not prove that character heard/read it.
15. Ambiguous aliases, pronouns, unnamed roles, multiple possible recipients or conflicting identity snapshots remain unresolved.
16. A correction preserves the earlier belief historically and adds a later grounded transition.
17. Later evidence cannot backdate knowledge; source ordinal/offset ordering is deterministic under repeated timestamps.
18. Duplicate/replayed proposals are idempotent; same display name in two characters cannot merge identities.
19. Cross-chat/branch evidence, dangling claim IDs, cross-generation IDs, fabricated IDs and model-supplied verification flags are rejected.
20. Exact source range validation covers punctuation, casing, Unicode, emoji, combining marks, CRLF/LF, surrogate boundaries and repeated phrases.
21. Partial/invalid multi-record groups publish none of that record's dependent path while preserving unrelated valid claims.
22. One chunk fails, retries, or is cancelled: completed chunks remain resumable, but no partial knowledge plane is published.
23. Erasing an event/claim removes all dependent witness, disclosure and knowledge records from memory and backups.
24. Erasure racing publication/restore/retry cannot resurrect a record; tombstones dominate in either queue order.
25. Editing/deleting/truncating a source invalidates every dependent path; stale offsets are never shifted.
26. Two concurrent generations cannot mix claim IDs, knowledge records, branches, revisions or leases.
27. Malformed persisted knowledge-plane records are reported as corrupt/fail closed; do not silently replace with an empty plane.
28. Legacy v1 memory without a knowledge plane remains readable and is preserved on unrelated writes.
29. Logs and telemetry contain no quote contents, private knowledge, raw provider payloads, credentials or endpoints.
30. Repeated extraction from identical sources and pipeline version produces identical stable IDs, ordering and validation outcomes.

## 8. Acceptance gates and ownership

**Gate 2A — schema and pure validation:** additive plane, typed validators, stable references, exact evidence, identity resolution, deterministic admission statuses, migration compatibility and adversarial pure tests.

**Gate 2B — production pipeline:** provider response contract, chunk worker, cross-chunk merge, final publication barrier, runtime reconciliation, source invalidation, erasure, backups, tombstones, concurrency/recovery tests and exact-SHA full CI.

**Gate 2C — independent audit:** inspect live source/diff and all exact-SHA CI jobs/logs; verify no prompt/POV path consumes unresolved knowledge. Slice 2 is not accepted until this gate passes.

Builder owns production implementation. Auditor owns architecture, test design, test files, checkpoint and independent verification. Work on `main` only; preserve the backup branch unchanged. No Slice 3/R4C/R5 or live host/device testing until this slice and subsequent planned gates are accepted.


## Live implementation preflight and Gate 2B handoff (2026-12-30)

The original “no persisted knowledge plane” finding above is a historical finding from the plan's initial baseline, not a description of the current tree. A fresh preflight at `9c736ab80e907f6157cb3679905190077255fc75` found a partial Gate 2A implementation: `conversation-memory-knowledge.js` provides schema/pure validation/reconciliation/erasure helpers; `conversation-memory.js` creates and structurally validates the plane and includes claim erasure/ledger filtering. The existing pure-validator test file is `extension/tests/conversation-memory-knowledge.test.js`.

The same preflight confirmed that production integration is still absent: the chunk worker accepts and persists claims only; the chunk-store merge/publication path publishes claims only; `reconcileConversationMemory()` does not invoke `reconcileKnowledgePlane()`; and no lifecycle path creates or publishes observations, disclosures or transitions. The current five-store publication barrier is the required single commit point and must be extended rather than bypassed.

**Gate 2A status:** the current checkpoint contains no independent Gate 2A acceptance record. The pure implementation and passing general CI do not substitute for that audit. Do not represent Gate 2A as accepted until the auditor records an explicit decision.

**Admission constraint:** the current proposal validator emits observations only as `source-grounded-review-required`, disclosures only as `addressed-only` or `unresolved`, and rejects `knows` without deterministically established acquisition/delivery. The persisted validator disallows deterministically established observations/disclosures. No trusted deterministic delivery/read receipt or sensory-observation signal has been established in the host contract. Gate 2B must preserve this fail-closed behavior; provider assertions, recipient metadata, scene presence, group membership or speaker labels cannot be promoted into proof. A future trusted acquisition mechanism must be separately justified and tested before any `knows` permission is admitted. Until then, knowledge records remain review-required/addressed-only/unresolved and are not POV permissions.

**Gate 2B implementation handoff:** see [R4B Slice 2 Gate 2B production integration handoff](R4B_SLICE2_GATE2B_HANDOFF.md). It defines the production file boundary, provider response shape, chunk-local and cross-chunk reference rules, atomic publication, reconciliation, erasure/backup/restore, concurrency/privacy invariants, 40 adversarial regression cases and exact-SHA GitHub Actions verification.

**Verified preflight evidence:** live `main` was `9c736ab80e907f6157cb3679905190077255fc75`; protected backup remained `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`. Exact-SHA Actions run [#988](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52797925700), run ID `52797925700`, job ID `163427691449`, checked out that exact SHA and passed 644/644 full-suite tests, all focused suites and configured syntax checks, with zero failures/cancellations/skips/todos. This verifies the baseline only; it does not accept Gate 2A or Gate 2B.

**Status:** Gate 2B has an auditor-authored implementation contract but no production implementation or acceptance. Gate 2C remains outstanding. Slice 2, Slice 3, R4C and R5 remain incomplete/out of scope as specified above.


## Gate 2B — post-implementation independent audit (2026-12-30)

The production integration is committed at implementation SHA 967beb352d72c84475271c13ae3246cb29aee869. The auditor's subsequent commits modify tests only; no production file or workflow file was changed during this audit. The protected branch backup/pre-r3-prompt-assembler remains at a269b3c16aa1c09efc79e5d09001d4e43442b3b4.

**Gate 2B is not accepted.** A new adversarial cross-chunk regression demonstrates that a transition in a later chunk cannot reference a valid observation/disclosure candidate from an earlier chunk. validateProposedKnowledgeRecords() and validateKnowledgeChunkRecords() validate acquisition evidence against the full canonical source snapshot, but then incorrectly require that evidence to also be one of the later chunk's own accepted claim support groups. The later chunk's claim is correctly restricted to its owned evidence, so this condition makes the required cross-chunk acquisition path impossible. The transition's own support groups must remain chunk-local and exact; acquisition descriptor groups must remain canonical/full-source validated and then match exactly one previously validated candidate during complete-set resolution by stable claim ID, character ID, kind and evidence.

**Auditor-owned fixture corrections:** worker mocks now return the complete structured response shape, and the restart fixture uses the current worker pipeline version. The worker suite then passed 7/7. Existing structured publication fixtures were updated to supply the required empty knowledge arrays. Two direct resolver regressions cover missing, ambiguous and backdated acquisition candidates; these passed. The positive cross-chunk acquisition regression remains the single failure.

**Exact-SHA CI:** run #1047 (https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52806807414), run ID 52806807414, job ID 163458041328, checked out and explicitly verified 704a65bdf34c5d70f66d93eed36bc86c5dd46b5e. Focused R3 suites passed 57/57; chunk worker passed 7/7; structured extraction passed 50/51 with the cross-chunk positive case failing. Atomic publication, focused Conversation Memory, R4 integration, full extension suite and syntax checks were skipped by the workflow after the failure. This run does not establish complete regression or syntax success.

**Next action:** Builder must correct the two acquisition-evidence linkage checks without weakening transition-local claim support or canonical candidate validation. The auditor will then add/retain end-to-end publication and lifecycle regressions, independently inspect the production diff, and rerun focused and full GitHub Actions verification against the exact final SHA. Do not start Slice 3, R4C or R5; Gate 2C remains outstanding.

## Final implementation and acceptance record (2026-12-30)

Slice 2 was implemented on the existing schema-v5 conversation-memory, chunk-worker and atomic-publication paths. Gate 2A's pure validators and compatibility boundary, Gate 2B's real provider-to-worker integration and stale-evidence backup restore, and Gate 2C's prompt/POV firewall criterion were independently reviewed and accepted. The exact scope, test evidence, limitations and CI logs are recorded in `docs/PROJECT_CHECKPOINT.md` under “R4B Slice 2 — final independent acceptance”.

Acceptance is intentionally bounded: observations are review-required, disclosures are addressed-only/unresolved, and `knows`/`unaware` are rejected because the current host contract provides no deterministic sensory or delivery/read receipt. Slice 2 is an evidence ledger, not a character-POV permission system or a claim of full epistemic admission. Hierarchical summaries/consolidation and relevance retrieval remain subsequent R4B work; prompt compaction/reconstruction remains R4C.