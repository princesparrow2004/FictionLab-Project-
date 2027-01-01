# SillyTavern Character Card V2 JSON Import — Build Plan

**Status:** PLANNED — not implemented or accepted.
**Scope:** Import standard SillyTavern Character Card V2 JSON files into the existing FictionLab scenario runtime.
**Execution boundary:** Standalone extension only. Do not fork, patch, vendor, or modify SillyTavern core.

## 1. Goal and user-visible behaviour

Allow a user to import a standard Character Card V2 JSON export (the `chara_card_v2` envelope) through the existing scenario import workflow. The card must become a normal immutable FictionLab blueprint and use the existing lore retrieval, prompt assembly, per-chat state, storage, backup, and isolation paths.

This is an additional input format, not a second runtime or a replacement for FictionLab export support. Existing FictionLab imports must remain byte-for-byte compatible in their raw-source preservation and behaviour.

Initial support is deliberately limited to JSON Character Card V2. It does not imply support for V3, V1/legacy cards, PNG/WebP embedded card metadata, arbitrary World Info JSON files, TavernAI extensions, or Chub-specific private APIs. A Chub-hosted card is in scope only when the user supplies a standards-conforming V2 JSON file.

## 2. Live architecture findings

- The production compatibility boundary is `extension/scenario-compatibility.js`, exporting `parseAndPreserveFictionLabExport(payload)`.
- Its current envelope detection accepts FictionLab fields such as `fullLoreAndCharacters`, `exportMeta`, `resolvedImages`, `scenarioRoot`, `tabsData`, or `apiPackets[].data.lorePieces`. A standard V2 card does not satisfy that contract and is rejected before normalization.
- Record extraction currently prefers `fullLoreAndCharacters`, then the first `apiPackets[].data.lorePieces` array. Scenario metadata is selected by `pickScenarioFields()`; records are enriched and asset references are validated by existing helpers.
- `extension/tests/r5-compatibility.test.js` already exercises the real FictionLab fixture, full source preservation, record accounting, immutable storage binding, and invalid-envelope rejection.
- Runtime import, atomic binding/rollback, chat identity, and async chat/epoch isolation are owned by existing production paths. The new adapter must feed those paths rather than bypass them.

## 3. Architectural decision

Add a pure, side-effect-free normalizer at the front of the compatibility boundary, conceptually:

```js
normalizeCharacterCardV2ToBlueprint(payload)
```

The public parser should dispatch by positively identified source format:

1. Recognize a V2 card only when the top-level envelope has `spec === "chara_card_v2"` and a valid object-valued `data` member (with structural validation of required/optional members).
2. Normalize the V2 `data` into the existing internal scenario/lore representation.
3. Pass the normalized representation through shared record validation, enrichment, accounting, immutable-source construction, and the existing atomic import pipeline.
4. Continue to parse existing FictionLab exports through their current path without changing their precedence or semantics.
5. Reject unknown or ambiguous formats with a specific diagnostic; never guess based on a coincidental `name`, `entries`, or `lorePieces` property.

Keep the original V2 JSON intact under a clearly named raw-source/provenance field in the immutable blueprint. The normalized view is derived data; it must never overwrite the original card payload. Mark the normalized source format explicitly (for example, `sillytavern-chara-card-v2`) so UI and diagnostics can explain the source.

The adapter must not write directly to storage, mutate chat metadata, make network requests, fetch remote images, or invoke host APIs.

## 4. V2 field mapping

### Character-level fields

Map supported V2 `data` fields into the existing scenario metadata and character record without losing their original values:

- `name` → scenario display/title and primary character record title.
- `description` → character description/context.
- `personality` → character personality/context.
- `scenario` → scenario/backstory context, keeping it distinct from description/personality where the existing runtime can represent that distinction.
- `first_mes` → initial greeting metadata; do not inject it as lore or silently append it to every prompt.
- `mes_example` → example-dialogue metadata; preserve it and expose it only through a deliberate supported prompt/UI mapping.
- `creator_notes`, `system_prompt`, `post_history_instructions`, `alternate_greetings`, `character_version`, `creator`, `tags`, and `extensions` → preserve exactly in raw source and normalized metadata; render/use only where an explicit runtime contract exists.

