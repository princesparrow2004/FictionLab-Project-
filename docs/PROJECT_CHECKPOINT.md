# FictionLab Project Checkpoint

> Rolling, evidence-based project status. This file is the quick handoff record; `docs/BUILD_PLAN.md` remains the detailed requirements and acceptance checklist.
>
> **Update rule:** After every repository audit or implementation stage, verify the live `main` HEAD, inspect the relevant source/tests and exact-commit CI, then update this file. Never trust a prior checkpoint or implementation report without rechecking it. If this file conflicts with the repository, the repository and verified evidence win.

## Current verified baseline

- **Repository:** `princesparrow2004/FictionLab-Project-`
- **Branch:** `main`
- **Verified live `main` HEAD:** `236473a48e044c6b499a63bbc8fb60c2394cedf5` (re-checked against the GitHub branch API before R4 Stage 2 implementation).
- **Latest code commit:** `fix(state): handle empty legacy dates and metadata reconciliation` (`678104d808480b0bdfa10250eaa0d74fe7ff81be`)
- **Latest baseline CI:** GitHub Actions run [#437](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52553278892), exact baseline SHA `236473a48e044c6b499a63bbc8fb60c2394cedf5`, successful; 296 tests passed and configured syntax checks passed.
- **Previously reported automated result:** 296 tests passed, 0 failed, 0 skipped; configured syntax checks passed.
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
| R4 Stage 2 | Implementation in progress; verification pending | IndexedDB v2 state store, per-chat identity/revision adapter, metadata reconciliation, prompt-state projection, reset/snapshot/restore wiring, and regression tests are committed on `r4-stage2-playthrough-runtime` through `23e7724b91ac72b0d897c2207ad2ba343e49bcb7`; CI run #445 passed 315/315 tests and all syntax checks. PR-to-main and live-host verification remain pending. |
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

**Verified starting point:** live `main` was rechecked at `236473a48e044c6b499a63bbc8fb60c2394cedf5`. The implementation branch `r4-stage2-playthrough-runtime` was created from that exact SHA. Implementation and follow-up commits through `23e7724b91ac72b0d897c2207ad2ba343e49bcb7` are pushed to the feature branch; the branch is eight commits ahead of the unchanged main baseline.

### Implemented in commit `2404c552ed87e3fc56e2b117173a7b174720f81f` (verification pending)

- Added a dedicated `playthroughStates` object store to `FictionLabBlueprints` schema v2 while preserving the existing `blueprints` store. Both adapters open the same schema version and create missing stores/indexes idempotently.
- Added full per-chat identity keys using character-avatar or group scope plus the host chat ID; missing identity fails closed.
- Added per-chat serialized writes, transaction-level revision/generation checks, reset/restore generation bumps, and explicit storage failure statuses.
- Added schema-v1 runtime hydration, metadata wrapper/legacy migration, raw-value recovery envelopes, authoritative IndexedDB precedence, equal-rank conflict recovery, and clean-start handling for foreign-chat metadata.
- Removed implicit chat-ID migration/copying. The inspected host APIs do not provide a verified immutable source-chat relationship for branch/duplicate copying.
- Replaced playthrough-state `saveMetadata()` writes with IndexedDB commits. Metadata is updated in memory as a compatibility mirror; the known host save-lock race prevents claiming durable metadata mirror writes are safe.
- Integrated state hydration into scenario import, startup, chat changes, and the generation interceptor. Prompt assembly now receives a validated dynamic playthrough-state section and active-character projection without mutating the immutable blueprint.
- Wired runtime snapshot creation, snapshot restore, and confirmed reset with generation changes and recovery preservation; added controls in the extension panel.
- Added focused regression coverage for database upgrade, identity, write ordering, stale revisions, quota failures, generation invalidation, metadata reconciliation/migration, two chats sharing one blueprint, prompt projection, and reset/restore.

### Remaining verification and known limitations

- GitHub Actions run [#440](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52569465569) targeted exact SHA `d2093a5865949bdceb2ca0c811d0e27806d5bf18`: focused R3 passed and focused R4 reported 68/69; the only failure was the metadata-mirror assertion described above.
- GitHub Actions run [#441](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52569953308) targeted exact SHA `aea37ad1a1113d75b989066ab2dde99e369b3fac`: focused R3 passed; focused R4 passed 69/69; full suite reported 307 passed / 5 failed from outdated rename and identity expectations.
- GitHub Actions run [#442](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52570763992) targeted exact SHA `070441b1a22ae861efded475ca9f534b8c063034`: focused R3 and R4 passed; full suite reported 310 passed / 3 failed. Two backup restore fixtures needed valid source identity and injected durable-state stores; one UI source assertion needed a longer inspected snippet.
- GitHub Actions run [#443](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52571454974) targeted exact SHA `a7e4b1bb7b1a9fc6c9a535e7cde010de307d86b5`: focused R3/R4 passed; full suite reported 312 passed / 1 failed from a legacy empty-string date, which was repaired.
- GitHub Actions run [#444](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52572059174) targeted exact SHA `37a31143f2fb66933a7653f157abf353b047ef7b`: all steps passed; focused R3 16/16, focused R4 70/70, full suite 313/313, syntax checks passed.
- GitHub Actions run [#445](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52572479191) targeted exact SHA `23e7724b91ac72b0d897c2207ad2ba343e49bcb7`: all steps passed; focused R3 16/16, focused R4 72/72, full suite 315/315, 0 failed, 0 skipped, all configured syntax checks passed. The job had one configured test job; every step completed successfully. Local tests were not run because the environment could not resolve github.com; the exact-SHA GitHub Actions run is the verification evidence.
- The new fake IndexedDB tests and existing runtime-blocker tests must be run first; then run the complete `npm test` suite and every configured syntax check. Inspect every CI job and log and verify `head_sha`.
- The host's `saveMetadata()` can save whichever chat is active after waiting on a global save lock. State persistence therefore uses IndexedDB as authoritative and does not invoke delayed metadata saves.
- No verified stable source-chat ID exists for SillyTavern branch/duplicate chats. Automatic state copying is intentionally disabled. Foreign-chat metadata is retained as recovery data and the destination starts clean.
- Character avatar filenames and host chat IDs are the best stable identifiers observed. Avatar changes/chat renames may orphan a previous key; the previous record remains preserved and no speculative re-keying is attempted.
- Live SillyTavern chat-switch, browser quota, Android storage, and provider prompt-hook checks remain deferred; Node/CI tests cannot prove those behaviours.
- R4B, R5, R6, and all unrelated redesign work remain out of scope.

**Next action:** commit the backup identity/store injection fixes, UI assertion update, and final storage/metadata/hidden-lore hardening; rerun focused suites, the complete suite, and syntax checks on the new exact SHA. Fix and rerun every failure before considering merge. Do not merge or mark R4 Stage 2 complete until all checks pass.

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
