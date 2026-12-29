# FictionLab Project Checkpoint

> Rolling, evidence-based project status. This file is the quick handoff record; `docs/BUILD_PLAN.md` remains the detailed requirements and acceptance checklist.
>
> **Update rule:** After every repository audit or implementation stage, verify the live `main` HEAD, inspect the relevant source/tests and exact-commit CI, then update this file. Never trust a prior checkpoint or implementation report without rechecking it. If this file conflicts with the repository, the repository and verified evidence win.

## Current verified baseline

- **Repository:** `princesparrow2004/FictionLab-Project-`
- **Branch:** `main`
- **Latest verified functional main SHA:** `3fad1fbfa6b971f44c2246e905a0400138fcd20a` (documentation-only refresh after the R4 Stage 2 merge; functional merge commit `8d907b4fdf4ef3af64217237e23415a1f3765fa6`).
- **Latest code commit:** R4 Stage 2 merge commit `8d907b4fdf4ef3af64217237e23415a1f3765fa6` (PR #2).
- **Latest exact-SHA CI:** GitHub Actions run [#450](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52574072609), exact `main` SHA `3fad1fbfa6b971f44c2246e905a0400138fcd20a`, successful; focused R3 16/16, focused R4 72/72, full suite 315/315, syntax checks passed.
- **Current automated result:** 315 full-suite tests passed, 0 failed, 0 skipped; focused R3/R4 suites and configured syntax checks also passed on the merged SHA.
- **Verification limitation:** These results came from GitHub Actions. They were not independently executed in the assistant's local environment. A fresh local test run is currently unavailable because the execution environment cannot resolve github.com.
- **Checkpoint status:** R4 Stage 1.1 remains complete. R4 Stage 2 implementation is in progress on `r4-stage2-playthrough-runtime`; implementation and follow-up commits through `a7e4b1bb7b1a9fc6c9a535e7cde010de307d86b5` are on the branch. CI run #441 passed focused R3 and all 69 focused R4 tests; the full suite reported 307 passed / 5 failed from legacy rename/identity/UI assertions. Run #442 passed both focused groups and reported 310 passed / 3 failed; run #443 passed both focused groups and reported 312 passed / 1 failed. The remaining failure was the legacy `createInitialState()` empty-string date in a backup restore fixture; restore now normalizes that legacy empty date to null, and metadata migration recognizes the same schema-v1 shape. Additional hardening includes strict IndexedDB record-envelope validation, generation-first metadata conflict ordering, hidden-character prompt projection, and wrapper-level foreign-chat identity checks. The local environment still cannot resolve github.com, so exact-SHA CI is required after the implementation commit.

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
| R4 Stage 2 | Implemented, merged, automated acceptance passed; live-host verification deferred | PR #2 merged to `main` at `8d907b4fdf4ef3af64217237e23415a1f3765fa6`; exact merge SHA CI run #448 passed 315/315 tests and all syntax checks. Live SillyTavern/Android verification remains deferred. |
| R4B | Not started | Conversation memory, dedicated API configuration, and message-deletion integrity remain planned. |
| R5 | Not started | Scenario UI, portraits/assets, and standalone ICA integration remain planned. |
| R6 | Not started | Final integration/acceptance phase remains pending. |
| Final live-host and Android testing | Deferred | Must wait until R1–R6 development and automated acceptance are complete, as specified in the build plan. |

## Latest audit findings

| Finding | Status | Resolution / evidence |
|---|---|---|
| Empty legacy `storyDate` / `currentStoryDate` rejected instead of normalizing to null | Fixed; source audited | Current migration maps absent, null, or empty dates to null; malformed non-empty dates remain errors. |
| Ordinary chat metadata without playthrough state incorrectly treated as raw state | Fixed; source audited | Reconciliation initializes clean state when no recognized state property/field exists; recognized corrupt or mismatched state remains recoverable. |

## Latest verification

- Prior source-audit baseline `0c62c58c88b6201d77a87919dac79287cd0f67d9` was independently checked against GitHub branch metadata. Checkpoint refresh HEAD is `ddb077d...`; its exact-SHA CI is pending verification.
- GitHub Actions run #435 (`52552481236`) targets that exact SHA and completed successfully. Node v22.24.0 / npm 10.9.9; focused R3 suites: 16 + 1 + 32 + 8 tests passed; complete suite: **296 passed, 0 failed, 0 skipped**; configured syntax checks passed. This is CI execution, not local execution.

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

**Verified starting point:** live `main` was rechecked at `236473a48e044c6b499a63bbc8fb60c2394cedf5`. The implementation was developed on `r4-stage2-playthrough-runtime` and merged through PR [#2](https://github.com/princesparrow2004/FictionLab-Project-/pull/2). **Current verified live `main` HEAD:** `8d907b4fdf4ef3af64217237e23415a1f3765fa6`.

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

### Remaining limitations and next task

- Live SillyTavern chat-switch timing, browser IndexedDB quota behaviour, Android/Termux persistence, and provider prompt-hook behaviour have not been tested on a live host/device.
- `saveMetadata()` may save whichever chat is active after waiting on SillyTavern's global save lock. State writes therefore use IndexedDB only; metadata is an in-memory compatibility mirror.
- No immutable branch/duplicate source-chat identifier is exposed by the inspected host API. Automatic playthrough copying is disabled. Foreign state is preserved; a copied binding still tied to the old chat may require explicit re-import/rebind.
- Character avatar changes or chat renames may change the available key; previous records remain preserved under their old keys.
- Model-assisted state proposals remain validation-only and are not automatically applied. R4B, R5, and unrelated redesign work remain out of scope.

**Next task:** perform live SillyTavern browser/device verification of chat switching, IndexedDB upgrade/persistence, prompt injection, reset, and restore before starting R4B.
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
