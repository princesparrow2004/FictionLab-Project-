# R5 Post-Implementation Audit — Issue Inventory and Repair Assignment

**Audit baseline:** `main` at `b4aeb0aaa67979dd11efb53e112a22c4ed5f252f`
**Audit date:** 2026-12-31
**Disposition:** R5 is not accepted. The reported CI run is a valid green run for the baseline, but it does not cover the defects below.
**Evidence reviewed:** live source at the exact baseline, R5 tests, package scripts, workflow, R5 assignment, runtime plan, project checkpoint, and the two supplied Android screenshots.

This is an implementation audit of the complete R5 scenario import, identity, persistence, rendering, and lifecycle path. It is not a claim that unrelated R1–R4 subsystems have been re-audited.

## 1. Confirmed defects

### R5-ISSUE-001 — Scenario import fails when the host context does not expose the currently assumed chat-ID fields
**Severity:** P0 — blocks scenario import in the supplied SillyTavern environment.
**Evidence:**
- Android screenshots show the exact runtime error: `SillyTavern did not provide a stable chat ID.`
- `extension/playthrough-store.js:15-22` accepts only `context.chatId`, `context.chatMetadata.chatId`, or `context.getCurrentChatId()`.
- `extension/runtime-contract.js:8-15` duplicates the same restricted identity lookup.
- `extension/playthrough-runtime.js:21-24` has a separate chat-ID helper that accepts only the two camel-case properties.
**Required correction:** Inspect the actual supported SillyTavern version/context contract and identify the authoritative, stable current-chat identifier exposed in the real host. Centralize identity resolution so every runtime uses the same validated result. Do not use chat title, character index, active-chat singleton, array index, timestamp, or a generated ID as a substitute. If the supported host truly exposes no stable identifier, fail before writing any binding and provide a precise compatibility diagnostic. Add a host-context contract fixture based on inspected host evidence and tests for all supported identity shapes.

### R5-ISSUE-002 — Import commits a scenario binding before validating/persisting per-chat state
**Severity:** P0 — leaves a partially committed import after the UI reports failure.
**Evidence:**
- `extension/index.js:188-205`: `setBlueprint()` calls `bindScenarioBlueprintAtomically()` first, then calls `loadChatState()`. The state-load failure is thrown only after binding has already been saved.
- `extension/runtime-contract.js:189-205`: the “atomic” helper rolls back only failures inside the binding/save operation; it does not include the subsequent playthrough-state initialization.
- The screenshot reports “Scenario was imported, but its per-chat playthrough state could not be safely persisted” and “Scenario import failed” despite the binding operation having already run.
**Required correction:** Make import a true transaction across identity validation, blueprint storage, binding metadata, and initial per-chat state. Validate identity and durable-state capability before publishing the binding. If any later step fails, restore the previous binding, previous state, detached marker, and metadata on disk; clean up only newly-created unreferenced records where safe. Preserve previous valid scenario/state on re-import failure. Add failure injection tests for every boundary, including metadata save rejection and state-store unavailable/corrupt/conflict cases.

### R5-ISSUE-003 — Import continuation can publish stale scenario data after a chat switch
**Severity:** P1 — cross-chat display/privacy race.
**Evidence:**
- `extension/index.js:610-636`: import checks `epoch` before awaiting `setBlueprint()`, but does not re-check it after the await before assigning the module-global `fictionLabScenarioData` and rendering.
- `extension/index.js:1200-1245`: chat-change handling increments `chatEpoch` and clears `fictionLabScenarioData`, but an older import continuation can subsequently repopulate that global after the clear.
- `extension/index.js:454-478`: scenario rendering prefers the module-global data over the currently resolved blueprint.
**Required correction:** Capture immutable chat identity and epoch at import start. Revalidate both after every asynchronous boundary and immediately before any metadata write, global/session publication, or render. Abort stale imports and ensure they cannot commit to the old context or publish into the new chat. Prefer chat-keyed view state over an unqualified module global. Test delayed blueprint storage, metadata save, and state initialization while switching chats in both directions.

### R5-ISSUE-004 — Scenario-view click listeners accumulate on every render
**Severity:** P1 — lifecycle leak and duplicate/stale handlers.
**Evidence:**
- `extension/index.js:454-478`: every call to `renderScenarioView()` adds a new `click` listener to the persistent container. Rendering replaces `innerHTML`, not the container, so previous listeners remain.
- The handler closes over a separate `activeTab` variable on every invocation. Repeated imports, detach, restore, and chat changes can leave multiple closures responding to one click.
**Required correction:** Install one delegated listener per mounted container, or use an explicit mount/dispose lifecycle that removes the previous listener. Do not add listeners from a render function. Ensure tab state has one owner and is reset/retained deliberately on chat changes. Test repeated render/mount/unmount and assert one action per click and no stale closure effects.

