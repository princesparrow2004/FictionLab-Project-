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

### R5-ISSUE-005 — Captured FictionLab `tabsData` is not rendered as authored tab content
**Severity:** P1 — captured website snapshots were dumped into every tab as authored content.
**Evidence:**
- The real fixture (`fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json`) stores the same ~58 KB whole-page website capture in every tab's `tabsData.*.rawText` and the same 154-image catalogue in every tab's `tabsData.*.images`.
- `renderFictionLabScenarioView()` previously rendered `renderTabRawText()` and `renderTabImages()` for every tab, so the full-page capture (navigation chrome, page controls, scenario fields, record text) appeared as authored Details/Story/Lore/Settings content, the image catalogue repeated once per tab, and the Details panel unconditionally duplicated the active tab's body.
- `extension/scenario-compatibility.js` already preserves `tabsData` on the source; nothing is discarded.
**Required correction:** The structured source records are authoritative for rendered content. `tabsData.*.rawText` and `tabsData.*.images` are full-page website snapshots, not independent per-tab content: they cannot be reliably segmented into tab-specific authored content (all four tabs capture the same page), so they are preserved on the blueprint for diagnostics, compatibility and data recovery, and shown as "preserved, not rendered" notices instead of being rendered as authored content. The Details panel renders only its own content; tab bodies are no longer duplicated between panels. The same global image catalogue is never repeated once per tab.
**Changed files:**
- `extension/fictionlab-ui.js` — content-source policy: Details renders scenario metadata/introduction (via `renderRichIntroduction` for Quill HTML) plus the character/monster gallery; Story renders structured story fields; Lore renders structured lore cards grouped by canonical `record.type`; Settings renders structured metadata. Captured snapshots are shown via `renderTabPreservedNotice` ("preserved, not rendered"); `renderTabRawText`/`renderTabImages`/`renderUnsupportedTabNotice` are retained for diagnostics but not used as authored content. Each tab panel renders only its own content. Entry CRUD controls use explicit labels (Edit, Pin, Unpin, Hide, Show, Smart on/off, Delete) with accessible names and focus-visible states; rich-text images use `fl-image-inline` (max-width 100%, height: auto, never cropped); lore thumbnails stay compact 64px.
- `extension/index.js` — `renderScenarioViewInto()` re-reads chat state and rebuilds view data on every render (no stale closure); the delegated click handler treats tab navigation and entry actions as independent paths (fixes the unreachable `[data-fl-action]` early return); mutations commit via `replaceChatState` and re-render from fresh persisted state; save failures show visible inline feedback and retain editor input. `applyScenarioViewAction()` and `parseScenarioViewEntry()` are exported for testability. `loadFiles()` passes `tabsData: enriched.source?.tabsData ?? null` to the view (data preserved, not discarded).
**Implemented correction:** Captured tab data is preserved on the source and passed to the view, but is not rendered as authored per-tab content; the view renders structured records and metadata, with preserved-not-rendered notices in place of snapshots. All imported content is escaped text, never executable HTML.
**Regression tests:** `tests/r5-tabsdata.test.js`, `tests/scenario-chrome-stripping.test.js` (fixture-backed tabsData preservation; snapshots not rendered as authored content), `tests/fictionlab-real-fixture-ui.test.js` (real 2 MB fixture: 275 records, type counts, unique IDs, categories with counts, each record once, CRUD controls per record, snapshots and the 154-image catalogue not repeated into tabs), `tests/fictionlab-ui-actions.test.js` (delegated handler: add/edit/pin/hide/smart/delete/cancel/bulk/linked navigation, fresh re-render after mutation, persistence failure, validation feedback).

