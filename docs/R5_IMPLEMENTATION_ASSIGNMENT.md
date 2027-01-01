# R5 Implementation Assignment — Nemotron 3.5 Super / OpenCode

**Status:** Authorized; implement directly on `main`.
**Selected build agent:** Nemotron 3.5 Super running inside OpenCode.
**Starting baseline:** Re-read current `main` before editing.
**Authoritative plans:** `docs/SILLYTAVERN_RUNTIME_PLAN.md` Phase R5 and `docs/BUILD_PLAN.md` Phase R5.

## Assignment

Implement Phase R5 end to end. Do not stop after auditing or planning. Continue through production code, new regression tests, docs, local verification, push to `main`, and exact-SHA GitHub Actions verification. Stop only if a major technical hurdle makes the authorized design unsafe or impossible; document evidence and a minimal replan in that case.

Work directly on `main`; do not create branches or pull requests. Do not modify SillyTavern core or add a companion patch. Do not switch model/agent without project-owner authorization.

## Non-negotiable boundaries

1. R4C raw-turn replacement remains deferred and fail-closed. Do not mutate canonical/raw chat turns or claim request/provider isolation.
2. Trusted character `knows` acquisition remains fail-closed and out of scope.
3. R5 must not depend on R4C or R4B conversation-memory prompt injection. Do not silently fold unrelated R4B work into R5.
4. **ICA is explicitly out of scope for R5. Do not research, integrate, adapt, test, depend on, or add optional ICA hooks or acceptance criteria.** R5 must work without ICA and must not introduce ICA-specific abstractions. Any future ICA work requires a separate project-owner authorization and phase.
5. Keep the scenario blueprint immutable. Mutable progression uses existing validated per-chat state APIs only.
6. Preserve unknown source fields and assets. Never guess schema semantics, filenames, portrait identities, aliases, or missing fields.
7. No unsafe HTML insertion, untrusted remote asset fetches, credential logging, cross-chat leakage, silent data drops, or destructive asset ownership changes.
8. Add dependencies only with evidence of necessity, licence, maintenance, compatibility and runtime impact.

## Required preflight audit

Before coding, inspect current `main` and live source, not this assignment's baseline alone. Read repository instructions if present, build/runtime plans, checkpoint, package manifest, CI workflow, drawer lifecycle, CSS, settings, blueprint loading, playthrough-state APIs, identity/CAS fences, canonical package asset references and current tests. Trace current behaviour end to end and identify existing controls to reuse rather than duplicate. Confirm `extension/package.json` test discovery (`node --test`) and ensure all new tests are discovered by `npm test`.

## Implementation sequence

### R5A — FictionLab website UI parity and scenario experience

**Visual/interaction target:** Recreate the complete user-visible FictionLab scenario interface as a faithful 1:1 experience inside the SillyTavern extension, using the user's supplied screenshots and a verified inventory of the accessible FictionLab website UI as the reference. A generic dashboard, JSON/details browser, or approximate themed substitute does not satisfy R5A.

- Before implementation, inspect accessible FictionLab scenario pages and record a reference inventory: page/section hierarchy, typography, colours, spacing, decorative elements, responsive breakpoints, image treatment, character/portrait galleries, rarity/group sections, maps, navigation, controls, empty/loading/error states and observable interactions. Capture reference screenshots at representative desktop and narrow Android viewport sizes where access is available. Do not infer unseen pages or states from the supplied screenshots.
- Reproduce the complete user-visible scenario presentation, including layout, styling, visual hierarchy, section ordering, maps/illustrations, character cards and galleries, labels, badges, navigation and interaction behaviour wherever the authorized scenario export supplies the required data/assets. Preserve responsive behaviour and visual identity rather than replacing it with SillyTavern's generic form styling.
- Build it within the existing extension drawer/mount lifecycle. Reuse host infrastructure without letting host styling or navigation materially alter the FictionLab presentation. Avoid a second competing navigation shell.
- Bind every rendered section to verified canonical source fields and explicit asset references. Keep immutable blueprint/source data separate from mutable per-chat playthrough state; visibly distinguish read-only source content from editable state.
- Preserve unknown fields and unsupported records in the package. Never fabricate content, field semantics, character associations, map markers or visual assets. Show an explicit compatibility warning for data the runtime cannot interpret instead of silently omitting it.
- Route state edits through existing validation, identity, revision/CAS and persistence APIs. Never mutate blueprint objects.
- Reuse existing lore-mode, budget, date and scan-depth controls without duplicating or changing their semantics; integrate them into the matching presentation rather than creating conflicting controls.
- Handle loading, empty, malformed, partial, large and unavailable data without blocking generation. Make repeated mount/unmount, drawer reopen and rapid chat switching safe: no duplicate listeners, stale async publication or retained previous-chat data.
- Provide deterministic visual-regression coverage for representative reference pages and responsive viewports. Document differences that cannot be reproduced because authorized exports lack source data/assets or the website reference is inaccessible.

