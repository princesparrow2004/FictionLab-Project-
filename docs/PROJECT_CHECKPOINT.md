# FictionLab Project Checkpoint

> Rolling, evidence-based project status. This file is the quick handoff record; `docs/BUILD_PLAN.md` remains the detailed requirements and acceptance checklist.
>
> **Update rule:** After every repository audit or implementation stage, verify the live `main` HEAD, inspect the relevant source/tests and exact-commit CI, then update this file. Never trust a prior checkpoint or implementation report without rechecking it. If this file conflicts with the repository, the repository and verified evidence win.

## Current verified baseline

- **Repository:** `princesparrow2004/FictionLab-Project-`
- **Branch:** `main`
- **Latest verified implementation/workflow SHA:** `58dd9670e854bcb91cc41f73b887c4e3d87f985d`; latest build-plan documentation update `722275287971dacdd969601fcc5133ad1f8c8ced`.
- **Summary concurrency commit:** `9c4b1ac0a66c59b634372ef9f141cc4a473b445e`; regression tests: `51e525c7b0fd205295fc647334ead615755c3ee9` and `8da8c509576dc7e8cd35dc550a74f29cf1cb080e`.
- **Profile adapter/UI commits:** adapter `552d4c9504bd46e7aa595499d803d2907e5b8c10`; profile UI `efd2d7292f798a1e4439cddbdbce371bbed253b9`; mount `05e0d0ce4621dc01026c40648275cfe83ee21eab`; styles `f1f1db825560e57996aaef96ba8d9becf34e9d62`; CI workflow `e79587f71fcd27090ab24dafb6fb58e4cc079ff6`.
- **Latest exact-SHA CI:** run [#525](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52596094257), exact SHA `3681cb9dd3237ed443e63af43e254658ec5a99a1`, successful; focused Conversation Memory 64/64; focused R4/R4B 129/129; full extension suite 386/386; focused R3 16/16, 1/1, 32/32, 8/8; zero failures, cancellations or skips; all configured syntax checks passed.
- **Current automated result:** run #525 passed the complete workflow on the exact implementation/docs SHA. This is GitHub Actions evidence, not a local test run.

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
| R4B | In progress — schema, lifecycle reconciliation, erasure/backup safeguards, evidence validation, manual management UI, summary concurrency hardening, independent Memory profile adapter | Summary concurrency correction and independent profile adapter/UI are verified at `9220d180154e979b65fa4a82be4c02a3d090219d`; run #516 passed focused Memory 63/63, focused R4/R4B 129/129, full suite 385/385 and syntax checks. Automatic extraction/summarisation, retry/recovery, semantic entailment, preservation-policy settings UI and external-backup revocation remain open. |
| R5 | Not started | Scenario UI, portraits/assets, and standalone ICA integration remain planned. |
| R6 | Not started | Final integration/acceptance phase remains pending. |
| Final live-host and Android testing | Deferred | Must wait until R1–R6 development and automated acceptance are complete, as specified in the build plan. |

## R4B manual Conversation Memory UI increment — 2026-12-29

- **Actual UI implementation commits:** controller/panel `6637acde57637fa37b9ad89deca95d9a4c0546d2`; drawer integration `0a9ea449951989e3b83b4c89e70ead5a43db1209`; workflow syntax check `95f3ba4b14e47431da33a36d6bcb1b448cc9b66e`; corrupt-record state UI `33adaed7bfbebb7e386a68526689ec02428b0c85`; stale-evidence UI projection `e51fbc3a6fef2aaae41cf22040bac96ccbd3ce09`; group-chat switch refresh `85ffeba4215340b9ec00cd6fc4f2958b7bfce935`.
- **Test-only commit:** `015786da8c8e530c5b679a7d3795faacd9d37e47` changes only `extension/tests/conversation-memory.test.js`, making the delayed Chat A/Chat B load race deterministic. It is not the UI implementation commit.
- **Implemented UI operations:** view active-chat claims grouped by fact/event/promise/decision/relationship; inspect verified/manual/unverified status and source-message revision/evidence; identify deleted/edited sources; edit claim text and category; explicitly mark manually reviewed; ordinary claim deletion with dependent summary references updated and no tombstone; confirmed permanent erasure through the persistent ledger; deterministic summary projection rebuilding.
- **Storage/concurrency:** UI shares the runtime's existing store instance. Reads of current source evidence operate on cloned chat messages to avoid racing provenance persistence. Mutations are serialized at the UI controller, use the store's revision compare-and-swap, recheck chat/branch identity around asynchronous boundaries, and reload committed records after writes. A pending operation remains bound to its original storage identity and cannot redirect into the newly active chat. Corrupt records and failed writes remain visible; no empty replacement is written.
- **Grounding:** changed claim text/category loses verified status. The UI dynamically downgrades verified claims if source revision/evidence is stale or missing. Manual review remains a distinct explicit status with provenance and source-status warnings.
- **Erasure:** permanent erase requires UI confirmation and delegates to the existing atomic store operation, which scrubs the current memory, persistent ledger and extension-managed backups. No claim is made about off-device/external copies.
- **Original UI exact-SHA CI:** run [#488](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52590779834), exact UI test commit SHA `015786da8c8e530c5b679a7d3795faacd9d37e47`, focused R3 16/1/32/8, focused R4/R4B 121/121, full suite 364/364, syntax checks passed. Run #492 below verifies the follow-up fix.
- **API status:** FictionLab now has a dedicated saved-profile selector and lazy, feature-checked request adapter using only the exported public-but-undocumented `ConnectionManagerRequestService`. The adapter does not switch the active connection, inspect private manager profile data or copy credentials. Automatic extraction/summarisation is still not wired.
- **Verification:** GitHub Actions only. No local Node tests were executed. Live SillyTavern and Android testing remain deferred until after R6.
- **Status:** the manual management UI increment is implemented; R4B as a whole remains incomplete.

## R4B follow-up audit — 2026-12-30

- **Summary rebuild defect:** the former implementation trusted `groundingStatus` without checking source revisions/evidence. `rebuildSummaries()` now uses `buildConversationMemoryView()`, the same effective-grounding projection as the UI. Each support group requires all of its messages to be current; alternative groups are OR-ed, so one complete current group preserves a verified claim.
- **Manual-review policy:** `manual` claims remain eligible even when source messages are edited/deleted, with their provenance and source-status warnings retained. Rebuild filters summary references only; it does not erase unrelated claims or create tombstones.
- **Projection consistency:** the displayed summary's `claimIds` and text are both filtered by effective grounding. Persisted summary records and displayed summary projections therefore agree after a successful rebuild.
- **Regression tests added:** persisted current/edited/deleted/manual cases; conjunctive multi-message and alternative support groups; chat and branch isolation; no erasure tombstones; failed write leaves persisted revision, stored summary references and last committed UI state unchanged.
- **Code commits:** `75eee12427c0d75d1661aed8b0367e4676ad05c2` (source/effective grounding), `828ef085d32a1775e4767c16dd2bda6a32088412` (tests), `35262f7b8f91d773ae08b6237ea9b8fcd7ededa4` (displayed projection alignment).
- **Exact-SHA code CI:** run [#492](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52592238095), exact SHA `35262f7b8f91d773ae08b6237ea9b8fcd7ededa4`, success. Focused R3: 16/16, 1/1, 32/32, 8/8; focused R4/R4B: 123/123; full suite: 366/366; 0 failed, 0 cancelled, 0 skipped; all configured JavaScript syntax checks passed. CI only, not a local run.
- **Dedicated focused Memory CI:** workflow commit `4522ac800838eb1326b446a76f766d1a57860b51` adds a separate run of `conversation-memory.test.js` and `conversation-memory-runtime.test.js`; exact-SHA run [#497](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52593166193) passed 44/44 focused Memory tests, 123/123 focused R4/R4B, 366/366 full suite and syntax checks.
- **Saved-profile API finding:** official docs expose `generateRaw()` and `generateQuietPrompt()` for the active connection. The host's public-but-undocumented named export `ConnectionManagerRequestService` from `public/scripts/extensions/shared.js` exposes `getSupportedProfiles()`, `getProfile()`, `sendRequest()`, `constructPrompt()`, `handleDropdown()`, and profile validation helpers. `sendRequest(profileId, ...)` routes directly through the supplied profile without changing the active chat connection. `includePreset:false` and `includeInstruct:false`, plus explicit `overridePayload` sampler values, provide a route to Memory-only generation settings. Provider-specific parameters still require FictionLab-side compatibility checks; profile additional parameters and prompt post-processing must be overridden as appropriate. The service accepts an AbortSignal but does not supply a complete timeout/retry/recovery policy.
- **Credential and compatibility cautions:** persist only a profile ID in FictionLab settings; keep actual credentials in SillyTavern-managed profile secrets. Do not persist returned profile objects. Reject legacy Custom profiles that would fall back to active Custom settings/secrets. Gemini safety settings must be allowlisted only for compatible model/endpoint combinations; the host bridge does not enforce that compatibility for the caller.
- **API classification:** public but officially undocumented, exported from `public/scripts/extensions/shared.js` with source-level JSDoc and maintainer guidance. Built-in Memory extension draft PR #5585 imports it from `../shared.js`. The official extension guide warns that direct imports from other host modules are unreliable and can break; this is not a documented stable contract. Evidence: [staging shared.js](https://github.com/SillyTavern/SillyTavern/blob/staging/public/scripts/extensions/shared.js), [staging custom-request.js](https://github.com/SillyTavern/SillyTavern/blob/staging/public/scripts/custom-request.js), [official extension guide](https://docs.sillytavern.app/for-contributors/writing-extensions/), [discussion #5582](https://github.com/SillyTavern/SillyTavern/discussions/5582), and [maintainer issue #5383](https://github.com/SillyTavern/SillyTavern/issues/5383). The adapter, profile UI, Memory sampler settings, provider compatibility allowlist, timeout/cancellation/duplicate suppression and mocked contract tests are implemented. The final host-boundary hardening removes all direct reads of `extensionSettings.connectionManager` and classifies disabled/unavailable states through exported service results. Provider retry/backoff, durable recovery, automatic extraction/summarisation and live-host verification remain unimplemented. All Custom profiles are rejected because their host request path rebuilds settings from active chat state. Gemini safety fields are not sent because endpoint/category compatibility is not verified. Do not use private manager internals.
- **Prior documentation verification:** checkpoint commit `bb717386ceffec44065292f196800698e288ecad` was tested by exact-SHA GitHub Actions run [#494](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52592831856), successful: focused R3 16/1/32/8, focused R4/R4B 123/123, full suite 366/366, configured syntax checks passed. The current checkpoint update requires its own exact-SHA run before the documentation state is fully verified.

## R4B concurrency and independent Memory profile adapter increment — 2026-12-30

- **Latest verified implementation/workflow SHA:** `58dd9670e854bcb91cc41f73b887c4e3d87f985d`; latest build-plan documentation commit `722275287971dacdd969601fcc5133ad1f8c8ced`.
- **Summary concurrency repair:** after the first UI summary write, the controller re-reads the durable memory record and current source snapshot. It re-applies the same effective-grounding projection used by the UI and performs a revision-CAS correction when source fingerprint or summary references changed. CAS conflicts from lifecycle reconciliation retry from the latest persisted record (bounded to eight passes); the controller never replays its stale in-memory snapshot. Any failed write/CAS reloads the latest committed record before rendering and reports the error; if recovery reads fail, the previous published state remains visible.
- **Summary race tests:** source edited during write, source deleted during write, lifecycle reconciliation racing UI rebuild, concurrent memory revision during delayed write, and delayed failed write racing a newer durable commit. Tests inspect final persisted IndexedDB records. Existing claims remain; stale verified references are removed from summaries only; no tombstones are created; manual-reviewed claims remain eligible with provenance warnings.
- **Summary commits:** `9c4b1ac0a66c59b634372ef9f141cc4a473b445e` (controller); `51e525c7b0fd205295fc647334ead615755c3ee9` and `8da8c509576dc7e8cd35dc550a74f29cf1cb080e` (persisted race tests).
- **Adapter:** `extension/conversation-memory-profile.js` dynamically imports only `ConnectionManagerRequestService` from the host shared module and feature-checks its required methods. It enumerates supported profiles, stores only the selected profile ID, provides an independent Memory profile selector and Memory-only settings, and sends requests with the selected ID without changing the active chat profile. Credentials remain SillyTavern-managed.
- **Sampler isolation:** explicitly disables preset/instruct inheritance; clears Chat Completion profile additional parameters and prompt post-processing; passes a Memory-owned response-token limit. Provider/model/backend allowlists determine which sampler fields are emitted. Text Completion profiles require their own saved endpoint; Vertex AI and Azure OpenAI profiles also require their saved region/endpoint to prevent fallback to active chat connection settings. All Custom profiles are rejected because the host Custom request path reconstructs request settings from active chat settings. Gemini/Makersuite/Vertex AI requires a Gemini model ID; only temperature/top-p are sent and no unverified safety options are emitted.
- **API version boundary:** public-but-undocumented named export `ConnectionManagerRequestService` in `public/scripts/extensions/shared.js`; minimum host release verified is SillyTavern 1.20.2. The adapter loads it lazily and fails closed on missing/incompatible interfaces. Availability is determined only through exported service calls/errors; it does not inspect raw Connection Manager profile arrays or other private manager state. This is not an official stable extension API contract.
- **Failure safety:** AbortSignal cancellation, FictionLab-owned timeout, duplicate in-flight suppression by chat/source fingerprint, provider/unsupported/missing/disabled/timeout/cancelled/invalid-response classification, JSON shape validation and source/evidence validation. The adapter has no store write path; malformed output cannot replace the last valid persisted memory.
- **Latest exact-SHA CI:** run [#531](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52596701080) verified exact SHA `58dd9670e854bcb91cc41f73b887c4e3d87f985d`: focused Memory 65/65; focused R4/R4B 129/129; focused R3 16/16, 1/1, 32/32, 8/8; full suite 387/387; configured syntax checks passed. CI only; no local execution.
- **Remaining R4B work:** automatic extraction and scene/chapter summarisation are not wired; retry/backoff and durable recovery are not implemented; semantic entailment remains incomplete; preservation-policy UI and off-device backup revocation remain incomplete. Live SillyTavern and Android tests remain deferred until after R6.

## Latest audit findings

| Finding | Status | Resolution / evidence |
|---|---|---|
| Empty legacy `storyDate` / `currentStoryDate` rejected instead of normalizing to null | Fixed; source audited | Current migration maps absent, null, or empty dates to null; malformed non-empty dates remain errors. |
| Ordinary chat metadata without playthrough state incorrectly treated as raw state | Fixed; source audited | Reconciliation initializes clean state when no recognized state property/field exists; recognized corrupt or mismatched state remains recoverable. |
| Runtime state capture and revision selection raced across concurrent persists; replacement read occurred before runtime serialization; stale failures could roll back newer in-memory state | Fixed; runtime-boundary tests and exact-SHA CI passed | `extension/playthrough-runtime.js` now serializes per-chat runtime mutations, captures each persist snapshot at invocation, selects the latest revision inside the queue, invalidates stale queued saves on reset/restore, and rolls back only when the failed snapshot is still current. Tests assert final fake-IndexedDB records, revisions, generations, and in-memory state for concurrent updates, reset/restore during pending saves, independent chats, and failure rollback. See run #455.

## Latest verification

- Code SHA `35262f7b8f91d773ae08b6237ea9b8fcd7ededa4` was verified by GitHub Actions run [#492](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52592238095): focused R3 16/1/32/8; focused R4/R4B 123/123; full extension suite 366/366; 0 failed, 0 cancelled, 0 skipped; configured syntax checks passed.
- This is GitHub Actions evidence only. No local tests were run; repository checkout/local execution was unavailable because GitHub DNS resolution failed.
- No lint or TypeScript type-check script is configured in `extension/package.json`; configured JavaScript syntax checks passed.
- The current audit has not performed live SillyTavern or Android testing; both remain deferred until after R6.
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

**Next task:** add provider retry/backoff and durable cancellation/recovery policy, then design asynchronous extraction/summarisation orchestration around the verified adapter. Keep semantic entailment validation, preservation-policy UI and external-backup revocation open. Do not move to R5. Do not use private Connection Manager internals or active-profile switching. Do not perform live-host or device testing during R4B; the consolidated live-host and Android milestone remains after R6.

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
- **Historical saved-profile API conclusion superseded by the 2026-12-30 follow-up audit:** `generateRaw()` is active-connection scoped, but the current host source also exposes the named ES-module export `ConnectionManagerRequestService` from `public/scripts/extensions/shared.js`, with profile enumeration and `sendRequest(profileId, ...)`. This public-but-undocumented service provides independent profile invocation without changing the active chat connection. See the R4B follow-up audit and `docs/BUILD_PLAN.md` boundary matrix. The FictionLab adapter and dedicated profile UI were implemented in the subsequent R4B increment recorded above.
- **Documentation policy:** R4B is not gated on live SillyTavern or Android tests. All host/device testing is consolidated after R6. The stale pre-R4B live-testing instruction has been corrected.
- **First increment status:** schema-v1 memory documents, per-chat IndexedDB persistence with revision compare-and-swap, namespaced extension-owned message IDs (including swipe metadata), source revision fingerprints, source-support-group reconciliation, preserve-deleted-source primitives, and hash tombstone filtering are implemented and covered by focused tests. This describes the initial foundation state only; later commits added runtime lifecycle persistence, transactionally stored erasure ledgers and backup scrubbing, evidence validation, and the manual management UI. Automatic generation and async provider-job controls remain unimplemented.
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


## R4B hierarchical automatic memory architecture — documentation update

- **Design contract added:** `docs/BUILD_PLAN.md` now defines the FictionLab-style layered memory model: durable conversation source ledger; attributed structured Memory Matrix; incremental scene/chapter summaries; chapter-to-arc-to-volume consolidation; relevance-based retrieval and bounded prompt assembly.
- **Runtime acceptance checklist added:** `docs/SILLYTAVERN_RUNTIME_PLAN.md` now includes durable asynchronous job scheduling, deduplication, incremental source-range processing, restart recovery, retry/backoff/cancellation, source-freshness validation, hierarchical regeneration, retrieval, token budgeting, privacy/erasure propagation and deterministic regression requirements.
- **Implementation status:** documentation/design only. Automatic extraction, chapter summaries, hierarchical consolidation, semantic deduplication, durable job recovery and memory retrieval/prompt injection remain unimplemented unless separately verified by later code and exact-SHA CI. Existing manual Memory UI and independent profile adapter are not evidence that this pipeline is wired.
- **Sequencing:** durable job/retry/recovery primitives → structured extraction and incremental chapter summaries → arc/volume consolidation → relevance retrieval and prompt integration → quality, controls and performance acceptance. R4B remains in progress; do not start R5 until the build-plan R4B exit criteria are met.
- **Verification boundary:** no live SillyTavern or Android testing during R4B. All live-host/device verification remains deferred until after R6. Documentation changes require exact-SHA CI; no CI result is claimed for this documentation update until the run is inspected.


## R4C AI-only context compaction — documentation update

- **Required behaviour:** compact only the model's prompt context. The user's complete original chat remains stored and visible; no automatic visual hiding, collapsing, deletion, rewriting or transcript-array mutation is permitted.
- **Prompt policy:** retain a configurable recent raw-message window and fixed instructions; older raw ranges may be omitted from the model request only after exact contiguous source coverage is durably captured and represented by a validated, current summary/memory generation. Retrieve lower-level summaries or original turns when relevance, direct references, ambiguity or contradictions require them.
- **Fail-safe policy:** pending, partial, failed, cancelled, stale, unvalidated or uncovered ranges stay raw in the prompt. Source edits/deletes/truncation/swipes/regeneration/reordering/branch changes revoke affected coverage. If any state is uncertain, fall back to raw context and report the reason; never silently drop it.
- **Integrity requirements:** preserve branch isolation, attribution, uncertainty, user corrections, pinned context and unresolved/contradictory claims. Use transcript/memory revision fencing, deterministic prompt fingerprints, complete cache keys and concurrency-safe publication so stale jobs cannot advance compactable coverage or overwrite newer generations.
- **Diagnostics and controls:** expose AI prompt composition, source ranges, summary coverage, token budgets, omissions and fallback reasons. Configuration affects prompt context only; it is not a chat-history visibility control.
- **Status:** design/checklist only. No implementation or runtime compatibility is claimed by this documentation change. R4C depends on R4B durable capture, validated summaries and retrieval; it must pass automated failure/race/privacy tests before completion.
- **Verification boundary:** no live SillyTavern/provider/Android testing during this stage. Consolidated live verification remains deferred until the entire R1–R6 implementation is complete.

## R4B durable generation-job foundation — 2026-12-30

### Implementation baseline and scope

- **Verified starting main SHA:** 607ff35d14c0f73f6685a5971afa1bc420871a64. This was the live main observed before the current increment; the previously reported R4B implementation SHA 6fdbde1b21f07a013633fb5f8c8aa5c10e2375bb was an ancestor, not the then-current head.
- **Schema v4:** added the separate conversationMemoryJobs IndexedDB store through the shared schema upgrader. Existing stores and records are preserved.
- **Durable queue:** added extension/conversation-memory-jobs.js with idempotent enqueue, per-chat/branch isolation, exclusive worker leases, bounded exponential retry with deterministic jitter, terminal failure, explicit requeue, cancellation, stale-source invalidation and expired-lease recovery.
- **Privacy:** job records contain no prompts, source text, provider response, credentials, endpoint URLs or raw provider error messages. Error persistence is classification-only.
- **Atomic publication fence:** added conversationMemoryStore.writeFromJob(). The memory write and job-completed transition are committed in one IndexedDB transaction after validating identity, source fingerprint, lease token/expiry, memory revision and erasure-ledger revision. Future worker code must use this API; calling ordinary write() and then jobs.complete() would leave a stale-publication race.
- **Regression coverage:** durable enqueue/dedup, retry timing, permanent failures, retry exhaustion/requeue, cancellation, lease expiry/recovery, late-worker rejection, source invalidation, chat/branch isolation, atomic job+memory commit, cancellation-before-commit and memory CAS conflict.
- **Relevant commits:** schema v4 15cefaf2d5b040227b4bc8184b53868b555eb9f8; job store 798e227dad8bf55ca9d5c5034bb7d1a9c89b1d15; atomic memory publication 0804aca6ee126586b0eb3118b0cd8acdfc23cf92 and 87804cee2bbf57fd61b85042c2e5e31b59979c45; regression tests d17008f2d94b9d09fdb7a4c5778527e5c3af53f7.

### Exact-SHA CI

- GitHub Actions run [#547](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52600061089) targeted exact SHA d17008f2d94b9d09fdb7a4c5778527e5c3af53f7 and passed.
- Focused R3 suites: 16/16, 1/1, 32/32 and 8/8.
- Focused Conversation Memory: 78/78.
- Focused R4 integration: 142/142.
- Full extension suite: 400/400; 0 failed, 0 cancelled, 0 skipped.
- Configured JavaScript syntax checks passed.
- CI only; no local execution, live SillyTavern, provider or Android verification is claimed.
- Two intermediate CI failures were inspected and corrected: the schema-v4 change initially left an old test expecting version 3; a subsequent over-escaped worker-ID newline regex rejected the default worker name. The corrected test/schema and regex passed the exact-SHA run above.

### Remaining R4B work

- **Historical pre-worker limitations — superseded by the later worker increment:** the current code has a bounded one-request provider worker, lifecycle wake/recovery integration, AbortController cancellation, claim merge and job-fenced publication. It does not yet process multiple durable chunks or resume partial chunk results.
- **Still open:** scene/chapter summary generation, hierarchical consolidation, semantic entailment beyond exact evidence-span validation, relevance retrieval/prompt injection, preservation-policy settings UI and off-device backup revocation.
- The current worker revalidates the live source snapshot and uses the job-fenced atomic publication path. Stage 2 must extend this with per-chunk leases and a multi-store completion barrier.
- R4B remains in progress. R5 has not started.
- Live SillyTavern and Android verification remains deferred until the full R1–R6 implementation is complete.

**Historical next-task note — superseded:** lifecycle scheduling and the bounded one-request worker are present in the current live code. The next planned increment is R4B Stage 2 chunked extraction under `docs/R4B_STAGE2_PLAN.md`; the 60,000-character single-request ceiling remains. Do not begin R5.


## R4B Stage 2 — auditor-owned chunked extraction plan (2026-12-30)

- **Verified baseline:** `main` SHA `813ca89762d4dac6d34b5bac78e0a6836461b0fe`; backup `backup/pre-r3-prompt-assembler` SHA `a269b3c16aa1c09efc79e5d09001d4e43442b3b4` (unchanged).
- **Live code inspected:** `extension/storage-schema.js` is schema v4 and has no generation/chunk stores. `conversation-memory-worker.js` sends one complete-source request and enforces a 60,000-character serialized-source ceiling. `conversation-memory-jobs.js` provides parent-job leases/retry/recovery; `conversation-memory-store.js` provides atomic single-job publication.
- **Plan authored:** `docs/R4B_STAGE2_PLAN.md` defines schema v5, deterministic source-range chunking, Unicode-safe splitting, owned/context separation, chunk-scoped evidence validation, dual parent/chunk fencing, restart recovery, retry-only-incomplete semantics, exact completion barrier, atomic publication, migration/privacy requirements, 34 acceptance criteria and deterministic regression cases.
- **Test ownership:** auditor owns test design and test files. Executable Stage 2 tests are not yet added: adding assertions before the Builder establishes the new APIs would fail on missing interfaces rather than verify a defined implementation. The full test matrix is specified and will be converted into staged executable tests before or alongside each implementation gate.
- **Implementation status:** design/documentation only. No production source or workflow files changed. No tests were executed by this documentation update. Existing schema-v4 one-request behaviour remains the code baseline.
- **Cross-system limitation:** SillyTavern transcript storage and FictionLab IndexedDB cannot share one atomic transaction. Final publication must re-snapshot source immediately before its IndexedDB transaction; do not claim a host-side lock.
- **Sequence:** schema/planner → chunk store and leases → worker orchestration/recovery → completion barrier/atomic publication → integrated audit. No stage advances without focused and full exact-SHA automated checks.
- **Next task:** Builder implements only Stage 2 Gate 1 (schema-v5 migration and pure deterministic planner) after the user authorizes production implementation. Do not start R5. Live SillyTavern/provider/Android testing remains deferred until all R1–R6 implementation is complete.


## R4B Stage 2 — Gate 2 chunk store and lease fencing (2026-12-30)

- **Starting main SHA:** `67256e89c2834d3377265cc51ba0c8b115bf9fd1`; Gate 1 implementation ancestor: `171965f7d86b7f1e9930157b17507678abbd54ad`.
- **Backup preserved:** `backup/pre-r3-prompt-assembler` remained at `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`.
- **Gate 1 reused unchanged:** schema-v5 shared upgrader, deterministic planner and ordered manifest validator were not modified.
- **Gate 2 implementation:** added `extension/conversation-memory-chunk-store.js`. Generation creation atomically writes a complete immutable manifest and its expected chunk records in the same IndexedDB transaction after re-reading and validating the parent-job lease. Generation supersession fences prior active generations and all their nonterminal chunks in that transaction.
- **Store APIs:** `createGeneration`, `getGeneration`, `listChunks`, `claimChunk`, `writeChunkResult`, `renewChunkLease`, `failChunk`, `invalidateGenerations`, `recoverExpiredChunks`, `fenceGeneration`, and `cleanupGeneration`.
- **Lease invariants:** every claim, result write, renewal and chunk failure transition re-reads parent job, generation and chunk inside one readwrite transaction; validates identity, parent token/status/expiry, generation ownership/lifecycle and current chunk token/status/expiry; chunk tokens are independently generated with Web Crypto random bytes. An expired/replaced chunk token or revoked parent/generation cannot write.
- **Privacy and cleanup:** only immutable manifest metadata/ranges and normalized claim/evidence records are persisted. Result writes receive the source snapshot transiently and verify each exact evidence quote is wholly contained in the chunk's owned ranges; source text is not persisted. The API does not accept prompt text, provider envelopes, credentials, endpoint URLs or raw provider errors. Terminal cleanup idempotently nulls intermediate result claims and revokes lease fields while retaining bounded lifecycle metadata.
- **Boundaries:** no worker orchestration, provider requests, completion barrier, final memory publication or workflow changes. No R5 work. Auditor-owned test files were not modified.
- **Verification limitation:** local test execution was unavailable because the environment could not resolve GitHub for repository checkout. Exact-SHA GitHub Actions verification must be inspected before marking this gate test-verified. Live SillyTavern/provider/Android verification remains deferred until the full R1–R6 implementation is complete.
- **Next step:** independent Gate 2 audit only. Do not proceed to Gate 3 until explicitly authorized.

## R4B Stage 2 — Gate 2 independent-audit corrections (2026-12-30)

- **Corrected main SHA:** `59bf4b44cc270251ddda16879f2e684745dbe06f`.
- **Backup preservation:** `backup/pre-r3-prompt-assembler` remains at `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`.
- **Manifest integrity:** persisted generation validation now recomputes SHA-256 over the canonical manifest body (excluding its embedded `manifestHash`) and requires the recomputed digest to match both the embedded and generation-level hashes. The implementation uses a synchronous SHA-256 routine inside IndexedDB callbacks so no asynchronous SubtleCrypto gap is introduced into readwrite transaction fencing. This check is reached by generation reads, chunk listing, claims, owned writes/renewals/failures, supersession, invalidation, recovery, fencing and cleanup.
- **Evidence source integrity:** evidence writes now require a transient source snapshot object containing the exact `text`, `role` and `speaker` values used by the existing source-hash contract. The store recomputes SHA-256 over `JSON.stringify({ role, speaker, text })` and compares it to the manifest's source hash before checking the quote against the chunk's owned range. A same-length substitute source is rejected. Raw source text remains transient and is not persisted.
- **Chunk-set integrity:** a shared validator requires the complete expected number of chunks, valid per-record manifest correspondence, and unique in-range ordinals. Claims and owned writes reject incomplete/corrupt sets; recovery, invalidation, supersession, fencing and cleanup fail closed rather than partially mutating corrupt sets.
- **Concurrency/fencing review:** IndexedDB readwrite transactions serialize competing claims; each claim reads the current parent lease, generation and full chunk set in the same transaction before writing one independently tokenized claim. Every owned mutation re-reads and checks the live parent token/status/expiry and the chunk token/status/expiry. Supersession, cancellation, invalidation and parent-lease loss revoke nonterminal chunk leases transactionally. No preflight `ownsLease()` read is used as authority.
- **Cleanup isolation:** cleanup now reconstructs both generation and chunk records from explicit allowlists, nulls intermediate claims and all lease/retry fields, and drops unexpected persisted fields rather than retaining possible provider payloads. Cleanup remains generation-scoped and idempotent.
- **Context and identity review:** planner context ranges remain empty by contract and chunk validation requires exact manifest equality. Generation and chunk lookups are scoped by generation ID plus the full chat/branch storage identity; chunk records are generation-scoped.
- **Changed files:** `extension/conversation-memory-chunk-store.js` and this checkpoint only. No auditor-owned tests or workflow files changed.
- **Verification:** no tests, syntax checks or CI runs were started or polled during these corrections. This is an implementation correction, not a test-verified or approved gate. Independent auditor testing remains required.
- **Remaining limitations:** no worker orchestration, provider request execution, completion barrier or final memory publication was added. The transient source snapshot supplied to `writeChunkResult` must now include `text`, `role` and `speaker` per message; callers/tests must conform to that contract. Hash integrity detects manifest changes that retain an old hash; it is not a keyed authenticity mechanism against an actor able to rewrite both the manifest and its hash.
- **Handoff:** stop for independent Gate 2 audit. Do not start Gate 3 or R5.


## R4B Stage 2 — Gate 2 independent audit in progress (2026-12-30)

- **Live audit baseline:** `main` SHA `613e500e0ada45bdcdde46b48af44494be856b20`. This includes the Builder's Gate 2 correction commit `038f5c548a0e63e45fc85dc64b02127d6f6403be`, auditor-owned chunk-store regression tests, and CI syntax-check coverage for the planner/store modules.
- **Backup preservation:** `backup/pre-r3-prompt-assembler` was independently rechecked at `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`.
- **Source-hash correction reviewed:** the chunk store now hashes `JSON.stringify({ role, speaker, text })`, matching `collectConversationSources()` and its SHA-256 contract. Same-length substitute text is covered by an auditor-owned regression test.
- **Manifest integrity reviewed:** persisted manifest hash is recomputed synchronously and compared with the embedded and generation-level hashes. A persisted-manifest tampering regression is added.
- **Concurrency coverage added:** auditor-owned tests cover competing claims, expired/replaced chunk leases, expired parent-lease recovery and stale result rejection.
- **Privacy cleanup blocker:** the current `cleanupGeneration()` aborts when `validChunkSet()` fails. This prevents scrubbing sensitive `resultClaims` from remaining generation-scoped chunks when the chunk set is incomplete/corrupt. The Stage 2 plan explicitly requires cleanup of corrupt generations and removal of sensitive intermediate results. An auditor-owned regression now requires generation-scoped sensitive-result scrubbing to remain possible despite an incomplete chunk set. Gate 2 remains blocked pending correction.
- **Test status:** new `extension/tests/conversation-memory-chunk-store.test.js` is committed but has not yet been executed. No CI result is claimed for this test file. The exact-SHA workflow syntax step now explicitly checks both `conversation-memory-chunk-planner.js` and `conversation-memory-chunk-store.js`.
- **Changed files since Builder correction:** auditor-owned test file and workflow syntax-check list only; the Builder's production chunk-store correction remains unchanged.
- **Next action:** Builder fixes the corrupt/incomplete-set cleanup blocker only, without modifying auditor-owned tests or workflow files. Then the auditor reviews the diff and runs exact-SHA CI. Do not start Gate 3 or R5.
- **Verification boundary:** no local Node execution, live SillyTavern/provider or Android verification is claimed. Live-host/device testing remains deferred until R1–R6 are complete.

## R4B Stage 2 — Gate 2 SHA-256 integrity defect and correction (2026-12-30)

- **Audit baseline:** `main` SHA `831c1567a629b386d560a113f67ebd60c77858ef`; backup branch remains `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`.
- **CI evidence:** workflow run #604 checked out the exact baseline SHA. The existing suite passed 445 tests, but all 8 new chunk-store tests failed; syntax checks were skipped because the full suite failed. This is a Gate 2 blocker, not an approval.
- **Root cause found by source/log inspection:** `sha256Sync()` in `extension/conversation-memory-chunk-store.js` used an incomplete SHA-256 round-constant table. The planner's Web Crypto digest and the store's synchronous recomputation therefore disagreed. Freshly persisted generations failed `validManifestIntegrity()`; chunk listing returned `corrupt`, and lease operations aborted after rejecting the generation. The transaction aborts were downstream symptoms of the manifest-integrity defect, not independent fake-IndexedDB fixture failures.
- **Correction:** restored the complete 64-entry SHA-256 round-constant table in the synchronous verifier. The first correction commit `bec6476e5638bb58030b6e141656510c3207ae1e` was itself incomplete and is superseded; the final correction is `e4bab27708657492421a5bfc4563437585a7e10c`. Do not treat the intermediate commit or its CI run as verification of the final correction.
- **Test ownership:** the existing auditor-owned regression test already exercises fresh generation persistence and manifest tampering, and the remaining seven tests cover source substitution, claim serialization, lease expiry/fencing and terminal cleanup. No fixture-budget change is considered a fix for the integrity defect.
- **Verification state:** Gate 2 remains blocked until a GitHub Actions run verifies the exact final SHA `e4bab27708657492421a5bfc4563437585a7e10c`, the complete extension test suite passes, and syntax checks run successfully. Run #605 was triggered for the earlier intermediate SHA and is not evidence for the final SHA.
- **Scope:** no Gate 3 or R5 work. Live SillyTavern/provider/Android testing remains deferred until R1–R6 implementation is complete.
## R4B Stage 2 — Gate 2 independent audit follow-up (2026-12-30)

- **Audit test baseline:** main SHA 16590ab1aaa6eb4cc69f4a485db28f9a42635e9f; exact-SHA workflow #612 passed 454/454 tests, 0 failures, and all configured syntax checks. The full npm test command uses Node's test discovery and did execute all nine existing tests in extension/tests/conversation-memory-chunk-store.test.js. This corrects the initial audit suspicion that the test file was omitted.
- **Backup:** backup/pre-r3-prompt-assembler was rechecked through Git's matching-refs endpoint at a269b3c16aa1c09efc79e5d09001d4e43442b3b4; unchanged.
- **New auditor-owned regression:** commit 16fd69c99dbf8726b04090db63421d8b7861a892 adds a tenth chunk-store test. It creates a completed chunk containing sensitive claim/evidence data, fences the generation terminal, tampers with the persisted manifest, and requires cleanup to scrub the payload while preserving generation isolation.
- **Exact-SHA CI:** workflow #613 checked out exact SHA 16fd69c99dbf8726b04090db63421d8b7861a892. The complete suite reported 455 tests, 454 passed and 1 failed. The new test failed in cleanupGeneration() with an IndexedDB transaction abort; the other 454 passed. Syntax checks did not run because the test command failed.
- **Root cause:** cleanupGeneration() calls validGeneration() before its tolerant generation-scoped cursor cleanup. A terminal generation with a corrupt manifest is rejected before its sensitive chunk results can be scrubbed. The existing incomplete-chunk-set test passes, but does not cover a corrupt generation manifest. This violates the plan's requirement to scrub sensitive intermediate results during corrupt-generation terminal cleanup.
- **Gate status:** Gate 2 remains blocked. Production correction is assigned to the Builder: permit narrowly scoped terminal cleanup when the stored generation identity and generation ID match the requested identity, without trusting the corrupt manifest for execution or mutation authority; continue to use the generation index as the strict cleanup scope; scrub all sensitive payloads and lease/retry fields; preserve unrelated records. Add/retain regression coverage for both incomplete chunk sets and corrupt manifests.
- **Next verification:** after the Builder's production correction, inspect the exact production diff and rerun the focused chunk-store regression suite plus the full extension suite and syntax checks on the exact resulting SHA. Do not start Gate 3 or R5 until those checks pass and the remaining Gate 2 audit is approved.
## R4B Stage 2 — Gate 2 independent audit approval (2026-12-30)

- **Approved production SHA:** `75988919a2c42d2a991de579bbca2edebddb3a28` on `main`.
- **Production diff review:** `extension/conversation-memory-chunk-store.js` removes manifest-integrity as a prerequisite only for terminal cleanup, while retaining exact stored identity and generation-ID checks and terminal-status enforcement. Execution/publication validation remains unchanged. Cleanup uses the `byGeneration` index cursor and rebuilds chunk records from an explicit allowlist, nulling result claims, lease ownership/token/expiry, retry scheduling, attempts and prior error code.
- **Exact-SHA CI:** workflow #615 (run ID `52626493775`) checked out and verified the approved SHA; job `extension-tests` completed successfully. Focused R3 suites: 32/32; focused Conversation Memory suites: 8/8; focused R4 playthrough integration suites: 107/107; complete extension suite: 455/455; JavaScript syntax checks: passed. Zero test failures.
- **Regression verification:** the corrupt-manifest terminal cleanup test passed (subtest 23), as did the incomplete-chunk-set terminal cleanup test (subtest 24). The complete extension suite includes 455 passing tests.
- **Backup preservation:** `backup/pre-r3-prompt-assembler` remains unchanged at `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`.
- **Gate decision:** Gate 2 chunk store and lease fencing is independently approved for automated acceptance. This approval is limited to Gate 2's implemented scope; it does not claim worker orchestration, completion barrier, atomic publication or live SillyTavern/provider/Android verification.
- **Next stage:** Gate 3 worker orchestration/recovery may begin under `docs/R4B_STAGE2_PLAN.md`. Preserve the main-branch workflow, keep the backup branch unchanged, and do not start R5. Live host/device testing remains deferred until all R1–R6 implementation is complete.


## R4B Stage 2 — Gate 3 independent audit and shutdown-race blocker (2026-12-30)

- **Audit baseline:** `main` SHA `7f9d5ac8dfb53e7074c3d15c243aea27c5e9c1bb`. Gate 2 remains approved at production SHA `75988919a2c42d2a991de579bbca2edebddb3a28`; Gate 3 is not approved.
- **Auditor-owned tests:** added `extension/tests/conversation-memory-chunk-worker.test.js` with deterministic coverage for bounded overlapping provider requests, retry-only-incomplete with successful chunk retention, cancellation when a provider ignores abort, and shutdown during asynchronous session preparation. Test cleanup hooks ensure workers are stopped even when an assertion fails.
- **Focused CI:** workflow #658 (run ID `52697797507`) checked out exact SHA `7f9d5ac8dfb53e7074c3d15c243aea27c5e9c1bb`. The dedicated chunk-worker suite ran four tests: 3 passed, 1 failed. Concurrency, retry retention and abort-ignoring cancellation passed. The shutdown-during-preparation regression failed because one provider request started after `stop()` (expected 0, actual 1).
- **Root cause from live source inspection:** `prepareSession()` awaits storage and other operations without checking the worker's `stopped` state before creating/registering the session. The `pump()` path then proceeds to `claimChunk()` and provider dispatch in the same iteration without rechecking shutdown. If `stop()` runs during session preparation, it sees no registered session to abort; preparation later resumes and starts provider work after shutdown. A parent renewal interval can also be installed after `stop()` unless session creation is fenced.
- **Test-harness correction:** the first concurrency assertion used immediately resolving providers and incorrectly assumed two calls would overlap. It was replaced with a controlled provider promise gate and a bounded wait. The controlled overlap test passes in run #658. The earlier run #652 failure is not treated as a production concurrency failure.
- **Required Builder correction:** fence every asynchronous preparation boundary and recheck `stopped` after preparation returns and before claiming/starting a chunk. Shutdown must prevent new provider work and must not install a renewal interval after shutdown. Preserve durable parent/chunk state for normal lease-expiry recovery; do not silently cancel or delete a job solely because this worker instance stopped. Keep the auditor-owned tests unchanged.
- **Scope:** no Gate 4 completion-barrier/publication work and no R5 work. Live SillyTavern/provider/Android verification remains deferred until the full R1–R6 implementation is complete.
- **Next action:** Builder corrects the shutdown race in production worker code. Auditor then reviews the exact production diff and reruns the focused Gate 3 suite, complete extension suite and syntax checks on the exact resulting SHA. Gate 3 remains blocked pending those checks and the remaining concurrency/recovery/isolation/fairness audit.


## R4B Stage 2 — Gate 3 shutdown correction verified; remaining audit coverage (2026-12-30)

- **Reviewed production SHA:** `7c4f21c1dd0ad9ced6e693ef7b910a36d5eb5b12` on `main`. The only production change after the previously reviewed Gate 3 implementation is in `extension/conversation-memory-chunk-worker.js`; the other changed file since the Gate 3 blocker baseline is this auditor-owned checkpoint.
- **Shutdown correction:** independently reviewed the complete 47-addition/4-deletion worker correction. Shutdown is checked after awaited preparation/recovery boundaries, after `prepareSession()` returns, and before chunk claim/provider dispatch. `stop()` clears retry timers, clears active chunk-renewal intervals, aborts active requests, closes sessions, and clears the pending queue. It does not cancel or delete durable parent/generation state merely because the worker instance stops. The deterministic preparation-race test now passes.
- **Exact-SHA CI:** GitHub Actions run #660 (run ID `52698157538`) checked out exact SHA `7c4f21c1dd0ad9ced6e693ef7b910a36d5eb5b12` and succeeded. Job `163090828358` logs were inspected. Dedicated chunk-worker suite: 4/4; focused R3 suites: 32/32 (plus the two preceding small R3 checks, 16/16 and 1/1); focused Conversation Memory: 107/107; focused R4 integration: 144/144; complete extension suite: 459/459; configured JavaScript syntax checks passed.
- **Independent code review:** reviewed the worker orchestration, chunk-store claim/write/renew/failure/recovery/readiness/cleanup paths, parent job lease and recovery paths, provider request scoping, runtime delegation and workflow registration. Chunk result writes are transactionally fenced by parent lease, generation identity/status and current chunk lease token/expiry. Provider deduplication scope includes generation, chunk and lease token. Existing chunk-store regressions cover concurrent claims, expired/replaced chunk leases, expired parent fencing, evidence owned-range checks, and sensitive cleanup.
- **Remaining Gate 3 verification gap:** the four dedicated chunk-worker tests establish bounded overlap, retry-only-incomplete, abort-ignoring cancellation and stop-during-preparation. They do not independently exercise fair progress and identity isolation between multiple chats through the new chunk worker, nor a full worker-instance restart/resume path against durable persisted chunk state. Store-level lease recovery tests and legacy-worker fairness tests are not substitutes for those new-worker integration checks. Add deterministic tests for multi-chat progress/isolation and worker restart/resume before approval.
- **Decision:** shutdown correction accepted; **Gate 3 remains not approved** pending the two worker-level regression areas above and final exact-SHA verification. Do not start Gate 4 or R5. Live host/device testing remains deferred until R1–R6 implementation is complete.


## R4B Stage 2 — Gate 3 fairness, identity isolation and restart recovery verified (2026-12-30)

- **Auditor regression coverage added on `main`:** `extension/tests/conversation-memory-chunk-worker.test.js` now covers six worker-level scenarios: bounded overlapping requests; retrying only incomplete chunks while retaining completed chunks; cancellation fencing when a provider ignores abort; shutdown during asynchronous session preparation; fair progress for a second chat while the first chat has multiple chunks in flight/queued; and replacement-worker restart/resume against shared `fake-indexeddb`-backed durable parent-job and chunk stores.
- **Fairness/isolation test:** with worker concurrency constrained to one, the test holds the first chat's first provider request, queues an unrelated chat, then releases the first request. It verifies the second chat starts before the first chat drains its remaining chunks. It also verifies each provider request receives only source messages from its own chat and both persisted chunk sets complete independently.
- **Restart/recovery test:** the first worker completes one chunk, starts a second provider request, and is stopped while that provider deliberately ignores abort. The injected clock advances beyond both parent and chunk leases. A replacement worker uses the same IndexedDB-backed job and chunk stores, recovers the expired leases, retains the already completed chunk, retries the expired chunk under a new lease, and completes the remaining chunks. The old provider response is released after replacement-worker completion and remains fenced. Assertions verify the first chunk has one attempt, the interrupted chunk has two attempts, and no completed chunk is requested again.
- **Test correction:** run #663 exposed an incorrect fixed expected provider-call count in the new restart assertion; the actual fixture planned more than two chunks. The assertion was corrected to derive the expected call count from the persisted chunk set (one call per chunk plus the one expired-chunk retry). No production code was changed to accommodate the test.
- **Exact-SHA final CI:** GitHub Actions run #664 (run ID `52698961550`) checked out exact SHA `0eb41400f29fe974ff25c452b43d8afade505ae0` and completed successfully. Job `163093459022` logs were inspected; the workflow's exact-checkout SHA assertion passed. Dedicated chunk-worker tests: 6/6; focused R3 suites: 32/32 (plus preceding small R3 checks, 16/16 and 1/1); focused Conversation Memory suites: 107/107; focused R4 playthrough integration: 144/144; complete extension suite: 461/461; configured JavaScript syntax checks passed.
- **Decision:** the two remaining worker-level verification gaps are closed. Gate 3 is independently approved on the exact tested production implementation SHA `7c4f21c1dd0ad9ced6e693ef7b910a36d5eb5b12`, with auditor tests included in the final verified tree at `0eb41400f29fe974ff25c452b43d8afade505ae0`. No production source was modified by the auditor. Gate 4 and R5 have not been started. Continue the established build plan in order; live SillyTavern/provider/Android verification remains deferred until all R1–R6 implementation is complete.


## R4B Stage 2 — Gate 3 independent re-verification (2026-12-30)

- **Live branch preflight:** `main` was at `bcbc0290e3a9385085ded8a1dfc3671ff54a2817`. The production implementation remains `7c4f21c1dd0ad9ced6e693ef7b910a36d5eb5b12`; auditor-owned worker regressions are present at `0eb41400f29fe974ff25c452b43d8afade505ae0`. The two commits after that tested tree are documentation-only; no source, test or workflow files changed.
- **Independent source review:** rechecked the chunk worker's session preparation, round-robin queue, bounded dispatch, per-chunk lease renewal, cancellation, shutdown and restart paths; chunk-store generation creation, atomic chunk claims, parent/generation/chunk fencing, result validation, lease recovery and terminal cleanup; and the profile adapter's request deduplication scope. Gate 3 does not publish memory. `markReadyToPublish()` only sets the ready state; Gate 4's completion barrier and atomic publication remain absent.
- **Worker-level regression suite:** six deterministic tests cover bounded overlapping provider requests, retry-only-incomplete with successful chunk retention, cancellation with an abort-ignoring provider, shutdown during asynchronous preparation, multi-chat fairness and identity isolation, and replacement-worker restart/resume using shared fake IndexedDB stores.
- **Exact-SHA CI:** run [#664](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52698961550) checked out `0eb41400f29fe974ff25c452b43d8afade505ae0`; its exact-checkout assertion passed. The six dedicated chunk-worker tests passed; focused Conversation Memory passed 107/107; focused R4 integration passed 144/144; complete extension suite passed 461/461 with zero failures, cancellations or skips; configured JavaScript syntax checks passed. Job logs were independently inspected.
- **Checkpoint-triggered CI:** run [#665](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52699070220) checked out exact checkpoint commit `3a1c2866d744dd4d428b41bd98a365bf7842bb2f` and all workflow steps succeeded. No workflow run was returned for the later checkpoint-only re-verification commit; the production and test tree remains identical to the exact-SHA-tested tree at `0eb41400f29fe974ff25c452b43d8afade505ae0`.
- **Backup branch:** `backup/pre-r3-prompt-assembler` resolves to `a269b3c16aa1c09efc79e5d09001d4e43442b3b4`; unchanged.
- **Decision:** Gate 3 remains independently approved. Gate 4 is the next permitted R4B Stage 2 gate. R5 remains blocked until R4B/R4C sequencing requirements are met. Live SillyTavern/provider/Android checks remain deferred until all R1–R6 implementation is complete.