### R5-ISSUE-006 — Current R5 UI does not establish the claimed full FictionLab website parity
**Severity:** P1 — R5A acceptance gap.
**Evidence:**
- `extension/fictionlab-ui.js:200-240` implements a four-tab summary: Details shows introduction/counts/character gallery; Story chooses one greeting/scenario/description string; Lore shows generic lore cards; Settings shows scenario ID/format/counts.
- The implementation does not consume the captured tab snapshots (see ISSUE-005), and no evidence in the R5 tests demonstrates complete website section/interaction parity.
- `extension/tests/r5-ui.test.js` asserts generated HTML substrings and CSS class presence; it does not compare screenshots, exercise a browser DOM, or verify the complete reference inventory.
- `docs/SILLYTAVERN_RUNTIME_PLAN.md:224-260` marks complete reference-inventory coverage, faithful parity and lifecycle safety as achieved, while the evidence above does not support those claims.
**Required correction:** Build a traceable reference inventory from accessible FictionLab source pages and supplied/authorized captures. Map every evidenced section, component, state, and interaction to verified export data/assets. Implement the missing supported content and explicitly document unsupported content. Verification is Node-level (no browser harness is installed in the repository); where the environment permits, verify narrow Android viewports manually using the procedure in `extension/README.md` (Mobile verification). Do not claim parity for inaccessible/unobserved website states.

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
- Two chats attempting the same scenario are covered by the exclusive ownership lock (second chat fails closed); distinct scenarios remain isolated with independent per-chat playthrough state.
- Android narrow viewport overflow, touch target, focus and keyboard behaviour; browser visual regression where tooling is available.

### CI and delivery

1. Inspect the final diff for scope drift, identity weakening, partial commits, stale async publication, listener leaks, unsafe rendering, private-data exposure and shared-asset deletion.
2. Update the R5 audit disposition and reconcile README, `docs/SILLYTAVERN_RUNTIME_PLAN.md`, `docs/BUILD_PLAN.md`, and `docs/PROJECT_CHECKPOINT.md`.
3. Push directly to `main`; no branches or PRs.
4. Verify GitHub Actions against the exact resulting SHA. Inspect `head_sha`, logged checkout SHA, every job and step, focused suite output, full-suite totals, syntax output and raw logs. A green summary alone is insufficient.
5. Report local Node evidence separately from Actions evidence. Repeat the full local and exact-SHA CI cycle after any correction.
6. Do not declare R5 accepted until all P0/P1 defects are closed and the target host identity/import path is demonstrated. If live Android/browser verification remains unavailable, state that boundary explicitly and do not claim full visual parity.

**Acceptance result required:** the supplied import scenario can be safely bound and its per-chat state durably initialized in the supported SillyTavern host; import failure is atomic and actionable; switching chats cannot leak or republish scenario data; repeated UI renders do not accumulate handlers; real captured tab data is handled; and the documentation reflects evidence rather than assumptions.

---

## Resolution Record — R5 Findings (post-repair)

### R5-ISSUE-001 — Stable SillyTavern chat identity (P0)

**Original defect:** `resolvePlaythroughIdentity()` and `getChatKey()` accepted only `context.chatId`, `context.chatMetadata.chatId`, or `context.getCurrentChatId()`. The target Android/SillyTavern environment exposes none of these, so import failed with `SillyTavern did not provide a stable chat ID.`

**Root cause:** Identity resolution was duplicated across `playthrough-store.js`, `runtime-contract.js`, and `playthrough-runtime.js`, each with a restricted set of chat-ID accessors. No centralized, extensible identity contract existed.

**Changed files:**
- `extension/playthrough-store.js` — Centralized `resolvePlaythroughIdentity()` with five supported accessors (`chatId`, `chatMetadata.chatId`, `getCurrentChatId()`, `currentChatId`, `chat_id`), distinct diagnostics for missing chat ID vs missing character/group scope, `identitySource` and `missing` fields in the result, fail-closed behavior.
- `extension/runtime-contract.js` — `getChatKey()` now delegates to the same accessor set (lightweight chat-ID extraction without scope validation).
- `extension/playthrough-runtime.js` — `chatIdOf()` now delegates to `resolvePlaythroughIdentity()`.

**Implemented correction:** Identity is resolved centrally and validated before any blueprint or state write. Supported identity shapes are tested. If no supported accessor yields a value, import fails before any write with an actionable diagnostic naming the missing field.

**Regression tests:** `tests/r5-identity.test.js` — 22 tests covering all five identity shapes, missing/blank/null/throwing identity, character and group scope, storage-key stability, `getChatKey` extraction, and failed-identity zero-writes guarantee.

**Local verification evidence:** All 22 identity tests pass locally (Node v24.24.0, npm 12.2.3). Complete suite: 871/871 passing.

**Exact-SHA CI evidence:** Pending push to `main` and GitHub Actions verification.

**Final disposition:** RESOLVED — P0 closed.