Do not concatenate distinct fields into one string merely to make them visible. Define and test the precise runtime mapping before implementation. Unsupported fields remain preserved and are reported as preserved-not-rendered, not dropped.

### Character Book / World Info

For `data.character_book.entries`:

- Convert each valid entry into one normalized lore record, retaining its complete original entry under `source`/provenance.
- Preserve `keys`, `content`, `enabled`, `insertion_order`, `case_sensitive`, `selective`, `secondary_keys`, `constant`, `position`, `extensions`, and all other supplied properties.
- Map trigger keys and secondary keys only according to verified existing lore-engine semantics. Do not assume SillyTavern World Info matching semantics are identical to FictionLab triggers.
- Map constant/always-on, insertion order, selective matching, position/depth, and role only when their semantics can be represented without changing behaviour. Otherwise retain the source fields and report the limitation.
- Preserve disabled entries but ensure they do not activate. Hidden/spoiler semantics must not be invented from unrelated V2 fields.
- Preserve entry ordering deterministically. Do not drop entries because they are disabled, have empty keys, use regex, or contain unfamiliar extension fields.
- Invalid entries must produce per-entry diagnostics and explicit rejection accounting. A malformed entry must not silently disappear or corrupt valid sibling entries.
- Preserve original entry IDs when present and valid. For entries without IDs, derive deterministic collision-safe internal IDs from stable card identity plus original array index/content; never generate random IDs during repeated imports.

The plan must verify the actual current lore-engine record contract before selecting exact field names or activation mappings.

## 5. Identity, assets, and trust boundaries

- Derive a stable blueprint identity deterministically from the card's source identity/content using the repository's established ID/hash conventions. Same card content must not receive a new random identity on every import; changed content must not overwrite an unrelated blueprint.
- Keep the card's original `data` and top-level envelope immutable and round-trippable.
- V2 `data.avatar` and `data.character_book` image references are not automatically trusted local files. Do not fetch remote URLs, follow redirects, resolve arbitrary schemes, or infer an asset from a filename.
- Initially preserve avatar/image references as metadata unless the user supplies an asset through an explicit supported import path and the existing asset validation accepts it. Do not claim image import from a JSON-only file when the referenced image bytes are absent.
- Treat all card strings, HTML-like text, URLs, tags, extensions, and metadata as untrusted. Render as text through existing safe UI paths; never inject imported HTML.
- Do not interpret card `system_prompt` or `post_history_instructions` as privileged extension instructions. They are user-provided card content subject to the runtime's explicit prompt policy.
- No Chub network lookup, credential handling, telemetry, or external service dependency is introduced.

## 6. Import UX and diagnostics

- Reuse the existing file import picker and atomic scenario import flow.
- Identify the detected format in the preview/confirmation step before binding.
- Show card name and a truthful count of valid, disabled, preserved, and rejected Character Book entries.
- Report unsupported semantics (for example regex or insertion positions that cannot be mapped) explicitly.
- Preserve current FictionLab-specific diagnostics and error messages.
- If format detection or normalization fails, do not change the currently bound blueprint, playthrough state, storage, or chat metadata.
- Repeated import, cancel, chat switch during async file read, and overlapping imports must retain existing epoch/identity/atomicity protections.

## 7. Implementation stages

### V2-A — Contract and fixture audit
- [ ] Obtain and commit legally usable, minimal V2 JSON fixtures covering required fields and real-world optional variations.
- [ ] Verify the V2 schema against the authoritative SillyTavern Character Card V2 specification; document exact accepted envelope/version markers.
- [ ] Inspect current lore record schema, evaluator, prompt assembler, scenario metadata/UI, importer call graph, and asset handling at implementation time.
- [ ] Produce an explicit field-by-field mapping table: rendered, semantically mapped, preserved-only, or rejected.
- [ ] Decide stable card/entry ID derivation using existing repository identity/hash helpers.

