# R5 Implementation Assignment — Nemotron 3.5 Super / OpenCode

**Status:** Authorized; implement directly on `main`.
**Selected build agent:** Nemotron 3.5 Super running inside OpenCode.
**Starting baseline:** `58ea0f179ff932658c843ac2db52ff1c1f70fd82`; re-read current `main` before editing.
**Authoritative plans:** `docs/SILLYTAVERN_RUNTIME_PLAN.md` Phase R5 and `docs/BUILD_PLAN.md` Phase R5.

## Assignment

Implement Phase R5 end to end. Do not stop after auditing or planning. Continue through production code, new regression tests, docs, local verification, push to `main`, and exact-SHA GitHub Actions verification. Stop only if a major technical hurdle makes the authorized design unsafe or impossible; document evidence and a minimal replan in that case.

Work directly on `main`; do not create branches or pull requests. Do not modify SillyTavern core or add a companion patch. Do not switch model/agent without project-owner authorization.

## Non-negotiable boundaries

1. R4C raw-turn replacement remains deferred and fail-closed. Do not mutate canonical/raw chat turns or claim request/provider isolation.
2. Trusted character `knows` acquisition remains fail-closed and out of scope.
3. R5 must not depend on R4C or R4B conversation-memory prompt injection. The prior audit identified a separate R4B positive-path/coverage acceptance caveat; do not silently fold unrelated R4B work into R5.
4. Keep the scenario blueprint immutable. Mutable progression uses existing validated per-chat state APIs only.
5. Preserve unknown source fields and assets. Never guess schema semantics, filenames, portrait identities, aliases, or missing fields.
6. No unsafe HTML insertion, untrusted remote asset fetches, credential logging, cross-chat leakage, silent data drops, or destructive asset ownership changes.
7. ICA is optional. Core runtime and dashboard must work when ICA is absent, disabled, incompatible, or partially available.
8. Add dependencies only with evidence of necessity, licence, maintenance, compatibility and runtime impact.

## Required preflight audit

Before coding, inspect current `main` and live source, not this assignment's baseline alone. Read repository instructions if present, build/runtime plans, checkpoint, package manifest, CI workflow, drawer lifecycle, CSS, settings, blueprint loading, playthrough-state APIs, identity/CAS fences, canonical package asset references and current tests. Trace current behaviour end to end and identify existing controls to reuse rather than duplicate. Confirm `extension/package.json` test discovery (`node --test`) and ensure all new tests are discovered by `npm test`.

Audit the actual standalone ICA repository and exact revision before implementing R5C. Record URL, commit/tag, licence, public API, supported SillyTavern versions, storage ownership and lifecycle. Do not invent upstream APIs or use private internals. If a safe public contract cannot be demonstrated, complete R5A/R5B and mark R5C deferred with evidence.

## Implementation sequence

### R5A — Dashboard and scenario browser

- Build a compact, accessible, mobile-first dashboard inside the existing extension drawer; do not introduce a competing navigation shell.
- Browse characters/NPCs, locations, factions, items, lore, links and conditions only where verified source data supports them. Label unknown/unsupported data rather than inferring.
- Visibly separate immutable blueprint/source data from mutable per-chat playthrough state.
- Route all state edits through existing validation, identity, revision/CAS and persistence APIs. Never mutate blueprint objects.
- Add bounded search/filtering, deterministic ordering, record details and existing activation/exclusion trace where available.
- Reuse existing lore-mode, budget, date and scan-depth controls; do not duplicate or change their semantics.
- Handle empty, malformed, partial, large and unavailable data without blocking generation.
- Make repeated mount/unmount, drawer reopen and rapid chat switching safe: no duplicate listeners, stale async publication or retained previous-chat data.

### R5B — Explicit asset and portrait mapping