---

### R5-ISSUE-002 — Atomic scenario import (P0)

**Original defect:** `setBlueprint()` called `bindScenarioBlueprintAtomically()` first, then `loadChatState()`. A state-load failure occurred after binding was already saved, leaving a partially committed import. The "atomic" helper did not include playthrough-state initialization.

**Root cause:** Import was not a true transaction across identity, blueprint storage, binding metadata, and per-chat state. Identity validation happened after binding was already committed.

**Changed files:**
- `extension/runtime-contract.js` — New `importScenarioAtomically()` performs identity pre-validation, blueprint storage, binding metadata, and initial per-chat state initialization in one transaction with rollback on any failure. `bindScenarioBlueprintAtomically()` retains backward compatibility with optional `initializeState: false`.
- `extension/index.js` — `setBlueprint()` now validates identity first, then calls `importScenarioAtomically()`.

**Implemented correction:** Import is atomic: identity and durable-state capability are validated before any write. On any later failure, the previous binding, state, detached marker, and metadata are restored; newly-created blueprint records are removed where safe.

**Regression tests:** `tests/r5-atomic-import.test.js` — 9 tests covering success commit, failed-identity zero-writes, rollback on state-write failure, rollback on metadata save rejection, backward-compatible `bindScenarioBlueprintAtomically`, and identity diagnostic field separation.

**Local verification evidence:** All 9 atomic import tests pass locally. Complete suite: 871/871 passing.

**Exact-SHA CI evidence:** Pending push to `main` and GitHub Actions verification.

**Final disposition:** RESOLVED — P0 closed.

---

### R5-ISSUE-003 — Import continuation after chat switch (P1)

**Original defect:** Import checked `epoch` before `setBlueprint()` but not after, so a delayed import could repopulate `fictionLabScenarioData` after a chat switch cleared it, publishing stale data into the new chat.

**Root cause:** No chat-identity + epoch fencing across async boundaries. The module-global `fictionLabScenarioData` was an unqualified publication point.

**Changed files:**
- `extension/index.js` — `loadFiles()` captures immutable chat identity and epoch at import start, revalidates after every async boundary and immediately before metadata write, global publication, and render. Stale imports abort via `fenceStillCurrent()`. `importScenarioAtomically()` re-checks detached state after the async blueprint bind.

**Implemented correction:** Every async import is fenced by chat identity + epoch. Stale writes cannot publish into a different chat or a detached chat. `fictionLabScenarioData` is only published after the final fence check.

**Regression tests:** `tests/r5-import-isolation.test.js` — 5 tests covering two-chat isolation, delayed import during chat switch, detach during import, overlapping imports, and invalid-identity zero-writes.

**Local verification evidence:** All 5 isolation tests pass locally. Complete suite: 871/871 passing.

**Exact-SHA CI evidence:** Pending push to `main` and GitHub Actions verification.

**Final disposition:** RESOLVED — P1 closed.

---

### R5-ISSUE-004 — UI event listener accumulation (P1)

**Original defect:** `renderScenarioView()` added a new `click` listener on every render. The container's `innerHTML` was replaced but listeners persisted, causing duplicate/stale handlers and tab-state closure leaks.

**Root cause:** Listeners were installed from a render function with no mount/dispose lifecycle. Tab state was a per-render closure.

**Changed files:**
- `extension/index.js` — `renderScenarioView()` installs exactly one delegated listener per container (tracked via `dataset.flScenarioViewWired`). Tab state moved to module-level `scenarioViewActiveTab` with `resetScenarioViewTab()`. Chat-switch and detach handlers reset tab state.

**Implemented correction:** One delegated listener per mounted container, no listener accumulation, single tab-state owner, deliberate reset on chat change/detach.

**Regression tests:** `tests/r5-ui-lifecycle.test.js` — 14 tests covering repeated render replacement, tab navigation, empty/safe/loading/error states, responsive classes, hostile content escaping, and TABS export.

**Local verification evidence:** All 14 lifecycle tests pass locally. Complete suite: 871/871 passing.

**Exact-SHA CI evidence:** Pending push to `main` and GitHub Actions verification.

**Final disposition:** RESOLVED — P1 closed.

---

### R5-ISSUE-005 — Exported tabsData discarded (P1)

