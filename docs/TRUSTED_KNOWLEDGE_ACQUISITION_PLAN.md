# Trusted Knowledge Acquisition: Architecture and Implementation Plan

**Intended repository path:** `docs/TRUSTED_KNOWLEDGE_ACQUISITION_PLAN.md`
**Status:** Design proposal only. Nothing here is implemented, tested or accepted.
**Basis:** Static reading of the supplied `main` ZIP on 30 December 2026. No code or tests were run. The ZIP carries no verified commit SHA here, so re-pin it before use.

---

## 0. Verified current state

### 0.1 What the source contains

| Area | Observed |
|---|---|
| Knowledge plane | `conversation-memory-knowledge.js`: schema v1 with `observations`, `disclosures`, `transitions`; proposal, chunk and plane validators; reconciliation; erasure helpers |
| Provider | `conversation-memory-profile.js` requests the three knowledge arrays and validates proposals |
| Chunk pipeline | The chunk worker passes knowledge results; the chunk store validates, merges and publishes them in the final transaction and nulls `resultKnowledge` |
| Admission | Observations are `source-grounded-review-required`; disclosures are `addressed-only` or `unresolved`; `knows` is rejected. No production route to `knows` exists |
| Consumers | No use of the knowledge plane found in `prompt-assembler.js`, `playthrough-runtime.js` or `lore-engine.js` |
| Database | `FictionLabBlueprints` version 5 |

**Documentation drift.** `PROJECT_CHECKPOINT.md` and the Gate 2B handoff say production knowledge integration is absent. The source shows that it is present. I found no recorded Gate 2A or Gate 2B acceptance. Treat this code as **present and unaudited**.

### 0.2 Host signals

| Signal | Exists | What it proves |
|---|---|---|
| Message text, role, display name | Yes | The text is in this chat |
| Stable message ID | Yes, stamped by the extension in `message.extra` | Which message, not who perceived it |
| Recipient metadata | Read if present; I found no production writer in the extension | An addressee hint at most |
| Character registry from host avatars | Yes | Identity of host characters only |
| Lifecycle events (sent, received, edited, deleted, swiped) | Yes | The transcript changed |
| Delivery, open, read, perception, comprehension | **No** | Nothing |

### 0.3 Findings that constrain the design

These come from reading the code and need confirmation by test. They are **not** silently added to Gate 2B scope; the auditor decides where each belongs.

| ID | Finding | Consequence |
|---|---|---|
| F1 | Any rejected knowledge proposal makes the profile adapter throw, discarding the whole chunk, including valid claims. A disclosure is rejected unless host recipient metadata matches. | In ordinary chats, one proposed disclosure can block extraction. This also conflicts with the handoff's "unrelated valid claims may survive". |
| F2 | `sourceHash` includes the whole character registry. | Adding or renaming any host character can invalidate every evidence reference. |
| F3 | Records bind `sourceOrdinal`, and reconciliation requires an exact match. | Deleting or inserting one early message drops all later knowledge records. |
| F4 | Claim IDs hash model-written claim text; record IDs hash model-chosen scope and mode. | Retries can yield different IDs for the same fact. A record-level erasure tombstone may not block a reworded re-extraction. |
| F5 | Knowledge support must equal whole claim support groups. | Evidence for *what* was said cannot be separated from evidence that someone *acquired* it. |
| F6 | As a result of F5, a transition can cite only its own claim's evidence. | Real cross-chunk acquisition ("letter in chunk 1, read in chunk 4") looks unreachable. |
| F7 | `conversation-memory-store.js` re-verifies dialogue against canonical sources on write and restore, but not knowledge records. | A structurally valid forged or stale knowledge record can pass the store boundary. Restore can bring back records for deleted messages until the next reconciliation. |
| F8 | Identity resolution requires the character's name inside the evidence quote. | Pronoun-only passages, user personas and non-host NPCs stay unresolved. |

---

## 1. Objective and principles

Establish when a character actually acquired information, and keep five things distinct:

1. **Exists:** the proposition appears in the narrative.
2. **Accessible:** the character could have reached it.
3. **Exposed:** it actually reached the character's senses or inbox.
4. **Acquired:** the character perceived it (and understood it, where relevant).
5. **Established:** an authority the system trusts confirms item 4.

The central conclusion: **the host provides no signal that can verify items 3 to 5.** Text analysis can find candidates. In the minimum capability, only the author can establish them. That is a declaration of canon, not a technical verification, and the data and UI must say so.

## 2. Epistemic requirements

None of these is sufficient on its own, and no combination of them is either: presence, proximity, group membership, being the addressee, send or delivery without reading, being mentioned, a speaker's statement without evidence of receipt, message order, model confidence or assertion, inferred relationships, or the mere existence of an observation record.

Each rule is enforced structurally: these inputs can create a candidate, but no code path converts a candidate into an attestation.

---

## 3. Data model

### 3.1 Separate the questions

The current single `state` field mixes attitude, evidence and lifecycle. Use separate fields.

| Field | Values | Meaning |
|---|---|---|
| `stage` | `addressed`, `exposed`, `perceived`, `comprehended` | How far the information got |
| `fidelity` | `full`, `partial`, `distorted`, `unknown` | How much arrived, and how accurately |
| `attitude` | `accepts`, `doubts`, `rejects`, `suspects`, `unstated` | What the character makes of it |
| `verification` | `candidate`, `review-required`, `author-attested`, `runtime-verified` (reserved) | Who vouches for the acquisition |
| `standing` | `active`, `disputed`, `retracted`, `superseded`, `unresolved` | Current standing of the record |
| `basis` | `explicit`, `inferred` | Whether the text states it or someone deduced it |