- Resolve assets only through canonical manifest/source references and validated relative paths. No filename guessing, directory scans, display-name matching, remote fetches or data-URL execution.
- Reject absolute paths, traversal (including encoded and mixed-separator forms), unsafe URL schemes, MIME/type mismatches, oversized/corrupt files, duplicate IDs and ambiguous mappings.
- Render imported strings as text, never executable HTML. Validate every URL before use.
- Missing/invalid/deleted/ambiguous assets get deterministic placeholders and actionable diagnostics; generation continues.
- Keep package assets immutable. Define cache/copy ownership, invalidation, backup, restore and deletion semantics; deleting an ICA mapping must not delete package-owned originals.

### R5C — Optional standalone ICA adapter

- Only implement after the upstream audit. Define a narrow, versioned adapter over documented/public capabilities and feature-detect each capability.
- Preserve stable source character IDs and explicit aliases. First-name collisions require disambiguation.
- Multiple portraits and group identity are supported only if the real public API supports them. No duplicate portrait database or private ICA internals.
- Test absent, disabled, incompatible and partially available ICA. If safety/compatibility cannot be established, defer R5C without blocking R5A/R5B.

## Required new regression tests

Add focused `node:test` files using repository conventions, e.g. `extension/tests/r5-dashboard.test.js`, `r5-assets.test.js`, and `r5-ica-adapter.test.js` if R5C is implemented. Tests must assert observable behaviour and non-mutation/isolation invariants, not merely mock call counts.

**Dashboard/data:** no blueprint; malformed blueprint; missing optional/null fields; unknown future fields; empty/large collections; duplicate IDs; deterministic ordering; search/filter boundaries; no-result/error states; no mutation of blueprint or unknown fields.

**State/isolation/concurrency:** two chats sharing one blueprint; branch/duplicate clean-start semantics; delayed reads/writes after chat switch; stale revision/CAS conflicts; reset/restore; invalid values; no cross-chat or blueprint mutation.

**Lifecycle:** repeated mount/unmount/reopen; missing host elements; duplicate listeners; delayed async work after switch; disposal while work is pending.

**Asset/security:** valid explicit reference; missing/ambiguous/duplicate references; encoded/double-encoded/mixed-separator traversal; absolute paths; unsafe schemes; remote URLs; MIME mismatch; oversized/corrupt images; hostile markup/script strings remain inert; no secrets/private metadata in diagnostics.

**Accessibility/responsiveness:** semantic labels, keyboard/focus order, visible focus, theme/contrast tokens, narrow viewport overflow and usable touch targets. Document what requires a real host/device.

**ICA if implemented:** absent/disabled/incompatible/partial API; stable IDs and explicit aliases; duplicate-name collision; multiple portraits; group chat; missing/deleted assets; mapping deletion preserves source assets; restore does not resurrect erased mapping state.

Update `.github/workflows/extension-tests.yml` to run every new focused R5 suite explicitly before `npm test`. Ensure full `node --test` discovery includes every new test. Add syntax checks for new production modules.

## Verification and delivery

1. Run relevant focused tests locally throughout implementation.
2. Run `npm ci` if dependency/lockfile changes require a clean install; do not change dependencies without justification.
3. Run all focused R5 tests, affected existing integration suites, full `npm test`, and configured syntax checks locally. Record exact commands, counts, failures/skips/todos and runtime.
4. Inspect final diff for scope drift, unsafe DOM/URL handling, state/branch races, listener leaks, silent data loss and asset ownership/privacy regressions.
5. Update runtime plan, build plan, checkpoint and README. Mark only implemented/tested items complete; record R5C as deferred if the upstream contract is unsuitable.
6. Push implementation, tests, workflow and docs directly to `main`. No branch or PR.
7. Inspect GitHub Actions for the exact resulting SHA: confirm `head_sha`, logged checkout SHA, every job/step, focused results, full-suite totals, syntax checks and zero unexpected skips/cancellations. A green summary alone is insufficient.
8. Fix failures and repeat the complete local + exact-SHA CI cycle on the new SHA. Previous-run evidence does not transfer.
9. Report final SHA, files changed, local results, exact CI run/link and checkout SHA, R5A/R5B/R5C dispositions and limitations.

**Acceptance:** R5 is not complete merely because the dashboard renders. R5A and R5B must be implemented and tested. R5C needs an evidence-based accepted/deferred decision and may be deferred without blocking R5A/R5B.