### R5-ISSUE-005 — Captured FictionLab `tabsData` is discarded by the production view integration
**Severity:** P1 — source data is preserved but not presented.
**Evidence:**
- `extension/scenario-compatibility.js:360-365` preserves `tabsData` on the source.
- `extension/index.js:454-478` explicitly passes `tabsData: {}` to the view.
- `extension/fictionlab-ui.js:196-223` accepts `tabsData` but never reads it; Story and other sections are synthesized from a few scenario fields instead.
**Required correction:** Trace the actual fixture's Details/Story/Lore/Settings payload shapes and render only fields whose semantics are verified. Preserve raw unsupported tab data with an explicit unsupported-data indication. Do not render captured HTML as executable markup. Ensure content is not duplicated or misattributed between tabs. Add fixture-backed tests for each actual tab payload, missing/null/unknown tab data, and hostile markup.

### R5-ISSUE-006 — Current R5 UI does not establish the claimed full FictionLab website parity
**Severity:** P1 — R5A acceptance gap.
**Evidence:**
- `extension/fictionlab-ui.js:200-240` implements a four-tab summary: Details shows introduction/counts/character gallery; Story chooses one greeting/scenario/description string; Lore shows generic lore cards; Settings shows scenario ID/format/counts.
- The implementation does not consume the captured tab snapshots (see ISSUE-005), and no evidence in the R5 tests demonstrates complete website section/interaction parity.
- `extension/tests/r5-ui.test.js` asserts generated HTML substrings and CSS class presence; it does not compare screenshots, exercise a browser DOM, or verify the complete reference inventory.
- `docs/SILLYTAVERN_RUNTIME_PLAN.md:224-260` marks complete reference-inventory coverage, faithful parity and lifecycle safety as achieved, while the evidence above does not support those claims.
**Required correction:** Build a traceable reference inventory from accessible FictionLab source pages and supplied/authorized captures. Map every evidenced section, component, state, and interaction to verified export data/assets. Implement the missing supported content and explicitly document unsupported content. Add browser/DOM-level interaction and visual-regression coverage at desktop and narrow Android sizes where the environment permits. Do not claim parity for inaccessible/unobserved website states.

### R5-ISSUE-007 — Existing R5 isolation tests do not exercise production UI lifecycle or host identity
**Severity:** P1 — regression coverage gap.
**Evidence:**
- `extension/tests/r5-isolation.test.js` tests pure state helpers and blueprint binding with hand-built contexts containing `chatId`; it does not import through `setBlueprint()`, exercise the real host context, switch chats during pending imports, or render the production drawer.
- No R5 test asserts that a failed import leaves metadata and durable state unchanged.
- No R5 test asserts listener count/cleanup across repeated production renders.
**Required correction:** Add production-path tests using controlled host-context fixtures and delayed/failing storage adapters. Cover identity missing/available, partial-commit rollback, import-vs-chat-switch races, stale render suppression, repeated drawer lifecycle, and two-chat view isolation. Tests must assert persisted metadata and rendered output, not only helper return values.

### R5-ISSUE-008 — Documentation and checkpoint claim acceptance beyond the inspected evidence
**Severity:** P1 — release governance/documentation integrity.
**Evidence:**
- `docs/SILLYTAVERN_RUNTIME_PLAN.md:218-260` marks R5 implemented and checks parity, source-tab rendering, lifecycle race safety and local full-suite verification.
- The supplied screenshot demonstrates an import failure in the target Android/SillyTavern environment.
- `docs/PROJECT_CHECKPOINT.md` ends with the earlier R5 scope correction stating R5 remains unimplemented; it has no R5 implementation/acceptance record for the baseline.
- The current R5 assignment requires visual-regression coverage and local verification, but the R5 UI tests are string-level tests and the recorded checkpoint previously says local execution was unavailable.
**Required correction:** After fixes, reconcile README, runtime plan, build plan, and checkpoint. Separate automated Node evidence from host-only Android/SillyTavern evidence. Mark only verified criteria complete. Record exact local commands/results, exact SHA, CI run/job/checkout evidence, and unresolved host-only limitations. Do not retroactively claim local testing from Actions.

### R5-ISSUE-009 — Import identity failure is surfaced as a generic import/storage failure without a recovery path
**Severity:** P2 — poor diagnosability and user recovery.
**Evidence:**
- The screenshots show the same identity error duplicated in Active Scenario Status and an orange import error, without identifying which host identity property is missing or how to recover.
- The error is produced deep in `resolvePlaythroughIdentity()`; the import UI catches it as a generic exception.
**Required correction:** Keep the fail-closed behaviour, but surface a single actionable diagnostic identifying the supported SillyTavern compatibility requirement and whether the chat ID, character/group scope, or durable storage capability is missing. Avoid suggesting that the scenario was imported when the transaction did not commit. Do not expose private chat metadata or storage keys.

## 2. Explicitly not counted as defects