### 3.2 Propositions

Acquisition points to a **proposition**, not to model prose.

- `propositionId`: assigned once and stored. Extracted claim IDs are links to it, never its identity.
- `form`: `fact` (P) or `attributed-claim` (X asserted P).
- `worldStatus`: `author-true`, `author-false`, `contested`, `unknown`. Only the author sets the first two.
- `contentAnchors`: evidence for what the information is.
- `versionOf`: links different versions of the same fact.

"Ben knows that Ana said the bridge is safe" and "Ben knows the bridge is safe" are different records. The second needs `worldStatus: author-true`.

### 3.3 Acquisition record

```json
{
  "acquisitionId": "acq:<sha256>",
  "characterId": "character:<avatar>",
  "propositionId": "prop:<id>",
  "mechanism": "read",
  "providerCharacterId": null,
  "sourceObjectId": null,
  "contentAnchors": [],
  "acquisitionAnchors": [],
  "parentAcquisitionIds": [],
  "stage": "comprehended",
  "fidelity": "full",
  "attitude": "unstated",
  "basis": "explicit",
  "verification": "author-attested",
  "standing": "active",
  "authorityClass": "E1",
  "attestation": { "actionId": "<local random id>", "memoryRevision": 12 },
  "scopeLimits": []
}
```

`contentAnchors` and `acquisitionAnchors` are deliberately separate (fixes F5 and F6).

### 3.4 Evidence anchors

```json
{ "messageId": "...", "textHash": "sha256(role, text)", "start": 0, "end": 42, "quote": "exact slice" }
```

- No registry and no ordinal in the anchor (addresses F2 and F3). The existing `dialogueSourceHash` already has the right shape.
- Identity is validated separately against the registry, so a registry change can flag a character binding without invalidating the text evidence.
- Chronology is **computed** from the current canonical snapshot as (ordinal, offset), never accepted from a provider.
- If a reorder changes the relative order of an acquisition and its parent or correction, mark both `unresolved`.
- Offsets are never shifted heuristically. Surrogate and exact-slice checks stay as they are.

### 3.5 Deterministic identifiers

`acquisitionId = SHA-256(canonical JSON [version, scope, chat, branch, characterId, propositionId, mechanism, sorted acquisition anchors (messageId, textHash, start, end)])`

Excluded: model prose, scope wording, ordinals, registry contents, verification and standing. Attesting a record therefore does not change its ID.

Determinism holds for identical inputs. It cannot make a model choose the same span twice. Overlapping candidates for the same character and proposition are grouped for review, never merged automatically.

### 3.6 Validation rules

- Every ID, hash, offset, ordinal, speaker and recipient is derived from the canonical snapshot or assigned locally. Provider values are ignored.
- Exactly one acquiring character per record. Groups are expanded only by the author, one record each.
- `parentAcquisitionIds` must exist, share chat and branch, precede the child, and form no cycle.
- `author-attested` can be written only by the local author-action path (section 4.3).
- Bounds: reuse `KNOWLEDGE_LIMITS`; add limits for propositions, parents (8) and chain depth (16).

---

## 4. Trust model and authority

### 4.1 Evidence classes

| Class | Source | Can authorize `knows`? |
|---|---|---|
| E1 | Explicit author declaration through extension UI | **Yes** |
| E2 | Trusted runtime event that FictionLab itself generates and validates | Not now; none exists. Separate gate required |
| E3 | Structured narrative event with validated provenance (parsed markers, explicit narration) | No. Candidate only |
| E4 | AI-extracted candidate with exact quotes | No |
| E5 | AI inference | No |

**AI-written story text is not author canon.** An assistant message saying "Mira read the letter" is in the transcript, but a model produced it. It stays E3 or E4 until the author confirms it. The same applies to any marker syntax typed into message text: the channel does not prove who wrote it.

No rule promotes a record upward. Repetition, agreement between several extractions and high confidence change nothing.

### 4.2 Technically verifiable, author-declared, inferred

| Technically verifiable | Author-declared canon | AI inference |
|---|---|---|
| This exact text is at these offsets | The character perceived or understood it | The character "probably" heard |
| Message order in the current snapshot | The proposition is true or false in the story | Motive, attention, belief |
| A registry ID matches a name | Which person a pronoun means | Pronoun resolution |
| A local action recorded an attestation | A character forgot | Implied disclosure |

### 4.3 Author confirmation and correction