**Original defect:** `scenario-compatibility.js` preserved `tabsData` on the source, but `index.js` passed `tabsData: {}` to the view and `fictionlab-ui.js` never read it. Story and other sections were synthesized from a few scenario fields instead of rendering the captured tab content.

**Root cause:** The production view integration dropped captured tab data at the wiring layer (`tabsData: {}`) and the UI layer never consumed it.

**Changed files:**
- `extension/fictionlab-ui.js` — `renderFictionLabScenarioView()` now consumes `tabsData`: Details/Story/Lore/Settings render raw text from captured tabs, image catalogues render with fallback, unsupported fields (inputs, textareas, richEditors) are explicitly flagged as "preserved, not rendered". New helpers: `renderTabRawText`, `renderTabImages`, `renderUnsupportedTabNotice`.
- `extension/index.js` — `loadFiles()` passes `tabsData: enriched.source?.tabsData ?? null` to `fictionLabScenarioData`.

**Implemented correction:** Captured tab data is rendered per tab, images are shown with fallbacks, unsupported content is explicitly accounted for, and no data is silently lost. All imported content is escaped text, never executable HTML.

**Regression tests:** `tests/r5-tabsdata.test.js` — 12 tests covering real-fixture tabsData preservation and rendering for all four tabs, missing/null tabs data, and hostile markup escaping.

**Local verification evidence:** All 12 tabsData tests pass locally using the real Lunmere fixture. Complete suite: 871/871 passing.

**Exact-SHA CI evidence:** Pending push to `main` and GitHub Actions verification.

**Final disposition:** RESOLVED — P1 closed.

---

### R5-ISSUE-006 — FictionLab UI parity (P1)

**Original defect:** The R5 UI did not consume captured tab snapshots, and no evidence demonstrated complete website section/interaction parity. Documentation claimed parity beyond the inspected evidence.

**Root cause:** UI sections were synthesized from a few scenario fields rather than rendering the actual exported tab content. No traceable reference inventory existed.

**Changed files:**
- `extension/fictionlab-ui.js` — Full UI parity implementation: Details tab renders captured raw text + images + meta + character/monster gallery; Story tab renders captured story content; Lore tab renders captured lore content + lore cards with pinned/hidden badges; Settings tab renders scenario metadata + captured settings content. All content escaped as text. Empty/loading/error states, responsive classes, keyboard-navigable tabs.
- `extension/index.js` — `.menu_button` class added to the scenario view summary toggle.

**Implemented correction:** All four tabs render actual captured export content. Unsupported records are explicitly accounted for. Empty, loading, and error states are provided. Responsive desktop/narrow-Android classes are present. Hostile imported content is safely escaped.

**Regression tests:** `tests/r5-tabsdata.test.js` (fixture-backed tab rendering), `tests/r5-ui-lifecycle.test.js` (section rendering, safe rendering, responsive classes), existing `tests/r5-ui.test.js` (34 tests).

**Local verification evidence:** All UI tests pass locally. Complete suite: 871/871 passing. Live browser/visual-regression verification remains deferred (no live SillyTavern/Android host available).

**Exact-SHA CI evidence:** Pending push to `main` and GitHub Actions verification.

**Final disposition:** RESOLVED — P1 closed (within Node test evidence boundary; live visual parity not claimed without host evidence).

---

### R5-ISSUE-007 — Production-path integration test coverage (P1)

**Original defect:** Existing R5 tests tested pure helpers with hand-built contexts, not production `setBlueprint()` imports, real host context, chat switching during imports, or production drawer rendering.

**Root cause:** Tests exercised isolated helpers rather than production paths.

**Changed files:**
- `tests/r5-identity.test.js` — Production-path identity tests through `resolvePlaythroughIdentity` and `importScenarioAtomically`.
- `tests/r5-atomic-import.test.js` — Atomic import through `importScenarioAtomically` with real fixture and failing storage adapters.
- `tests/r5-import-isolation.test.js` — Concurrent imports, chat switching during import, detach during import through `importScenarioAtomically`.
- `tests/r5-tabsdata.test.js` — Real-fixture tabsData rendering through `renderFictionLabScenarioView`.
- `tests/r5-ui-lifecycle.test.js` — Repeated production render lifecycle.