**Parity acceptance:** every reference page/section/state in the captured inventory has a corresponding implementation and test or documented host-only validation. Screenshot comparisons at agreed viewport sizes must demonstrate faithful layout, typography, colour, spacing, imagery and responsive behaviour. A record-list/JSON viewer alone is an automatic failure.

### R5B — Explicit asset and portrait mapping

- Resolve assets only through canonical manifest/source references and validated relative paths. No filename guessing, directory scans, display-name matching, remote fetches or data-URL execution.
- Reject absolute paths, traversal (including encoded and mixed-separator forms), unsafe URL schemes, MIME/type mismatches, oversized/corrupt files, duplicate IDs and ambiguous mappings.
- Render imported strings as text, never executable HTML. Validate every URL before use.
- Missing/invalid/deleted/ambiguous assets get deterministic placeholders and actionable diagnostics; generation continues.
- Keep package assets immutable. Define cache/copy ownership, invalidation, backup, restore and deletion semantics without introducing an external portrait manager integration.

## Required new regression tests

Add focused `node:test` files using repository conventions, e.g. `extension/tests/r5-dashboard.test.js` and `r5-assets.test.js`. Tests must assert observable behaviour and non-mutation/isolation invariants, not merely mock call counts.

**UI parity/visual regression:** create a traceable inventory of every reference page, section, component, state and interaction; assert implementation coverage; compare screenshots at representative desktop and narrow Android viewport sizes; verify typography, colours, spacing, section ordering, image aspect/cropping, map/illustration placement, portrait galleries, long content, navigation, loading/empty/error states and host-theme isolation.

**Scenario compatibility/data integrity:** use multiple real authorized scenario fixtures of differing complexity; account for every source field, record and declared asset as rendered, preserved-but-unsupported, or explicitly rejected with a reason; cover no blueprint, malformed blueprint, missing optional/null fields, unknown future fields, empty/large collections, duplicate IDs, deterministic ordering, search/filter boundaries, no-result/error states, source checksum preservation and no mutation of blueprint/unknown fields.

**State/isolation/concurrency:** two chats attempting the same scenario (the second must fail closed until the owner detaches); two chats using distinct scenarios with independent state; branch/duplicate clean-start semantics; delayed reads/writes after chat switch; stale revision/CAS conflicts; reset/restore; invalid values; no cross-chat or blueprint mutation.

**Lifecycle:** repeated mount/unmount/reopen; missing host elements; duplicate listeners; delayed async work after switch; disposal while work is pending.

**Asset/security:** valid explicit reference; missing/ambiguous/duplicate references; encoded/double-encoded/mixed-separator traversal; absolute paths; unsafe schemes; remote URLs; MIME mismatch; oversized/corrupt images; hostile markup/script strings remain inert; no secrets/private metadata in diagnostics.

**Accessibility/responsiveness:** semantic labels, keyboard/focus order, visible focus, theme/contrast tokens, narrow viewport overflow and usable touch targets. Document what requires a real host/device.

Update `.github/workflows/extension-tests.yml` to run every new focused R5 suite explicitly before `npm test`. Ensure full `node --test` discovery includes every new test. Add syntax checks for new production modules.

## Verification and delivery

1. Run relevant focused tests locally throughout implementation.
2. Run `npm ci` if dependency/lockfile changes require a clean install; do not change dependencies without justification.
3. Run all focused R5 tests, affected existing integration suites, full `npm test`, and configured syntax checks locally. Record exact commands, counts, failures/skips/todos and runtime.
4. Inspect final diff for scope drift, unsafe DOM/URL handling, state/branch races, listener leaks, silent data loss and asset ownership/privacy regressions.
5. Update runtime plan, build plan, checkpoint and README. Mark only implemented/tested items complete.
6. Push implementation, tests, workflow and docs directly to `main`. No branch or PR.
7. Inspect GitHub Actions for the exact resulting SHA: confirm `head_sha`, logged checkout SHA, every job/step, focused results, full-suite totals, syntax checks and zero unexpected skips/cancellations. A green summary alone is insufficient.
8. Fix failures and repeat the complete local + exact-SHA CI cycle on the new SHA. Previous-run evidence does not transfer.
9. Report final SHA, files changed, local results, exact CI run/link and R5A/R5B dispositions and limitations.

**Acceptance:** R5 is not complete merely because the dashboard renders. R5A and R5B must both be implemented and tested. There is no R5C and no ICA acceptance gate.
