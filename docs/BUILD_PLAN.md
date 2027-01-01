# Overall Build Plan — FictionLab Scenario Project

> This is the project-wide overview. Detailed, independently editable checklists live in [SILLYTAVERN_RUNTIME_PLAN.md](SILLYTAVERN_RUNTIME_PLAN.md) and [FICTIONLAB_SCENARIO_EXPORTER_PLAN.md](FICTIONLAB_SCENARIO_EXPORTER_PLAN.md). The runtime and exporter are separate workstreams with separate acceptance criteria and regression suites.

> Current main reconciliation (2026-12-31): **Phase R4B implementation is complete for the authorized non-deferred scope** at exact baseline `9aa70ee4c923be141e2346951098ab989cb81550`, verified by GitHub Actions run [#1301](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52864188328): exact checkout SHA, 697/697 full extension tests, all focused suites and configured syntax checks passed; zero failures, cancellations, skips or todos. Trusted character `knows` acquisition remains explicitly deferred/fail-closed and is a separate post-R4C stage; it is not included in the R4B completion claim. Live SillyTavern/provider/Android acceptance remains deferred until after R1–R6 automated development and acceptance. The exporter remains a separate planned workstream.

## Product goal

Turn SillyTavern into a capable host for richly structured, FictionLab-style scenarios while retaining SillyTavern's provider flexibility. Preserve imported scenario structure and behaviour where the authorized export contains enough information to do so. Implement our own retrieval/runtime logic; do not depend on FictionLab's private backend or attempt to bypass its access controls.

### Non-goals

- Reproducing FictionLab's proprietary server-side LoreEngine code or claiming identical ranking behaviour without evidence.
- Circumventing subscription checks, authentication, private APIs, or access restrictions.
- Replacing SillyTavern's core or forking it before an extension-based prototype proves insufficient.
- Flattening every lore card into ordinary World Info and treating that as a lossless representation.
- Imposing a fixed 32k-character or token budget.

## Shared architecture contract

- [ ] Adopt the canonical package layout defined in [CANONICAL_PACKAGE_FORMAT.md](CANONICAL_PACKAGE_FORMAT.md).
- [ ] Validate `manifest.json` against [canonical-package.schema.json](../schema/canonical-package.schema.json).
- [ ] Add package-level validation for file existence, safe relative paths, checksums, and cross-file references; JSON Schema alone cannot inspect archive contents.
- [ ] Keep `raw/source.json` immutable and lossless; normalized index is derived and rebuildable.
- [ ] Version the package schema independently from the source platform schema.
- [ ] Preserve portrait/ICA asset files and explicit character-to-asset references without assuming filename conventions.
- [ ] Treat standalone ICA as an optional integration, not a hard runtime dependency.
- [ ] Reuse/adapt the standalone ICA project's proven storage, mapping, rendering, and management features only after auditing its current interfaces and data model; do not duplicate storage or assume compatibility without tests.

## Phase 0 — Repository, source samples, and platform validation

### Checklist
- [ ] Record target SillyTavern version(s) and supported browser/runtime environment.
- [ ] Obtain scenario exports for at least three diverse scenarios (for example: small/simple, character-heavy/group, and large/conditional) through FictionLab's supported export/save workflow, where available and authorized.
- [ ] Verify every proposed schema field across all three or more scenarios; label each field **seen in all**, **seen in some**, or **assumed** (not yet observed).
- [ ] Keep a field-evidence matrix recording scenario coverage, observed type/nullability, and the fixture/source supporting each classification. Do not promote assumed fields to verified requirements without additional evidence.
- [ ] Obtain a sanitized sample containing top-level keys, one ordinary lore card, one linked/child card, one conditional/state card, one character, one location, and asset references.
- [ ] Inventory all files in the export, including JSON, images, portrait assets, and any manifest.
- [ ] Record exact field names, types, nullability, IDs, ordering, and relationship representation; do not infer fields from screenshots or marketing descriptions.
- [ ] Preserve a pristine fixture and calculate a checksum for regression tests.
- [ ] Inspect the target SillyTavern version's actual extension APIs and prompt lifecycle hooks.
- [ ] Verify the correct interception points for prompt inspection/modification; do not assume an event name such as `generate_interceptor` exists.
- [ ] Verify whether client-side extension storage is sufficient or a small server plugin is required for durable files/indexing.
- [ ] Audit standalone ICA interfaces, storage model, portrait mapping, lifecycle hooks, and supported SillyTavern versions before choosing an adapter strategy.
- [ ] Write architecture decision records for storage, prompt hooks, package schema, and ICA integration.

### Acceptance criteria
- We can describe the real export schema from at least three diverse scenario fixtures, with each field classified as seen in all, seen in some, or assumed, and unknown fields explicitly documented.
- A minimal extension can load in the target SillyTavern version without modifying core files.
- Prompt hook tests prove exactly where extension content enters the final prompt.
- No private FictionLab endpoint or credential is required.
- The canonical package wrapper validates independently of the still-undiscovered FictionLab source schema.

## Phase 1 — Lossless importer and immutable scenario blueprint

### Checklist
- [x] Build an import wizard for authorized scenario export files.
- [x] Validate archive paths, file sizes, JSON syntax, and manifest consistency before import.
- [x] Validate the canonical manifest and declared package files, including safe paths, inventory, sizes, checksums, lore IDs, and cross-file references for canonical folder/ZIP imports.
- [x] Preserve the complete imported source payload and source asset references separately from normalized indexes.
- [x] Store and verify source/content checksums and import metadata where supplied; report validation warnings.
- [x] Keep unknown fields and unknown nested structures intact.
- [x] Create a normalized read/index model separately from the immutable source payload.
- [x] Bind the imported blueprint to a SillyTavern host character/card without flattening the source into the card.
- [x] Support re-import as a new version or explicit replacement; never silently overwrite.
- [x] Add backup, restore, and integrity verification.
- [x] Add a read-only blueprint viewer for inspecting imported structure.

### Acceptance criteria
- Import → export round-trip preserves all source keys, values, ordering where semantically relevant, and assets.
- Unknown fields survive unchanged.
- Failed or partial imports leave the previous scenario and playthrough data untouched.
- The original blueprint cannot be modified accidentally by runtime state updates.

### Required tests
- [ ] Valid minimal fixture.
- [ ] Large scenario fixture.
- [ ] Missing optional fields and explicit nulls.
- [ ] Unknown future fields.
- [ ] Duplicate IDs and broken references.
- [ ] Malformed JSON/archive and path traversal attempts.
- [x] Re-import same package and changed package.
- [x] Checksum and byte/content round-trip verification.
- [ ] Missing, duplicate, and mismatched portrait asset references.

## Phase 2 — Lore data model and retrieval engine

### Core concepts
Represent lore as structured records without assuming every record is a simple keyword-triggered World Info entry. The normalized index should retain a pointer to the original source record.

Candidate retrieval signals (enable only where the export/runtime supports them):
- Direct trigger/keyword matches.
- Semantic similarity from a configurable embedding provider.
- Explicit links and parent-child relationships.
- Pin/always-include status.
- Relevance/priority weights.
- Character, location, faction, item, and topic associations.
- Conditional state and eligibility rules.
- Current scene and recent conversation context.

### Checklist
- [x] Define a versioned internal lore record interface.
- [x] Preserve stable source record IDs and pointers into the immutable source payload.
- [x] Implement deterministic trigger/keyword, cleaned-title, and parsed-date matching.
- [x] Implement bounded one-hop primary-parent linked traversal with cycle protection and deduplication.
- [x] Resolve supported linked sub-cards using the observed `linkedPieces` relationship field; do not infer unverified parent/child semantics.
- [x] Implement pinned/always-include eligibility subject to hidden-lore and date gates.
- [x] Implement hidden-lore and multi-window date eligibility gates, including active, concealed, and blocked outcomes.
- [x] Add optional pluggable evaluateScenarioAsync semantic-provider hook (external callers only; not wired into extension runtime).
- [x] Add deterministic, non-overlapping score bands and merged provenance with deduplication.
- [x] Cache immutable derived indexes and invalidate them when source/settings/state fingerprints change.
- [x] Expose activation explanations and per-line skipped-record output through `/fl-inspect`.
- [x] Add corpus-specific descriptive character matching, including demographic nouns, with suppression when more than two character candidates tie.
- [ ] Make retrieval strategies independently testable and replaceable.

### Acceptance criteria
- A card can activate through any supported configured retrieval path.
- Linked records resolve predictably without infinite loops.
- Conditional variants do not conflict when their state rules are mutually exclusive.
- The UI can explain each activation and exclusion.
- Semantic retrieval can be disabled without breaking keyword/link retrieval.

### Required tests
- [x] Exact/case-insensitive trigger matching, cleaned-title matching, date-window matching, and phrase/boundary regressions.
- [x] Descriptive character matching, demographic-noun coverage, and ambiguous-tie suppression.
- [x] Optional semantic hook contract with deterministic mocked-provider regression tests (external callers only; not runtime-wired).
- [x] One-hop linked traversal, cycle protection, missing-target handling, and duplicate-path deduplication.
- [x] Pinned records with hidden/date eligibility gates.
- [x] Conditional/hidden/date gate regressions, including multi-window boundaries.
- [x] Immutable index fingerprinting, invalidation, deterministic score bands, and stable tie ordering.


### Verified Phase 0–2 implementation snapshot (f1c022a)

Automated CI on this commit reports **215/215 tests passing**. The completed runtime behaviours covered by the current regression suite include deterministic trigger/keyword, cleaned-title, parsed-date, pinned, and Full-Scenario eligibility; one-hop primary-parent linked traversal with cycle protection and deduplication; hidden-lore and multi-window date gates; corpus-specific descriptive character matching (including demographic nouns) with suppression when more than two candidates tie; deterministic non-overlapping score bands and merged provenance; the optional `evaluateScenarioAsync()` semantic-provider hook; immutable, pinned-safe prompt trimming; the `SCHEDULED:` prefix for eligible active date-matched events; the concealed consistency header ending **“Never state or confirm it.”**; and per-line `/fl-inspect` skipped-record output.

The semantic hook is an external-call boundary only: built-in embedding models and runtime semantic retrieval are not wired into the extension. NexusMemory-ICA portrait hooks are also not wired into the core runtime. The Phase 0 discovery evidence is based on the documented real-export fixture and does not satisfy the still-open multi-scenario/platform validation tasks. Passing Node tests does not complete live SillyTavern, browser, or Android checks.

## Phase 3 — Prompt assembler and lore-loading modes

### Lore budget policy

The extension must not copy a platform-imposed lore ceiling. Default mode is **Unlimited / Full-Match**: all eligible matched records are retained in full unless an explicit user/provider budget makes that impossible. Zero means no extension-level cap. Every omission must identify the record and reason.

### R3 automated completion status

R3 automated development is complete: focused CI suites passed 57/57 and the full suite passed 269/269 on runtime/test commit `222f0ac5fdd292f51ee69557ca1a35ebdb162dbe`. This is a Node/fake-host simulation boundary, not live SillyTavern or Android acceptance.

| Concern | Classification | Contract / evidence |
|---|---|---|
| Scenario rules and custom instructions | **Implemented and automated-tested** | `source.customInstructions`; separate first System section, SYSTEM role `0`, IN_CHAT `1`, depth `1`. |
| Backstory | **Implemented and automated-tested** | `source.backStory`; second fixed section, empty-safe. |
| Static lore | **Implemented and automated-tested** | Optional static/pinned source aliases plus pinned evaluator records; pinned records are retained and routed to the static section. |
| Activated lore and character definitions | **Implemented and automated-tested** | Non-pinned evaluator matches; character-type lore remains in activated/concealed lore according to eligibility. |
| Concealed notes | **Implemented and automated-tested** | Evaluator concealed records; deterministic ordering; scanning disabled. |
| Active-character context | **Deferred to R4** | Dynamic active-character selection requires per-chat progression state; no roster is fabricated in R3. |
| Mutable playthrough-state prompt content | **Deferred to R4** | Per-chat metadata exists for retrieval gates, but state-summary injection belongs to R4. R3 retains an empty-safe section contract only. |
| Mixed placement/depth/role metadata | **Implemented and automated-tested** | Distinct deterministic injection keys for heterogeneous records; rollback restores all affected keys. |
| Stable ordering/prefix behaviour | **Implemented and automated-tested** | Deterministic section/record ordering and stable unchanged-prefix regression; no provider caching claim. |
| Large inputs, >32k scenarios, long records, Unicode, duplicates, missing/invalid metadata | **Implemented and automated-tested** | Focused prompt-assembler regression coverage. |
| Provider counting/fallback/output reservation/invalid limits | **Implemented and automated-tested** | Controlled tokenizer success/failure; failed mid-pruning count restores original assembly; invalid limits do not become fabricated hard limits. |
| Simulated generation lifecycle, concurrency, chat/group changes | **Implemented and automated-tested** | Controlled-promise interceptor tests plus request-current checks through provider counting and injection. |
| Preview, rollback, privacy and diagnostics | **Implemented and automated-tested** | Fake-host atomic injection and hidden-lore redaction/diagnostic tests. |

### Focused automated validation

- [x] Run `node --test tests/prompt-assembler.test.js` — 16 passed.
- [x] Run `node --test tests/prompt-assembler-scheduled.test.js` — 1 passed.
- [x] Run `node --test tests/phase3-runtime-preview.test.js` — 32 passed.
- [x] Run `node --test tests/generation-guard.test.js` — 8 passed.
- [x] Run the complete `npm test` suite — 269 passed, 0 failed.
- [x] Run configured JavaScript syntax checks — passed.
- [x] Confirm GitHub Actions tested the exact final runtime/test commit — run #428 passed against `222f0ac5fdd292f51ee69557ca1a35ebdb162dbe`.


GitHub Actions run #428 (`52548406359`) tested runtime/test commit `222f0ac5fdd292f51ee69557ca1a35ebdb162dbe`: 57 focused tests passed (16 prompt-assembler, 1 scheduled-prompt, 32 runtime-preview, 8 generation-guard), the full suite passed 269/269, and all configured syntax checks passed. [View run](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52548406359).
**No-live-testing boundary:** actual prompt-hook placement, real provider context/output semantics, actual host lifecycle, host metadata/setter restoration, Android UI/performance, and mobile storage/persistence remain deferred to final integration after R6. These are not claimed complete by this phase.

**R3 automated exit:** after the checks above pass, R3 is ready to hand off to R4. R4 alone owns mutable playthrough-state prompt content and active-character tracking; R4B owns conversation memory. No R4/R4B implementation is included here.

## Phase 4 — Per-chat playthrough state

### State separation
The scenario blueprint is immutable. Each SillyTavern chat gets its own mutable playthrough state, stored in chat metadata (or a verified durable extension store linked to that chat).

### Checklist
- [x] Define a versioned playthrough-state schema.
- [x] Store active state separately from the imported blueprint.
- [x] Track discovered/unlocked lore where supported.
- [x] Track current location, scene, and active characters where supported.
- [x] Track conditional progression (for example, relationship/intimacy stages) only when the source data defines such states or the user configures them.
- [x] Support manual state edits for the exposed date/discovery/variant controls and reset with confirmation.
- [ ] Support optional model-assisted state proposals, requiring validation before applying changes.
- [x] Keep state isolated across chats, branches, duplicated chats, and new playthroughs; branch/duplicate policy is explicit clean-start unless a trusted source relationship is available.
- [x] Add migration/version handling and recovery from malformed metadata.
- [x] Provide state diff/history or a recoverable snapshot before destructive reset.

### Acceptance criteria
- Two chats using the same blueprint never share mutable playthrough state accidentally.
- Branching/duplicating a chat follows an explicit, tested state-copy policy.
- Resetting a playthrough does not modify the blueprint or other chats.
- State updates are validated and recoverable.

### Required tests
- [x] Two chats, one shared blueprint, independent state.
- [x] Branch and duplicate semantics (foreign state is not copied; clean-start policy is tested).
- [x] New chat starts clean.
- [x] State migration and malformed metadata recovery.
- [x] Reset and restore.
- [x] Invalid model-proposed state changes (proposal validation tests; runtime auto-application remains disabled).

### R4 Stage 2 runtime storage and lifecycle decision (2026-12-29)

**Implementation status: merged into `main` through PR [#2](https://github.com/princesparrow2004/FictionLab-Project-/pull/2), merge commit `8d907b4fdf4ef3af64217237e23415a1f3765fa6`. Exact-SHA GitHub Actions run [#450](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52574072609) passed on main SHA `3fad1fbfa6b971f44c2246e905a0400138fcd20a`: focused R3 16/16, focused R4 72/72, full extension suite 315/315, and all configured syntax checks. Live SillyTavern/Android verification remains deferred. Model-assisted state proposals remain validation-only and are not automatically applied.

#### IndexedDB schema

- Preserve database `FictionLabBlueprints`; upgrade schema version 1 to version 2 additively.
- Preserve the existing `blueprints` object store, key path, indexes, and all records. Both the blueprint adapter and playthrough adapter open version 2 and create missing stores/indexes idempotently.
- Add `playthroughStates`, key path `storageKey`, with non-unique indexes `byScope` (`scopeKey`), `byBlueprint` (`blueprintId`), and `byUpdatedAt` (`updatedAt`).
- A state record contains `storageKey`, `scopeKey`, `scopeKind`, `scopeId`, `chatId`, `blueprintId`, `schemaVersion: 1`, `revision`, `generation`, normalized `state`, opaque `rawRecovery`, and `updatedAt`.
- Upgrade code only creates absent stores/indexes. It does not clear or rewrite blueprint records, and metadata migration is deliberately outside the schema-upgrade transaction.

#### Per-chat key and write protocol

- Key format: `ptstate:v1:<scope-kind>:<base64url(UTF-8 scope-id)>:<base64url(UTF-8 chat-id)>`.
- Scope kind is `character` or `group`; character scope uses the host character avatar filename, group scope uses `groupId`, and both require a distinct host chat ID.
- Missing/unstable identity fails closed. There is no `active-chat`, character-index-only, blueprint-only, or group-only fallback.
- Writes are serialized per storage key. Each read-write transaction re-reads the committed record and compares expected revision and generation before writing. Revision increments on every commit; reset/restore increments generation. A stale proposal is rejected, not merged or last-write-wins.
- A transaction is successful only on transaction completion. Quota/abort failures preserve the prior committed record.

#### Authority, migration, and recovery

- IndexedDB is authoritative after a successful per-chat migration. Metadata wrappers `functionlabPlaythroughState`, `playthroughState`, and recognized legacy raw shapes are independently examined.
- A valid IndexedDB record always wins over stale metadata. If no record exists, valid metadata candidates are ranked deterministically by revision/generation and wrapper priority. Equal-rank conflicting candidates require recovery rather than first-wrapper wins.
- Incomplete legacy schema-v1 records are migrated only after checking that any existing chat/blueprint/fingerprint bindings match. Original wrapper/raw values are retained in `rawRecovery`; the source metadata is not deleted or rewritten during migration.
- Foreign-chat metadata on a newly created/duplicated chat is not copied. If every candidate is clearly bound to another chat, the new chat starts clean and the original values are retained as recovery data. Corrupt or same-chat incompatible values require recovery; they are never replaced by a blank state automatically.
- If IndexedDB is unavailable, a validated metadata candidate may be displayed read-only. It is not treated as durable; generation and state mutations are blocked. Blocked, corrupt, quota, and transaction failures are explicit errors. Corrupt records remain untouched rather than being destructively replaced.
- Backup restore and snapshot restore are explicit replacement operations that increment generation and retain the previous state in recovery history. Reset requires confirmation and creates a pre-reset snapshot first.

#### Chat lifecycle and host limitations

- New chats receive clean per-chat state. Chats sharing one blueprint remain isolated by distinct chat IDs.
- SillyTavern's inspected public context does not expose a verified immutable source-chat ID for duplicate/branch relationships. Branch metadata such as `main_chat` is not sufficient to identify an immutable source record. Therefore automatic branch/duplicate state copying is intentionally disabled; foreign metadata is preserved and the destination starts clean.
- SillyTavern 1.19.1 `saveMetadata()` can wait on a global save lock and later save whichever chat is active. The playthrough adapter therefore does not call it for state writes. IndexedDB is authoritative; the metadata mirror is updated in memory for compatibility, but durable metadata mirroring is not guaranteed.
- Character avatar filenames are the available stable character-scope identifier in the inspected context. If a user changes the avatar or renames a chat such that the host chat ID changes, the old record remains preserved under its old key; automatic re-keying is not attempted without a verified identity mapping.
- Node tests can verify adapter logic but cannot establish real SillyTavern chat-switch timing, browser quota behaviour, or Android persistence. Those remain deferred live-host/device checks.

#### R4 Stage 2 regression coverage

- Database v1→v2 upgrade with blueprint-store preservation and idempotent index creation.
- Identity isolation for character/group scopes and missing identity.
- Same-chat write ordering, revision conflicts, generation invalidation, quota/failed writes.
- Stale metadata precedence, malformed-first-wrapper handling, equal-rank conflict recovery, legacy schema-v1 migration, foreign-chat clean-start.
- Two chats sharing one blueprint, dynamic prompt state/active-character projection, snapshot/reset/restore generation changes.
- IndexedDB unavailable/blocked/corrupt failure states and read-only metadata fallback.

## Phase 4B — Conversation memory and message-deletion integrity

Conversation memory is a separate layer from the immutable scenario blueprint, lore retrieval, and mechanical playthrough state. It records what actually happened in a particular chat and may include scene/chapter summaries, notable events, decisions/promises, relationship changes, and persistent conversational facts. The versioned storage, lifecycle reconciliation, erasure safeguards, evidence validation, and manual management UI are implemented in increments; automatic model extraction and summarisation remain unavailable.

**R4B preflight and implementation status — 2026-12-29:**

- Starting repository baseline: `main` at `0ffc4529e31afe743b16c7ded7a7929071db6550`; backup branch `backup/pre-r3-prompt-assembler` verified unchanged at `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`.
- Baseline exact-SHA CI run [#456](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52577488046): focused R3 16/16, focused R4 79/79, full suite 322/322, configured syntax checks passed. This is GitHub Actions evidence, not a local run or live-host test.
- **Updated supported-API investigation (2026-12-30):** the initial blocker statement below is superseded. Official extension docs document `SillyTavern.getContext().generateRaw()` / `generateQuietPrompt()` for the currently selected connection, but do not document a separate-profile request API. The current host exports `ConnectionManagerRequestService` as a named ES-module export from `public/scripts/extensions/shared.js` (the built-in Memory extension imports it from `../shared.js`), with `getSupportedProfiles()`, `getProfile(profileId)`, `isProfileSupported(profile)`, `validateProfile(profile)`, `handleDropdown(...)`, and `sendRequest(profileId, prompt, maxTokens, custom, overridePayload)`. `sendRequest` resolves and sends against the supplied profile ID through `ChatCompletionService.processRequest()` or `TextCompletionService.processRequest()` without selecting/changing the active chat profile. This is a public extension-facing but officially undocumented interface, not a documented stable API contract; the official guide warns that direct imports from other host modules may break. FictionLab now has a guarded, lazy-loaded adapter and dedicated settings UI, verified against the SillyTavern 1.20.2 release source. This is the minimum host version verified for this increment; earlier versions are feature-detected and report the missing API instead of breaking ordinary chat. See the detailed boundary matrix and implementation notes below. No private Connection Manager internals or active-profile switching are used.
- The inspected host `ChatMessage` type has no immutable message ID; message formatter IDs are chat-array indexes. R4B must create namespaced stable provenance IDs in supported message metadata, treat indexes only as transient event locators, and combine provenance with chat/scope/integrity identity. If branch ancestry cannot be established, branch memory copying must fail closed.
- The existing database is `FictionLabBlueprints` schema version 2 with distinct `blueprints` and `playthroughStates` stores. R4B must add separate memory stores through a non-destructive version upgrade.
- **At the initial R4B preflight:** extension listeners only refreshed story-date state and no memory reconciliation, preserve-memory policy, or explicit erase operation existed. This baseline finding was superseded by the message-lifecycle, erasure/backup, grounding, and manual UI increments recorded below.
- **Memory foundation increment merged to `main`:** `e030bd9108e40c81f5f8555bf835cfaa58ef4ec2`. Added a separate schema-v1 conversation-memory document and per-chat IndexedDB store; introduced shared database schema v3 while preserving the existing blueprint and playthrough stores; added namespaced message provenance IDs, source revision fingerprints, evidence-group reconciliation, opt-in deleted-source preservation primitives, and tombstone filtering primitives.
- **Runtime lifecycle increment merged to `main`:** `511afee09db6b94de972bb7be2ac43a15cb78a9b`. The extension now assigns provenance IDs and persists them through the host context's `saveChat()` API; listens asynchronously for chat create/load/change and message sent/received/edit/update/delete/swipe events; serializes reconciliation per chat; detects unchanged source fingerprints; and only invalidates memory after the host source mutation has been saved. It records pending-generation markers but does not yet invoke a summarizer.
- **Exact-SHA CI:** run [#462](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52581416547) passed on `511afee09db6b94de972bb7be2ac43a15cb78a9b`: focused R3 16/16, focused R4 103/103, full extension suite 346/346 (0 failed, 0 skipped), all configured JavaScript syntax checks passed. CI only; local execution was unavailable.
- **Files changed across these increments:** `extension/storage-schema.js`, `extension/conversation-memory.js`, `extension/conversation-memory-store.js`, `extension/conversation-memory-runtime.js`, `extension/playthrough-store.js`, `extension/runtime-contract.js`, `extension/index.js`, `extension/tests/conversation-memory.test.js`, `extension/tests/conversation-memory-runtime.test.js`, `extension/tests/playthrough-store.test.js`, and `.github/workflows/extension-tests.yml`.
- **Persistent erasure and backup increment merged to `main`:** `65815cb438a21788774ffca36ac441b04fde24fa`. Added a per-chat erasure ledger, transactionally applied tombstones to memory and every extension-managed backup, filtered ordinary writes and backup reads through the ledger, and merged current tombstones during restore. Backup retention is bounded to 10 snapshots by default. Claim erasure hashes normalize Unicode, case, and whitespace; summaries are projections of claim IDs, not separate cached text.
- **Exact-SHA CI:** run [#464](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52582766465) passed on `65815cb438a21788774ffca36ac441b04fde24fa`: focused R3 16/16, focused R4 108/108, full extension suite 351/351 (0 failed, 0 cancelled, 0 skipped), configured syntax checks passed. Run #463 initially exposed a fake-IndexedDB transaction-completion defect in the test harness; transaction ownership was fixed and #464 reran cleanly. CI only; no local execution.
- **Evidence-grounding increment merged to `main`:** `4c83d36165b19b8356cb387b5b4bfdfeed06894c`. Added a validator requiring every accepted extracted claim to reference a current source message revision and an exact quote contained in that message. Verified claims require evidence hashes; summaries exclude legacy-unverified claims unless manually reviewed. Erasure tombstones now include evidence-span hashes, so a paraphrased claim reusing an erased evidence span is suppressed.
- **SillyTavern event-enum compatibility fix:** `31b2a6435b113c889e24f976ca09d67265e077b5`. Lifecycle subscriptions now use the actual `context.event_types` mapping, with `eventTypes` as fallback; a regression test verifies mapped event names trigger reconciliation.
- **Manual Conversation Memory management UI implementation commits:** `6637acde57637fa37b9ad89deca95d9a4c0546d2` (controller and panel); `0a9ea449951989e3b83b4c89e70ead5a43db1209` (drawer integration); `95f3ba4b14e47431da33a36d6bcb1b448cc9b66e` (syntax-check workflow); `33adaed7bfbebb7e386a68526689ec02428b0c85` (corrupt-record UI); `e51fbc3a6fef2aaae41cf22040bac96ccbd3ce09` (stale-evidence UI projection); and `85ffeba4215340b9ec00cd6fc4f2958b7bfce935` (group-chat switch refresh). The test-only delayed-load race stabilization is `015786da8c8e530c5b679a7d3795faacd9d37e47`; it did not implement the UI. The drawer hosts the mobile-friendly per-chat panel for claim grouping, grounding/provenance inspection, safe text/category edits, explicit manual review, ordinary deletion, confirmed permanent erasure, and deterministic summary projection rebuilding. The UI shares the existing runtime store and does not introduce a new persistence layer.
- The UI reads cloned chat messages when computing current source status so it cannot assign transient provenance IDs ahead of the runtime's durable message-save path. It rechecks active chat/branch identity around asynchronous operations, uses store revision compare-and-swap for ordinary writes, and delegates permanent erasure to the store's atomic ledger/backup transaction.
- A changed claim loses verified status; stale/deleted source references are visibly downgraded in the UI and excluded from the displayed summary projection. Exact quote presence is not semantic entailment. Manual approval remains a distinct explicit status.
- **Manual UI exact-SHA CI results:** focused R3 suites 16/16, 1/1, 32/32, and 8/8; focused R4/R4B suite 121/121; full extension suite 364/364; 0 failed, 0 cancelled, 0 skipped; configured JavaScript syntax checks passed. CI only; no independent local test execution is claimed.
- **Exact-SHA CI:** run [#469](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52584601886) passed on `31b2a6435b113c889e24f976ca09d67265e077b5`: focused R3 16/16, focused R4 113/113, full extension suite 356/356 (0 failed, 0 cancelled, 0 skipped), configured syntax checks passed. CI only; no local execution.
- **Dedicated Conversation Memory CI coverage:** `.github/workflows/extension-tests.yml` now runs `tests/conversation-memory.test.js` and `tests/conversation-memory-runtime.test.js` in a separate focused step before the broader R4 integration suite. Exact-SHA run [#497](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52593166193) on `4522ac800838eb1326b446a76f766d1a57860b51` passed this focused memory step 44/44, focused R4 integration 123/123, full suite 366/366, all focused R3 groups and configured syntax checks.
- **Still not implemented:** automatic model extraction and scene/chapter summarisation orchestration; semantic entailment validation beyond exact evidence-span presence; provider retry/backoff and durable job recovery; exportable/off-device backup revocation (only extension-managed IndexedDB backups can be scrubbed); and preservation-policy settings UI (the safe deletion-aware default remains in force and no preservation toggle is exposed). The adapter provides request timeout, AbortSignal cancellation, duplicate suppression, error classification, structured/evidence validation and last-valid-memory protection, but no automatic generation pipeline is connected. Do not mark R4B complete.
- Live SillyTavern and Android testing is not an R4B prerequisite. All host/device verification remains consolidated after R6.

### R4B summary concurrency and independent Memory profile adapter increment — 2026-12-30

- **Summary-rebuild concurrency correction:** `createConversationMemoryController().rebuildSummaries()` now revalidates source messages after the first persistence write completes. It reloads the latest durable memory and current source snapshot, applies the same effective-grounding projection as the UI, and uses revision CAS for any corrective projection write. Revision conflicts caused by lifecycle reconciliation are retried against the newest persisted record (up to eight passes); it never replays an obsolete memory snapshot. Any failed write or CAS, including a lifecycle race or delayed failure, reloads the latest durable record before rendering; if the recovery read also fails, the controller retains its last published state and surfaces the error.
- **Concurrency regressions:** `extension/tests/conversation-memory.test.js` covers edited and deleted sources while the write is pending, lifecycle reconciliation racing the UI rebuild, a concurrent memory revision, and a delayed failed write racing a newer durable commit. Tests inspect final IndexedDB records, revisions, claims and summary references. Stale evidence removes only summary references; unrelated claims and erasure tombstones are not changed. Existing manual-review eligibility and source warnings remain.
- **Concurrency commits:** controller correction `9c4b1ac0a66c59b634372ef9f141cc4a473b445e`; persisted-record race tests `51e525c7b0fd205295fc647334ead615755c3ee9` and `8da8c509576dc7e8cd35dc550a74f29cf1cb080e`; durable UI refresh on write/CAS failure `57bbdb15183bcff3ea49b33cf22b1c3f24b77ebc`; regression assertion `58dd9670e854bcb91cc41f73b887c4e3d87f985d`.
- **Adapter and UI files:** `extension/conversation-memory-profile.js` adds a lazy-loaded, feature-checked adapter around only the exported `ConnectionManagerRequestService`; `extension/conversation-memory-profile-ui.js` adds the dedicated Memory profile selector and Memory-only sampler controls; `extension/index.js` mounts the panel; `extension/style.css` styles it. FictionLab persists the selected profile ID and separate Memory generation values only. It never stores a full profile, secret ID or key in chat metadata or FictionLab settings.
- **Adapter commits:** adapter `552d4c9504bd46e7aa595499d803d2907e5b8c10`; profile UI `efd2d7292f798a1e4439cddbdbce371bbed253b9`; drawer mount `05e0d0ce4621dc01026c40648275cfe83ee21eab`; styles `f1f1db825560e57996aaef96ba8d9becf34e9d62`; tests `b20c4f2e42048f528915bcf55c78781dd2f70b48`, `fd3bc535b18174664d8d65467c8d1280ef580892`, `f41b14822c015042e5d23e0d542be989c32b4d90`, `a47bd2ad0c2df02a14e62666b9aaf64c7488679e`, `aadd474dfcda410a6ad9c94c5a360f6b4d6098ab`, `01b6786bc37d4497ec155e47353c6d19ec53d409`, and `eb74ffe0d3d5e488ba69934162eca66fbdf0f435`; provider-map and safety fixes `9fd3e63e1f1f687969a52f3bfbccabe6c27bb86b`, `664041059b51c01df42b93f1379d286c8dfff9e5`, `c98f514596e8a16aa5784cbaf7cd92d7bd96011b`, `9220d180154e979b65fa4a82be4c02a3d090219d`, `6a027c0faa2f65cb9f8bc0697012d3b31b79e0e5`, `a40b93c2850312688dc5b888d262e029c2119680`, `6a60362dd46d444ec56dfc0484f77f53083ba140`, and `b5372028b10506353b368aa8b921354c71d2cf14` (public-service-only availability checks and error classification); endpoint isolation `a21bdfd2f559ac4a08e275518fe5c2af32f3c608`; tests `eb74ffe0d3d5e488ba69934162eca66fbdf0f435` and `48887d5b1afe6a25b61eeafb98e56ad02b06d15b`.
- **Verified host boundary:** minimum host release verified is SillyTavern `1.20.2`, where `public/scripts/extensions/shared.js` exports `ConnectionManagerRequestService`. The interface is public-but-undocumented and version-unstable. The adapter dynamically imports it only when the Memory profile UI is initialized and feature-checks required methods. This is not a claim that earlier releases lack the interface; they are simply not verified as a supported floor.
- **Provider compatibility:** Chat Completion sampler allowlists currently cover OpenAI, OpenRouter (without provider-routing overrides), DeepSeek, Mistral, Groq, xAI, Claude, Gemini via Makersuite/Vertex AI, and Azure OpenAI. Gemini requires a `gemini-*` model and only temperature/top-p are sent; no Gemini safety settings are sent because endpoint/category compatibility has not been established. Text Completion allowlists cover KoboldCpp, ooba, Tabby, Aphrodite and vLLM and require a saved profile endpoint. Unsupported provider/backend combinations are rejected. All Custom profiles are rejected because the host Custom request path rebuilds settings from active chat state, so independent sampler and prompt-processing isolation cannot be guaranteed. Chat Completion requests explicitly set `includePreset:false`, `includeInstruct:false`, `additional_parameters:{}`, and empty custom prompt post-processing. The host's no-preset OpenAI path still consults active `oai_settings` only to choose the token-limit field name; the explicit Memory max-token value is supplied and sampler values are not inherited. This residual host-global token-field selection is documented as an integration limitation.
- **Request safety:** requests use the selected profile ID directly; they do not change `connectionManager.selectedProfile` or issue `/profile`. The host retains credential resolution. The adapter supports AbortSignal cancellation, its own timeout, duplicate in-flight suppression by chat/source fingerprint, provider/error classification, strict JSON shape validation and `validateGroundedMemoryClaims()` before returning claims. It does not write to the memory store; callers must commit accepted output separately. Invalid/partial responses cannot replace the last valid persisted memory.
- **Exact-SHA CI for this code increment:** run [#531](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52596701080), exact SHA `58dd9670e854bcb91cc41f73b887c4e3d87f985d`, successful. Focused R3 suites 16/16, 1/1, 32/32, 8/8; focused Conversation Memory suites 65/65; focused R4/R4B integration 129/129; full extension suite 387/387; 0 failures/cancellations/skips; configured syntax checks passed. This is GitHub Actions verification, not a local test run.
- **Remaining:** automatic extraction and summarisation are not connected; no retry/backoff/recovery queue exists; semantic entailment remains incomplete; preservation-policy UI and external backup revocation remain incomplete; live-host and Android verification remain deferred until after R6.
### Dedicated Memory API configuration

Conversation-memory generation must use its own API configuration, independent of ordinary chat generation.

- [x] Read supported saved SillyTavern profiles and provide a dedicated Memory profile selector; persist only the selected profile ID.
- [x] Keep the selected Memory profile independent of the active chat connection; selection uses the supplied profile ID and never changes the host's active profile.
- [x] Define and persist separate Memory-only sampler/generation settings; disable profile preset and instruct inheritance and explicitly override saved additional parameters and prompt post-processing.
- [x] Expose Memory-only settings in a dedicated Memory API panel. The adapter is ready for caller-driven requests; automatic extraction/summarisation is not connected.
- [x] Add a provider/model compatibility allowlist. Gemini safety settings are deliberately omitted until exact endpoint/category compatibility is verified; do not send them speculatively.
- [ ] Audit and disable any remaining unnecessary generation features/safety transformations in a future extraction-pipeline increment; this adapter does not add or alter provider safety transformations.
- [x] Never send provider-specific parameters to incompatible providers. Unsupported provider/backend combinations and Custom profiles are rejected with a clear status.
- [x] Keep credentials in SillyTavern-managed profiles; FictionLab persists only the selected profile ID and its own sampler settings, never profile objects or credential material.
- [x] Verify and integrate the public-but-undocumented `ConnectionManagerRequestService` export through a lazy feature-checked module import. Minimum verified host release: SillyTavern 1.20.2. Do not depend on private Connection Manager internals.
- [x] Adapter requests are asynchronous and separate from normal chat generation; timeout, cancellation, disabled/missing profile, provider failure and invalid response are classified. Invalid output cannot replace the last valid memory. Automatic generation orchestration remains incomplete.
- [x] Validate structured response shape and each returned claim against supplied source messages, stable IDs, current source hashes and exact evidence spans before returning it. Semantic entailment remains incomplete.
- [x] Add AbortSignal cancellation and duplicate in-flight request suppression by chat/source fingerprint.
- [ ] Implement provider retry/backoff, durable job recovery and automatic unchanged-source scan orchestration.

### Supported SillyTavern profile API boundary investigation — 2026-12-30

**Conclusion:** a host extension-facing service for profile-targeted requests exists. The initial audit missed it. It is exposed as a public but officially undocumented extension interface; it is not a documented, version-stable contract. Do not claim that the independent Memory API has been implemented merely because this host service exists.

| Boundary | Finding | Evidence / implementation constraint |
|---|---|---|
| Official documented extension APIs | `SillyTavern.getContext()`, `generateRaw()` and `generateQuietPrompt()` are documented, but the generation helpers use the currently selected API. | The official UI Extensions guide demonstrates `generateQuietPrompt()`; it does not document a saved-profile ID argument. |
| Saved-profile enumeration | Available through `ConnectionManagerRequestService.getSupportedProfiles()` and `getProfile(profileId)`. | `getSupportedProfiles()` filters the saved profiles to the service's supported request families. It currently permits `openai` (Chat Completion) and `textgenerationwebui` (Text Completion) API families, not every possible host connection type. |
| Independent profile selection | Available by persisting a profile ID in FictionLab settings and passing that ID to `sendRequest(profileId, ...)`. | Do not write `connectionManager.selectedProfile` or issue `/profile`. `handleDropdown(...)` is a host helper for a profile picker, but FictionLab can use its own UI while storing only the selected profile ID. |
| Independent request invocation | Available through `ConnectionManagerRequestService.sendRequest(profileId, prompt, maxTokens, custom, overridePayload)`. | The service resolves the supplied profile and calls `ChatCompletionService.processRequest()` or `TextCompletionService.processRequest()` with profile-specific model, API source/type, endpoint and secret reference. It does not select the profile as the active chat connection. |
| Memory-only sampler settings | Caller-overridable through `overridePayload`, with `includePreset: false` and `includeInstruct: false` to prevent profile preset/instruct inheritance. | Explicitly pass the Memory temperature/top-p/top-k/min-p/penalty/token-budget values supported by the selected provider. Do not use the defaults (`includePreset` and `includeInstruct` default to true). Chat-completion no-preset handling still calls `applyOpenAITokenLimit(requestData, oai_settings, ...)` for token-field normalization; this is a residual host-global dependency, not sampler inheritance. Supply an explicit Memory response budget and test model compatibility. |
| Additional/provider-specific parameters | `overridePayload` can replace `additional_parameters` and other request fields. | FictionLab explicitly supplies `additional_parameters: {}` and `custom_prompt_post_processing: ""` for Chat Completion requests, and only emits sampler fields from its provider/model allowlist. Gemini safety fields are not emitted because endpoint/category compatibility has not been verified. |
| Credentials | Standard profiles pass the profile's host-managed `secret-id` into the request; the secret value remains managed by SillyTavern. | Persist only the selected profile ID and FictionLab-owned sampler values. Never copy a full profile object, secret ID, key, or credential into chat metadata. The host Custom request path rebuilds settings from active chat state even for newer Custom snapshots; FictionLab therefore rejects all Custom profiles rather than risking sampler, prompt-processing or credential inheritance. |
| Async, cancellation and failure | `sendRequest()` returns a Promise and accepts an `AbortSignal` in its options. | FictionLab implements a timeout, AbortSignal cancellation, in-flight deduplication, error classification, strict response/evidence validation and no-store-write adapter boundary. Retry/backoff and durable recovery are not implemented; failures cannot replace the last valid memory or block the normal chat pipeline. |
| Private/internal implementation | Raw `extensionSettings.connectionManager.profiles`, `CONNECT_API_MAP`, `oai_settings`, `secret_state`, and Connection Manager module internals are implementation details. | FictionLab uses only the exported `ConnectionManagerRequestService` methods; it does not read raw profile arrays, active connection settings, secret state, or private manager internals. The disabled/unavailable states are classified from the exported service's results/errors, not from `extensionSettings.connectionManager`. |

**Classification:** `ConnectionManagerRequestService` is public-but-undocumented: it is a named ES-module export with method JSDoc in `public/scripts/extensions/shared.js`, and the built-in Memory extension's draft PR #5585 imports it from `../shared.js`. The official extension guide does not describe it as a supported stable contract and explicitly warns that importing other SillyTavern modules is unreliable and can break at any time. SillyTavern maintainer discussion #5383 and profile-request discussion #5582 explicitly point extension authors to this service; PR #5585 is a draft integration example, not proof of a merged built-in feature. Source evidence: [staging shared.js](https://github.com/SillyTavern/SillyTavern/blob/staging/public/scripts/extensions/shared.js), [staging custom-request.js](https://github.com/SillyTavern/SillyTavern/blob/staging/public/scripts/custom-request.js), [official extension guide](https://docs.sillytavern.app/for-contributors/writing-extensions/), [discussion #5582](https://github.com/SillyTavern/SillyTavern/discussions/5582), [maintainer issue #5383](https://github.com/SillyTavern/SillyTavern/issues/5383), and [draft Memory integration PR #5585](https://github.com/SillyTavern/SillyTavern/pull/5585).

**Status:** the host capability to enumerate and invoke a separate supported profile is integrated through the public-but-undocumented export. FictionLab's selector, separate settings and request adapter are implemented with an explicit allowlist and mocked contract tests. The minimum host release verified is SillyTavern 1.20.2; the adapter dynamically feature-checks the export. Automatic extraction/summarisation orchestration and live-host verification remain incomplete. No active-profile switching or private manager internals are used.

### Required API/configuration tests

- [x] Saved-profile enumeration, dedicated selector, profile-ID persistence, and missing/deleted/unsupported/unavailable profile handling.
- [x] Selecting the Memory profile does not alter the active chat profile; no active-profile switching or `/profile` command is used.
- [x] Memory requests pass explicit Memory-only sampler values and disable preset/instruct inheritance.
- [x] Gemini safety fields are not emitted while exact endpoint/model/category compatibility remains unverified.
- [x] Provider-specific sampler options are allowlisted; unsupported providers/backends are rejected.
- [x] Credentials remain SillyTavern-managed; FictionLab stores no profile object, secret ID or API key.
- [x] Provider unavailable, request timeout, malformed output, schema/evidence validation failure and cancellation preserve the last valid persisted memory.
- [x] Duplicate in-flight requests with the same chat/source fingerprint are suppressed.
- [ ] Provider retry/backoff, durable job recovery and automatic unchanged-source scan orchestration.
- [x] The adapter is separate from normal chat generation and cannot block or mutate the normal chat generation path.


### Required narrative fidelity and character-knowledge firewall

The detailed normative design, schema responsibilities, R4B acceptance criteria and deterministic test matrix are in [R4B_NARRATIVE_KNOWLEDGE_PLAN.md](R4B_NARRATIVE_KNOWLEDGE_PLAN.md). This is a required cross-cutting contract, not an optional quality enhancement.

- [ ] Preserve consequential dialogue as exact source-backed excerpts with speaker, addressee when grounded, branch, offsets, chronology and verbatim/paraphrase distinction.

- [ ] Classify dialogue importance independently from character knowledge using four tiers: Critical, High, Contextual and Routine. Use deterministic speech-act/event signals plus bounded multi-message contextual features; model output may propose a tier but cannot be the authority or grant knowledge.
- [ ] Preserve Critical/High dialogue as exact validated excerpts; retain source-linked context for Contextual dialogue; avoid duplicating Routine dialogue in derived memory while preserving the canonical transcript.
- [ ] Make classification versioned and auditable (validated tier, source-unit IDs/ranges, rule/feature evidence, threshold and concise rationale). Preserve uncertain plausible-important exchanges for review/re-evaluation and reclassify when later grounded callbacks change their significance.
- [ ] Test multi-turn context, tier boundaries, false positives, repeated phrases, model-only unsupported promotions, later promotion, deterministic reruns and the invariant that importance never grants witness/disclosure/character knowledge. Specify and calibrate numeric weights/thresholds before production use; do not rely on unspecified scores.
- [ ] Keep world/event memory separate from per-character knowledge, beliefs, suspicions and mistaken beliefs.
- [ ] Record explicit witness and disclosure paths; do not infer knowledge from scene presence, group membership, narrator text or a character merely being named.
- [ ] Require source-backed acquisition channel, recipient, scope and story-time for every character-knowledge transition; no implicit/transitive knowledge propagation.
- [ ] Preserve partial hearing, lies, rumours, contradictions, uncertainty and later corrections without rewriting earlier beliefs.
- [ ] Keep global/world summaries separate from character-perspective summaries; preserve dialogue, witness and disclosure links through hierarchy and retrieval.
- [ ] Apply exact quote/source validation, character identity resolution, source revision fencing, branch isolation, erasure tombstones and privacy-safe cleanup to all new records.
- [ ] Fail closed on ambiguous viewpoint, identity, evidence or knowledge path; do not inject uncertain/private facts into character POV.
- [ ] Add deterministic tests for secret events, partial witnesses, selective disclosure, lies, suspicion, narrator-only information, group chats, corrections, branch isolation, source edits/erasure and cache/viewpoint changes.

### Checklist
- [ ] Define a versioned, per-chat conversation-memory model and keep it separate from source lore and playthrough state.
- [ ] Generate and update scene/chapter summaries, event records, decisions/promises, relationship changes, and durable conversational facts from chat messages.
- [ ] Preserve stable source message IDs (and any required source ranges/branch identifiers) as provenance for every derived memory; do not rely on copied raw message text as the only link.
- [ ] Detect message deletion, edit, truncation, chat branching, and relevant source changes; reconcile affected memories rather than leaving stale derived information silently.
- [ ] Default to memory-aware deletion: when a source message is deleted, invalidate or regenerate every memory that depends on it, including summaries and downstream derived facts/events.
- [ ] Offer an explicit, clearly labelled alternative policy to preserve derived memory when a user intentionally wants to remove a message from visible chat history without erasing what the system remembers.
- [ ] Provide an explicit erase-memory operation that removes the selected source-derived facts from all dependent summaries, event records, relationship records, indexes, and caches; do not retain erased information through secondary copies.
- [ ] Rebuild affected summaries from the remaining valid source messages and provenance; handle memories with multiple source messages without deleting valid information supported by surviving sources.
- [x] Support manual review, editing, deletion, and deterministic summary-projection rebuilding through the Conversation Memory drawer; source provenance and grounding status are visible, with expandable evidence details. Summary rebuilding now uses the same effective-grounding projection as the UI, including source revision/evidence freshness and conjunctive/alternative support groups. This does not implement model-driven generation.
- [ ] Keep memory isolated across chats, branches, duplicated chats, and playthroughs, with explicit and tested copy semantics.
- [ ] Define retention, backup/restore, migration, and failure-recovery behaviour without silently resurrecting erased memories.

### Acceptance criteria
- Deleting a message under the default policy cannot leave a derived memory that depends solely on that deleted message.
- Memories supported by multiple messages retain only claims still supported by surviving sources; affected summaries are regenerated.
- The preserve-memory policy is opt-in and clearly distinguishes hiding/removing a message from erasing its remembered content.
- An explicit erase request removes the information from all derived memory layers and does not reintroduce it during later regeneration or restore.
- Per-chat memory never leaks across unrelated chats or branches.
- Important dialogue remains retrievable verbatim from exact source ranges, and no paraphrase is presented as a quotation.
- Character knowledge is actor-specific and time-scoped; no character POV receives secret/world facts without an evidenced witness or disclosure path.
- Group membership, scene presence, narrator text and model inference alone never grant a character knowledge.

### Required tests
- [ ] Delete a message that is the sole source of a fact/event; verify all dependent memories are invalidated or regenerated.
- [ ] Delete one of several source messages; verify still-supported information remains and unsupported details disappear.
- [ ] Delete a message referenced by a chapter/scene summary; verify summary regeneration.
- [ ] Exercise the explicit preserve-memory policy and verify its behaviour is clearly separated from erase.
- [ ] Explicitly erase a fact and verify it is absent from summaries, events, relationships, indexes, caches, and subsequent regeneration.
- [ ] Edit/truncate a source message and reconcile its dependent memories.
- [ ] Branch/duplicate chats and verify provenance and memory isolation.
- [ ] Backup/restore and migration do not resurrect deleted or explicitly erased content.
- [ ] Exact dialogue excerpts round-trip with punctuation, casing, Unicode, whitespace, speaker, offsets and source revision; altered or fabricated quotes fail validation.
- [ ] Dialogue classification tests cover all four tiers, deterministic signals, bounded multi-message context, contextual callbacks, uncertainty, false positives, versioned reproducibility and rejection of unsupported model-only promotion.
- [ ] Reclassification after later narrative developments updates only derived classification metadata/excerpts; canonical messages and character knowledge chronology remain unchanged.
- [ ] Secret event witnessed by only selected characters remains unavailable to non-witnesses; partial hearing exposes only the heard portion.
- [ ] Selective disclosure, lies, rumours, suspicions, mistaken beliefs and later corrections preserve recipient scope and chronology.
- [ ] Narrator-only facts and private group-chat exchanges do not leak into uninformed character POV.
- [ ] Edits, swipes, branch changes and erasure invalidate dialogue, witness, disclosure, summary, retrieval and prompt-cache descendants.
- [x] Manual UI persisted-record regression coverage: empty/populated rendering, grounding labels, safe HTML escaping, edits/category metadata, evidence revalidation, explicit manual review, ordinary deletion without a tombstone, confirmed erasure, ledger/backup scrubbing, chat-switch isolation, delayed load/erase handling, revision conflicts, failed writes, corrupt records, and duplicate-operation guards. Summary rebuild tests now inspect persisted records for current, edited, deleted and manually reviewed claims, multiple support messages/groups, chat/branch isolation, no tombstone creation, and failed-write preservation. Existing store tests also cover restore protection and ordinary-write tombstone filtering.

## Phase 5 — Scenario UI, portraits, assets, and standalone ICA integration

### Scenario and asset UI
- [ ] Add a compact mobile-friendly scenario dashboard.
- [ ] Show imported blueprint as read-only by default.
- [ ] Show characters, NPCs, locations, factions, items, lore records, and links based on actual imported schema.
- [ ] Add search, filters, and activation inspection.
- [ ] Show current playthrough state separately from source data.
- [ ] Map portrait/image assets to the correct source records using verified references.
- [ ] Avoid treating scene/background assets as character portraits.
- [ ] Add manual override for ambiguous asset mappings.
- [ ] Add safe asset path handling and missing-asset diagnostics.
- [ ] Add settings for retrieval providers, lore mode, budget, and prompt placement.
- [ ] Keep AMOLED/dark theme compatibility and compact Android controls.

### Standalone ICA integration
- [ ] Audit the standalone ICA project before integration: public interfaces, storage format, character identity model, portrait resolver, rendering hooks, import/export behaviour, and supported SillyTavern versions.
- [ ] Define a narrow adapter contract between FictionLab's character/portrait references and ICA; do not make the lore engine depend on ICA internals.
- [ ] Reuse compatible ICA capabilities rather than creating a second portrait store or duplicating rendering logic.
- [ ] Render the resolved character portrait inline in the chat message stream when ICA is enabled and the message has an explicit character identity.
- [ ] Resolve portraits from stable character IDs and explicit blueprint asset references; aliases may resolve to an identity only through an explicit alias map.
- [ ] Support multiple portraits per character and preserve the source mapping; define deterministic selection/fallback behaviour.
- [ ] Support group chats and multiple character identities without assigning a portrait based solely on display-name or filename coincidence.
- [ ] Handle missing portraits, invalid references, deleted assets, and ambiguous identity mappings without breaking chat; show a neutral fallback/diagnostic.
- [ ] Import supplied portrait collections and retain character-to-portrait associations in the canonical package.
- [ ] Keep ICA optional: scenario import, lore retrieval, and chat generation must continue when ICA is disabled or unavailable.
- [ ] Keep ICA configuration and lifecycle independently manageable; avoid duplicate settings or storage ownership.
- [ ] Define explicit backup, restore, and deletion semantics for ICA-managed assets and mappings. Never delete shared/original package assets as an incidental side effect.
- [ ] Decide whether portrait storage is scenario-scoped or delegated to ICA after the storage audit; do not claim per-chat isolation until implemented and tested.

### Acceptance criteria
- Assets are mapped correctly or reported unresolved; controls remain usable on mobile.
- With ICA enabled, inline portraits resolve to the intended character identity and explicit asset mapping.
- Disabling or removing ICA does not break FictionLab scenario data or runtime.
- No duplicate portrait stores or silent deletion of source assets.

## Phase 6 — Export, interoperability, regression, and performance

### Checklist
- [ ] Export the untouched original scenario package.
- [ ] Export an updated package only through an explicit operation, keeping original and derived state distinct.
- [ ] Provide SillyTavern Character Card/World Info compatibility as a lossy projection, never as the canonical store.
- [ ] Preserve unsupported fields in the canonical package even when target formats cannot represent them.
- [ ] Document every lossy conversion.
- [ ] Add fixture-based import/export round-trip tests.
- [ ] Add prompt snapshot tests.
- [ ] Add retrieval regression tests.
- [ ] Add per-chat isolation tests.
- [ ] Add large-scenario performance and memory tests on desktop and Android-class hardware.
- [ ] Add tests with 100s of lore records and large total source payloads.
- [ ] Add graceful behaviour when embeddings/API providers are disabled or unavailable.
- [ ] Verify no runtime dependency on FictionLab services.
- [ ] Verify no data is silently deleted during update, import, migration, or reset.

### Release acceptance criteria
- Lossless source round-trip passes for all available fixtures.
- All critical retrieval, prompt, state-isolation, and migration tests pass.
- Character POV, group POV and omniscient narrator modes pass knowledge-boundary tests; no hidden event, private dialogue or other character's knowledge leaks through summaries, retrieval, caches or fallback context.
- Important verbatim dialogue and its provenance survive summarisation, hierarchy, retrieval, export and supported migration without being silently paraphrased.
- No unreported data loss or silent prompt truncation.
- Extension works without modifying SillyTavern core.
- Documentation describes supported schema versions and known limitations honestly.

---

### Final live-host and device integration sequence (after R6)

Only after R1–R6 development and automated acceptance are complete, run the deferred integration checklist: actual prompt-hook placement; real section population and placement; provider context limits and output reservation; generation lifecycle; metadata/setter restoration; Android UI/performance; and mobile storage/persistence. Record supported SillyTavern versions, provider adapters, device/browser details, and observed limitations. Do not infer these results from Node tests.

## Cross-cutting engineering rules

- [ ] No hardcoded assumptions based on a single sample scenario.
- [ ] No hardcoded 32k lore cap.
- [ ] No silent data drops, truncation, or fallback conversions.
- [ ] No external service dependency for core import/storage/runtime.
- [ ] No secrets, API keys, cookies, session tokens, or private user data in fixtures or logs.
- [ ] No automated access to private FictionLab endpoints or access-control bypasses.
- [ ] All migrations are versioned, tested, and recoverable.
- [ ] Every checklist item that changes behaviour gets a regression test.
- [ ] Keep a dated decision log below.

## Decision log

| Date | Decision | Rationale / follow-up |
|---|---|---|
| 2026-12-28 | Start as a standalone SillyTavern extension/compatibility layer, not a full core fork. | Preserve upstream update path; revisit only if extension APIs prove insufficient. |
| 2026-12-28 | Keep original scenario blueprint immutable and separate from per-chat playthrough state. | Prevent state changes from corrupting imported source data. |
| 2026-12-28 | Unlimited / Full-Match is the default lore mode; zero configurable cap means unlimited. | Do not reproduce arbitrary platform lore-budget ceilings. |
| 2026-12-28 | Preserve original source payload and unknown fields; normalized index is derived data only. | Support lossless round-trip and future schema evolution. |
| 2026-12-28 | Retrieval engine is an independent deterministic keyword/link implementation; evaluateScenarioAsync exposes an optional semantic-provider hook for explicit external callers, but the extension runtime does not invoke it. | Do not claim access to or exact reproduction of FictionLab's proprietary engine. |
| 2026-12-28 | Exporter and runtime share a versioned canonical package wrapper and manifest schema. | Keep the source payload opaque and lossless while giving both workstreams one stable handoff contract. |
| 2026-12-28 | Standalone ICA is an optional adapter/integration, not a hard dependency. | Reuse proven avatar capabilities without coupling lore retrieval or core chat runtime to ICA. |

## Open questions

- [ ] Which exact FictionLab export/save format will be the first supported fixture?
- [ ] Which SillyTavern prompt hooks are available and stable in the target version?
- [ ] Which scenario fields describe links, conditions, priorities, and state transitions?
- [ ] Which assets are included in the export versus referenced remotely?
- [ ] Is a server-side plugin necessary for durable indexing, or is client-side storage sufficient?
- [ ] Which embedding provider(s), if any, should be supported first?
- [ ] Which standalone ICA interfaces can be reused directly, and what adapter/version boundary is required?
- [ ] Should ICA-managed portrait collections be scenario-scoped, globally reusable, or support both with explicit ownership?


### Semantic retrieval boundary

Semantic retrieval is not wired into the SillyTavern extension runtime. The only implemented semantic surface is the optional, pluggable `evaluateScenarioAsync()` provider hook for callers that explicitly invoke it; the extension generation interceptor continues to use deterministic `evaluateScenario()` and does not call a semantic provider.


### Hidden lore and discovery

- Hidden entries remain excluded from the viewer, search, previews, and ordinary discovery lists until their stable ID is in this chat's `discoveredIds`.
- Undiscovered hidden entries never become normal active lore through pinning, Full-Scenario, links, descriptive matching, or semantic candidates.
- The only normal-activation exceptions are: (a) a valid parsed date window currently matches `currentStoryDate` (for any title prefix or record type, including when `futureLoreMode` is `blocked`); or (b) the valid date window has fully passed and a direct non-date trigger or cleaned-title match recalls the past public event.
- Future-dated, inter-window-gap, and undated undiscovered hidden entries may enter only the separate concealed consistency section after a direct trigger/cleaned-title match or a one-hop link from an active primary parent, and only when `futureLoreMode` is `concealed`. In `blocked` mode they remain excluded.
- A future window is before the earliest parsed date; a past window is after the latest parsed date; a gap between parsed windows is neither. Undated `News:` titles and `type: "event"` records retain the fail-closed date guard.
- Hidden entries never add themselves to `discoveredIds`. Once explicitly discovered, they follow ordinary activation rules. Concealed lore never cascades as a link parent.


### R4B — FictionLab-style hierarchical automatic memory architecture (design contract)

**Current implementation status at `9aa70ee4c923be141e2346951098ab989cb81550`:** Phase R4B implementation is complete for the authorized non-deferred scope. This includes durable source capture and chunked extraction, validated structured memory and summaries, dialogue preservation/reconciliation, hierarchy generation and atomic publication, world-only retrieval/prompt integration, lifecycle/erasure/concurrency safeguards, and the required narrative-fidelity protections. Exact-SHA GitHub Actions run #1301 verified this baseline (697/697 full suite; all focused suites and configured syntax checks passed). Trusted character `knows` acquisition remains deferred/fail-closed and is explicitly excluded from this completion; its separate acquisition contract is a post-R4C stage. Historical status notes below are retained as records of earlier states and are superseded by this current status.

**Architectural reference:** reproduce the publicly described user-facing principles of FictionLab.ai Memory 2.0 (continuous capture, structured memory, chapter summaries, hierarchical consolidation, and relevance-based recall). This is an architectural target, not a claim of access to or duplication of FictionLab.ai's proprietary implementation.

#### Data and processing layers

1. **Conversation source ledger:** preserve stable chat/branch/message provenance, source revisions, timestamps/order, and lifecycle status. Raw chat remains the source of truth; derived memory is rebuildable.
2. **Structured Memory Matrix:** asynchronously extract atomic, typed records such as durable facts, entities/identity, events, scene developments, decisions, promises, goals, relationship changes, unresolved threads, and explicit user corrections. Each claim carries source-message references, source revision/fingerprint, evidence spans, confidence/grounding status, and scope.
3. **Chapter/scene summaries:** create chronological, bounded summaries for coherent conversation segments. A chapter records its source interval, branch, summary revision, linked structured claims/events, unresolved threads, and continuity state. Chapter boundaries may be explicit user markers or conservative model-proposed scene transitions; model guesses remain proposals until source-grounded.
4. **Hierarchical consolidation:** consolidate chapters into longer-lived arc summaries and, where scale warrants, volume/campaign summaries. Higher layers reference lower-level records and source ranges; they must not become an untraceable replacement. Consolidation is incremental and versioned.
5. **Retrieval and prompt assembly:** select relevant structured memories and summary levels for the current chat/branch and scene. Prefer recent chapters for local continuity, retrieve older chapters/arcs by relevance/entity/thread links, and include pinned memories subject to user controls. Inject through a dedicated, bounded memory prompt section without changing ordinary chat generation settings or exposing hidden/private material.

#### Scheduling and incremental work

- Capture message lifecycle changes immediately; enqueue derived work asynchronously after source persistence, never in the normal generation critical path.
- Use configurable deterministic batching based on unprocessed source ranges, token/size bounds, and existing job state. Do not impose an arbitrary fixed every-N-messages trigger as the only policy.
- Coalesce rapid message events and deduplicate by chat + branch + source fingerprint + pipeline/schema version.
- Trigger work when a batch reaches configured bounds, a scene/chapter boundary is confirmed, the chat becomes idle, the user requests rebuild, or recovery finds durable pending work. Idle processing is an optimisation, not the only trigger.
- Process only new/changed source ranges; use overlap windows for context but mark already-covered messages so overlap does not duplicate claims/events.
- Reconcile edits, deletions, truncation, swipe changes and branch changes before accepting derived output. Stale jobs are cancelled or invalidated by source fingerprint/revision checks.
- Persist durable job states: pending, running, retry_wait, completed, failed, cancelled and stale. Store attempts, next eligible retry, source fingerprint, pipeline version and bounded error classification. On restart, reclaim abandoned running jobs safely.
- Retry transient provider/network/rate-limit failures with bounded exponential backoff and jitter; do not retry permanent configuration, schema, unsupported-profile, or authorization failures indefinitely. Cancellation and timeout release in-flight deduplication state.
- Keep the last valid structured memory and summary hierarchy readable throughout failures. Commit a new derived generation atomically only after schema, provenance, grounding, source-freshness, and hierarchy-integrity validation.

#### Hierarchy, quality, and retention rules

- Preserve chronology and distinguish confirmed events from hypotheses, plans, promises, character claims, and user corrections.
- Deduplicate semantically equivalent memories while retaining all independent supporting sources; do not merge contradictions without recording conflict and provenance.
- Never infer that a character's statement is objectively true merely because it appears in dialogue. Record speaker/attribution and epistemic status.
- Summaries are lossy navigation aids, not authoritative evidence. Retrieval must be able to drill down to structured claims and original source messages.
- When sources change, invalidate/rebuild affected claims, chapters, and ancestor summaries only; do not regenerate the entire chat unnecessarily.
- Erasure tombstones and preservation policy apply through every hierarchy level, cache, backup, export, and regeneration path. External/off-device copies must be identified as outside local revocation guarantees.
- Enforce per-layer token/size budgets and deterministic truncation priorities. Keep provenance and critical continuity details; report omitted records rather than silently dropping them.
- User controls support inspect, pin/unpin, edit, merge/split, mark incorrect, delete, permanently erase, rebuild, and inspect source provenance. Manual review remains distinguishable from machine verification.

#### Prompt retrieval policy

- Build a current-scene query from the active chat/branch, recent messages, active characters/entities, location, unresolved threads, and validated playthrough state.
- Include a compact recent-chapter window by default; retrieve older chapters/arcs when entity, event, promise, relationship, or thread relevance warrants it.
- Apply a configurable memory token budget independent of lore and playthrough-state budgets. Reserve space before injection; never assume a fixed provider context limit.
- Resolve conflicts by showing provenance, recency, source status, and explicit user-correction precedence; do not silently select a convenient contradictory claim.
- Keep branch-specific memory isolated. Shared character/world facts require explicit provenance-preserving promotion rather than accidental cross-branch copying.

#### Required acceptance tests and checklists

- [ ] Continuous capture survives reload/restart and does not block ordinary chat.
- [ ] Incremental batching processes only new/changed source ranges and deduplicates overlapping windows.
- [ ] Structured extraction covers facts, events, decisions/promises, relationships, goals and unresolved threads with source attribution.
- [ ] Chapter boundaries and summaries are deterministic to revise; model-proposed boundaries are not silently treated as facts.
- [ ] Chapter-to-arc-to-volume consolidation preserves chronology, provenance links, contradictions and unresolved threads.
- [ ] Semantic deduplication retains multiple supporting sources and does not erase meaningful distinctions.
- [ ] Source edits/deletions/swipes/truncation invalidate affected claims, chapters and ancestor summaries only.
- [ ] Restart recovery reclaims abandoned jobs; retry/backoff/cancel/timeout and permanent-failure classification are tested.
- [ ] Failed, malformed, partial or stale output cannot replace the last valid memory hierarchy.
- [ ] Retrieval selects recent and older relevant memories, respects branch isolation, pinned items, conflicts and token budgets.
- [ ] Prompt insertion is isolated from ordinary chat generation and does not leak hidden or erased content.
- [ ] User review/edit/pin/delete/erase/rebuild controls operate consistently across all hierarchy levels.
- [ ] Every derived layer, cache, backup and export respects erasure tombstones and documented external-copy limits.
- [ ] Large-chat performance, provider cost, batching limits and recovery behaviour are measured with deterministic fixtures.

**Implementation sequencing and current disposition:** the authorized non-deferred R4B implementation scope is complete at `9aa70ee4c923be141e2346951098ab989cb81550` and exact-SHA verified by run #1301. Trusted `knows` acquisition is deliberately excluded and remains fail-closed as a separate post-R4C stage. Live SillyTavern and Android verification remains deferred until after R6.


### R4C AI-only context compaction and memory-backed prompt reconstruction — required design contract

**Normative scope clarification:** the finalized Phase R4C specification at the end of this document is authoritative where earlier general R4C design bullets conflict with it. R4C may enforce viewpoint/cache isolation and preserve existing knowledge firewalls, but it must not implement trusted character `knows` acquisition, fabricate receipt or disclosure evidence, or grant character-POV knowledge permissions. The separate trusted character-knowledge acquisition stage is post-R4C and remains fail-closed until independently designed and accepted.

**The user's visible conversation history remains complete.** This feature reduces only what is sent to the model. It must never hide, collapse, delete, rewrite or visually remove messages from the SillyTavern chat, and must not mutate canonical chat storage or message arrays.

#### Behaviour and separation of concerns
- Keep all original messages stored and visible in the normal chat UI, including turns excluded from the active model prompt.
- Build a separate derived prompt-context view for each generation: fixed system/scenario instructions, a configurable recent raw-message window, relevant structured memory, hierarchical summaries, pinned context and optional retrieved raw evidence.
- Exclude older raw messages only after their exact contiguous source range is durably captured and represented by a validated, current summary/memory generation.
- Summaries are compression/navigation layers, not replacements for source truth. Retrieve original turns or lower-level evidence for direct references, ambiguity, contradictions and provenance-sensitive details.
- Distinguish prompt omission from transcript visibility, storage retention and deletion/erasure. Prompt compaction is not data deletion.

#### Eligibility and fail-safe rules
- Track per-chat/per-branch source coverage, exact source IDs/ranges, transcript revision/fingerprint, processing status and memory generation.
- Never compact missing, partially captured, pending, running, failed, cancelled, stale, unvalidated or uncovered ranges. Require complete contiguous coverage; never infer it from message counts or approximate timestamps.
- Revalidate source fingerprint, branch and memory generation immediately before prompt assembly.
- Edits, deletes, truncation, swipes, regeneration, reorder and branch changes invalidate affected coverage and dependent summaries/caches.
- If state is uncertain or processing fails, include affected raw messages in the prompt and report fallback/omission diagnostics. Never silently drop them.
- A last-known-valid summary may be retrieved only while its exact source range remains current; it cannot authorize compaction after source mutation.
- Keep branch context isolated. Preserve attribution, uncertainty, user corrections, pinned context, unresolved threads and competing claims.
- Resolve narrator, single-character and group/ensemble viewpoint before memory retrieval. Keep the world ledger separate from each character's time-scoped knowledge ledger.
- Admit character-specific facts and verbatim dialogue only when a validated witness/disclosure/knowledge path proves the target character could know them at that story time; preserve knows/believes/suspects/mistaken distinctions.
- Never infer that a character witnessed an event from scene presence or group membership. Narrator-only text, internal monologue and private side conversations remain excluded from character POV unless explicitly disclosed.
- Group POV preserves per-character knowledge attribution; it must not union one member's private knowledge into every other member's context.
- Viewpoint, target character, story time and knowledge-ledger revision are mandatory prompt-cache dependencies; omniscient narrator cache entries cannot be reused in character POV.

#### Prompt assembly, budgeting and concurrency
- Use deterministic ordering and separate budgets for fixed instructions, recent raw turns, structured memory, hierarchical summaries and retrieved raw evidence.
- Reserve a configurable recent raw-message window, bounded by tokens and safe message boundaries rather than only turn count.
- Rank older memory using current scene, entities, active characters, unresolved threads and explicit references. Retrieve supporting source evidence when required.
- Resolve contradictions by preserving attributed competing evidence or retrieving source turns; never silently choose a claim for compactness.
- Report included, summarized, omitted and rejected ranges, token usage and reasons. Never truncate fixed instructions or silently omit pinned context.
- Fingerprint prompt context using transcript revision, branch, memory generation, settings, retrieval inputs and pipeline version; cache keys must include all dependencies.
- Snapshot source/branch/memory/settings before assembly and re-check before returning the prompt. Fence stale jobs and writes with compare-and-swap or equivalent generation checks.
- Concurrent generations, edits, swipes, branch switches and memory jobs must not mix snapshots or reuse another branch's cache.
- **Semantic-validation engineering boundary:** deterministic validation is a strict evidence/provenance and structural-integrity gate, not a claim of mathematically proving natural-language-inference entailment for arbitrary free-form LLM prose. Before a summary can replace any raw source range, validators must verify current chat/branch/source identity, exact source-range ownership and quote-exact evidence, complete structured-claim reference coverage, stable claim/summary IDs and hashes, and preservation of source chronology, polarity, certainty, attribution, report truth-status and supported contradiction/correction relationships. Enforce deterministic length/token contraction against the exact source range and configured budget; reject malformed, unsupported-by-reference, incomplete, expanded, stale or over-budget output. Do not describe provenance validation as proof that every paraphrase is entailed. Render every admitted compacted summary with the explicit prefix `[AI-compacted summary — derived prompt aid; source claims remain authoritative]`. If reference coverage, evidence validation, chronology/epistemic preservation, contraction or any other deterministic check is inconclusive, do not compact the affected range: retain its raw turns in the prompt and report the fallback. No heuristic truncation or provider assertion may turn an inconclusive result into acceptance.
- **Additive source-grounded visibility metadata (schema/model version 2):** retain `MEMORY_MODEL_VERSION = 2`; add only the optional claim fields `visibility` (`"public" | "private" | "rumor"`), `circulationOrigin` (bounded quote-grounded string) and `visibilityLocation` (bounded quote-grounded string) to the strict claim allowlists and corresponding validation/normalization paths in both `extension/conversation-memory-structured.js` and `extension/conversation-memory-chunk-store.js`. Do not bump the model version for this additive, backward-compatible extension. Each non-null string must be an exact substring of a current, owned `supportGroups` evidence quote, and the reference must continue to resolve to the exact current canonical source revision; reject fabricated, stale, ambiguous or ungrounded values. A non-null `visibility` value is admissible only when the supporting quote explicitly grounds that access/circulation classification; do not infer it from participant count, headcount, mentions, group membership, scene presence or location alone. Missing, unknown, legacy or ungrounded metadata remains null/omitted and must not block otherwise valid legacy claims. Preserve these values through merge, persistence, retrieval, hashing, summary derivation and invalidation; include them in claim identity/content hashes and conflict checks wherever claim content is compared. Public means broadly accessible/common-world, not universally known; private means restricted context, with no upper limit on the number of people who may share it; rumor means an informal potentially unverified report, not proof of receipt or truth. A grounded origin does not establish that everyone at that origin received the report. These tags are prompt-rendering hints only and must never create, imply or grant trusted character knowledge: every `knows` transition remains rejected/fail-closed.
- **Generation-scoped derived-prompt publication fence:** extraction-worker leases, chunk leases and memory-store job/CAS checks are not sufficient authority to publish derived prompt context. R4C must create a separate generation-scoped canonical dependency snapshot/fence covering at minimum `chatId`, `branchId`, `promptMode`, `viewpoint`, `storyTime`, ordered summary/claim IDs and content hashes, `sourceFingerprint`, `erasureLedgerRevision`, all visibility values used, `budget`, `tokenizer` identity/version/configuration and `pipelineVersion`. Canonicalize and hash the complete dependency set; bind the candidate compacted context and its generation to that exact fence. Re-read/recompute and compare every dependency immediately before the atomic prompt-injection commit in `extension/index.js`, after all asynchronous provider/token-count work and before mutating the injected prompt. Any mismatch, missing dependency, erasure uncertainty, generation supersession, cancellation or lease-independent stale result rejects the entire derived-context insertion and retains the safe raw-turn fallback; never partially publish or reuse a cache entry from another chat, branch, prompt mode, viewpoint or story time. Revalidate cache hits against the live fence as well as cache-key equality. Fence invalidation must cover source edits/deletes/swipes/truncation/reorder/regeneration, summary/claim changes, erasure changes, visibility changes, prompt/budget/tokenizer changes and pipeline upgrades.
- Cancellation, timeout, restart and provider failure preserve raw context and the last valid memory generation; background extraction must not block normal generation.

#### Controls and required tests
- Provide per-profile/per-chat enablement and configurable recent-context and memory-token budgets with conservative defaults.
- Provide prompt inspection for raw turns, retrieved memory, summary coverage, source ranges, token usage, omissions and fallback reasons. This is an AI-context diagnostic, not a chat-visibility control.
- [ ] Transcript records and user-visible message lists remain unchanged after repeated compaction.
- [ ] Fully covered validated ranges can be represented by memory while recent raw turns remain.
- [ ] Pending, partial, failed, stale, cancelled, unvalidated and uncovered ranges remain raw.
- [ ] Coverage gaps, missing/duplicate IDs, reorder and partial ranges fail closed.
- [ ] Edits/deletes/truncation/swipes/regeneration/branch changes invalidate affected ranges and descendants.
- [ ] Stale jobs cannot publish or advance compactable coverage after a newer revision wins.
- [ ] Concurrent prompt builds/jobs cannot mix branches, revisions, settings or memory generations.
- [ ] Restart, retry, cancellation and provider failures preserve raw context and last valid memory.
- [ ] Direct references, ambiguity and contradictory claims retrieve source evidence when needed.
- [ ] Character POV cannot access another character's private knowledge without an exact, time-valid witness or disclosure path.
- [ ] Switching viewpoint/target character/story time cannot reuse omniscient or another character's prompt context.
- [ ] Exact important dialogue is retrievable verbatim with provenance; summaries and hierarchy never rewrite or detach its source.
- [ ] Partial witness, selective disclosure, lies, mistaken belief, narrator-only text and group-chat privacy fixtures pass.
- [ ] Truncation is deterministic, reports omissions and preserves fixed instructions and pinned context.
- [ ] Cache keys/invalidation cover chat, branch, source revision, memory generation, settings and pipeline version.
- [ ] Diagnostics accurately report every included, summarized, omitted and fallback range.
- [ ] No compaction path mutates chat storage or makes messages disappear from the UI.
- [ ] Live SillyTavern/provider/Android verification remains deferred until the consolidated post-R6 milestone.

**Sequencing:** implement after R4B durable source capture, validated summaries, hierarchy and retrieval foundations. Then add source-coverage tracking and compactable watermarks, deterministic prompt reconstruction, concurrency fencing/cache invalidation, diagnostics and automated regressions. R4C cannot pass while any failure path silently omits unrepresented raw messages. Live host/device checks remain deferred until after R6.


### R4B — durable generation jobs and atomic publication foundation (2026-12-30)

**Implemented foundation; automatic extraction/summarisation is not yet wired.**

- Upgraded the shared IndexedDB schema from v3 to v4 by adding `conversationMemoryJobs` as a separate store. Existing blueprint, playthrough, memory, erasure-ledger and backup stores are preserved.
- Added `extension/conversation-memory-jobs.js` with deterministic chat/branch + kind + source-fingerprint + pipeline-version deduplication; pending/running/retry_wait/completed/failed/cancelled/stale states; atomic leased claims; lease expiry; bounded exponential retry with deterministic jitter; retry limits; explicit requeue; cancellation; source-fingerprint invalidation; and expired-worker recovery.
- Job records deliberately exclude prompts, conversation text, provider responses, credentials, endpoint URLs and raw provider error messages. Persisted error state is a bounded classification code only.
- Added `writeFromJob()` to the memory store. It validates the active job lease and commits the memory record and job-completed transition in the same IndexedDB readwrite transaction. It also checks chat/branch identity, source fingerprint, memory revision CAS and erasure-ledger revision. Worker code must use this path for generated memory publication; a separate `jobs.complete()` after an ordinary memory write is not an atomic publication guarantee.
- Automated coverage includes idempotent enqueue, cross-chat/branch isolation, exclusive claims, retry timing/limits, permanent failures, explicit requeue, cancellation, lease expiry/recovery, stale-source invalidation, late-worker fencing, atomic memory/job commit, cancellation-before-commit and CAS-conflict preservation.

**Exact-SHA verification:** GitHub Actions run [#547](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52600061089) passed on `d17008f2d94b9d09fdb7a4c5778527e5c3af53f7`: focused R3 suites 16/16, 1/1, 32/32 and 8/8; focused Conversation Memory 78/78; focused R4 integration 142/142; complete extension suite 400/400; configured JavaScript syntax checks passed; zero failures, cancellations or skips. CI only; no local test execution is claimed.

**Historical foundation limitation — superseded by the later R4B worker increment:** the job store is now connected to lifecycle wake/recovery and a bounded one-request provider worker. The worker invokes the independent Memory profile adapter, validates output, handles cancellation and publishes through the job-fenced atomic store path. This foundation still does not provide durable chunk-level progress, retry-only-incomplete extraction or chapter/hierarchical summaries. The current one-request worker remains bounded by the 60,000-character serialized-source ceiling. R4B is not complete.

**Historical sequencing note — superseded by the later R4B worker increment:** lifecycle scheduling and the bounded one-request worker are present in the current live code. This is not chunked/resumable extraction: one complete-source request remains subject to the 60,000-character serialized-source limit. The next planned increment is the chunked pipeline specified in `R4B_STAGE2_PLAN.md`. Live SillyTavern and Android verification remains deferred until after R6.


### R4B Stage 2 — durable chunked extraction (auditor plan, 2026-12-30)

The authoritative specification, 34 acceptance criteria and regression matrix are in [R4B_STAGE2_PLAN.md](R4B_STAGE2_PLAN.md). Stage 2 adds schema-v5 generation/chunk stores, deterministic owned source ranges, chunk-level leases/retries/recovery, a completion barrier and atomic publication. Raw source text and prompts are not persisted in the new stores.

**Status:** Stage 2 Gates 1–4 are implemented and independently audited. Gate 4's exact-SHA verification is recorded in [PROJECT_CHECKPOINT.md](PROJECT_CHECKPOINT.md) and [R4B_STAGE2_PLAN.md](R4B_STAGE2_PLAN.md): run #680 checked out exact SHA `1c4b23c05073612504e79761fcf4c460687da751`, passed 474/474 complete-suite tests, all focused suites, and configured syntax checks with zero failures, cancellations or skips. This completes R4B Stage 2 automated work, not all R4B work. R5 was blocked at this historical checkpoint; that restriction is superseded by the later Option A closeout by the required R4C/build-plan sequencing. Live host/device verification remains deferred until after R6.
### R4B Slice 4 — consolidated end-to-end hierarchical generation, publication and runtime retrieval

**Status:** independently accepted on pre-documentation `main` SHA `3ec0691a9297cb9ce0d2370488433ba536851f35`; exact-SHA GitHub Actions run [#1280](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52852234586) passed all configured focused suites, complete extension suite 690/690, and syntax checks. This section is now an acceptance record, not an active Builder assignment. The detailed checklist below is reconciled against the implemented scope and regression evidence; open items are called out explicitly.

**Objective:** complete the live lifecycle from canonical transcript capture through structured extraction, chapter/scene summary generation, arc/volume consolidation, incremental ancestor rebuild, atomic durable publication, and current-source/erasure-safe runtime retrieval into the FictionLab prompt assembly path. Reuse and strengthen the accepted Slice 2/3 and Stage 2 foundations; do not replace them with parallel stores or weaker validation.

#### Slice 4 acceptance reconciliation (pre-documentation SHA `3ec0691a9297cb9ce0d2370488433ba536851f35`)

| Contract area | Status | Accepted evidence / boundary |
|---|---|---|
| Canonical chat/branch/source snapshot and provenance binding | [x] Automated acceptance | Snapshot, identity, source-fingerprint and owned-range validation are covered by the chunk worker, structured extraction and publication regression suites. |
| Model-backed scene/chapter generation and bounded arc/volume consolidation | [x] Automated acceptance | Hierarchical-generation suite 7/7; structured extraction/summaries 53/53. Explicit boundaries remain authoritative; unconfirmed model-proposed boundaries are not promoted. |
| Incremental descendant/ancestor invalidation and reuse | [x] Automated acceptance | Hierarchy and worker regression coverage is included in the accepted focused suites; stale dependencies and affected-path rebuilding are fenced. |
| Grounding, current-source and erasure validation | [x] Automated acceptance | Structured extraction, Conversation Memory and atomic publication suites pass; authoritative ledger/revision/erasure checks remain fail-closed. |
| Atomic publication, recovery and last-valid-generation preservation | [x] Automated acceptance | Atomic publication suite 17/17; worker 7/7; Conversation Memory 208/208. |
| World-only runtime retrieval, provider-aware budget admission and atomic prompt injection | [x] Automated acceptance | R4 playthrough integration 161/161 and complete extension suite 690/690; no character-POV permission is implied. |
| Required focused and full automated verification | [x] Accepted | R3 16/16, 1/1, 32/32, 8/8; chunk worker 7/7; structured extraction/summaries 53/53; hierarchy 7/7; publication 17/17; Conversation Memory 208/208; R4 integration 161/161; full suite 690/690; syntax checks passed; zero failures/skips/cancellations/todos. |
| Multi-chapter/arc/volume chronology, stable IDs, bounded splitting and complete parent-child linkage | [x] Automated acceptance | Covered by hierarchy generation and structured-summary regressions. |
| Append-only work bounds and affected ancestor rebuilds; unrelated hierarchy remains unchanged | [x] Automated acceptance | Incremental hierarchy reuse and dependency fencing are covered; large-chat measurement remains separately open below. |
| Edit/delete/swipe/truncate/reorder/source-attribution invalidation of descendants and ancestors | [x] Automated acceptance | Current-source, owned-range and hierarchy dependency regressions pass. |
| Concurrent rebuilds, delayed provider responses, lifecycle/UI writes and chat/branch switches | [x] Automated acceptance | Worker, publication and Conversation Memory concurrency regressions pass. |
| Source mutation during provider work and at publication boundaries | [x] Automated acceptance | Structured generation and atomic publication suites pass their stale-source/fence cases. |
| Erasure races, ledger rollback/state mismatch, transitive dependants and alternative support groups | [x] Automated acceptance | Conversation Memory and atomic publication regression suites pass; erasure state is authoritative and fail-closed. |
| Malformed/partial/reordered chunks or summaries, retry/cancel/lease/restart and transaction-failure recovery | [x] Automated acceptance | Chunk worker 7/7 and publication 17/17; prior valid generation is preserved on failure. |
| Summary prose/reference filtering for stale or erased evidence, dialogue provenance and contradictions | [x] Automated acceptance | Structured summary, dialogue and Conversation Memory regressions pass; no semantic entailment claim is made. |
| Retrieval world-only mode, knowledge-plane non-access, relevance/chronology ordering, conflict groups and exact token budgets | [x] Automated acceptance | Conversation Memory and R4 integration suites pass; character-POV admission remains excluded. |
| Actual runtime retrieval call and atomic dedicated prompt-section injection without damaging ordinary prompt state | [x] Automated acceptance | R4 integration 161/161 and complete extension suite 690/690 pass. |
| Large-chat deterministic work-bound measurements and proof of minimal regeneration | [ ] Open | Incremental reuse is implemented, but the required large-chat work-bound measurement is not separately recorded as accepted evidence here. |
| Semantic entailment beyond exact evidence/reference and grounding validators | [ ] Open / not claimed | Unit/regression tests do not establish general semantic entailment. Do not infer that a quote's presence proves a paraphrase is entailed. |
| Live SillyTavern/provider/Android compatibility and external runtime success | [ ] Deferred | Requires the final integration sequence after R1–R6; GitHub Actions does not establish host/device behaviour. |

The checkmarks above describe automated acceptance only, not external runtime acceptance. Run #1280 is the exact-source evidence; the detailed run and step counts are recorded in the project checkpoint.


#### Required end-to-end behaviour

1. **Canonical input and identity**
   - Capture one immutable per-operation snapshot of current chat, branch, stable message provenance IDs, source hashes/fingerprint, ordering, role/speaker attribution and current memory revision.
   - Keep array indexes transient only. Never persist raw transcript text, full prompts, provider responses, credentials, endpoint URLs or raw provider errors in job/chunk/summary records.
   - Bind every generated artifact to chat, branch, source fingerprint, pipeline/model/schema version and exact source ranges. Reject mixed-chat, mixed-branch, stale or incomplete snapshots.

2. **Structured extraction and summary generation**
   - Reuse the durable chunk planner/worker and profile adapter for bounded extraction; validate claims against exact chunk-owned ranges and canonical source evidence before admission.
   - Generate bounded chronological scene/chapter summary prose through the selected, isolated Memory profile adapter from validated claims and source-grounded evidence. The current deterministic `buildIncrementalMemorySummaries()` helper may remain the hierarchy planner/projection and stable-ID/content-hash mechanism, but it is not a substitute for end-to-end model-backed summary generation. Require structured provider output that names accepted claim IDs and exact source-range references; reject unknown, duplicate, cross-chat, cross-branch or non-owned references. Preserve explicit versus model-proposed boundaries; model-proposed scene/arc/volume keys are never silently promoted to confirmed facts.
   - Consolidate chapter summaries into arc summaries and arc summaries into volume/campaign summaries using bounded Memory-profile requests over validated lower-level summaries and their claim/source references. Each layer must cite its immediate children and preserve stable IDs, parent-child edges, exact source ranges, claim references, chronology, unresolved threads, uncertainty, speaker attribution, competing/contradictory claims and exact important dialogue references. A higher-level model response cannot invent support or detach from its lower-level inputs.
   - Summaries are lossy navigation aids only. Never treat summary prose as authoritative evidence or detach it from structured claims and original source messages.
   - Use deterministic ordering, bounded output sizes and stable content hashes. Handle oversized parent/child summaries with parent-scoped split IDs and complete parent mappings. Avoid duplicate claims/events when chunk overlap is used.

3. **Incremental descendant and ancestor rebuild**
   - Maintain a dependency graph from source message/evidence to claims, chapter summaries, arc summaries, volume summaries and retrieval/cache projections.
   - For append-only changes, process only new source ranges plus bounded context overlap and rebuild only the affected hierarchy path.
   - For edit, delete, swipe replacement, truncation, reorder, branch change or source-attribution change, invalidate affected descendants and every dependent ancestor, then rebuild only the minimal affected closure from the latest canonical source. No stale parent may point to replaced children and no dangling child may publish.
   - An unchanged content hash is insufficient if source fingerprint, owned range, parent identity, claim set, model/schema version or erasure projection changed. Stable IDs must not make stale records appear current.
   - Concurrent workers and UI/lifecycle rebuilds use generation/revision fencing and CAS. A slower older build must never overwrite a newer source snapshot or resurrect erased data.

4. **Source, grounding and erasure validation**
   - Revalidate current message existence, revision/source hash, exact evidence spans, support-group semantics, attribution and branch identity before summary publication and again at the final publication boundary.
   - Apply authoritative erasure tombstones before hierarchy derivation, consolidation, retrieval ranking or budget construction. Remove directly erased claims/evidence and transitive dependants; recursively invalidate/rebuild every summary ancestor and derived retrieval/cache record that depended on them.
   - Preserve a claim supported by an independent surviving alternative support group only when the complete support semantics still validate. Never retain a paraphrase that reuses erased evidence under a new claim ID.
   - Re-read the authoritative ledger at the final transaction boundary and require exact expected revision plus complete state equality. Caller-supplied/duck-typed stores or ledgers cannot establish authority. Fail closed on unavailable, corrupt, rolled-back or mutated ledger state.
   - Keep Slice 2 knowledge-plane and dialogue-plane validators/reconciliation intact. Slice 3 retrieval must continue not to read or return `knowledgePlane`; do not add character-POV admission or broaden its mode. Character-knowledge permissions remain fail-closed.

5. **Atomic publication and recovery**
   - Publish validated claims, the complete summary hierarchy, hierarchy/source-coverage metadata, generation completion and job completion as one atomic transaction using existing parent/chunk/job lease and revision fencing. Any genuinely necessary schema/store change must be additive and preserve blueprint, playthrough, memory, erasure and backup data.
   - Never expose a partially rebuilt hierarchy. Keep the last valid published generation readable until the new generation passes the complete barrier and commits.
   - On transaction abort, lease loss, cancellation, timeout, stale source, ledger mismatch or worker restart, preserve prior committed memory and retryable durable work. Recovery must not replay stale snapshots, double-publish or delete another chat/branch's chunks.
   - Scrub intermediate raw provider payloads and chunk claim/knowledge payloads after successful publication, consistent with the existing privacy contract. Retain only validated durable records and bounded diagnostic codes.

6. **Runtime retrieval and prompt wiring**
   - Wire lifecycle wake/recovery to the complete hierarchy pipeline and expose a deliberate rebuild path; ordinary message generation must not wait synchronously for background extraction/consolidation.
   - Wire `retrieveConversationMemory()` into the actual prompt/runtime path using the active chat/branch's freshly validated snapshot, authoritative erasure boundary and provider-aware token counter. No caller-supplied ledger fallback.
   - Construct retrieval query inputs from current scene/context, recent messages, explicit references, entities, unresolved threads and validated playthrough state. Preserve deterministic relevance tiers, chronology and stable-ID tie-breaks; preserve conflict-group atomicity and all-or-nothing budget admission.
   - Inject only a bounded dedicated memory section through the existing atomic prompt-injection mechanism. Do not change ordinary chat provider/profile settings, fixed system/scenario instructions, lore semantics or playthrough-state behaviour. Keep the selected Memory profile isolated from the active chat profile.
   - Until a separately accepted character-POV permission path exists, retrieval remains exact world-only and rejects all non-empty active-character/POV scopes. Never union private knowledge across group members.
   - Prompt assembly uses one coherent snapshot. Recheck source fingerprint, branch, memory generation and erasure state before committing injected sections; on stale/invalid/unavailable retrieval, omit only the memory section and preserve the ordinary prompt. Never silently claim complete memory coverage.

#### Non-negotiable invariants

- Raw chat remains canonical and unchanged; this slice does not compact, hide, delete or rewrite transcript messages. R4C alone owns AI-only context compaction.
- No stale, erased, unsupported, ungrounded, partial or cross-branch content may be published or retrieved.
- No failure path may replace the last valid memory generation with empty, partial or malformed state.
- No asynchronous completion may mutate the currently active chat after operation identity changes.
- No summary may outlive invalidated source/evidence/claim dependencies or retain erased information through text, IDs, parent links, caches, backups or regeneration.
- Preserve IndexedDB and backup compatibility, source-fingerprint rules, job/chunk leases, revision CAS and transaction atomicity.
- Do not claim semantic entailment beyond what implemented validators establish. Exact quote presence is not proof that a paraphrase is entailed.

#### Required regression and acceptance evidence

Add adversarial tests through the real production adapter, chunk worker, hierarchy builder, store/publication transaction, runtime lifecycle and prompt-injection path. Assert persisted records and final injected prompt sections, not only helper return values.

- Multi-chapter, multi-arc and multi-volume fixtures prove chronological consolidation, deterministic stable IDs, bounded splitting and complete parent-child linkage.
- Incremental append rebuilds only the new/affected chapter and its ancestor chain; unrelated branches/chapters remain byte-for-byte unchanged.
- Edit/delete/swipe/truncate/reorder/source-attribution changes invalidate every affected descendant and ancestor, with no dangling parent/child or stale source range.
- Concurrent overlapping rebuilds, delayed older provider responses, lifecycle reconciliation, UI writes, chat switches and branch switches cannot publish stale state or redirect a write.
- Source mutation during provider work, after provider response, during summary generation and immediately before commit fails closed or retries from a fresh snapshot.
- Erasure during extraction, consolidation, ranking and budget counting; ledger revision rollback; same-revision state mutation; corrupt/unavailable authoritative ledger; transitive dependants; alternative support groups; and backup restore preserve tombstone semantics and prior valid state.
- Missing, duplicate, unexpected, reordered, malformed or partially completed chunks/summaries; provider timeout/cancel/retry; lease expiry/replacement; restart recovery; transaction failure after an earlier write; duplicate publication; and cleanup idempotence are covered.
- Summary text and references exclude erased/stale evidence; exact important dialogue and provenance references remain retrievable; contradictions and uncertainty remain explicit.
- Retrieval tests prove world-only mode, `knowledgePlane` non-access, deterministic tier/chronology ordering, stable-ID ties, conflict-group atomicity, exact token-budget accounting, fail-closed tokenizer behaviour and no cross-chat/branch leakage.
- Runtime/prompt tests prove retrieval is actually called, the dedicated memory section is injected atomically, stale/empty/error outcomes do not damage ordinary prompt sections, active chat profile is unchanged, and no raw transcript storage or UI visibility is mutated.
- Run all configured R3, chunk-worker, structured extraction/summary, publication, Conversation Memory, R4 integration and full extension suites plus syntax checks. Add focused runtime-retrieval/injection suites to CI if not already executed.
- Large-chat tests measure deterministic work bounds and prove unchanged hierarchy nodes are not regenerated unnecessarily.

#### Delivery and verification rules

- Deliver the complete integrated scope in one implementation sequence and one final acceptance review. Do not create extra Slice 4 sub-gates, sub-slices or staged approval checkpoints.
- Work directly on `main` from the current baseline; no feature branches or pull requests. Do not alter/delete branches.
- Run focused regressions, affected integration suites, the full extension suite, and configured syntax/lint/type checks locally during implementation. Record exact commands and results; local success is preliminary only. Then run the same required checks through GitHub Actions against the exact resulting commit SHA. Verify the checkout assertion, inspect every job/step and raw logs, and record run URL/ID, event, `head_sha`, checked-out SHA, runtime, suite counts, and all failure/skip/cancel counts.
- Any correction requires a new commit and a fresh complete exact-SHA Actions run. Prior run evidence does not transfer. Do not mark Slice 4 complete until the integrated runtime path and all required suites pass on the exact final SHA.
- For the historical Slice 4 increment only, keep R4C, R5, R6, live host/provider/Android testing, new epistemic permissions and unrelated UI redesign out of scope. The later Option A closeout supersedes the R5 hold and authorizes the current R5 phase.

**Single completion criterion:** the current chat can asynchronously produce, validate, atomically publish and incrementally maintain a complete chapter→arc→volume hierarchy; a real runtime retrieval call returns only current, non-erased, correctly budgeted world memory; and the dedicated memory section is safely integrated into the actual prompt path without mutating or hiding the transcript. All of this is demonstrated by exact-SHA GitHub Actions evidence.

**Post-Slice-4 sequencing (superseded by the final R4B completion checkpoint below):** Slice 4 was accepted first; the remaining authorized non-deferred R4B narrative-fidelity, dialogue, event/world-memory, hierarchy and retrieval work is now implemented and verified at `9aa70ee4c923be141e2346951098ab989cb81550` (run #1301, 697/697). Phase R4B implementation is complete. R4C is the next implementation phase. Trusted character-knowledge acquisition remains a separate post-R4C stage; `knows` stays fail-closed until that stage is independently designed and accepted. Then proceed to R5 and R6. Keep live SillyTavern/provider/Android testing deferred until after R1–R6 automated development and acceptance.


## R4B Slice 4 delivery checkpoint — 2026-12-31

**Implementation status:** Slice 4 is independently accepted on pre-documentation main SHA `3ec0691a9297cb9ce0d2370488433ba536851f35`. It adds model-generated scene/chapter hierarchy and explicit-boundary arc/volume consolidation; bounded splitting and incremental node reuse; claim de-duplication; atomic hierarchy/dependency publication with source, lease, revision and erasure-state fencing; and world-only generation-time retrieval with provider-aware budget admission and atomic prompt injection.

**Regression evidence:** exact-source run [#1280](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52852234586), run ID `52852234586`, job ID `163612496502`, checked out and logged exact SHA `3ec0691a9297cb9ce0d2370488433ba536851f35`. Focused R3 suites 16/16, 1/1, 32/32, 8/8; chunk worker 7/7; structured extraction/summaries 53/53; hierarchy 7/7; atomic publication 17/17; Conversation Memory 208/208; R4 integration 161/161; full suite 690/690; zero failures, skips, cancellations or todos; configured JavaScript syntax checks and every workflow step passed.

**Boundaries:** semantic entailment is not claimed beyond implemented validators. Trusted character `knows` acquisition remains explicitly deferred to the separate post-R4C stage. Live host/provider/Android acceptance remains deferred until after R1–R6.


## R4B character-knowledge admission deferral — 2026-12-31

- **Decision:** trusted character `knows` admission is explicitly deferred and fail-closed. Reject all proposed `knows` transitions; do not infer access from message addressing/order, group membership, scene presence, provider assertions, gossip, rumours, news, broadcasts or external documents. No receipt substitute or exposure-ledger mechanism is authorized by this checkpoint.
- **Scope effect:** this deferral does not block independent R4B dialogue preservation, event/world-memory fidelity, hierarchy, or world-only retrieval work. It does block any claim that character-specific trusted knowledge admission or character-POV knowledge permissions are implemented. R4C must preserve the firewall and must not treat world memory as character knowledge.
- **Re-entry condition:** revisit trusted `knows` only through a separately scoped design with an explicit deterministic acquisition contract, adversarial tests, and independent acceptance. Until then, fail closed without weakening the existing knowledge-plane validators.
- **Next phase:** R4B's authorized non-deferred implementation scope is complete. Proceed to Phase R4C. Trusted `knows` acquisition remains a separate post-R4C stage and stays fail-closed.


## Phase R4C — AI-compacted narrative context and visibility annotations

**Specification status: finalized. Implementation status: not yet accepted.** Phase R4B implementation is complete for the authorized non-deferred scope at `9aa70ee4c923be141e2346951098ab989cb81550` (exact-SHA run #1301, 697/697). R4C is the next implementation phase. It introduces bounded AI-only compaction of already validated summary material and source-grounded visibility/circulation tags in prompt context. It does not implement trusted character-knowledge acquisition.

### 1. Input and authority boundary

- Compaction input is restricted to validated summary ranges with stable summary/claim identities, source ranges, chronology, provenance, validation status and current dependency revisions. The range must be validated against the active chat/branch and current non-erased source state before it is eligible.
- AI/provider generation is the only permitted semantic compaction mechanism. Deterministic code may select and order eligible ranges, enforce budgets, validate output shape and provenance, fence publication, and reject output; it must not replace AI compaction with heuristic summarization, extractive rewriting or silent truncation.
- Do not send raw transcript ranges, unvalidated provider proposals, rejected claims, unresolved evidence or erased material to the compaction prompt. A validated summary may refer to source claims, but the compactor cannot expand its authority by reading beyond the supplied validated ranges.
- The model output is a proposal. Validate every retained claim/reference against the supplied ranges; reject invented facts, changed chronology, altered quote text, unsupported causal links, merged contradictions, fabricated participants/origins/locations, or unsupported confidence. Preserve uncertainty and report truth-status.
- If compaction is unavailable, malformed, incomplete, over budget, ungrounded or fails validation, do not fall back to a lossy deterministic rewrite. Keep the last valid compacted result only if all its dependencies remain current; otherwise omit the stale compacted context and use the existing safe retrieval fallback.
- Compaction is context preparation, not a new canonical memory layer. It cannot mutate validated summaries, claims, dialogue archive, source transcript, world ledger, knowledge plane, erasure ledger or UI-visible chat.

### 2. Range and provenance preservation

- Every compacted segment must retain the exact input summary IDs, validated range IDs, claim IDs, source references, source hashes/revisions, chronology bounds, scope labels and compaction version that support it.
- Compaction must preserve exact verbatim dialogue as exact quoted text or an explicit stable reference to the validated excerpt; it must never paraphrase text represented as verbatim.
- Do not combine ranges across chat, branch, character, story-time, visibility or report-truth boundaries. Keep contradictory accounts and separate reports distinct unless the validated input explicitly establishes their relationship.
- Partial provider output, missing references, duplicate/reordered references, fabricated references, unsupported claims, or a response that cannot be mapped back to the supplied validated ranges is rejected atomically. Never publish a partial compaction as if complete.
- Compaction may reduce wording, not evidence requirements. It cannot upgrade a candidate/review-required claim to validated, infer witnesses from scene presence, infer participants from speaker mentions, or convert a report into an event.

### 3. Visibility and circulation semantics

Treat three dimensions independently: (a) accessibility scope, (b) report/circulation type and origin, and (c) individual character epistemic state.

- **Public:** broadly accessible/common-world information. It does not require a minimum number of characters to have encountered it. A fact can be public while only one character is currently aware of it; public availability never implies universal awareness.
- **Private:** information restricted to a grounded context or circle. It is not limited by headcount: a private fact may be shared with dozens or hundreds while remaining non-public. Never infer public/private from audience size, participant count, mentions, group membership or recipient count.
- **Rumor:** an informal, potentially unverified report with a grounded origin/channel. Origin does not establish receipt by every person in that place/group. Preserve the underlying event, report content, truth-status, circulation and individual awareness as distinct records/dimensions. A rumor may be false, uncertain, contradicted or later corrected.
- A narrative model may propose plausible future gossip, disclosure, betrayal or spread, but hypothetical propagation remains explicitly hypothetical until established by a source-grounded story event. A generated possibility is not historical fact, proof of circulation or evidence that a character received it.
- Apply visibility/circulation annotations to individually validated claims, events or reports. A scene/chapter/arc/volume summary containing mixed scopes must retain per-claim/per-segment boundaries; never stamp the whole aggregate with one scope tag.
- Emit only grounded compact prompt tags, for example:
  - `[public] The eastern gate was found unlocked this morning.`
  - `[private | participants: Julian, Marcus | location: Locked Study] Julian hid the ledger behind the bookshelf.`
  - `[rumor | origin: Dorm B] Word is spreading that a professor took a bribe.`
- Participant, location and origin fields are optional and may be emitted only when validated source evidence supports the exact field. Do not fabricate a field to complete a tag. If scope is absent or ambiguous, omit the tag or preserve an explicit unresolved state; never guess.
- These tags are prompt-rendering hints, not a new persistent knowledge ledger, permission token or evidence of individual awareness.

### 4. Deterministic prompt-cache fencing

- Cache keys and publication fences must deterministically bind the active chat/branch identity; target prompt mode/viewpoint; story-time boundary; ordered summary and validated-range identities; claim/source hashes and revisions; erasure-ledger revision/state; visibility/circulation annotation version and values; compaction prompt/model/pipeline version; and relevant budget/tokenizer configuration.
- Build the key from canonical, stable serialization with explicit ordering and unambiguous field boundaries. Do not rely on object insertion order, display names, timestamps alone or non-deterministic hashes.
- Snapshot all dependencies before provider work. Re-read/revalidate them immediately before publication and prompt injection. Reject stale results if any dependency, identity, source fingerprint, range, scope, erasure state, viewpoint or cache generation changed while the provider was running.
- Invalidate dependent compacted contexts and cache entries on source edit/delete/swipe/truncate/reorder, summary or claim revision, changed range ownership, changed visibility/circulation metadata, erasure/tombstone changes, branch/chat switch, viewpoint/target change, story-time change, tokenizer/budget change, or compaction prompt/model/pipeline version change.
- Cache entries must be isolated by chat and branch and must never be reused across characters/viewpoints or between narrator and character POV. A cache hit is not authority: validate its complete dependency fence again before use.
- Concurrent overlapping compactions, delayed older provider responses, retries, lease expiry/replacement and runtime lifecycle changes must not publish stale results or overwrite newer valid context. Use the existing revision/CAS and lease-fencing contracts; a failed fence rejects the whole publication.
- Prompt insertion is atomic. On stale, empty, invalid, over-budget or failed compaction, omit the R4C section without changing ordinary prompt sections, active chat, transcript, profile or UI state.

### 5. Explicit separation from trusted character knowledge

- R4C scope tags and compacted context do not grant or imply trusted `knows`, beliefs, suspicions, receipt, perception, witness status or disclosure.
- Keep the existing trusted `knows` validators fail-closed throughout R4C. No receipt substitute, exposure ledger, model-generated proof, scene-presence inference, message-order inference, group-membership inference, provider assertion or automatic/transitive gossip/news propagation is introduced by this phase.
- **Trusted character-knowledge acquisition is a separate post-R4C stage.** It requires its own independently reviewed acquisition contract, grounded receipt/transfer evidence model, identity and chronology rules, adversarial tests, persistence/concurrency/erasure design and independent acceptance. Do not fold that stage into R4C or claim it is complete because visibility tags exist.

### 6. Required adversarial acceptance

- Public information with only one currently aware character; public information with no evidence that a target character encountered it.
- Private information shared with a large restricted circle; proof that headcount never changes its scope.
- Rumor origin without universal group receipt; false/uncertain rumor; contradictory reports; later correction; origin alias collision.
- Hypothetical propagation rejected as established event/receipt; later source-grounded spread event retained as a separate event/report.
- Mixed public/private/rumor claims in one summary retain distinct tags and evidence references through compaction and prompt rendering.
- Missing, ambiguous or conflicting scope/participants/location/origin produces no fabricated tag fields.
- Compaction receives only validated summary ranges; attempts to inject raw transcript, unvalidated claims, erased ranges or out-of-range references are rejected.
- Provider output with invented facts, changed chronology, rewritten verbatim dialogue, dropped contradictions, fabricated causal links, duplicate/missing/reordered references, partial output or excessive length is rejected atomically.
- Source/range/summary/claim/scope/erasure changes during provider work invalidate publication; delayed old responses cannot replace newer compacted state.
- Deterministic cache keys are stable across equivalent serialization and differ for every relevant identity, branch, viewpoint, story-time, range, source, scope, erasure, version and budget change.
- Chat/branch/viewpoint/cache isolation; concurrent compaction; lease expiry/replacement; retry; cancellation; backup restore; erasure; and no resurrection of erased text or references.
- Prompt injection remains atomic and cannot mutate ordinary prompt sections, transcript, active profile, UI or the knowledge plane.
- Public availability does not make a character know; private circle membership and rumor origin do not make a character know; no R4C path can grant trusted `knows`.

### 7. Sequencing and delivery

- Treat Phase R4B's authorized non-deferred implementation scope as complete at the verified baseline above; do not reopen it as an R4C prerequisite. Trusted `knows` acquisition remains separate and deferred.
- Implement and independently accept R4C against this specification and exact-SHA GitHub Actions evidence.
- Only after R4C acceptance may the separate trusted character-knowledge acquisition stage be designed and considered. Until that stage is independently accepted, `knows` remains fail-closed.
- At this historical checkpoint R5 and R6 were sequenced after R4C and the separate knowledge stage; the later Option A closeout removes the R4C dependency for R5, while R6 follows R5. Live SillyTavern/provider/Android acceptance remains deferred until the planned automated phases are complete.


### R4C source-coverage architecture investigation (2026-12-31)

The supported SillyTavern host source was inspected at commit `ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4`. In `public/script.js`, SillyTavern builds `coreChat` as a mapped prompt-only array, passes that exact array to `runGenerationInterceptors(coreChat, ...)`, then continues using `coreChat` for World Info scanning and subsequent prompt construction. The extension interceptor therefore has a real ephemeral prompt-array mutation point; `setExtensionPrompt()` alone cannot remove raw turns. The mapped prompt messages retain `original_mes`, `index`, and shallow-copied `extra`, so safe reconstruction must compare the original text and stable source ID, construct replacement objects, and never mutate nested canonical metadata.

A new pure helper, `extension/conversation-memory-coverage.js`, derives conservative whole-message coverage from current source snapshots and validated claim/summary records. It requires exact source quote equality, active chat/branch/hash/ordinal identity, current summary fingerprint, summary-to-claim range ownership, and a complete UTF-16 interval partition. Only whitespace-only gaps are classified as ephemeral formatting. Unknown/non-whitespace gaps remain uncovered. Dialogue archive ranges are intentionally excluded until exact dialogue can be carried through and rendered byte-for-byte; messages with dialogue content therefore fail closed. Coverage is derived in memory on demand and is not persisted as another transcript-bearing data store. A pure reconstruction helper preserves a bounded recent window and creates a replacement candidate without mutating the supplied array.

**This is an architectural primitive, not a completed R4C integration.** The helper is not yet wired into `extension/index.js`; the provider input still needs validated summary prose and exact dialogue references; complete rendered-output budgeting and actual interceptor-path regression coverage remain outstanding. Do not mark R4C accepted based on this helper or its focused tests alone. The semantic limit is explicit: exact interval accounting proves every source code unit is accounted for by validated evidence or formatting, not that an AI-generated paraphrase is mathematically semantically equivalent.


### R4C implementation update — summary material and rendered compaction budget (2026-12-31)

The provider compaction input now carries the selected, current, content-hash-validated hierarchy-summary prose as the material to be compacted. Claim records remain attached as provenance and epistemic metadata; they are no longer substituted for the summary material. The adapter requires exact echo of summary IDs and summary material references. Duplicate claim/summary IDs and foreign chat/branch memory identity are rejected. The validator still cannot prove semantic equivalence of model-authored paraphrases; matching provenance is not an entailment proof.

The configured compaction token budget is now checked against the complete rendered section, including the fixed prefix, visibility labels, separators, and newlines, using the host tokenizer. Tokenizer errors and invalid counts reject the proposal. This update does not complete production prompt-array reconstruction, dialogue-archive rendering, or final provider prompt budgeting. R4C remains NOT ACCEPTED until those requirements and real interceptor integration tests pass.


### R4C production interceptor integration update — 2026-12-31

The production generation callback now prepares a prompt-only reconstruction from SillyTavern's ephemeral interceptor chat array. Coverage is re-derived from the current canonical source snapshot, ordered source fingerprint, verified claims and current erasure-projected summary records. Proofs bind chat, branch, message ID, source hash/revision, source ordinal, message index, role/speaker and current source dependency fingerprint. Duplicate prompt IDs, stale indexes, source/branch mismatches, partial evidence, overlap, invalid UTF-16 boundaries and non-whitespace gaps fail closed.

Publication is restricted to one contiguous fully covered older run. The complete claim and summary source-range sets must lie inside that same run; the recent raw window and generation target remain unchanged. If more than one eligible run exists with uncovered material between them, reconstruction is rejected rather than crossing the gap. The candidate is token-counted before publication, and the reconstructed representation must not exceed the original prompt representation. Source, memory revision, erasure-ledger revision, generation and chat identity are rechecked before the candidate is staged. Prompt-array mutation is deferred until the FictionLab extension-prompt transaction succeeds. The canonical chat and nested metadata are not modified.

Compaction now uses validated hierarchy-summary prose from the erasure-filtered retrieval projection, not stale raw persisted summary text or claim text. The provider must echo summary IDs, revisions, hashes, scope and complete source references along with claim provenance and epistemic metadata. The rendered compaction budget includes its prefix, visibility tags, separators and newlines.

**Remaining acceptance limits:** archived dialogue entries are not yet rendered into replacement sections. Every source message with any dialogue archive/candidate entry is deliberately excluded from replacement and remains raw, preserving its exact text. The final token check covers the serialized ephemeral chat plus FictionLab prompt sections; it does not include all host-generated system/instruct/template material because the interceptor does not receive the final provider prompt serialization. Therefore this is not proof of the complete final provider prompt budget. Live SillyTavern/provider smoke testing is also not represented by Actions. R4C remains NOT ACCEPTED until exact dialogue rendering and complete final provider-budget enforcement are implemented and independently verified.


### Exact-SHA CI result for the production integration checkpoint

GitHub Actions run [#1410](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52874867755), job `163689088118`, checked out and verified `233b3eaa5e21174e042de06558d0a2ad7fa061a9`. All focused workflow stages, the complete extension suite (**741/741**, zero failures/skips/todos), and the configured JavaScript syntax checks passed. This verifies that implementation checkpoint. It does not close the explicitly documented dialogue-rendering and complete provider-prompt serialization limitations.


### R4C dialogue archive rendering integration — partial implementation

The production coverage derivation independently re-verifies the existing dialoguePlane.archive against the current canonical chat/branch snapshot and classifier provenance before admitting archive intervals. UTF-16 offsets, source hash/revision, exact source slice, tier, group integrity, duplicate ranges and overlaps are checked. Critical/high excerpts are rendered unchanged into the deterministic replacement with source, speaker identity and direct/reported/unresolved attribution labels. Dialogue intervals participate in the same whole-message coverage partition as claim evidence; candidates and review-required entries remain raw. The existing archive schema is reused.

R4C remains NOT ACCEPTED. The supported SillyTavern hooks in the binding design do not expose enough information for the required provider budget gate. GENERATE_AFTER_DATA exposes generate_data and dryRun, but not generation type, a host-provided payload tokenizer, or a replacement-capable return contract. The verified extension-context tokenizer getTokenCountAsync(text, padding) is text-shaped; no supported extension API for exact structured chat-message tokenization has been established. CHAT_COMPLETION_PROMPT_READY is emitted inside generateRawData() before provider-specific request data is built and supplies only { chat, dryRun }; it has no generation identity, tokenizer callback, or abort/dispatch control. A global countTokensOpenAIAsync or private host import is not assumed. Therefore complete payload counting, equivalent-representation contraction and safe atomic abort/rollback cannot be implemented for all required shapes through these hooks alone. No approximate count or core patch is used.

A safe replan requires a supported host API exposing per-generation final mutable payload, generation identity/type, dry-run state, exact payload-shape-aware countPrompt(payload), and an awaited abort-capable dispatch gate. Backend-specific HTTP serialization beyond the hooks remains reserved for the post-R6 live SillyTavern/Android smoke test.


Exact-SHA automated verification of the dialogue-rendering integration and legacy-plane compatibility: Actions run [#1422](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52916317284), job 163825575908, checked out SHA eb1bc4c6a3d201557bb7ea199b1ba8a33280d6bb (raw log: `Verified checkout SHA: eb1bc4c6a3d201557bb7ea199b1ba8a33280d6bb`). Focused coverage tests passed for archive inclusion, exact rendering, stale/malformed provenance, candidate rejection, multiple-excerpt ordering, overlapping and altered excerpts, incomplete narrative, nested and third-person reported-speech framing. The production generation-guard integration test also proves exact archived dialogue survives prompt replacement while canonical chat remains unchanged. All other focused workflow stages passed. Full extension suite: 749/749, zero failures, cancellations, skips or todos. Configured JavaScript syntax checks passed. This is automated extension verification only; it does not close the provider-hook contract blocker or verify backend HTTP serialization.


### R4C strict host capability gate — partial hardening checkpoint (2026-12-31)

- Current SillyTavern API review: issues #6092 and #6547 remain feature requests/backlog items, not released contracts. Public extension documentation describes event listeners and raw generation, but does not document the required cross-path generation ID, final mutable payload, awaited replacement/abort gate, or structured-payload counting API.
- Added extension/conversation-memory-host-capability.js as a strict, explicit contract validator. It accepts only a complete versioned capability descriptor covering ordinary and raw generation, correlation, generation type, dry-run, awaited replacement, atomic abort, shape-aware count callback and tokenizer identity. Counts are usable only when integer, nonnegative and explicitly non-estimated.
- Production currently supplies no descriptor and therefore disables the entire R4C compaction/prompt-replacement path. Existing chat prompts remain raw; no JSON-serialized chat-object approximation is permitted to authorize replacement. The old helper remains a non-production candidate utility and is not acceptance evidence.
- Tokenizer accuracy is not provider-wire accuracy: even a host tokenizer count cannot account for backend framing, tool schemas, multimodal serialization or provider-side transformations unless the provider supplies authoritative request counting.
- Automated tests added for missing, complete, partial and incompatible capability descriptors and estimate-only/malformed counts. These tests establish the adapter's fail-closed behaviour only; they do not establish a SillyTavern integration.
- Audit boundary: this commit does not claim completion of the full R4A/R4B/R4C adversarial matrix. The broader generation-overlap matrix, structured/non-text prompt preservation matrix, backup/restore erasure matrix, and full FictionLab export immutability audit remain unverified by this checkpoint. Existing R4A/R4B acceptance is not reopened absent a demonstrated regression; R4C remains unaccepted.
- Decision: R4C NOT ACCEPTED — EXTERNAL SILLYTAVERN API BLOCKER. The required host API is not released/documented. Do not begin trusted character knowledge acquisition or R6 at that historical checkpoint; the R5 restriction is superseded by Option A.


### R4 correction — legacy SillyTavern integration routes investigated (2026-12-31)

Direct source review of SillyTavern 1.20.2 found real, awaited mutable prompt hooks. This corrects the earlier overly broad statement that no mutable hooks exist:

- Ordinary `Generate()` awaits `GENERATE_AFTER_DATA(generate_data, dryRun)` after constructing the request data and before dispatch. The object is mutable by reference.
- Raw `generateRawData()` awaits `CHAT_COMPLETION_PROMPT_READY({ chat, dryRun:false })` for chat arrays or `GENERATE_AFTER_COMBINE_PROMPTS({ prompt, dryRun:false })` for text prompts. These mutate the prompt before raw dispatch.
- These hooks are not a complete equivalent of the requested pre-dispatch contract. The raw path has no `GENERATION_STARTED` or corresponding terminal event. Prompt-ready events expose neither generation type nor a shared opaque ID. Ordinary `GENERATE_AFTER_DATA` also omits type and ID.
- The stock EventEmitter awaits listeners but catches/logs listener exceptions. Throwing from a listener does not abort dispatch. `GENERATION_STOPPED`/`stopGeneration()` are global, not per-request atomic cancellation.
- The public context exposes `getTokenCountAsync(text)`, whose tokenizer implementation may silently return `guesstimate()` after failure and exposes no reliability flag. Internal `countTokensOpenAIAsync(messages)` and `/api/tokenizers/openai/count` can count structured chat message objects with the selected tokenizer, but they do not provide cross-path ownership, a raw final-payload hook for every API, or per-generation abort. Tokenizer counts also do not establish provider-wire equivalence.
- Issue #6547 records overlapping normal/Quiet prompt-ready event misattribution in SillyTavern 1.20.1.

Added `extension/conversation-memory-sillytavern-adapter.js` to detect these partial hooks, gate against a reviewed host-version range, and explicitly report the missing correlation, abort and text-counter reliability capabilities. The current SillyTavern context source does not expose a version field, so runtime version verification is itself unavailable through the context API.

This is an evaluation of undocumented extension-side routes, not a refusal to use them. They can support prompt mutation, but cannot safely meet the full R4 requirement. A fetch monkey-patch would still lack reliable generation type/ID and request-scoped abort; it is not an acceptable substitute. No core modification or live-host test was performed.

Reviewed SillyTavern release source: 1.20.2, commit ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4. This is source inspection, not a runtime-tested version. R4C remains NOT ACCEPTED.


### R4C generation ownership follow-up — ordinary interceptor path implemented; raw path and final accounting remain blocked (2026-12-31)

Reviewed SillyTavern 1.20.2 at commit `ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4`. This source review supersedes the earlier statement that ordinary generation has no request-scoped pre-dispatch gate.

**Ordinary, Quiet, swipe, continuation, regeneration and group generation**

- `manifest.json` already registers `functionLabGenerateInterceptor` through `generate_interceptor`.
- `public/scripts/extensions.js` `runGenerationInterceptors(chat, contextSize, type)` awaits each interceptor with the current request's `chat` array, an invocation-local `abort(immediately)` closure, and the generation `type`. The closure sets a local aborted flag; `abort(true)` also stops the remaining interceptor chain. A true result is returned to the same `Generate()` call.
- `public/script.js` calls this chain after constructing the request-local `coreChat` array and before prompt dispatch. When the chain reports aborted, that `Generate()` invocation returns before calling `sendGenerationRequest()` or `sendStreamingRequest()`. This is a real request-scoped pre-dispatch rejection mechanism; it is not global `stopGeneration()`.
- The callback is skipped for dry runs. `generateQuietPrompt()` delegates to `Generate('quiet')`; swipe, regenerate and continuation use `Generate('swipe')`, `Generate('regenerate')` and `Generate('continue')` respectively. These are covered by the same invocation-local interceptor path.
- The host catches and logs interceptor exceptions and continues the chain. Exceptions are not cancellation. FictionLab must call the supplied abort closure explicitly.

**Implemented in FictionLab**

- Added `createSillyTavernGenerationInvocationAdapter()` to `extension/conversation-memory-sillytavern-adapter.js`. It accepts only the actual callback shape, assigns an opaque invocation ID, binds ownership to the exact prompt-array object, exposes request-local `reject()`, and releases the record in `finally`.
- Reworked `generation-guard.js` to use that adapter. Removed the previous global latest-invocation-wins invalidation, which caused an older overlapping request to be silently treated as stale even though the host would still dispatch it.
- Reworked the R4C fence generation number as a unique per-invocation value. New ordinary/Quiet callbacks no longer abort or invalidate another callback's compaction controller merely because they started later. Chat/branch transitions still invalidate stale work and abort active compaction requests.
- The per-invocation prompt-array mutation path is protected by `ownsChat(chat)`; a stale callback cannot claim another invocation's array. Rejection calls only the host closure captured by that invocation.
- Each managed callback has a 180-second fail-closed timeout and an invocation-local `AbortSignal`. Timeout, chat/branch invalidation, prompt publication failure and FictionLab callback exceptions call the same request-local rejection path; the compaction provider's AbortController is linked to that signal. The host's own catch-and-continue behaviour for unrelated interceptor exceptions is explicitly not treated as cancellation.
- Added adversarial extension tests for overlapping ordinary generations, overlapping Quiet generations, reverse completion order, request-local cancellation while another dispatches, mutation followed by pre-dispatch rejection, stale-array ownership, callback failure, dispatch failure, raw overlap, mixed ordinary/raw overlap, provider changes, and raw stop-event fan-out. These are adapter/harness tests based on the reviewed host control flow, not live SillyTavern runtime tests.

**Raw generation is a different contract**

- `generateRawData()` creates per-call AbortControllers, but keeps them inside the function. It emits `CHAT_COMPLETION_PROMPT_READY({ chat, dryRun:false })` or `GENERATE_AFTER_COMBINE_PROMPTS({ prompt, dryRun:false })` and then dispatches.
- The raw prompt event object is unique to that call, so a listener can mutate that call's prompt without relying on event ordering. However, the event carries no generation type, opaque ID, or request-local abort callback.
- Each raw call registers its own listener for the global `GENERATION_STOPPED` event. Emitting that event invokes every registered raw abort hook, cancelling all overlapping raw calls. It cannot safely reject one raw call while allowing another to continue.
- FictionLab does not use raw prompt-ready events as an R4C compaction route. Raw calls remain outside managed prompt replacement. A throwing event listener is not used as an abort technique.

**Dispatch, provider and cancellation limits**

- The ordinary interceptor's `abort(true)` is guaranteed only before dispatch. After dispatch, the ordinary non-streaming `sendGenerationRequest()` reads the module-global `abortController.signal`; streaming uses the global `streamingProcessor` state. The exported `stopGeneration()` is global. FictionLab does not claim request-scoped cancellation after dispatch.
- The host dispatch functions consult global `main_api` and provider settings at dispatch time. The interceptor callback does not receive an immutable provider snapshot. A provider change during overlapping preparation can therefore alter the dispatch route independently of the callback's invocation identity. The adapter deliberately does not claim provider-routing isolation.
- The extension's legacy `setExtensionPrompt()` registry is also global, not invocation-scoped. The R4C memory replacement candidate itself is applied to the request-local `chat` array, but scenario prompt sections still use this shared registry. The present host contract does not prove that two overlapping generations with different section content cannot observe the other's global extension-prompt values. This remains a concurrency boundary and prevents full R4C acceptance.

**Tokenizer and provider-wire accounting**

- Frontend `countTokensOpenAIAsync()` sends each message separately to `/api/tokenizers/openai/count?model=...`, caches the result by tokenizer model plus serialized message, sums the per-message results, and subtracts two tokens once at the end.
- The backend route adds message framing and padding per request for Tiktoken models. Because the frontend submits one message per request, the padding is repeated per message; the final subtraction does not reconstruct one authoritative batch count. The route also catches tokenization failures and returns a `guesstimate()` count without an estimate flag. Some per-message tokenization errors are caught and skipped.
- For WebTokenizer models, the backend flattens object values and joins them as text; it is not provider-specific message serialization. SentencePiece paths likewise count the provided message objects through tokenizer-specific conversion rather than the final backend wire payload.
- The chat-completions backend subsequently performs provider-specific transformations, including message conversion/post-processing, tool and JSON-schema construction, media embedding, and provider request-body serialization. Tool schemas, hidden framing, provider transformations and supported multimodal structures are not established by the frontend count.
- Therefore structured-message tokenizer counts are not provider-wire counts. A count without an explicit reliable/estimated indicator cannot authorize strict-budget replacement. The existing R4C strict capability gate remains closed; no exact provider accounting is claimed.

**Remaining upstream contract needed**

The smallest robust host change is an invocation-scoped generation context shared by ordinary and raw paths: opaque ID, generation type, dry-run state, immutable provider/API snapshot, final mutable structured payload, request-local awaited abort/replacement gate, and an authoritative shape-aware tokenizer result with an explicit estimate/failure indicator. Prompt-section injection must be request-local rather than backed only by the shared extension-prompt registry. The dispatch function must consume the same captured provider snapshot and signal.

**Decision:** R4C remains **NOT ACCEPTED**. The ordinary pre-dispatch ownership and abort route is now implemented and tested against the reviewed source contract. Raw request-specific rejection, provider snapshot isolation, request-local extension-prompt sections, authoritative structured counting and live-host integration remain unproven. Do not reopen R4A/R4B through this checkpoint. The R5 restriction is superseded by Option A; R6 follows R5, and trusted character-knowledge acquisition remains deferred.

### R4 extension-side final hardening — 2026-12-31

- The generation guard now fences every post-await prompt-publication path with invocation activity, aborted-signal state and exact request chat ownership. Timed-out callbacks that later resolve or reject cannot publish through the guarded production path; late promise rejection remains observed by the race handler.
- Prompt registration runs through an invocation-checked FIFO mutex. This prevents overlapping FictionLab registration callbacks from interleaving their synchronous registry writes and ephemeral chat replacement.
- This mutex is **not** an end-to-end isolation primitive for SillyTavern's global extension-prompt registry: the host provides no request-correlated acknowledgement that dispatch consumed a generation's registered values before the next invocation can register different values. Full no-leak isolation is not proven and remains an R4C acceptance blocker.
- Adversarial tests cover late timeout resolution, zero late prompt/chat/state writes, and overlapping registration callbacks. GitHub Actions exact-SHA evidence is recorded in the project checkpoint.
- The owner intentionally deleted the historical backup branch; `main` is the sole working branch. No backup branch should be recreated or required.
- **Acceptance:** extension-side R4A/R4B accepted scope remains unchanged. R4C remains NOT ACCEPTED. Upstream SillyTavern issues #6092 (pre-dispatch contract) and #6547 (cross-path per-generation correlation) plus provider-wire HTTP byte inspection remain external runtime boundaries deferred to the post-R6 live SillyTavern/Android smoke test.


### R4 Task 1 — real IndexedDB rollback foundation and host-contract boundary (2026-12-31)

- Added a pinned `fake-indexeddb@6.2.5` development dependency and committed `extension/package-lock.json`; CI now uses `npm ci` rather than an untracked ad-hoc install.
- Added `tests/playthrough-store-real-indexeddb.test.js` using the real `IDBFactory`, `IDBObjectStore` and `IDBRequest` implementations. The test seeds and commits a complete production-store envelope, instruments the real `put()`, aborts through the production `AbortSignal` only after the request has been scheduled, observes the transaction's abort event, and compares the subsequent transaction's complete record with the prior durable envelope. It also exercises a separately injected transaction-error abort and successful writes after abort.
- Tightened the existing capability validator to a version-2 descriptor requiring ordinary and raw paths, opaque generation identity, final mutable payload, request-local abort, atomic replacement, provider snapshot, request-local prompt injection, shape-aware counting, explicit exact-count reliability and deterministic cleanup. Missing production descriptor remains fail-closed. The capability tests cover complete, partial, incompatible and estimate-only descriptors/counts.
- Re-reviewed SillyTavern 1.20.2 source at `ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4`. The ordinary interceptor is an invocation-local early abort only. The raw path remains separate; its global stop listener is not request-specific. The final ordinary payload hook is not enough to snapshot routing or isolate the global prompt registry.
- **Concrete blocker:** a safe companion patch has not been produced. Ordinary and raw dispatch currently depend on mutable module-global provider/abort state, and FictionLab prompt sections are assembled through a global registry. An invocation ID and pre-dispatch event alone cannot bind all downstream provider helpers to a captured routing snapshot or isolate prompt sections across overlapping dispatch lifetimes. A narrow event-only patch would falsely advertise guarantees it cannot enforce. No patch or apply/reverse test is claimed.
- **Verification status:** implementation SHA `27c7a3a5e2cb590ffdfc68e637dc22decb878fa5` passed exact-SHA Actions Run #1517 (details in the follow-up record below). This verifies the persistence regression and capability-gate work only. Task 1 remains **NOT ACCEPTED**; R4C remains **NOT ACCEPTED**; R5 was blocked at this historical checkpoint; that restriction is superseded by the later Option A closeout. Do not infer provider-wire count reliability from frontend tokenizer counts. Live SillyTavern/provider/Android validation remains deferred until after R6.


### R4 Task 1 — exact-SHA persistence/capability verification follow-up

- **Implementation SHA tested:** `27c7a3a5e2cb590ffdfc68e637dc22decb878fa5`.
- **GitHub Actions:** Run [#1517 / 52928714775](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52928714775), job `163866003458`, completed successfully.
- **Raw checkout:** `Verified checkout SHA: 27c7a3a5e2cb590ffdfc68e637dc22decb878fa5`, exact match to the run head SHA.
- **Focused results:** R3 16/16; scheduled prompt 1/1; runtime preview 32/32; generation guard 23/23; legacy adapter 5/5; strict host capability 4/4; compaction/fence/coverage 29/29; production callback timeout 6/6; production interceptor 14/14; R4B chunk worker 7/7; structured extraction 59/59; hierarchy 7/7; publication 17/17; Conversation Memory 217/217; playthrough integration including real IndexedDB 165/165. All focused commands passed, zero skipped or cancelled tests.
- **Complete extension suite:** 781/781 passed; zero failures, zero skipped, zero todos.
- **Syntax:** configured JavaScript syntax check completed successfully. All workflow steps, including cleanup, completed successfully; no skipped/cancelled steps.
- **Dependency reproducibility:** `npm ci` passed against the committed `fake-indexeddb@6.2.5` manifest and lockfile.
- **Acceptance boundary:** this verifies the real IndexedDB rollback regression and stricter fail-closed capability validator. It does not supply the required companion host patch, raw/ordinary dispatch isolation, provider snapshot binding or prompt-registry isolation. Task 1 remains **NOT ACCEPTED**. R4C remains **NOT ACCEPTED** and R5 was blocked at this historical checkpoint; that restriction is superseded by the later Option A closeout. This evidence does not establish live SillyTavern/provider/Android acceptance.


### R4 Task 1 — final scheduled-write abort-event verification

- **Final implementation SHA:** `61ac2a4fb63f6994f2d46b63e33414f9110f837e`.
- **GitHub Actions:** Run [#1521 / 52928917410](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52928917410), job `163866687289`, completed successfully.
- **Raw checkout:** `Verified checkout SHA: 61ac2a4fb63f6994f2d46b63e33414f9110f837e`, exact match.
- The real-IDB test now awaits both the production write rejection and the actual transaction abort event after an instrumented native `put()` has returned an `IDBRequest`. It reads the old envelope in a new transaction and asserts deep equality. The second transaction-error path also awaits abort and verifies that the last committed record survives; a subsequent valid write succeeds.
- **Focused playthrough integration:** 165/165 passed, including the new real-IDB regression. **Complete extension suite:** 781/781 passed; zero failures, zero skips, zero todos. All configured focused suites passed. Syntax checks passed. No workflow job or step was skipped or cancelled.
- **Disposition unchanged:** the companion SillyTavern patch and request-isolated provider/prompt dispatch contract are not implemented. Task 1 remains **NOT ACCEPTED** despite the persistence/capability work passing. R4C remains **NOT ACCEPTED**; R5 was blocked at this historical checkpoint; that restriction is superseded by the later Option A closeout.


## Option A pure-extension R4 closeout — R4B additive injection restored, R4C turn replacement deferred (2026-12-31)

- **Decision (Option A):** close Phase R4 as a pure SillyTavern extension without modifying SillyTavern core or adding a `patches/` / `scripts/` host patch. Phase R5 (Scenario UI / Dashboard and assets) is **unblocked and next**.
- **Production fix in `extension/index.js`:** decoupled R4B additive world-memory prompt injection (`conversationMemory` section via `setExtensionPrompt()`) from `hostGenerationDispatchCapability.available`. Previously line 803 gated both R4B additive retrieval/injection and R4C raw-turn replacement behind `inspectGenerationDispatchContract(null)`, suppressing R4B world-memory injection on stock SillyTavern. R4B additive world-memory injection now runs on stock SillyTavern with full source-fingerprint, memory-revision, erasure-ledger-revision, token-budget, ownership, and dependency-fence checks.
- **R4C raw-turn replacement remains deferred / fail-closed:** `prepareConversationMemoryPrompt()` and `chat.splice(...)` remain strictly gated behind `hostGenerationDispatchCapability.available === true`, and production continues passing `null` to `inspectGenerationDispatchContract(null)`. Upstream SillyTavern issues `#6092` (pre-dispatch contract) and `#6547` (cross-path per-generation correlation) remain external backlog items; R4C turn replacement is **DEFERRED (not accepted)** until upstream exposes a request-isolated dispatch contract (or an optional companion patch is explicitly pursued later).
- **Regression coverage:** added tests in `extension/tests/index-generation-interceptor.test.js` verifying that with the default stock capability (`available === false`), fenced R4B world memory is injected additively without mutating `chat`, and stale source fingerprint / memory revision / erasure ledger / over-budget / lost `requestIsOwned()` states omit the `conversationMemory` section cleanly.
- **Verification boundary:** exact-SHA verification is performed through GitHub Actions `.github/workflows/extension-tests.yml` (no local test or syntax execution). Live SillyTavern, provider-wire HTTP byte inspection, and Android validation remain deferred until after R6. Trusted character `knows` acquisition remains deferred and fail-closed.


## Phase R5 — FictionLab UI parity, scenario compatibility and assets (current execution authority)

**Status:** AUTOMATED IMPLEMENTATION PRESENT; FULL ACCEPTANCE PENDING. R5 is a pure-extension implementation and does not depend on R4C raw-turn replacement, trusted character-knowledge acquisition, or R4B conversation-memory prompt injection. The Node-level implementation and regression coverage are present. Full 1:1 website visual parity and target SillyTavern/Android acceptance remain unverified; do not claim them without live evidence. Scenario ownership is exclusive by scenario ID across chats; a second chat must detach the scenario from its current owner before importing it. See `docs/R5_POST_IMPLEMENTATION_AUDIT_AND_REPAIR_ASSIGNMENT.md`.

**Implementation agent:** Nemotron 3.5 Super in OpenCode, as selected by the project owner. Build-time only; never a package, API, provider, or runtime dependency.

**Authoritative task:** [R5 Implementation Assignment](R5_IMPLEMENTATION_ASSIGNMENT.md).

### R5A — Faithful FictionLab website UI and scenario loading
- Recreate the complete user-visible FictionLab scenario UI as a faithful 1:1 experience inside the existing extension drawer. A generic dashboard, JSON browser, or approximate themed substitute is not acceptable.
- Build a verified reference inventory from accessible website pages and user-supplied screenshots, including sections, components, styling, interactions, responsive breakpoints and loading/empty/error states.
- Match layout, typography, colours, spacing, maps/illustrations, character cards, portrait galleries, rarity/group sections, navigation and interactions wherever authorized scenario data/assets provide the content.
- Preserve all source fields and unknown structures. Every record/field/asset must be rendered, preserved as unsupported, or explicitly rejected with a diagnostic; never silently discard data.
- Bind presentation to verified source fields and explicit asset references only. Keep blueprint immutable and per-chat state separate; use existing validated state/CAS/persistence APIs.
- Test screenshot parity at representative desktop and narrow Android viewports, plus scenario fixture compatibility, lifecycle, concurrency, accessibility and graceful failure.

### R5B — Explicit asset and portrait resolution
- Resolve assets only through canonical package manifest/source references and validated relative paths. No filename guessing, display-name matching, implicit directory scans, or untrusted remote fetches.
- Validate traversal (including encoded/double-encoded and mixed separators), absolute paths, schemes, MIME/type, size, decode errors, missing files, duplicate IDs and ambiguous mappings.
- Keep package-owned source assets immutable; define cache ownership/invalidation and deterministic placeholders/diagnostics.

### R5 acceptance gates
- R5A fails if it delivers only a generic dashboard/record browser or does not cover the verified FictionLab UI reference inventory.
- Scenario compatibility fails if any source field, record or declared asset is silently dropped. Unsupported data must be preserved and reported; malformed data must be rejected explicitly and safely.
- R5B requires safe explicit mapping and traversal/XSS/MIME/size/fallback regression coverage.
- R5 is complete only when R5A and R5B both pass, state isolation and lifecycle invariants hold, local tests/syntax checks pass, and exact-SHA GitHub Actions evidence is inspected.
- ICA is explicitly outside R5. There is no R5C and no ICA acceptance criterion. Future ICA work requires separate authorization.


### Phase R6 — Conversation Memory generation UI completion

**Objective:** complete the Conversation Memory generation workflow so FictionLab has a genuinely usable Memory panel: a profile selector plus an invisible background worker is not sufficient. The existing extraction architecture is completed, not duplicated. Existing memory, source provenance, chat isolation, concurrency controls and erasure guarantees remain intact.

**R6 workstream summary:**

- **A — Correct the Memory UI:** removed obsolete "Automatic memory generation: not implemented" and "Automatic extraction and summarisation are not yet connected" statements. The Memory panel now displays accurate execution status derived from actual runtime and worker state. Success is never reported merely because a profile is selected or a job is queued.
- **B — Manual generation:** added a prominent Generate Memories button requiring valid chat/branch identity and a valid supported Memory profile. It captures a fresh canonical source snapshot and source fingerprint, reuses the durable job store and chunk workers, supports forced regeneration of unchanged sources, preserves existing valid memory until successful replacement publication, prevents duplicate concurrent manual requests and stale cross-chat publication, preserves revision/lease/erasure-ledger fencing, supports cancellation, and displays meaningful failures. It processes recent conversation history, not merely the last message. Large conversations are handled by the bounded chunked pipeline with atomic publication.
- **C — Automatic generation toggle:** added a persistent `memoryAutoGeneration` setting (FictionLab-owned extension settings), enabled by default. Disabled prevents new automatic extraction jobs while reconciliation, deletion handling, evidence invalidation and erasure protection continue. Pending work is not discarded; re-enabling resumes eligible work. Toggle changes do not race with message events or worker dispatch. Chat switching does not transfer settings or jobs across identities.
- **D — Live execution status:** the Memory panel displays actual execution state scoped to chat identity: Idle, Waiting for profile, Queued, Planning extraction, Extracting chunks, Generating summaries, Publishing, Completed, Retry scheduled, Failed, Cancelled. Progress is reported only where the worker can establish it (completed/total chunks); no fabricated percentages.
- **E — Provider compatibility:** all declared Chat Completion (OpenAI, OpenRouter, DeepSeek, Mistral, Groq, xAI, Claude, Makersuite/Gemini, Vertex AI/Gemini, Azure OpenAI) and Text Completion (KoboldCpp, Ooba, Tabby, Aphrodite, vLLM) mappings are exercised by mocked contract tests against actual generated request payloads, including sampler translation/omission rules, model restrictions, endpoint requirements, and unsupported-field exclusion. Custom profiles remain rejected. Provider-enforced JSON schema is not claimed; all responses undergo strict post-response validation. AI Credits, CallMissed and NanoGPT are display names whose API-map family cannot be determined from display name alone; they require live-host verification.
- **F — Structured extraction:** preserves the existing facts/events/promises/decisions/relationship-changes/scene-chapter-summaries architecture with source message references, source hashes, branch identity, evidence spans, claim ownership, chronology, uncertainty, contradictions and erasure restrictions. Provider-enforced structured output is used where verified; otherwise JSON-only prompting with strict validation.

**Security/concurrency tests added:** simultaneous manual requests, manual vs automatic race, message edits/deletes during extraction, chat/branch switching during provider requests, profile switching/deletion during generation, provider timeout/cancellation, worker shutdown during preparation, partial chunk completion, worker restart/recovery, concurrent manual edits, erasure during generation, stale publication rejection, IndexedDB transaction failure, revision conflicts, erasure-ledger conflicts, duplicate lifecycle events.

**Files modified:** `extension/conversation-memory-ui.js`, `extension/conversation-memory-profile-ui.js`, `extension/conversation-memory-runtime.js`, `extension/conversation-memory-worker.js`, `extension/conversation-memory-chunk-worker.js`, `extension/conversation-memory-jobs.js`, `extension/index.js`, `extension/tests/conversation-memory-profile.test.js`, `extension/tests/conversation-memory-runtime.test.js`, `extension/tests/conversation-memory-worker.test.js`, `extension/README.md`, `docs/PROJECT_CHECKPOINT.md`.

**R6 acceptance gates:**
- A visible Generate Memories button produces a queued extraction job for the active chat.
- The automatic-generation toggle is on by default and can be persisted; disabling it stops new automatic jobs without stopping reconciliation or erasure.
- The Memory panel shows live execution status scoped to the active chat identity.
- Every declared provider mapping has a mocked contract test exercising actual request payloads; no mapping is claimed compatible without a test.
- Custom profiles remain rejected; provider-enforced JSON schema is not claimed.
- All security/concurrency scenarios above have regression coverage.
- Full local extension suite passes; configured JavaScript syntax checks pass.
- Exact-SHA GitHub Actions verification against the final R6 commit is required for acceptance.

**Remaining limitations:** live SillyTavern/provider/Android verification remains deferred until after R6, per the build plan. No live-host evidence establishes that all advertised provider configurations work correctly against a real SillyTavern release. Provider-enforced JSON schema support per provider is not established by the host contract and is not claimed.

**R6 corrective implementation (this checkpoint):** fixes landed directly on `main` at baseline `45dc3f48fed42cb63d8b0425e14ff5505e8e2fd0`, preserving all existing safeguards (evidence validation, source fingerprints, chat/branch isolation, revision and lease fencing, erasure ledger, atomic publication, independent Memory profile isolation):
- **A — Async status reporting:** `runtime.getStatus()` is now `async` and awaits `worker.getStatus()`; both synchronous and asynchronous worker implementations are supported; a pending `Promise` is never interpreted as an idle status object; chat identity and branch isolation are preserved across the await; actual queued/planning/extracting/publishing/retry/completed/failed/cancelled states are returned.
- **B — Reliable live UI updates:** `Queued` is published immediately when manual generation enqueues a job; execution status refreshes periodically while a job is queued/active; progress and terminal states display without reload; saved claims/summaries re-render on completion; polling stops on a terminal state or chat-identity change; stale asynchronous responses cannot overwrite another chat's UI; no progress percentages are fabricated.
- **C — Worker wakeup and error handling:** the full `forceGenerate() → jobs.enqueue() → worker.wake() → pump() → prepareSession() → provider → publication` path was audited; wakeup failures are caught and reported (never silently discarded as unhandled rejections); successfully-enqueued, worker-scheduled, worker-blocked, retry-scheduled and terminal-failure are distinguished; provider-request failures become durable job failures or correctly scheduled retries; the running-chunk lease-expiry watchdog no longer reports `retry-scheduled` after a session reaches a terminal state.
- **E — Dark-theme form controls:** clean dark-theme CSS rules scoped to FictionLab's root containers (`#fl-runtime-panel`, `.fl-memory-panel`, `#fl-memory-content`): checkboxes render at compact native dimensions (`width: auto; height: auto;`); text/number inputs, selects and textareas render with dark backgrounds (`#141519` / `#1b1d23`), `#2a2d36` borders and light text; buttons (including disabled) render with dark backgrounds, clear borders and readable light text.
- **Tests:** added regression coverage for async and sync `worker.getStatus()`, immediate `Queued` after enqueue, `Queued → extracting → publishing → completed`, `Queued → failed`, worker wakeup rejection, provider timeout and retry, one-message / three-message / greeting-swipe / empty-source conversations reaching a terminal state, chat switching during polling, worker restart and recovery, duplicate manual requests, erasure during extraction, and CSS source-level verification of checkbox/dark-form-control rules.



## R6 follow-up — chunk-worker wakeup/pump finalization race — 2027-01-01

A full production-path audit of `extension/conversation-memory-chunk-worker.js` found that a chunk could finish and enqueue follow-up work while the current pump was still marked active. That enqueue would observe the existing `pumpTask`; the pump's finalizer then cleared `pumpTask` without restarting when `queue` still contained work. This could leave a durable job displayed as queued with no active provider request until another wakeup.

**Correction:** the pump finalizer now checks the remaining queue and available concurrency after clearing `pumpTask`, then schedules a fresh pump. Internal enqueue-triggered pump rejections are explicitly reported rather than becoming unhandled promise rejections. The worker also tracks identities currently in preflight so status polling reports `planning-extraction` instead of incorrectly showing `idle` after a job is dequeued but before its session is created.

**Regression:** `extension/tests/conversation-memory-chunk-worker.test.js` adds a multi-chunk, concurrency-one test with immediately completing provider calls and asserts every chunk reaches completed despite enqueue/finalizer overlap.

**Verification:** exact-SHA Actions run #1786 checked out `646171d0aebe3740f76f0b9541ea9cc7684bbe72` and passed the complete suite (**1,086/1,086**, zero failures), including the chunk-worker regressions and syntax checks. Live SillyTavern/provider/Android verification remains deferred.


## Planned SillyTavern Character Card V2 JSON compatibility

**Status: PLANNED — no production support claimed.** The runtime will gain a standards-based `chara_card_v2` JSON normalization adapter at the existing compatibility boundary. It must preserve the original card, normalize supported character and Character Book data into the existing blueprint/lore pipeline, and retain atomic import, immutability, identity, chat-isolation, and safe-rendering guarantees. Unsupported V2 semantics must be accounted for, not silently dropped or guessed. The initial scope excludes V3, embedded-image formats, standalone World Info JSON, Chub API/network integration, and SillyTavern core changes. Authoritative plan: [SILLYTAVERN_CHARACTER_CARD_V2_IMPORT_PLAN.md](SILLYTAVERN_CHARACTER_CARD_V2_IMPORT_PLAN.md).