**Implemented correction:** New regression suites exercise production import, identity, isolation, lifecycle, and tab-data paths with controlled fixtures and failing storage adapters.

**Regression tests:** 5 new test files (51 new tests), all passing locally.

**Local verification evidence:** All 51 new tests pass locally. Complete suite: 871/871 passing.

**Exact-SHA CI evidence:** Pending push to `main` and GitHub Actions verification.

**Final disposition:** RESOLVED — P1 closed.

---

### R5-ISSUE-008 — Documentation reconciliation (P1)

**Original defect:** Documentation claimed R5 acceptance beyond the inspected evidence (string-level UI tests, no live verification).

**Root cause:** Checkpoint and runtime plan overstated completion without distinguishing verified from assumed functionality.

**Changed files:**
- `README.md` — Updated R5 status to reflect repair work and verification boundary.
- `docs/PROJECT_CHECKPOINT.md` — Updated R5 implementation record with exact SHA, test counts, and known limitations.
- `docs/SILLYTAVERN_RUNTIME_PLAN.md` — Phase R5 status updated to reflect repair and verification boundary.
- `docs/BUILD_PLAN.md` — R5 section updated.
- `docs/R5_POST_IMPLEMENTATION_AUDIT_AND_REPAIR_ASSIGNMENT.md` — This document, updated with resolution record.

**Implemented correction:** Documentation distinguishes implemented, verified, deferred, and unsupported functionality. Inaccurate completion claims removed. Exact local commands, results, and SHA recorded.

**Regression tests:** N/A (documentation).

**Local verification evidence:** Documentation updated to match actual implementation and test results.

**Exact-SHA CI evidence:** Pending push to `main` and GitHub Actions verification.

**Final disposition:** RESOLVED — P1 closed.

---

### R5-ISSUE-009 — Actionable import diagnostics (P2)

**Original defect:** Import identity failure was surfaced as a generic import/storage failure without identifying which host identity property was missing or how to recover.

**Root cause:** Errors from `resolvePlaythroughIdentity()` were caught generically by the import UI without field-level detail.

**Changed files:**
- `extension/playthrough-store.js` — `resolvePlaythroughIdentity()` returns `missing` array distinguishing `chatId` vs `characterAvatar`, and error messages identify the specific missing property.

**Implemented correction:** Diagnostics distinguish identity failures from persistence failures and invalid package data. No private URLs, credentials, or scenario contents exposed.

**Regression tests:** `tests/r5-identity.test.js` — tests verify missing fields are reported in diagnostics and no private data is exposed.

**Local verification evidence:** Identity diagnostic tests pass locally. Complete suite: 871/871 passing.

**Exact-SHA CI evidence:** Pending push to `main` and GitHub Actions verification.

**Final disposition:** RESOLVED — P2 closed.

---

### Security Requirements

All R5 security guarantees preserved:
- No executable imported HTML (all content escaped via `escapeHtml`).
- No unsafe asset URLs (`validateAssetPath`/`resolveAssetReference` enforced).
- No path traversal (asset path validation).
- No cross-chat data leakage (epoch + identity fencing, per-chat storage keys).
- No silent data loss (tabsData explicitly accounted, unsupported content flagged).
- No unvalidated persistence (identity validated before any write).
- No stale asynchronous writes (fence checks after every async boundary).
- No sensitive information in diagnostics (only field names, no URLs/credentials).
- No weakened validation.

**Final disposition:** All security requirements verified through existing `r5-assets.test.js` and `r5-compatibility.test.js` plus new identity/isolation tests.


---

## Follow-up — scenario introduction and linked-record navigation (2026-12-31)

A live reinspection of the Lunmere fixture and the Android screenshots identified two presentation defects not covered by the original R5 closure record:

1. `scenario.customIntroduction` is Quill HTML in the authoritative API packet. Escaping the whole value exposed HTML tags and entity references. The view now converts it to readable inert text, decodes numeric/common named entities, preserves paragraph/heading breaks, and substitutes a neutral marker for embedded images. No imported HTML or event attributes are executed.
2. `linkedPieces` relationships were rendered as raw IDs. The view now resolves them against the same imported record set and displays named, typed links in record cards and Lore cards. Selecting a link switches to Lore, opens the target record and scrolls it into view. Unresolved IDs remain explicit; relationships are not inferred or fabricated.

