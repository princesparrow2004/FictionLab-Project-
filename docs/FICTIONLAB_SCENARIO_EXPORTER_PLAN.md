# FictionLab Scenario Exporter — Build Plan

This plan covers a dedicated exporter for FictionLab scenarios. It is separate from the SillyTavern runtime plan at [SILLYTAVERN_RUNTIME_PLAN.md](SILLYTAVERN_RUNTIME_PLAN.md). Its output follows the shared [Canonical Package Format](CANONICAL_PACKAGE_FORMAT.md) and [manifest schema](../schema/canonical-package.schema.json).

## Implementation status

**Exporter implementation: not started.** Repository inspection at f1c022a found the shared canonical package documentation/schema, the real-export discovery record, the source fixture, and the SillyTavern runtime extension, but no dedicated exporter implementation or exporter test suite. Phase E0 is completed only as documented schema/workflow discovery; it does not mean an exporter exists. All E1–E5 implementation and regression items remain unchecked. Do not infer exporter completion from runtime import support or the shared schema.

## Goal

Create a FictionLab-focused exporter that captures scenario data and associated assets through supported, authorized user-facing export mechanisms and data made available to the user. Preserve the original structure and metadata so the resulting package can be archived, inspected, and imported by the FictionLab-compatible SillyTavern runtime.

The exporter must not bypass authentication, subscription/access controls, private endpoints, or creator permissions. It must not claim to capture hidden server-side state that is not included in an authorized export.

## Principles

- Capture the complete data the authorized export actually provides.
- Preserve original JSON and asset files; normalized data is supplementary.
- Never silently omit fields, records, or assets.
- Report inaccessible, unsupported, or unavailable data explicitly.
- Preserve IDs, ordering, relationships, conditions, trigger metadata, and unknown fields.
- Keep scenario blueprint separate from mutable chat/playthrough saves when the source format distinguishes them.
- Make export repeatable and verifiable with manifests and checksums.
- Avoid assumptions based on one scenario or one sample export.
- Preserve supplied portrait/ICA assets and explicit character-to-portrait associations without guessing from filenames.

## Phase E0 — Format and workflow discovery

- [x] Document FictionLab's supported scenario export/save workflows using current user-facing documentation.
- [x] Collect authorized sample exports covering small and complex scenarios.
- [x] Inventory package files, manifests, JSON documents, and asset directories.
- [x] Identify which data is included in scenario exports versus chat exports or separate saves.
- [x] Record schema versions, top-level keys, IDs, nullability, and field types.
- [x] Identify lore records, trigger fields, links, parent/child relations, conditions, priorities, and placement metadata where present.
- [x] Identify character, NPC, location, faction, item, scene, and instruction structures where present.
- [x] Identify asset references and whether assets are embedded or external.
- [x] Identify portrait/ICA asset records, stable character IDs, explicit mapping fields, multiple-portrait structures, and alias fields where present; do not invent mappings when absent.
- [x] Record fields whose meaning remains unknown; do not guess.

**Discovery status: complete for the currently documented evidence only.** The repository contains `docs/REAL_EXPORT_DISCOVERY.md`, the Lunmere source fixture, `docs/CANONICAL_PACKAGE_FORMAT.md`, and `schema/canonical-package.schema.json`. These document one scenario/editor capture and its observed fields; they do not establish all export variants or implement export capture. The remaining source-format limitations in the discovery record still apply.

## Phase E1 — Export capture and package preservation

- [ ] Create the canonical package wrapper described in the shared package format document.
- [ ] Capture supported scenario export files without rewriting their source payload into `raw/source.json`.
- [ ] Extract only the target scenario object into `raw/source.json`; omit unrelated cached site feeds, recommendation lists, account-wide data, and other scenarios that may appear alongside it in a captured response.
- [ ] Preserve `hiddenFields` as source metadata. Do not use it as an instruction to strip accessible scenario instructions, lore, or other authorized fields required for local execution; retain those fields in the target scenario object.
- [ ] Preserve all original files and directory relationships inside the canonical package where appropriate; record source paths in manifest metadata.
- [ ] Add a manifest with schema version, exporter version, source format/version when known, timestamps, file list, sizes, media types, and checksums.
- [ ] Preserve source IDs and record ordering.
- [ ] Preserve unknown JSON keys and nested structures. `raw/source.json` is lossless except mandatory URL query/fragment and credential redaction plus removal of captured request secrets; never rewrite `avatarURL` values when adding local asset copies.
- [ ] Sanitize every captured `apiPackets[].url` before writing `raw/source.json` or `manifest.json`: remove the complete query string and fragment, strip embedded URL credentials, and never retain the original unsanitized value in logs or fallback metadata.
- [ ] Exclude cookies, authorization headers, API keys, bearer tokens, and session identifiers from exported packet metadata.
- [ ] Include associated portraits and other assets supplied by the authorized export; fetch referenced FictionLab CDN portraits under `https://fictionlab.ai` into `assets/` for offline use when the URL is authorized and accessible.
- [ ] Record portrait/ICA asset paths and explicit character associations in manifest/index metadata without assuming a source naming convention; preserve both original CDN reference and local packaged asset mapping.
- [ ] Preserve multiple portraits per character and source ordering/selection metadata where available.
- [ ] Detect missing referenced assets and report them without silently substituting a different portrait.
- [ ] Validate archive paths and reject traversal or unsafe paths.
- [ ] Add deterministic packaging so identical inputs produce equivalent output packages.

**Exit criteria:** package contents match the authorized source export, with an auditable manifest and no silent omissions.

## Phase E2 — Structure-aware extraction and validation