- The chat-change handler already clears `fictionLabScenarioData`; the confirmed race is that an in-flight import can repopulate it after the clear. Do not “fix” this by merely adding another clear.
- The R5 CI run reported for the baseline is not being called failed. The defects are missing production-path coverage and behaviour not asserted by that run.
- No evidence from these screenshots establishes a prompt-budget defect. “Prompt budget: not evaluated yet” is a status display, not proof of a failed budget calculation.
- ICA remains out of scope. Do not add ICA code, research, dependencies, tests, hooks, or acceptance criteria.
- Do not modify SillyTavern core, create a host patch, or claim R4C raw-turn replacement.

## 3. Repair assignment — implement directly on main

**Assignment:** Repair all confirmed R5 issues above end to end. Do not stop after planning or auditing. Continue through production implementation, regression tests, documentation, local Node verification, push to `main`, and exact-SHA GitHub Actions verification. Stop only if inspected host evidence proves a major technical blocker requiring a documented minimal replan.

### Mandatory execution rules

1. Work directly on `main`. Do not create branches or pull requests.
2. Before editing, re-read the live `main` SHA, repository instructions, the exact source locations cited above, and the actual supported SillyTavern context/API contract. Do not rely on this audit as a substitute for fresh source inspection.
3. Resolve stable chat identity from a verified host API/context field. Do not invent identity or weaken fail-closed isolation.
4. Make scenario import atomic across identity, blueprint storage, binding metadata and initial playthrough-state persistence. Preserve old state on every failure.
5. Fence every async import operation with chat identity + epoch/generation ownership; stale work must neither write metadata nor update UI.
6. Make view event registration idempotent and disposable. No listener accumulation or stale tab closures.
7. Consume verified `tabsData` in the view; do not silently replace captured tab content with generic summaries. Treat all imported content as untrusted text.
8. Close the R5A parity evidence gap. Implement supported sections and interactions from an explicit reference inventory; record what cannot be reproduced because the source export lacks data or the website/host is inaccessible.
9. Keep immutable blueprint data separate from per-chat mutable state. No cross-chat leakage, stale async publication, destructive cleanup of shared blueprint assets, or silent data loss.
10. Do not change R5 scope: no ICA, no SillyTavern core changes, no raw-turn mutation, no trusted character-knowledge acquisition.

### Required local Node verification

Local execution is mandatory; GitHub Actions does not substitute for it.

Run from `extension/`:
- `npm ci` (when validating the lockfile/dependency state or after dependency changes).
- Each focused R5 suite independently, including all new identity/import-transaction/lifecycle/tab-data regression files.
- The affected existing runtime-contract, playthrough-state, playthrough-store, drawer/import, and generation integration suites.
- `npm test` for the complete discovered suite.
- `node --check` for every changed/new production JavaScript module and relevant test module.

Record exact commands, Node/npm versions, duration, pass/fail/skip/todo counts, and any environment limitations. Do not report local verification unless the commands were actually executed locally. Fix all failures and rerun the complete required local set.

### Required regression scenarios

- Actual supported SillyTavern context identity shape; missing/blank/throwing identity accessors; character and group scope; chat ID changes.
- Failed identity validation causes zero blueprint binding writes and zero metadata mutation.
- Failure after blueprint storage, after binding metadata mutation, metadata-save rejection, initial state write failure, corrupt state, and revision conflict all preserve the previous usable binding/state.
- Import on chat A delayed at each async boundary while switching to chat B; no writes or UI publication may cross ownership.
- Repeated render, tab clicks, detach, restore, drawer reopen, and chat switching; exactly one handler and no stale tab state.
- Fixture-backed Details/Story/Lore/Settings payload rendering, unknown fields, null/missing tabs, hostile HTML/script text, large content and empty states.
- Two chats sharing one immutable blueprint with independent scenario view and playthrough state.
- Android narrow viewport overflow, touch target, focus and keyboard behaviour; browser visual regression where tooling is available.

### CI and delivery

1. Inspect the final diff for scope drift, identity weakening, partial commits, stale async publication, listener leaks, unsafe rendering, private-data exposure and shared-asset deletion.
2. Update the R5 audit disposition and reconcile README, `docs/SILLYTAVERN_RUNTIME_PLAN.md`, `docs/BUILD_PLAN.md`, and `docs/PROJECT_CHECKPOINT.md`.
3. Push directly to `main`; no branches or PRs.
4. Verify GitHub Actions against the exact resulting SHA. Inspect `head_sha`, logged checkout SHA, every job and step, focused suite output, full-suite totals, syntax output and raw logs. A green summary alone is insufficient.
5. Report local Node evidence separately from Actions evidence. Repeat the full local and exact-SHA CI cycle after any correction.
6. Do not declare R5 accepted until all P0/P1 defects are closed and the target host identity/import path is demonstrated. If live Android/browser verification remains unavailable, state that boundary explicitly and do not claim full visual parity.

**Acceptance result required:** the supplied import scenario can be safely bound and its per-chat state durably initialized in the supported SillyTavern host; import failure is atomic and actionable; switching chats cannot leak or republish scenario data; repeated UI renders do not accumulate handlers; real captured tab data is handled; and the documentation reflects evidence rather than assumptions.
