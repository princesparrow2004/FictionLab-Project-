# FictionLab — FictionLab-Compatible Scenario Project

An independent project to preserve and run richly structured scenario packages in SillyTavern, with a dedicated FictionLab scenario exporter and an independently implemented lore/runtime engine.

This project does not attempt to copy FictionLab's proprietary backend or bypass subscription/access controls. It works with scenario data the user is authorized to export and use, and connects the runtime to the user's own supported AI API.

## Two separate workstreams

### 1. SillyTavern runtime

The extension that imports and runs structured scenarios: immutable blueprint storage, lore retrieval, prompt assembly, per-chat playthrough state, UI, and regression tests. It also has an optional integration boundary for standalone Inline Character Avatars (ICA).

**[Open SillyTavern Runtime Build Plan](docs/SILLYTAVERN_RUNTIME_PLAN.md)**

### 2. FictionLab Scenario Exporter

A dedicated exporter that captures authorized FictionLab scenario exports and supplied assets, preserves source structure and unknown fields, validates completeness, and produces a canonical package for the runtime.

**[Open FictionLab Scenario Exporter Build Plan](docs/FICTIONLAB_SCENARIO_EXPORTER_PLAN.md)**

## Shared package contract

Exporter and runtime use one versioned canonical package layout and shared manifest schema:

- `manifest.json`
- `raw/source.json` — untouched source payload
- `assets/` — supplied assets, including portrait/ICA assets where present
- `normalized/index.json` — derived searchable index

See [Canonical Package Format](docs/CANONICAL_PACKAGE_FORMAT.md) and [canonical-package.schema.json](schema/canonical-package.schema.json). JSON Schema validates the manifest; package-level validation also verifies referenced files, checksums, safe paths, and cross-file consistency.

## Shared project principles

- Preserve original source data and unknown fields.
- Never silently drop records, truncate lore, or overwrite user data.
- Keep immutable scenario blueprint separate from mutable per-chat playthrough state.
- No arbitrary 32k-character lore ceiling; Unlimited / Full-Match is the runtime default.
- Respect real provider context/request limits and report overflow.
- Keep the canonical scenario package richer than any optional Character Card / World Info projection.
- Validate every supported source format against real fixtures.
- Keep exporter and runtime independently testable and versioned.
- Keep ICA optional and independently maintainable; FictionLab must work when ICA is disabled.

## Repository map

- `docs/BUILD_PLAN.md` — overall roadmap and project-wide decisions.
- `docs/SILLYTAVERN_RUNTIME_PLAN.md` — runtime-specific checklist and acceptance criteria.
- `docs/FICTIONLAB_SCENARIO_EXPORTER_PLAN.md` — exporter-specific checklist and acceptance criteria.
- `docs/CANONICAL_PACKAGE_FORMAT.md` — shared package layout and validation contract.
- `schema/canonical-package.schema.json` — versioned JSON Schema for `manifest.json`.

## Current status

**Current main baseline before the R5 planning update:** `58ea0f179ff932658c843ac2db52ff1c1f70fd82`. Its exact-SHA GitHub Actions run #1525 passed 786/786 tests and configured syntax checks. This automated result does not by itself establish live SillyTavern/provider/Android acceptance.

**Next implementation:** Phase R5 is unblocked. The selected build agent is **Nemotron 3.5 Super through OpenCode** (build-time only; not a runtime dependency). R5 is staged as dashboard/browser (R5A), secure explicit asset/portrait mapping (R5B), and optional ICA integration after an upstream API/licence/ownership audit (R5C). See [R5 Implementation Assignment](docs/R5_IMPLEMENTATION_ASSIGNMENT.md).

**Boundaries:** R4C raw-turn replacement remains deferred/fail-closed. Trusted character `knows` acquisition remains fail-closed. R5 must not depend on either capability or on R4B memory prompt injection. R4B's successful stock-host additive-injection path still has a separate acceptance caveat; do not infer acceptance solely from the 786-test CI pass.

Local tests and syntax checks are required during development; exact-SHA GitHub Actions is the authoritative acceptance gate. Live SillyTavern/provider/Android validation remains a later integration milestone.

See the runtime and exporter plans for detailed acceptance criteria.