- [ ] Build a schema-aware reader that retains the original payload.
- [ ] Extract scenario blueprint, instructions, characters, lore, links, conditions, and assets into a searchable index where present.
- [ ] Preserve references between records.
- [ ] Preserve portrait-to-character identity links and aliases only when explicit source evidence exists.
- [ ] Detect duplicate IDs, dangling links, invalid types, and malformed records.
- [ ] Distinguish static scenario content from mutable save/playthrough data where the source format supports it.
- [ ] Keep unsupported record types in the raw package and list them in a compatibility report.
- [ ] Produce a human-readable export summary with record counts and warnings.

**Exit criteria:** every source record is either indexed or explicitly listed as preserved-but-unsupported; nothing is silently discarded.

## Phase E3 — Completeness and round-trip verification

- [ ] Compare source and packaged file inventories.
- [ ] Verify checksums for unchanged files.
- [ ] Compare parsed JSON recursively, including unknown fields.
- [ ] Verify record counts, IDs, ordering, and relationship references.
- [ ] Verify asset references and included asset checksums.
- [ ] Verify portrait asset references, character associations, aliases, and multiple-portrait lists where represented.
- [ ] Add fixtures for missing optional fields, nulls, unknown future fields, and malformed input.
- [ ] Add large-scenario fixtures and performance tests.
- [ ] Generate a machine-readable validation report.
- [ ] Ensure a failed export cannot replace a previously valid package.

**Exit criteria:** all available fixture exports pass preservation checks; any non-round-trippable transformation is explicitly documented.

## Phase E4 — Runtime and format interoperability

- [ ] Validate generated manifests against the shared canonical JSON Schema.
- [ ] Validate archive/file existence, safe paths, checksums, and cross-file references with package-level tests.
- [ ] Define a stable handoff contract for the SillyTavern runtime importer.
- [ ] Ensure the runtime can consume the canonical FictionLab package without flattening it.
- [ ] Provide optional Character Card / World Info projections only as secondary, potentially lossy outputs.
- [ ] Document which fields are not representable in SillyTavern's standard formats.
- [ ] Preserve canonical source package alongside any converted output.
- [ ] Test exporter → runtime importer → exporter round-trip, including portrait assets and mappings.
- [ ] Keep exporter and runtime schema versions compatible through explicit versioning.

**Exit criteria:** the runtime receives the canonical package and retains all unsupported structures for future implementation.

## Phase E5 — User experience and maintenance

- [ ] Provide a simple export workflow with clear progress and error reporting.
- [ ] Allow the user to select which authorized scenario/save assets to include.
- [ ] Provide an export preview with record and asset counts, including portrait counts and unresolved mappings.
- [ ] Provide warnings for data that the source export does not contain.
- [ ] Support repeat exports and explicit versioned backups.
- [ ] Keep logs free of API keys, cookies, session tokens, and private credentials.
- [ ] Add regression coverage proving packet URL query parameters (including `?token=...` and unknown session parameters) and fragments are removed before raw-source and manifest serialization.
- [ ] Document supported FictionLab export versions and known limitations.
- [ ] Add regression fixtures before supporting new source schema versions.

**Exit criteria:** users can export, verify, and archive scenarios without ambiguity about what was or was not captured.

## Required regression matrix

- [ ] Small scenario with basic lore.
- [ ] Large scenario with hundreds of lore records.
- [ ] Character and NPC records with portraits.
- [ ] Multiple portraits per character and explicit aliases.
- [ ] Group/ensemble scenario with distinct character-to-portrait mappings.
- [ ] Portrait reference missing, duplicated, ambiguous, or dangling.
- [ ] Linked/child lore records.
- [ ] Conditional or state-dependent records.
- [ ] Missing optional fields and explicit nulls.
- [ ] Unknown fields and future schema additions.
- [ ] Duplicate IDs and dangling references.
- [ ] Missing or externally referenced assets.
- [ ] Corrupt or incomplete source package.
- [ ] Repeated export of identical source.
- [ ] Export → runtime import → export round-trip.
- [ ] Canonical manifest schema and cross-file validation failures.

## Explicit limitations to report

- [ ] Data not included in the supported user-facing export.
- [ ] Server-side state not exposed in the export.
- [ ] Assets that are only externally referenced and not provided.
- [ ] Fields whose semantics cannot be established from evidence.
- [ ] Features that can be preserved but are not yet executable in the runtime.
- [ ] Character/portrait relationships that are ambiguous or not explicitly represented.

## Exporter decisions

| Decision | Current position |
|---|---|
| Scope | Dedicated FictionLab scenario exporter |
| Capture method | Supported, authorized exports and user-accessible data |
| Canonical output | Versioned package preserving raw source |
| Shared schema | One manifest schema consumed by exporter and runtime |
| Verified source schema | Scenario root fields and lorePieces fields/types are defined in the shared schema; unknown fields remain allowed |
| API packet URL security | Strip query strings/fragments and embedded credentials before raw-source/manifest serialization; never export request secrets |
| Unknown fields | Preserve unchanged |
| Missing data | Report; never invent or silently omit |
| Portrait assets | Preserve supplied assets and explicit identity mappings |
| Runtime integration | Canonical package handoff to SillyTavern runtime |
| Conversion | Character Card / World Info only as optional secondary projections |

## Open questions

- [ ] What exact scenario export formats and versions are available?
- [ ] Does the supported export include lore relationships and conditional state metadata?
- [ ] Are portraits and other assets embedded or separately downloadable?
- [ ] Are scenario blueprint and playthrough save data exported separately?
- [ ] What is the largest authorized fixture available for performance and completeness testing?
- [ ] Which explicit source fields, if any, define portrait variants, aliases, and character-to-asset mappings?
