# FictionLab Project Checkpoint

> Rolling, evidence-based project status. This file is the quick handoff record; `docs/BUILD_PLAN.md` remains the detailed requirements and acceptance checklist.
>
> **Update rule:** After every repository audit or implementation stage, verify the live `main` HEAD, inspect the relevant source/tests and exact-commit CI, then update this file. Never trust a prior checkpoint or implementation report without rechecking it. If this file conflicts with the repository, the repository and verified evidence win.

## Current verified baseline

- **Repository:** `princesparrow2004/FictionLab-Project-`
- **Branch:** `main`
- **Latest verified runtime code SHA:** `015786da8c8e530c5b679a7d3795faacd9d37e47` (manual Conversation Memory management UI and destructive chat-switch regression coverage).
- **Latest R4B code commit:** `015786da8c8e530c5b679a7d3795faacd9d37e47`.
- **Latest exact-SHA code CI:** GitHub Actions run [#488](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52590779834), exact code SHA `015786da8c8e530c5b679a7d3795faacd9d37e47`, successful; focused R3 suites 16/16, 1/1, 32/32, and 8/8; focused R4/R4B 121/121; full suite 364/364; 0 failed, 0 cancelled, 0 skipped; configured syntax checks passed.
- **Current automated result:** 364 full-suite tests passed, 0 failed, 0 cancelled, 0 skipped; focused R4/R4B 121/121 and configured syntax checks passed on the manual memory UI code SHA. Documentation/checkpoint SHA `e31a0529d1a8fdeaca963d212a39a30fe7488e92` was also verified by exact-SHA GitHub Actions run [#485](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52590462483), with the same 364/364 full-suite result and syntax checks passing.

- **Verification limitation:** These results came from GitHub Actions. They were not independently executed in the assistant's local environment. A fresh local test run is currently unavailable because the execution environment cannot resolve github.com.
- **Checkpoint status:** R4 Stage 1.1 and R4 Stage 2 remain complete. The independent runtime-concurrency audit identified and repaired stale revision capture in `persistChatState()`, replacement reads outside the runtime queue, and unsafe shared-state rollback. The repair is committed directly to `main` at `e9b3310d984c91f0ed268cae6daae3015ec05637`; run #455 passed all focused and full-suite tests (including destructive reset failure recovery). The backup branch `backup/pre-r3-prompt-assembler` was observed at `a269b3c16aa1c09efc79e5d09001d4e43442b3b4` and was not modified. Local test execution remains unavailable because this environment cannot resolve github.com; exact-SHA CI is the verification evidence.

## Mandatory test execution rule

**Tests must actually be run for every implementation stage and every audit that makes a test-backed correctness claim.**

1. Run the relevant focused regression tests and the complete automated test suite against the exact commit being verified. Run configured syntax/lint/type checks too.
2. Prefer executing locally from a clean checkout at the exact SHA. Record the exact commands, commit SHA, environment/runtime version, and full pass/fail/skip counts.
3. Independently inspect the test output; do not infer that tests passed merely because tests exist, source code looks correct, or an earlier commit's CI passed.
4. If local execution is unavailable, explicitly state why and use a fresh GitHub Actions run for the exact target SHA. Verify the run's `head_sha`, final conclusion, every job, and test logs/results before claiming CI verification.
5. Never describe CI results as tests independently run by the assistant. Distinguish local execution from CI execution in every report.
6. Do not mark a stage test-verified while tests are pending, skipped, unavailable, or run only against a different SHA. Record the limitation as open/pending and do not move on to the next stage until required automated checks have completed.
7. If any test fails, investigate and fix within scope, then rerun the relevant focused tests and full suite. A rerun is required after every code change affecting the tested result.
8. A documentation-only commit does not inherit test evidence automatically. If it changes the checkpoint or test workflow, trigger and verify CI for that exact commit when possible.

## Phase / stage status

| Area | Status | Evidence / notes |
|---|---|---|
| R1 | Automated work recorded complete in build plan | See `docs/BUILD_PLAN.md`; preserve its detailed evidence and acceptance criteria. |
| R2 | Automated work recorded complete in build plan | See `docs/BUILD_PLAN.md`; preserve its detailed evidence and acceptance criteria. |
| R3 | Automated development complete | Build plan records focused suites and full 269/269 on runtime/test commit `222f0ac5fdd292f51ee69557ca1a35ebdb162dbe`; later full suite was reported 296/296 at code commit `678104d...`. |
| R4 Stage 1 | Implemented | Versioned per-chat playthrough-state foundation added at `e097d078c1b11639345fc2dc52555b19f43c8418`. |
| R4 Stage 1.1 | Source-audited; exact code SHA and current HEAD CI passed | Fixes are in `678104d808480b0bdfa10250eaa0d74fe7ff81be`; state-engine regression coverage is included in the complete suite; run #435 verifies current HEAD. |
| R4 Stage 2 | Implemented, merged, runtime concurrency hardening verified; live-host verification deferred | PR #2 merged at `8d907b4fdf4ef3af64217237e23415a1f3765fa6`; direct-to-main concurrency repair `e9b3310d984c91f0ed268cae6daae3015ec05637`; exact-SHA run #455 passed focused R3 16/16, focused R4 79/79, full suite 322/322 and syntax checks. Live SillyTavern/Android verification remains deferred. |
| R4B | In progress — schema, lifecycle reconciliation, erasure/backup safeguards, evidence validation, manual management UI | Code SHA `015786da8c8e530c5b679a7d3795faacd9d37e47`; run #488 passed focused R3 16/16 + 1/1 + 32/32 + 8/8, focused R4/R4B 121/121, full suite 364/364, and syntax checks. Model extraction, semantic entailment, preservation-policy settings UI, provider reliability controls, external-backup revocation, and saved-profile generation remain open. |
| R5 | Not started | Scenario UI, portraits/assets, and standalone ICA integration remain planned. |
| R6 | Not started | Final integration/acceptance phase remains pending. |
| Final live-host and Android testing | Deferred | Must wait until R1–R6 development and automated acceptance are complete, as specified in the build plan. |

## R4B manual Conversation Memory UI increment — 2026-12-29

- **Implementation code SHA:** `015786da8c8e530c5b679a7d3795faacd9d37e47`.
- **Exact-SHA CI:** run [#488](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52590779834), conclusion `success`, exact `head_sha` matched. One job; every configured step passed. Focused R3 suites: 16/16, 1/1, 32/32, 8/8; focused R4/R4B suite: 121/121; full extension suite: 364/364; 0 failed, 0 cancelled, 0 skipped; syntax checks passed.
- **Changed files:** `extension/conversation-memory-ui.js` (new); `extension/index.js` (drawer integration and shared store); `extension/style.css` (compact responsive UI); `extension/tests/conversation-memory.test.js` (persisted UI-operation, rendering, security and concurrency tests); `.github/workflows/extension-tests.yml` (syntax check for new module); `docs/BUILD_PLAN.md`; `docs/PROJECT_CHECKPOINT.md`.
- **Implemented UI operations:** view active-chat claims grouped by fact/event/promise/decision/relationship; inspect verified/manual/unverified status and source-message revision/evidence; identify deleted/edited sources; edit claim text and category; explicitly mark manually reviewed; ordinary claim deletion with dependent summary references updated and no tombstone; confirmed permanent erasure through the persistent ledger; rebuild deterministic summary projections from currently eligible claims.
- **Storage/concurrency:** UI shares the runtime's existing store instance. Reads of current source evidence operate on cloned chat messages to avoid racing provenance persistence. Mutations are serialized at the UI controller, use the store's revision compare-and-swap, recheck chat/branch identity after asynchronous boundaries, and reload committed records after writes. A pending operation remains bound to its original storage identity and cannot redirect into the newly active chat. Corrupt records and failed writes remain visible; no empty replacement is written.
- **Grounding:** changed claim text/category loses verified status and becomes unverified. The UI dynamically downgrades verified claims if their source revision is stale or missing, and excludes them from displayed summary projections. Exact evidence quotes establish source-span presence, not semantic entailment. Manual review is a separate explicit status.
- **Erasure:** permanent erase requires UI confirmation and delegates to the existing atomic store operation, which scrubs the current memory, persistent ledger and extension-managed backups. Existing store tests continue to cover ordinary-write filtering and restore protection. No claim is made about off-device/external copies.
- **API blocker:** automatic extraction/summarisation and independent saved-profile invocation remain unavailable. No profile dropdown, active-connection switching, private Connection Manager API, or credential storage was added.
- **Verification:** GitHub Actions only. The assistant did not independently run local Node tests. Live SillyTavern and Android testing remain deferred until after R6.
- **Status:** the manual management UI increment is implemented and its current automated regression suite passes. R4B as a whole remains incomplete.

## Latest audit findings

| Finding | Status | Resolution / evidence |
|---|---|---|
| Empty legacy `storyDate` / `currentStoryDate` rejected instead of normalizing to null | Fixed; source audited | Current migration maps absent, null, or empty dates to null; malformed non-empty dates remain errors. |
| Ordinary chat metadata without playthrough state incorrectly treated as raw state | Fixed; source audited | Reconciliation initializes clean state when no recognized state property/field exists; recognized corrupt or mismatched state remains recoverable. |
| Runtime state capture and revision selection raced across concurrent persists; replacement read occurred before runtime serialization; stale failures could roll back newer in-memory state | Fixed; runtime-boundary tests and exact-SHA CI passed | `extension/playthrough-runtime.js` now serializes per-chat runtime mutations, captures each persist snapshot at invocation, selects the latest revision inside the queue, invalidates stale queued saves on reset/restore, and rolls back only when the failed snapshot is still current. Tests assert final fake-IndexedDB records, revisions, generations, and in-memory state for concurrent updates, reset/restore during pending saves, independent chats, and failure rollback. See run #455.

## Latest verification

- GitHub Actions run [#453](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52576658859) targeted exact `main` SHA `f5830cfd0b5acd1622161e3f835b7d51b56b207f` and completed successfully. Focused R3 suites: 16/16; focused R4 suite: 78/78; full extension suite: **321 passed, 0 failed, 0 skipped**; all configured JavaScript syntax checks passed. The run contained one job and all configured steps completed successfully.
- CI logs show the controlled-promise runtime tests are included in the 78-test focused R4 group and full 321-test suite. Added cases cover concurrent update snapshots/revision rebasing, reset during pending persistence (including invalidation of a queued stale save), restore during pending persistence, independent chat queues, failed-write rollback, and ensuring an earlier failed write cannot roll back a newer queued mutation.
- A final destructive-reset failure test was added after run #453. Run [#455](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52577287356) verifies the exact follow-up code SHA `e9b3310d984c91f0ed268cae6daae3015ec05637`: focused R3 16/16, focused R4 79/79, full suite **322/322**, 0 failed, 0 skipped, syntax checks passed.
- Local `npm test` and `node --check` were not executed in this environment because no local checkout/runtime could be populated while GitHub DNS resolution is unavailable. The above is GitHub Actions evidence, not a local run.
- No lint or TypeScript type-check script is configured in `extension/package.json`; the workflow's configured JavaScript syntax checks passed.

- Code commit `678104d808480b0bdfa10250eaa0d74fe7ff81be` changes only `extension/playthrough-state.js` and `extension/tests/playthrough-state.test.js`.
- Existing CI run #432 tested that exact code commit and reported: **296 passed, 0 failed, 0 skipped**.
- Configured syntax checks in that CI run passed.
- The assistant did **not** independently execute `npm test` or the syntax checks locally; the local environment could not resolve GitHub to obtain the repository.
- The source-audit baseline `0c62c58...` has successful exact-SHA CI run #435. The checkpoint refresh commit `ddb077d...` is documentation-only and must receive its own CI run. The workflow includes `docs/PROJECT_CHECKPOINT.md` in its path filter.
- Do not overstate the above as a fresh local test run.
- Automated Node/CI evidence does not establish live SillyTavern host, real provider, or Android behaviour.

## Deferred final integration checklist

Do not perform or mark these as verified before R6 is complete:

- Actual SillyTavern prompt-hook placement and section population/placement.
- Real provider context limits, output reservation, and generation lifecycle.
- Host metadata/setter restoration and chat lifecycle behaviour.
- Android/mobile UI, performance, and storage/persistence.
- Record supported SillyTavern versions, provider adapters, device/browser details, and observed limitations.
- Fix any integration defects, rerun automated tests/CI, and update this checkpoint with evidence.

## R4 Stage 2 implementation checkpoint — 2026-12-29

**Verified starting point:** live `main` for Stage 2 implementation was rechecked at `236473a48e044c6b499a63bbc8fb60c2394cedf5`. The implementation was merged through PR [#2](https://github.com/princesparrow2004/FictionLab-Project-/pull/2), then the runtime-concurrency audit was repaired directly on `main`. **Current verified runtime code SHA before this checkpoint refresh:** `e9b3310d984c91f0ed268cae6daae3015ec05637`.

### Merged implementation

- Added the IndexedDB v2 `playthroughStates` object store while preserving the existing `blueprints` object store and its records.
- Added strict character/group + host-chat identity keys, per-chat serialized writes, transaction-level revision/generation checks, and envelope validation that refuses to overwrite corrupt records.
- Added schema-v1 metadata reconciliation, legacy migration, wrapper-level identity checks, deterministic generation/revision conflict ordering, and raw recovery retention including null/malformed wrappers.
- Made IndexedDB authoritative after successful migration. Valid metadata fallback is read-only when storage is unavailable; no state write calls the unsafe delayed `saveMetadata()` API.
- Integrated hydration into scenario load, startup, chat changes, and generation. Prompt assembly receives validated dynamic state and visible active-character projections; undiscovered hidden characters and hidden variants are filtered.
- Added snapshot creation/restore and confirmed reset controls. Reset/restore supersede stale writes through generation changes.
- Added deterministic storage/lifecycle tests for database upgrade, two chats sharing one blueprint, serialization, stale revisions, failed/quota writes, recovery, hidden-record projection, prompt integration, and reset/restore.
- Documented a fail-closed clean-start policy for foreign branch/duplicate metadata because SillyTavern does not expose a verified immutable source-chat relationship.

### Exact-SHA verification

- GitHub Actions run [#445](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52572479191) passed on feature-branch SHA `23e7724b91ac72b0d897c2207ad2ba343e49bcb7`: focused R3 16/16, focused R4 72/72, full suite 315/315, syntax checks passed.
- GitHub Actions run [#447](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52573171381) passed on the PR head SHA `d94adb4a20c4d413dc9081d5233074264073c01f`: focused R3 16/16, focused R4 72/72, full suite 315/315, syntax checks passed.
- GitHub Actions run [#448](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52573363299) passed on the merged `main` SHA `8d907b4fdf4ef3af64217237e23415a1f3765fa6`: focused R3 16/16, focused R4 72/72, full suite 315/315, 0 failed, 0 skipped, all configured syntax checks passed.
- GitHub Actions run [#449](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52573776640) passed on the subsequent main documentation SHA `da3ffebb01ec2ab0424f42f49e6e9b8cfd1f1585` with the same 16/16, 72/72, and 315/315 counts and all syntax checks passing.
- GitHub Actions run [#450](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52574072609) passed on main SHA `3fad1fbfa6b971f44c2246e905a0400138fcd20a` with 16/16 focused R3, 72/72 focused R4, 315/315 full-suite tests, and all configured syntax checks passing.
- Local tests were not run because the execution environment could not resolve github.com. The exact-SHA GitHub Actions runs are the verification evidence.

### Independent runtime-concurrency audit — 2026-12-29

- Audit baseline: `main` at `baf3d9f4b4e6bd2d2d3d375672004c6377c3e16b`.
- Fixed `replaceChatState()` by moving authoritative record reads, revision selection, and commits inside the per-chat runtime queue.
- Fixed `persistChatState()` by capturing each caller's state snapshot synchronously, then rebasing expected revision/generation from the latest session record when its queued operation executes.
- Added per-session mutation epochs and versions. Reset/restore invalidate queued older saves immediately; a save already inside IndexedDB may finish, but reset/restore runs after it and commits a higher generation. Transaction-level store revision checks were not changed.
- Prevented stale rollback: a failed persist restores the last committed state only when its captured epoch/version and in-memory snapshot are still current. An earlier failed save cannot overwrite a newer queued mutation.
- Added controlled-promise tests asserting exact IndexedDB records, revisions, generations, and in-memory state for concurrent updates, reset during pending persistence, restore during pending persistence, independent chats, failed persistence, and stale rollback prevention.
- Direct-to-main implementation/test commit: `e9b3310d984c91f0ed268cae6daae3015ec05637`.
- Exact-SHA CI: run [#455](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52577287356), 16/16 focused R3, 79/79 focused R4, 322/322 full suite, all syntax checks passed.
- Backup branch `backup/pre-r3-prompt-assembler` remained at `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`; it was not modified.
- Live SillyTavern/Android verification remains deferred. R4B has not started.

### Remaining limitations and next task

- Live SillyTavern chat-switch timing, browser IndexedDB quota behaviour, Android/Termux persistence, and provider prompt-hook behaviour have not been tested on a live host/device.
- `saveMetadata()` may save whichever chat is active after waiting on SillyTavern's global save lock. State writes therefore use IndexedDB only; metadata is an in-memory compatibility mirror.
- No immutable branch/duplicate source-chat identifier is exposed by the inspected host API. Automatic playthrough copying is disabled. Foreign state is preserved; a copied binding still tied to the old chat may require explicit re-import/rebind.
- Character avatar changes or chat renames may change the available key; previous records remain preserved under their old keys.
- Model-assisted state proposals remain validation-only and are not automatically applied. R4B, R5, and unrelated redesign work remain out of scope.

**Next task:** implement manual memory review/edit/delete/erase controls and define the supported-host API dependency for independent profile-targeted generation. Do not use the private Connection Manager request service or active-profile switching as a workaround. Do not perform live-host or device testing during R4B; the consolidated live-host and Android milestone remains after R6.

## R4B preflight audit — 2026-12-29

- **Verified preflight source baseline `main` SHA:** `0ffc4529e31afe743b16c7ded7a7929071db6550`.
- **Build-plan preflight documentation commit:** `df3e81859d7b1da1869e506934bce22dc2c1e97a` (no runtime code changes).
- **First memory foundation commit:** `e030bd9108e40c81f5f8555bf835cfaa58ef4ec2`; exact-SHA CI run [#460](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52580443434) passed.
- **Message-lifecycle integration commit:** `511afee09db6b94de972bb7be2ac43a15cb78a9b`; exact-SHA CI run [#462](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52581416547) passed.
- **Persistent erasure/backup commit:** `65815cb438a21788774ffca36ac441b04fde24fa`; exact-SHA CI run [#464](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52582766465) passed.
- **Evidence-grounding commit:** `4c83d36165b19b8356cb387b5b4bfdfeed06894c`; exact-SHA CI run [#467](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52583643063) passed.
- **SillyTavern event mapping fix:** `31b2a6435b113c889e24f976ca09d67265e077b5`; exact-SHA CI run [#469](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52584601886) passed.
- **Verified backup branch:** `backup/pre-r3-prompt-assembler` remained at `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`; no branch mutation was performed.
- **Exact-SHA baseline CI:** run [#456](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52577488046) targeted the exact main SHA above. All steps passed: focused R3 16/16, focused R4 79/79, full extension suite 322/322 (0 failed, 0 skipped), configured JavaScript syntax checks passed. CI only; no local execution or live-host/device testing is claimed. No lint or TypeScript script is configured.
- **Inspected repository files:** `docs/PROJECT_CHECKPOINT.md`, `docs/BUILD_PLAN.md`, `docs/SILLYTAVERN_RUNTIME_PLAN.md`, `.github/workflows/extension-tests.yml`, `extension/index.js`, `extension/runtime-contract.js`, `extension/playthrough-runtime.js`, `extension/playthrough-store.js`, `extension/prompt-assembler.js`, and existing R4 tests.
- **Runtime baseline at preflight:** IndexedDB database `FictionLabBlueprints` was schema version 2 with distinct `blueprints` and `playthroughStates` stores. The first R4B increment upgrades it to schema version 3 using a shared schema helper and adds separate `conversationMemories`, `memoryErasureLedger`, and `conversationMemoryBackups` stores while preserving the existing stores.
- **Message provenance finding:** inspected SillyTavern staging's `ChatMessage` type has no immutable host message ID; documented message formatter IDs are array indexes. The R4B design must assign namespaced stable IDs in supported message metadata and use indexes only as transient event locators. Chat identity, scope, and chat integrity must be included in provenance/storage keys; branch-copy behaviour must fail closed when ancestry cannot be proven.
- **Message lifecycle finding:** current extension listeners only refresh story date. Deletion/edit/swipe/truncation reconciliation and memory-aware policies are not implemented. Existing tests contain no R4B message lifecycle or erasure coverage.
- **Saved-profile API blocker:** documented `generateRaw()` uses the currently selected API. Documented profile slash commands enumerate/get profiles, while `/profile` changes the active connection. Current staging's `profile-genstream` calls private `ConnectionManagerRequestService`, includes the selected profile preset, and does not expose explicit memory-only sampler overrides. SillyTavern keyed provider requests are host-key based (documented for 1.20.0+) and are not saved-profile invocation. No unsafe workaround is accepted. A public profile-targeted generation API with explicit sampler/generation options and no active-connection mutation is required to close this item.
- **Documentation policy:** R4B is not gated on live SillyTavern or Android tests. All host/device testing is consolidated after R6. The stale pre-R4B live-testing instruction has been corrected.
- **First increment status:** schema-v1 memory documents, per-chat IndexedDB persistence with revision compare-and-swap, namespaced extension-owned message IDs (including swipe metadata), source revision fingerprints, source-support-group reconciliation, preserve-deleted-source primitives, and hash tombstone filtering are implemented and covered by focused tests. These are primitives only: IDs are not yet persisted through live message lifecycle integration; the erasure ledger is not yet transactionally persisted; backup/restore, generation, UI, and async job controls are not implemented.
- **Changed files:** `extension/storage-schema.js`, `extension/conversation-memory.js`, `extension/conversation-memory-store.js`, `extension/playthrough-store.js`, `extension/runtime-contract.js`, `extension/tests/conversation-memory.test.js`, `extension/tests/playthrough-store.test.js`, and `.github/workflows/extension-tests.yml`.
- **Persistent erasure/backup status:** memory writes and reads are filtered through a per-chat hash ledger; erase commits the memory record, ledger, and every extension-managed backup in one IndexedDB transaction; restore merges current and backup tombstones; backup retention defaults to 10. Automated tests assert persisted memory, ledger, backup scrubbing, restore filtering, write filtering, and chat isolation.
- **Evidence-grounding status:** the new validator rejects claims without a current source reference, matching source revision, and exact in-message evidence quote. Verified claims carry evidence hashes; erased evidence hashes suppress regenerated paraphrases that reuse the same quote. Summary projection excludes legacy claims lacking verification or manual-review status.
- **Host event binding:** lifecycle listeners now use `context.event_types` (the 1.19.1 extension-facing property) with `eventTypes` fallback; a mapped-event regression test passes.
- **Known erasure limits:** normalized text hashes prevent exact/case/whitespace variants but do not prove semantic equivalence for paraphrased model output. There is no off-device backup export/import; an old external copy outside this extension's IndexedDB cannot be revoked. Do not claim global erasure beyond extension-managed records.
- **Status:** R4B remains incomplete. Next increment: add manual memory review/edit/delete/erase controls and integrate the grounding validator into an extraction pipeline once a supported independent profile-generation API exists. Exact evidence quotes do not prove semantic entailment; semantic validation remains an open risk. Automatic generation remains blocked by the host API limitation. `docs/BUILD_PLAN.md` and this checkpoint record the no-live-testing-before-R6 policy.

## Mandatory handoff protocol

Every future audit or implementation prompt must require the following:

1. Read this checkpoint, then verify the live GitHub `main` HEAD; update the baseline if it changed.
2. Inspect actual source, tests, commit history/diff, and GitHub Actions for the exact relevant commit.
3. Compare implementation against the build-plan requirements and acceptance criteria; do not rely on claims or previous summaries.
4. Run focused regression tests, the complete automated test suite, and configured syntax/lint/type checks against the exact commit. Record commands, runtime, exact SHA, and actual results. If local execution is unavailable, explain why and obtain a fresh exact-SHA CI run; inspect its jobs and logs. Never claim tests were run when only source or test files were inspected.
5. Record findings as open, fixed, deferred, or verified, with commit/test/CI evidence.
6. Update this file after the audit or implementation stage, including the new SHA, phase status, tests/CI, unresolved issues, deferred live tests, and next task.
7. Before giving another implementation prompt or saying what comes next, explicitly re-check and update this checkpoint against the live repository.
8. Never claim live SillyTavern, provider, or Android verification based on Node tests.
9. Preserve user data; do not silently drop, overwrite, or migrate away recoverable state.