Actions, each on one record: **Confirm**, **Confirm partial** (author selects the exact span), **Misheard or misunderstood** (author writes the character's version as a separate proposition), **Reject**, **Dispute**, **Retract**, **Set world truth**, **Add manually**.

- The review screen shows character, proposition, both sets of quotes, mechanism and the parent chain.
- "Comprehended" is a separate, explicit choice. Confirming exposure never implies it.
- No "confirm all" in the minimum version.
- A rejection is stored (hashes only) so that re-extraction does not keep re-proposing it.
- The write uses the current memory revision (CAS) and erasure-ledger revision. A conflict reloads; it does not overwrite.
- Manual additions without a text anchor are labelled `author-declared-without-source`. Whether they are allowed is an open question (Q3).

Limit: JavaScript cannot prevent another extension or raw IndexedDB access from forging an attestation. The guarantee is against model and provider output, not a hostile local process.

---

## 5. Acquisition mechanisms

For all mechanisms: **source** is established by canonical anchors; **acquiring identity** by a unique registry match plus the author's confirmation; **authorization** by E1 only. The table lists what differs. "Candidate evidence" never authorizes anything.

| # | Mechanism | Candidate evidence needed | Exposure | Perception | Comprehension | What stays uncertain |
|---|---|---|---|---|---|---|
| 1 | Direct observation | Text describing the character perceiving the event | Character and event in one perceptual situation, stated | Explicit "saw", "watched" or equivalent | Needed if meaning matters | Attention, motive, unseen parts |
| 2 | Hearing speech | Exact utterance plus text showing this listener heard | Audible to this listener | Explicit reaction or narration | Language, noise, attention | How much was heard |
| 3 | Reading | The content plus a reading act by this character | Object available and opened | Read, not merely opened | Required | Skimming, partial reading, encryption |
| 4 | Direct disclosure | Utterance, identified recipient, evidence of receipt | Told to the recipient | Acknowledgement or narration | Required | Belief, attention |
| 5 | Intermediary | Two hops: A to B acquired, then B to C | Per hop | Per hop | Per hop | What B changed or omitted |
| 6 | Documents, recordings, objects | Object ID, content version, access act by character | Had the object and accessed that part | Viewed or played | Required | Which part, which version, tampering |
| 7 | Sequence of events | All prerequisite acquisitions | Per prerequisite | Per prerequisite | The **conclusion** is a separate record | Whether the character drew it |
| 8 | Partial or misunderstood | Exact received fragment or stated misreading | As relevant | `fidelity: partial` or `distorted` | The character's version is its own proposition | The boundary of what arrived |
| 9 | Correction, contradiction, retraction | A later statement plus acquisition of it by this character | As 2 to 6 | As 2 to 6 | Required | Whether the character accepts it |

Notes:

- **Intermediary:** C's record lists B's as parent. A retraction or erasure of the parent marks or removes children (sections 8 and 9). C never inherits more scope than B had.
- **Documents:** `sourceObjectId` is assigned by the author. Editing the object creates a new version; earlier readers keep the earlier version.
- **Sequence:** deductions are never automatic. "Saw the muddy boots" and "heard the gate" do not yield "knows who left" unless the author attests it.
- **Correction:** a correction changes nothing for a character who did not acquire it.
- **Deterministic verification:** none of the nine can be deterministically verified from current host signals. Exact quote location can.

---

## 6. Knowledge-state authorization

A character `knows` proposition P at position T, on a given branch, only when **all** hold:

1. An active acquisition exists for that character and P, at or before T.
2. `verification` is `author-attested` (or `runtime-verified` after a future gate).
3. `stage` is `comprehended`, or `perceived` for a proposition the author marks as needing no comprehension.
4. `fidelity` is `full`, or P is exactly the attested fragment.
5. `attitude` is `accepts` or `unstated`.
6. P is a `fact` with `worldStatus: author-true`, or an `attributed-claim` whose utterance the author confirms.
7. Every parent and anchor is currently valid, and identity resolves uniquely.
8. No active dispute or retraction applies to the acquisition, and no forgetting record applies.

`knows` is **derived at read time**, never stored as a flag. This removes a whole class of stale-cache bugs.

### 6.1 Derived labels (evaluate top down; first match wins)

| Label | Rule |
|---|---|
| `retracted` | The acquisition or its attestation was withdrawn |
| `disputed` | Conflicting active records, or an author dispute |
| `misunderstood` | `fidelity: distorted` |
| `knows` | All eight conditions above |
| `believes-false` | Attested and accepted, but P is `author-false` |
| `source-grounded-review-required` | Exact evidence exists, not attested |
| `addressed-only` | Only addressing evidence |
| `exposed-but-unverified` | Exposure evidenced, perception or comprehension not |
| `unresolved` | Identity, order or evidence cannot be settled |
| (no record) | **Unknown.** Never "unaware" |

Acquiring a statement never proves it true. A character who has heard an unverified statement knows at most that it was said.

### 6.2 Migration from the v1 states

| v1 | Migrates to |
|---|---|
| `believes` | `attitude: accepts`, `review-required` |
| `suspects` | `attitude: suspects`, `review-required` |
| `mistaken` | `attitude: accepts`; the grounded contradiction is linked, `review-required` |
| `unknown` | `standing: unresolved` |
| `knows`, `unaware` | Should not exist. Treat as corruption and fail closed |

Nothing migrates to `author-attested`.

---

## 7. Persistence and integration with R4B Slice 2

### 7.1 Placement

Keep one document and one barrier. Extend `knowledgePlane` to **schema version 2**, adding `propositions`, `acquisitions` and `reviewDecisions`. No IndexedDB version bump or new store.

- `observations` and `disclosures` remain the **candidate layer**.
- `transitions` remain the history of candidate attitudes.
- `acquisitions` are the only records that can yield `knows`.

Author records are canon, not derived data. Re-extraction must carry them forward byte for byte unless reconciliation or erasure removes them.

### 7.2 Flow

1. **Chunk extraction** proposes candidates. It cannot write `acquisitions` with any attested status; chunk validators reject the field.
2. **Chunk write** stays fenced by parent lease, generation, chunk lease, manifest hash and source fingerprint.
3. **Merge** orders claims, then propositions, then observations and disclosures, then candidate links. Result is independent of completion order.
4. **Cross-chunk references** resolve by anchors and stable IDs in a second phase. Zero or several matches leave the link `unresolved`. It does not fail unrelated records.
5. **Reconciliation** runs against the same canonical snapshot.
6. **Publication** stays the single existing transaction: re-check job and generation fencing, chunk set, memory revision, erasure-ledger revision, then write and scrub chunk payloads.
7. **Author actions** use the store's per-chat queue, with the same CAS and ledger checks, and the same canonical re-verification that dialogue has (closes F7).

### 7.3 Concurrency and recovery

| Situation | Required behaviour |
|---|---|
| Author confirms during a running generation | Memory revision changes, so publication is rejected. Completed chunks should be reusable for a re-merge; **verify that the current pipeline can do this** |
| Cancellation | No partial plane; last valid memory stays |
| Retry | Same inputs and results give same IDs; review decisions suppress rejected candidates |
| Stale worker | Lease and generation checks reject it |
| Two tabs | Revision CAS; loser reloads |
| Source edit mid-extraction | Fingerprint check blocks publication |
| Host edit between final snapshot and commit | Residual race. Cannot be atomic. Caught by reconciliation and by read-time anchor checks |

No asynchronous work may be awaited inside the final readwrite transaction. Precompute, then compare revisions inside it.

### 7.4 Backup and restore

A backup includes the v2 plane. Restore applies the current erasure ledger, then re-verifies every anchor against current sources, and quarantines failures as dialogue restore already does. Quarantined records never yield any derived state.

---

## 8. Contradictions and changing information

| Case | Handling |
|---|---|
| Conflicting accounts | Separate propositions linked by `versionOf`; `worldStatus: contested` |
| False statement or deliberate lie | Listener may hold `accepts`; truth stays separate. The liar's own knowledge is a separate record. Intent to deceive is author-declared, never inferred |
| Misheard | The character's version is a new proposition; `fidelity: distorted` |
| Partial understanding | `fidelity: partial` with the exact fragment |
| Correction | Append a new acquisition that supersedes, only for characters who receive it |
| Retraction by a speaker | A new proposition; earlier listeners are unaffected until they acquire it |
| Retraction by the author | The record was never canon: `retracted`, and children become `unresolved` |
| Later found false | `worldStatus` changes. Derived labels change on the next read; history stays |
| Forgetting | **Deferred.** If added: E1 only, an interval record, never inferred, never deletes history |
| Different versions held | Normal. Each character's records point to their own version |

"Retraction by a speaker" is an in-story event. "Retraction by the author" is an edit to canon. The UI must not confuse them.

Time: queries take a position T. A later correction does not change the answer for an earlier T. A change to `worldStatus` should carry its own effective position if truth changes in-story (Q6).

---

## 9. Privacy, erasure and lifecycle

Erasure and invalidation differ. **Erasure** must leave tombstones and scrub backups. **Invalidation** (edit, delete, swipe) removes dependants from live memory.

| Object | On source erasure |
|---|---|
| Acquisition records | Removed if any required anchor is erased |
| Propositions | Removed when no surviving content anchor remains |
| Child acquisitions | Removed if the only parent chain passes through an erased record, even if attested |
| Transitions | Cascade |
| Derived states | Nothing to purge, because they are computed |
| Caches and prompts (future) | Keyed by memory and ledger revision; dropped on change |
| Chunk payloads | Scrubbed; late results rejected by ledger check |
| Backups | Scrubbed on explicit erase; filtered again on restore |
| Review decisions | Removed with their subject, except the hash-only tombstone |

Rules:

- Tombstones block at three levels: record ID, **anchor key** (textHash plus span, per character) and source. The anchor key stops reworded re-extraction (F4). Overlapping spans are blocked too.
- A record erasure must not broaden into source-wide deletion.
- No orphan: publication and restore fail closed on any dangling reference.
- Unsalted hashes of short quotes can be guessed. Evaluate a per-chat keyed hash, with a defined rule for restoring the key (Q7).
- When a source is edited, attested records bound to it are removed. Do not keep a stub naming the character and fact. The UI may show a count: "3 confirmations need redoing".
- Deletion without explicit erase may leave quotes in older backups. Decide whether that is acceptable (Q8).
- No quotes, propositions or character knowledge in logs or errors.

Erasure cannot recall text already sent to a model provider or copied by the user.

---

## 10. Adversarial tests

"Before" means before any author attestation. None of these tests has been run.

| ID | Scenario | Expected state | `knows` permitted |
|---|---|---|---|
| T1 | Present but not paying attention | `exposed-but-unverified` | No |
| T2 | Hears words, does not understand | `perceived`; `exposed-but-unverified` for the meaning | No for the meaning; the author may attest that sounds were heard |
| T3 | Message sent, never opened | `addressed-only` | No |
| T4 | Opened, not read or understood | `exposed-but-unverified` | No |
| T5 | Receives through an intermediary | Before: review-required. After both hops are attested: acquired at hop 2 | Only for the relayed scope, after attestation |
| T6 | Two share a scene; only A witnesses | A review-required; B no record | A only, after attestation. B no |
| T7 | Falsely identified as recipient | Candidate rejected or `unresolved` | No |
| T8 | AI invents an acquisition with no matching quote | Candidate rejected; unrelated claims survive | No |
| T9 | AI cites a real quote that does not support acquisition | `review-required` | No |
| T10 | Duplicate candidates | One record, or a review group if spans differ | No change |
| T11 | Conflicting acquisition records | `disputed` | No until the author resolves |
| T12 | Acquisition in chunk N, reference in N+k | Unique anchor match links it; otherwise `unresolved` | Only if attested |
| T13 | Chunk completion reordered | Identical IDs and order | No change |
| T14 | Reprocess or retry | Idempotent; attestations preserved; rejected items stay rejected | As before |
| T15 | Concurrent publication or author write | One commit wins; no mixed revision | As in winning revision |
| T16 | Source edited after attestation | Record and children removed | No |
| T17 | Unrelated early message deleted | Record survives; chronology recomputed | As before |
| T18 | Unrelated host character added | Record survives | As before |
| T19 | Source erased after attestation | Gone, with cascade and tombstones | No |
| T20 | Restore an old backup after erasure | Erased records do not return | No |
| T21 | Restore after a source edit | Stale record quarantined | No |
| T22 | Correction acquired by A, not B | A updated from that point; B keeps old version | Per character and time |
| T23 | Author retracts an attestation | `retracted`; children `unresolved` | No |
| T24 | False information told as truth | Listener: knows it was said; `believes-false` for the content | Yes for the attested utterance; no for the content |
| T25 | Pronoun or duplicate alias | `unresolved` | No until the author picks |
| T26 | Marker or narration written by the model | E3 candidate | No |
| T27 | Provider sends `verification: author-attested` or IDs | Field ignored or record rejected | No |
| T28 | Forged record via direct `store.write` | Write rejected | No |
| T29 | Branch or chat copy | No inherited attestation | No |
| T30 | Query at a position before acquisition | Unknown | No |
| T31 | Cycle or missing parent | Rejected | No |
| T32 | Host edit between snapshot and commit | Read-time anchor check excludes the record | No |

Test method: assert persisted IndexedDB state, backup contents and scrubbed chunk payloads, not just return values. Use controlled promises for races.

---

## 11. Implementation phases

### Phase 0: Establish the baseline
- **Depends on:** auditor decision.
- **Work:** pin the SHA; reconcile the checkpoint with the code; audit Gates 2A and 2B; write failing tests for F1 to F7; decide which fixes belong to Gate 2B.
- **Files:** tests and docs; fixes in `conversation-memory-profile.js`, `-store.js`, `-knowledge.js`.
- **Contract / migration:** none, except the fix for F2 and F3, which changes reconciliation semantics and needs its own decision.
- **Acceptance:** each finding confirmed or refuted by a test; full exact-SHA CI.
- **Risk / rollback:** fixes can weaken validation. Revert per commit; keep fail-closed tests.

### Phase 1: Contract and reader
- **Depends on:** Phase 0.
- **Files:** `conversation-memory-knowledge.js`, `conversation-memory.js`.
- **Contract:** v2 schema, anchors, IDs, validators, derivation function. No writers.
- **Migration:** read v1 as candidates; do not rewrite on read.
- **Tests:** pure determinism, derivation and migration.
- **Risk:** today's validator rejects any plane version other than 1, so an older build would treat v2 memory as invalid. Ship the v2 reader before any v2 writer.
- **Rollback:** safe while nothing writes v2.
- **Acceptance:** derivation is total over all field combinations; no v1 input yields `knows`.

### Phase 2: Lifecycle safety
- **Depends on:** Phase 1.
- **Files:** `-store.js`, `-chunk-store.js`, `conversation-memory.js`, `-runtime.js`.
- **Contract:** carry-forward, reconciliation, tombstones, restore quarantine, canonical verification.
- **Migration:** a plane upgrades to v2 only on a write that needs it.
- **Tests:** T13 to T23, T28, T32.
- **Risk:** transaction lifetime, data loss. **Rollback:** disable v2 writes, keep the reader and tombstone enforcement. Never roll back erasure filtering.
- **Acceptance:** all listed tests pass, with zero orphaned references under injected failures.

Erasure is built **before** anyone can create a trusted record.

### Phase 3: Author attestation
- **Depends on:** Phase 2.
- **Files:** new `conversation-memory-attestation.js`; `conversation-memory-ui.js`; `index.js`; CI workflow syntax list.
- **Contract:** author actions and review decisions. Feature flag, off by default.
- **Migration:** none.
- **Tests:** T1 to T11, T24 to T27, T29 to T31; UI action tests.
- **Risk:** review fatigue leads to careless confirmation. **Rollback:** hide the UI; records stay readable and erasable.
- **Acceptance:** `knows` arises only through a UI action path.

### Phase 4: Candidate quality
- **Depends on:** Phase 3.
- **Files:** `-profile.js`, `-chunk-worker.js`, `-chunk-store.js`.
- **Contract:** separate content and acquisition evidence; anchor-based cross-chunk links.
- **Tests:** T8, T9, T12 to T14 on synthetic and permissioned real-chat fixtures.
- **Risk:** provider output failures. **Rollback:** previous prompt and parser.
- **Acceptance:** an invalid candidate never discards valid claims.

### Phase 5: Consumption (deferred, R4C)
Prompt use needs its own specification. It must define what "no record" means in a prompt. Treating it as "the character does not know" would make characters lose ordinary knowledge; treating it as permission would leak secrets.

---

## 12. Mandatory constraints (how this proposal complies)

- Design only. No production code, test, workflow, plan or checkpoint was edited.
- No implementation or test success is claimed.
- No existing validation or erasure protection is relaxed. F2 and F3 need a narrower binding, which the auditor must approve explicitly.
- AI output cannot grant `knows`.
- Gate 2B scope is unchanged by this document.
- No delivery, reading, perception or comprehension signal is assumed.

---

## 13. Final recommendations

### 13.1 Recommended architecture
AI proposes, the author attests, code derives. Candidates stay in the existing observation and disclosure arrays; attested acquisitions and propositions are added to the same plane and published through the same barrier; `knows` is computed at read time.

### 13.2 Minimum viable capability
- One character, one proposition, one confirmation at a time.
- Mechanisms: observation, hearing, reading, direct disclosure, one intermediary hop, partial.
- Confirm, reject, retract, set world truth.
- Exact anchors, erasure, backup quarantine.
- No prompt consumption.

The honest cost: `knows` will be sparse, because it requires manual work. That is acceptable for proving the model, not necessarily for daily use.

### 13.3 Defer
Runtime delivery or read receipts; rule-based or model-based auto-confirmation; bulk confirm; forgetting; automatic deduction; group expansion; cross-branch transfer; non-English attribution rules; NPC and persona identities beyond host characters; prompt injection.

A possible later step is an author-configured policy such as "trust explicit narration in messages I wrote". It is a new authority rule and needs its own gate.

### 13.4 Unresolved questions and assumptions

| ID | Question |
|---|---|
| Q1 | Does accepting or not swiping an AI reply imply canon? This design says no |
| Q2 | How much review effort will the author tolerate? |
| Q3 | Allow attestations with no source text? They cannot be invalidated by source changes |
| Q4 | How are user personas and lorebook NPCs given stable IDs? |
| Q5 | Does comprehension need confirmation for simple observations? |
| Q6 | How is in-story change of truth represented? |
| Q7 | Keyed hashes for tombstones, and where does the key live? |
| Q8 | Should deleting a message scrub older backups? |
| Q9 | Can completed chunks be re-merged after an author write? |
| Q10 | Do older builds preserve unknown fields when publishing? |

Assumptions: single local user who is the author; host messages can be edited at any time; the character registry can change at any time.

### 13.5 Changes to the existing R4B knowledge-plane contract

1. Plane schema v2 with `propositions`, `acquisitions`, `reviewDecisions`.
2. Separate content anchors from acquisition anchors; replace the "support equals claim groups" rule for acquisitions.
3. Anchor on text hash and message ID; compute ordinals; validate registry identity separately.
4. Proposition IDs independent of model wording.
5. Split `state` into the fields in 3.1; derive `knows`.
6. Reject invalid knowledge candidates individually with their dependants, not the whole chunk.
7. Canonical re-verification of knowledge records at write and restore.
8. Anchor-level erasure tombstones.
9. A local-only author write path; `deterministically-established` stays forbidden until a runtime signal passes its own gate.

### 13.6 Proposed gate: TKA-1, author-attested acquisition

Entry: Phase 0 complete and Gate 2C decided.

Accept only if **all** are true on one exact commit SHA:

| Criterion | Measure |
|---|---|
| Authority | 0 routes to `knows` from provider output, host metadata or AI-written text, shown by T8, T9, T26, T27 and a call-path review |
| Coverage | T1 to T32 implemented and passing; 0 skipped, cancelled or todo |
| Regression | Complete extension suite and syntax checks pass |
| Determinism | 100 runs with shuffled chunk completion give byte-identical IDs and order for identical inputs |
| Erasure | 0 erased records or orphaned references across memory, chunks and backups, in both orderings of erase against publish, retry and restore |
| Atomicity | An injected failure at each write in publication and author actions leaves prior state unchanged |
| Stability | T17 and T18 keep valid attestations |
| Compatibility | v1 and legacy fixtures remain readable and unchanged on read |
| Privacy | 0 quote or knowledge strings in captured logs and errors, using canary values |
| Containment | No prompt or POV module reads the plane |
| Audit | Independent review of source, diff and CI logs records an explicit decision |

Not required for TKA-1, and not to be claimed: live SillyTavern, Android, or provider-quality validation.


---

## 14. Auditor correction addendum — compatibility, lifecycle and gate boundaries (2026-12-30)

**Authority:** This section is normative and supersedes any conflicting or underspecified statement elsewhere in this proposal. It corrects the design only. It does not authorize production implementation, schema migration, tests, workflow changes, UI work, or acceptance of any existing gate.

### 14.1 Baseline and evidence discipline

The opening baseline in section 0 was derived from a supplied ZIP, not a verified live commit. It is historical evidence, not a current repository assertion. The latest repository commit inspected while preparing this addendum is `5f8736d7df7b5138aca68da9d3f1c60c27ddf5c8`; the Actions run associated with that SHA was still in progress at the time of inspection. Therefore:

- Do not claim that this SHA has passing CI, that the current branch is clean, or that any gate is accepted.
- Re-pin the live `main` SHA, protected backup SHA, changed-file list, relevant production source, tests, checkpoint and exact-SHA workflow checkout before implementation.
- Treat F1–F8 as findings to verify against that live baseline, not as facts inherited from the ZIP. Record each as confirmed, refuted or unresolved with source/test evidence.
- The current R4B Slice 2 production integration exists and is **unaudited / not accepted**. Historical statements in this document saying production integration is absent must not be used as current status.
- All implementation tests and syntax checks are GitHub Actions-only and must run against the exact final commit SHA. No local test result is acceptance evidence.

### 14.2 Explicit anti-downgrade and rollback contract

“Ship the v2 reader before the v2 writer” is necessary but insufficient. An older extension tab or instance may still write a v1 envelope after a newer instance has written v2. No v2 record may be silently lost or downgraded.

Before enabling any v2 writer, the design and tests must establish all of the following:

1. Every writer reads and validates the persisted schema/version and revision inside the same serialized/CAS write path used for the commit.
2. A writer that does not understand the persisted schema version must refuse the write without replacing, normalizing, truncating or clearing unknown fields. It must not reinterpret an unknown plane as an empty v1 plane.
3. A v1 writer must refuse to overwrite a v2 envelope. This must be enforced at the durable store boundary, not only in UI or caller code.
4. A v2 writer must preserve all supported legacy fields and records. Migration is an explicit, deterministic, idempotent operation; it cannot occur as a side effect of read.
5. A failed or interrupted migration leaves the previous complete envelope intact. No mixed-version envelope may be committed.
6. Rollback after v2 data exists is forward-compatible rollback only: an older reader may display a safe unsupported-version state, but it may not write. Do not claim that deploying old code is a safe data rollback.
7. Two tabs/instances with different writer capabilities must be tested in both write orderings, including stale revision, retry, restore and concurrent migration. The losing writer must reload or fail closed; it must never drop fields it does not understand.

The absence of an IndexedDB version bump does not solve application-schema downgrade. Do not use “additive in-document migration” as a substitute for writer-version fencing.

### 14.3 Candidate isolation and failure containment

The provider response has two logically separate outputs: grounded claims and optional knowledge candidates. Their failure domains must be explicit.

- Validate the response envelope and claims using the existing strict claim contract. Invalid claims, invalid source snapshots, identity mismatch or malformed top-level response structure may fail the chunk as required by the existing contract.
- Once the claim set is valid, an invalid observation, disclosure or transition candidate must not discard unrelated valid claims or unrelated valid knowledge candidates.
- Reject a malformed candidate atomically with its dependent candidate path. Never retain a transition after silently dropping the observation/disclosure it depends on. Never publish a partially normalized record.
- Candidate-level rejection must be bounded and deterministic. Record only safe reason codes and counts; do not log quotes, proposition text, private knowledge or raw provider output.
- A malformed or dangling cross-record reference rejects the affected dependent path. It must not be converted into an empty reference, a successful unresolved permission, or a broader candidate.
- Chunk publication remains atomic: claims and all admitted knowledge candidates from the complete generation publish together at the existing barrier. Candidate isolation is not permission for partial generation publication.
- Tests must distinguish (a) invalid claims, (b) one invalid knowledge candidate with valid claims, (c) invalid parent with dependent child, (d) unrelated valid candidates, and (e) malformed whole response. Assert both return values and persisted state.

This rule supersedes any broad reading of “complete knowledge validation” that makes one invalid knowledge candidate fail otherwise valid claims. It does not weaken exact evidence, identity, branch, chronology, duplicate, size or trust validation.

### 14.4 Store-boundary canonical verification

The write and restore boundary is authoritative. Validation in the provider adapter or chunk worker is not sufficient.

Before any knowledge-plane addition or changed record becomes durable, the store must independently re-derive and verify it against the canonical host snapshot and trusted identity registry. Apply this to every applicable path, including normal writes, job publication, backup creation where relevant, backup restore, migration and retry/recovery. The exact list of public store entry points must be established by call-path inspection and tests.

Required invariants:

- Re-derive message identity, exact text hash, quote slice, offsets, branch/chat identity, current chronology and character identity. Never trust persisted/provider-supplied copies merely because an earlier stage validated them.
- Validate content anchors and acquisition anchors independently; both must resolve to the same canonical chat/branch scope and satisfy their own purpose-specific rules.
- Revalidate parent references, cycles, chain depth, proposition links, character IDs, record IDs, standing and tombstones. No dangling reference may be committed or restored.
- Apply the latest erasure ledger before publication and restore. Compare memory and ledger revisions inside the same final transaction as the write. A stale preflight result cannot authorize a later commit.
- Restore must quarantine or reject stale records before they become live. Quarantined data must not be readable by a consumer or re-exported as trusted state.
- If canonical source or identity data is unavailable, fail closed for new/changed knowledge records. Do not interpret unavailable verification as an empty source snapshot.
- The existing dialogue verification is not proof that the knowledge plane is protected. Knowledge-specific verification needs independent adversarial tests at the durable store boundary.

No asynchronous operation may be awaited inside the final IndexedDB readwrite transaction. Precompute canonical verification, then compare the exact revision, ledger and fencing tokens within the transaction.

### 14.5 Tombstone and anchor-key semantics

The current phrase “textHash plus span, per character” is not yet a complete erasure contract. Before implementation, define a canonical, versioned, domain-separated anchor key, including at least chat ID, branch ID, message ID, text hash, UTF-16 start/end and stable character ID. Define whether proposition ID or acquisition mechanism participates; do not let a reworded model scope evade a tombstone.

- Tombstones contain no raw quote, proposition text, character display name or other narrative content.
- A record-ID tombstone blocks that exact record ID.
- An anchor tombstone blocks re-creation for the same character and erased evidence span, including a proposal with changed wording or a newly generated record ID.
- If overlapping-span blocking is required, define overlap precisely (half-open UTF-16 intervals) and scope it to the same canonical message/text version, chat, branch and character. Do not block an unrelated character or unrelated evidence merely because the message is the same.
- Source-wide tombstones are reserved for explicit source-wide erasure. A record-level erasure must not silently become source-wide deletion.
- Text edits create a different text hash. Specify how explicit erasure carries forward to edited text without retaining the erased quote or broadly deleting unrelated facts. Until that mapping is justified, do not claim that exact-span tombstones alone prevent every semantic rewording.
- Use a per-chat keyed digest where feasible. Define key creation, storage, backup/restore, rotation and loss behavior before claiming resistance to dictionary guessing. If key management is not implemented, document the residual guessability and do not overstate privacy.
- Tombstone merge is monotonic: concurrent erase, publish, retry and restore orderings must converge to the erased state. A stale backup or worker cannot remove or outrank a tombstone.
- Test exact duplicate spans, overlapping spans, adjacent non-overlapping spans, same span for different characters, same text in another message, edited text, branch copy, chat copy, backup restore and concurrent erase/publication.

### 14.6 Proposition and acquisition identity

“Independent of model wording” is a requirement, not a complete identity algorithm. Use two distinct layers:

1. **Proposition identity:** a locally assigned, opaque, immutable ID created when an author accepts or creates a proposition. The first accepted ID is persisted. Model-generated claim IDs and wording are aliases/evidence links only; they never determine proposition identity.
2. **Candidate fingerprint:** a deterministic, versioned fingerprint used to detect exact replay of the same normalized candidate inputs. It is not proof that two semantically similar candidates are the same proposition.

The candidate fingerprint must be derived from a documented canonical encoding and include the scope, chat, branch, stable character ID, proposition ID, mechanism and sorted canonical acquisition-anchor keys. It must exclude model prose, display names, registry serialization, source ordinal, mutable standing and attestation state. Version the encoding and hash domain.

Rules:

- Identical candidate inputs/retries coalesce idempotently.
- Similar wording or overlapping evidence does not authorize automatic semantic merging.
- Distinct propositions may use the same evidence. Distinct characters never merge merely because display names match.
- Conflicting, ambiguous or overlapping candidates remain separate review items or an explicit review group; only the author may link, merge or mark `versionOf`.
- Once an ID is persisted, edits to mutable metadata do not silently change it. A genuine new proposition/version gets a new ID and explicit relation.
- Define behavior for deleted/recreated character IDs, duplicate aliases, source edits and branch copies. Identity must never fall back to display-name equality.
- Test deterministic canonicalization, property ordering, Unicode, empty/duplicate anchors, retry, shuffled chunk completion, ambiguous semantic duplicates, same evidence/different proposition, same proposition/different character and ID collision handling.

### 14.7 Gate separation and implementation order

This proposal is a future author-attested acquisition design. It does not expand or retroactively redefine R4B Slice 2.

- **Current Gate 2B:** finish and independently verify the existing v1 candidate-plane integration, including cross-chunk acquisition references, atomic publication, reconciliation, erasure, backup/restore and exact-SHA regression. It remains non-permission-bearing. No author-attested v2 records or `knows` route are in scope.
- **Gate 2C:** independent audit of the completed Gate 2B implementation and exact-SHA CI. Gate 2C must explicitly accept or reject; passing CI alone is not acceptance.
- **TKA Phase 0:** only after Gate 2C, re-pin live baseline, verify F1–F8, inspect exact production call paths and write failing adversarial tests for confirmed findings. Do not treat a design proposal as a finding or as authorization.
- **TKA-1:** a separately approved gate for v2 schema, compatibility/anti-downgrade, candidate lifecycle, store-boundary verification, erasure/tombstones and author-attestation UI. Its entry criteria must explicitly include accepted Gate 2C and an approved migration/rollback design.
- **Prompt/POV consumption:** remains a later independent gate. No current or future candidate record grants prompt permission merely by existing.

Do not start TKA Phase 1–4 implementation until Phase 0 has a reviewed design, an explicit user-approved scope, an auditor-authored test plan and a new exact-SHA checkpoint. The current 32 scenarios are design coverage targets, not evidence of implementation or passing tests. Allocate each scenario to a phase and require all applicable tests to run; do not claim T1–T32 pass before they exist and have exact-SHA CI evidence.

### 14.8 Threat-model boundary

The author-attestation mechanism is an application-level authority boundary against provider output and model-generated content. It is not a security boundary against a hostile local process, another extension with equivalent privileges, developer tools, arbitrary IndexedDB modification, compromised browser code or a malicious extension update. Local JavaScript cannot reliably defend its own persisted state from those actors.

The UI must identify author-attested records as author-declared canon, not independently verified reality. Logs, telemetry, backups and error messages must not expose quote text or private knowledge. The design must not claim end-to-end confidentiality from the host application or local machine.

### 14.9 Acceptance evidence

No section of this proposal is implementation acceptance evidence. TKA-1 acceptance requires one exact commit SHA and independently inspected GitHub Actions logs showing all required jobs checked out that SHA, all required tests and syntax checks executed, zero failures, zero cancellations, zero skipped required steps and zero todo tests. Include explicit tests for downgrade refusal, migration interruption, candidate isolation, direct store forgery, restore after erasure, tombstone races and deterministic proposition/candidate identity.

A green workflow is necessary but not sufficient: the auditor must inspect the production diff and relevant call paths, and record the explicit gate decision. Until then, status remains **design proposal only / not authorized for implementation**.