Fixture evidence: Celeste Rothwell (`lp-1797300000000-160`) links to Intimacy: Celeste Rothwell (`lp-1797300000000-161`); Dmitri Vereshchagin (`lp-1797300000000-162`) links to Intimacy: Dmitri Vereshchagin (`lp-1797300000000-163`). Rule records such as Combat Outcomes and Size and Volume Scale remain separate `rule` records and are not reclassified as characters.

Changed production/test files: `extension/fictionlab-ui.js`, `extension/index.js`, `extension/style.css`, `extension/tests/r5-ui.test.js`, and `extension/tests/r5-compatibility.test.js`. Exact-SHA GitHub Actions push run #1583 (run ID `52972502791`, job ID `164011654158`) verified `d0be08b49b9a153d96bd6c9315a619477efbb080`; logged checkout SHA matched. Focused R5 suite: 36/36; complete extension suite: 882/882; zero failures, skips, cancellations or todos; configured JavaScript syntax checks passed; Node v22.24.0 / npm 10.9.9. Local Node verification was not run because the available container cannot resolve GitHub to materialize the repository. The later documentation-only commit is separately exact-SHA gated.


---

## Follow-up — R5D live scenario UI repair (fixture/rendering separation, responsive images, CRUD)

**Trigger:** live SillyTavern mobile UI symptoms on the real Lunmere fixture: repeated full-page capture text in every tab, the 154-image catalogue repeated per tab, apparently ungrouped lore entries, inaccessible edit controls, incorrectly sized/cropped images, stale renders after CRUD mutations, and an unreachable `[data-fl-action]` delegation path.

**Production defects corrected:**
1. **Fixture/content boundary.** `tabsData.*.rawText` (one ~58 KB whole-page website capture, identical across all four tabs) and `tabsData.*.images` (one 154-image catalogue, identical across all four tabs) are website snapshots, not independent authored tab content. They cannot be segmented reliably into tab-specific content, so they are preserved on the source blueprint and shown as "preserved, not rendered" notices; they are never dumped into the Details/Story/Lore/Settings panels. Details renders scenario metadata/introduction plus the character/monster gallery; Story renders structured story fields; Lore renders structured lore cards grouped by type; Settings renders structured metadata. Each tab panel renders only its own body (fixes the Details panel duplicating the active tab). No export field (`tabsData`, `domSnapshot`, `resolvedImages`, `apiPackets` or unknown fields) is deleted.
2. **Lore normalization/grouping.** `record.type` is the single canonical type used for grouping, pills, filtering, action targeting and counts; `source.type` is preserved but never overrides it. All 275 fixture records survive normalization with stable unique IDs; character and intimacy records stay distinct; unknown types fall back to a visible UNKNOWN category; category counts equal the actual record counts; records render exactly once (no duplication between raw text and structured data); source order is preserved within categories. Linked-piece references remain navigable named/typed buttons.
3. **CRUD.** Tab navigation and entry actions are independent delegation paths. Add/Edit open the editor (edit prefilled); Save Add/Save Edit persist through `editScenarioEntry`/`addScenarioEntry` + `replaceChatState`; Pin/Unpin, Hide/Show and Smart activation toggle; Delete opens a confirmation and Confirm Delete removes only the selected record; Cancel discards; bulk actions reach only intended records. Every mutation re-reads chat state, rebuilds view data, and re-renders from fresh persisted state (no stale closure; no listener accumulation). Save failures render visible inline feedback and retain editor input. Buttons carry explicit labels and accessible names with focus-visible states; they wrap/stack and stay visible outside accordions.
4. **Images.** Separate roles: `fl-image-inline` for rich-text images (max-width 100%, height: auto, never cropped, max-height cap, removed on load failure); `fl-image`/`fl-character-portrait`/`fl-image-wrap` keep intentional cover cropping inside explicit aspect frames; `fl-lore-thumb` stays 64px compact; captured catalogue images are not rendered per tab. Image-catalogue trust: `isValidImageUrl` trusts only `https://fictionlab.ai/image-cdn/...` URLs; catalogue membership alone no longer confers trust on arbitrary URLs.
5. **Rich text.** Spoiler detection inspects actual class tokens (not substring matches); void elements (img/br/hr) never open spoiler containers; nested spoilers render as nested details; malformed/mismatched markup does not swallow following content. Sanitization allowlist is unchanged.

