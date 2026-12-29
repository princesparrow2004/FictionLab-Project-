# FictionLab Project Checkpoint

> Rolling, evidence-based project status. This file is the quick handoff record; `docs/BUILD_PLAN.md` remains the detailed requirements and acceptance checklist.
>
> **Update rule:** After every repository audit or implementation stage, verify the live `main` HEAD, inspect the relevant source/tests and exact-commit CI, then update this file. Never trust a prior checkpoint or implementation report without rechecking it. If this file conflicts with the repository, the repository and verified evidence win.

## Current verified baseline

- **Repository:** `princesparrow2004/FictionLab-Project-`
- **Branch:** `main`
- **Verified live HEAD:** `ddb077d4792348b188b7c24cf9beb359a509117a` (checkpoint refreshed after source audit; verified against live `main`).
- **Latest code commit:** `fix(state): handle empty legacy dates and metadata reconciliation` (`678104d808480b0bdfa10250eaa0d74fe7ff81be`)
- **Latest code/audit CI:** GitHub Actions run [#435](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52552481236), exact prior code/audit HEAD `0c62c58c88b6201d77a87919dac79287cd0f67d9`, successful; checkpoint refresh commit `ddb077d...` requires its own exact-SHA CI verification.
- **Previously reported automated result:** 296 tests passed, 0 failed, 0 skipped; configured syntax checks passed.
- **Verification limitation:** These results came from GitHub Actions. They were not independently executed in the assistant's local environment. A fresh local test run is currently unavailable because the execution environment cannot resolve github.com.
- **Checkpoint status:** R4 Stage 1.1 source-audited; code commit `678104d...` passed CI. Current HEAD `0c62c58...` is a checkpoint/audit-only commit with fresh exact-SHA successful Actions run #435. Independent local execution remains unavailable in this environment.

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
| R4 Stage 2 | Not started / next implementation stage | Recheck the detailed Phase 4 requirements and current code before defining the exact scope. |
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

## Latest Stage 2 source audit and next task

At live HEAD `0c62c58...`:

- `extension/playthrough-state.js` implements a standalone schema-v1 state model, validation, patch helpers, migration, snapshots/reset, branch-copy helpers, proposal validation, and metadata reconciliation. Its tests exercise these helpers in isolation.
- **Critical integration gap:** `extension/index.js` does not import or call `playthrough-state.js`. The runtime instead imports `readChatState`, `persistChatState`, and related legacy helpers from `runtime-contract.js`.
- `runtime-contract.js` stores `functionlabPlaythroughState` using the older `createInitialState()` shape, checks only a schema/chat ID pair, and has no integration with the new schema-v1 validator/reconciler.
- `index.js` calls the legacy state functions for manual edits, prompt evaluation, date extraction, backup/restore, and chat-change handling. The chat-change listener updates active chat tracking/UI but does not reconcile the new playthrough-state schema or implement branch/duplicate copy policy.
- No runtime integration tests currently exercise the new playthrough-state module through the extension's actual host boundary. Existing helper tests do not prove runtime persistence, stale-save protection, branch/duplicate semantics, or reset integration.
- `docs/BUILD_PLAN.md` Phase 4 checklist and required acceptance tests remain unchecked. Phase 4B must remain out of scope.

**Next task: R4 Stage 2 — integrate the existing schema-v1 playthrough-state engine into the actual runtime.** Start with the narrow runtime adapter and metadata reconciliation, then implement verified chat lifecycle isolation and explicit branch/duplicate policy. Do not replace working import/blueprint storage or rewrite unrelated runtime code.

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