### V2-B — Normalization adapter
- [ ] Implement pure V2 format detection and normalization ahead of FictionLab envelope validation.
- [ ] Reuse shared downstream validation/enrichment/accounting; do not fork a second pipeline.
- [ ] Preserve full raw JSON and unknown fields; do not mutate caller input.
- [ ] Implement deterministic entry IDs and stable ordering.
- [ ] Add per-entry diagnostics and complete accounting.
- [ ] Keep unsupported matching/placement semantics fail-closed or preserved-only, never approximate silently.

### V2-C — Production import integration
- [ ] Wire V2 JSON through the existing file picker, preview, and atomic import path.
- [ ] Preserve storage rollback, blueprint immutability, chat identity, ownership, async epoch fences, and existing-chat state.
- [ ] Ensure import failures and stale async completions cannot replace the active blueprint or publish into another chat.
- [ ] Keep FictionLab export behaviour and error diagnostics unchanged.

### V2-D — Regression and adversarial verification
- [ ] Valid minimal V2 card; full V2 card with all supported fields.
- [ ] Empty/missing `character_book`, zero entries, large entry arrays, Unicode, long strings, duplicate/missing IDs.
- [ ] Disabled, constant, selective, secondary-key, regex, insertion-order and unknown-extension entries.
- [ ] Malformed root/data/entry types, prototype-like keys, hostile HTML, unsafe URLs/schemes, and deeply nested/oversized payload handling.
- [ ] Duplicate names/cards with different content; stable repeated IDs; content changes; deterministic serialization.
- [ ] Source round-trip equality and input non-mutation.
- [ ] Accounting invariant: every top-level field and every entry is rendered, semantically mapped, preserved-only, or explicitly rejected with a reason.
- [ ] Atomic rollback on storage/metadata failure; no active blueprint/state mutation on rejection.
- [ ] Concurrent imports, chat switching during async read, detach, and same-chat overlap.
- [ ] Existing FictionLab fixture and all current compatibility, asset, import-isolation, atomic-import, UI, and full extension suites remain green.

### V2-E — Documentation and acceptance
- [ ] Document exact V2 support and unsupported formats/semantics in README and runtime docs.
- [ ] Record fixture provenance/licensing and known limitations.
- [ ] Run focused tests, complete extension suite, and configured syntax checks.
- [ ] Push to `main`, then inspect GitHub Actions logs for the exact implementation SHA. A green run on another SHA is not acceptance evidence.
- [ ] Keep live SillyTavern/browser/Android verification explicitly open until performed on a real host.

## 8. Acceptance criteria

V2 support is **not accepted** until all are true:

1. A conforming V2 JSON card imports through the normal UI and binds as an ordinary immutable blueprint.
2. Character fields and Character Book entries follow the documented mapping, and every unsupported semantic is visibly accounted for.
3. Raw source round-trips exactly; unknown fields and disabled entries are preserved.
4. No silent entry/field/asset loss, fabricated image association, unsafe HTML execution, or untrusted instruction escalation occurs.
5. Malformed imports leave existing blueprint, playthrough state, and chat metadata unchanged.
6. Existing FictionLab imports remain regression-clean.
7. Deterministic identity, atomic rollback, chat isolation, and async race protections pass adversarial tests.
8. Full local suite/syntax checks and exact-SHA GitHub Actions pass.
9. Documentation accurately distinguishes automated tests from live-host verification.

## 9. Explicit non-goals

- SillyTavern core modifications, forks, patches, or vendored importer code.
- Character Card V3, V1/legacy cards, PNG/WebP embedded card extraction.
- Standalone World Info JSON import (including arbitrary top-level `entries` files) unless separately scoped and specified.
- Chub API integration, scraping, account access, or remote image downloads.
- Automatic conversion of every SillyTavern World Info feature into FictionLab semantics where the runtime cannot represent it faithfully.
- Changes to FictionLab exporter behaviour or canonical package schema unless a separately justified compatibility requirement is discovered.

## 10. Current disposition

This document is a planning artifact only. No production code, import behaviour, or compatibility claim is changed by adding this plan. Implementation should begin only after the current R6 execution checkpoint is reconciled and the V2-A schema/fixture audit is complete.