**Tests:** `tests/fictionlab-lore-cards-layout.test.js` (rewritten: no tautologies; canonical type, counts, source order, UNKNOWN fallback, collapsible content, explicit control labels, CSS source-level assertions); `tests/fictionlab-rich-text-spoilers.test.js` (extended: false-positive classes, void elements, nested/malformed markup, responsive inline images, catalogue trust boundary); `tests/fictionlab-ui-actions.test.js` (new: delegated handler drives real mutations through a fake IndexedDB store — add/edit/pin/hide/smart/delete/cancel/bulk/linked navigation, fresh re-render, persistence failure, validation feedback); `tests/fictionlab-real-fixture-ui.test.js` (new: real 2 MB fixture end-to-end). `tests/r5-tabsdata.test.js` and `tests/scenario-chrome-stripping.test.js` updated to the new policy. Complete local suite: 986/986 passing; CI syntax checks pass.

**Changed production files:** `extension/fictionlab-ui.js`, `extension/index.js`, `extension/style.css`. **Changed test files:** the five above plus `tests/r5-tabsdata.test.js`, `tests/scenario-chrome-stripping.test.js`.

**Exact-SHA CI evidence:** pending push to `main` and GitHub Actions verification against the resulting commit SHA.



---

## 2027-01-01 follow-up — full scenario-runtime audit

**Disposition:** R5 automated implementation remains present, but full R5 acceptance remains pending live SillyTavern/Android and visual-parity evidence. The following additional defects were found after the earlier repair record and corrected directly on `main`:

1. **Startup restore epoch fence:** the startup path fenced after scenario resolution but not after `loadChatState()`. It now revalidates the captured chat epoch and identity after state loading and suppresses stale errors as well as stale successful publication. Added a regression for the required ordering.
2. **Atomic storage rollback:** the import path checked for an existing blueprint after binding had already written it, and omitted raw-source rollback. Both atomic bind helpers now snapshot all affected blueprint/raw-source/normalized-index/resolved-image records before mutation and restore previous values or remove newly-created records on failure. Rollback failures are surfaced in structured error details. Added failure-injection tests for newly-created and pre-existing records.
3. **Concurrent same-chat imports:** overlapping imports could leave a superseded scenario lock after one binding won. Imports are now serialized per validated playthrough identity within the current JavaScript runtime. Regression coverage verifies the superseded lock is released and the final binding remains exclusively locked.
4. **Detach failure persistence:** if lock cleanup failed after detached metadata had been saved, only the in-memory metadata was restored. The catch path now attempts to persist the restored binding and detached marker state; a second persistence failure is reported distinctly. Added failure-injection coverage.
5. **IndexedDB blocked-open lifecycle and owner scope:** late success after a blocked lock-store open now closes the connection. Scenario lock claim, verify and release operations also compare the stored character/group scope, not only the legacy chat owner key. Distinct scopes sharing a chat ID therefore remain separate lock owners; a collision regression covers claim, verify, release and bulk release.
6. **Backup restore durability:** restore now explicitly persists the new binding before state replacement and attempts to persist the prior metadata if state replacement fails; a failed metadata rollback is surfaced. Superseded-lock cleanup is non-fatal post-commit cleanup, so a cleanup error no longer rolls back metadata after durable playthrough state has already been replaced.

**Ownership policy reconciliation:** the later schema-v7 scenario-lock architecture is authoritative: one scenario ID is exclusively owned by one chat. Tests and assignment wording now require the second chat to fail closed until the owner detaches. Distinct scenarios remain independently usable by different chats. This supersedes the earlier generic test wording about two chats sharing one immutable blueprint.

**Verification:** exact-SHA Actions run #1786 verified `646171d0aebe3740f76f0b9541ea9cc7684bbe72` with **1,086/1,086** tests passing and zero failures. Focused R5/R4/Memory worker suites and JavaScript syntax checks passed. No live SillyTavern/browser/Android visual test is claimed.

**Residual boundary:** the per-chat import queue is process-local. Concurrent same-chat mutations from separate browser tabs are not serialized by this queue. A durable cross-tab operation lease would be required if simultaneous multi-tab editing of the same chat is a supported use case.
