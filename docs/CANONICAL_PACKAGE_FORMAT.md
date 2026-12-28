# Canonical Package Format

**Status:** shared wrapper contract v1.0.0, updated with the verified FictionLab API scenario-export field schema.

The package envelope is shared by the exporter and SillyTavern runtime. The verified FictionLab source payload is preserved at `raw/source.json`; its known fields are described by the `$defs/fictionLabScenarioSource` definition in [canonical-package.schema.json](../schema/canonical-package.schema.json). Unknown fields remain valid and must be preserved.

## Required package layout

```text
scenario-package/
├── manifest.json
├── raw/
│   └── source.json
├── assets/
│   └── ... supplied source assets ...
└── normalized/
    └── index.json
```

- **`manifest.json`** — package identity, wrapper schema version, source metadata, and inventory/checksums for payload files.
- **`raw/source.json`** — complete FictionLab scenario export payload. Preserve original values, ordering, unknown keys, and meaningful whitespace; do not normalize the source in place. The only permitted source-payload mutation is mandatory security redaction of URL query strings/fragments and embedded credentials, plus removal of captured request secrets.
- **`assets/`** — supplied binary assets. Preserve safe relative paths. Portraits and other ICA-related images remain package assets; explicit mappings belong in the normalized index and/or manifest metadata.
- **`normalized/index.json`** — rebuildable derived index for runtime lookup. Retain stable source IDs and pointers to raw source records. It is not a replacement for raw data.

## Verified FictionLab scenario root fields

The verified source payload includes these fields:

`id`, `displayName`, `description`, `backStory`, `customGreeting`, `customInstructions`, `genres`, `mainImage`, `avatarURL`, `hidePrompts`, `hiddenFields`, `sensitiveContent`, `sensitiveFlags`, `revision`, `updatedAt`, and `lorePieces`.

The schema types known scalar fields conservatively and leaves unknown/additional fields permitted. Do not infer that an omitted field is empty, and do not drop fields that a particular export does not yet recognize.

## Verified lore piece fields

Each item in `lorePieces[]` may contain:

- Identity/content: `id`, `title`, `type`, `content`, `description`.
- Retrieval/relationships: `triggers`, `linkedPieces`, `weight` (non-negative integer; preserve source value), `pinned`, `smartActivation`.
- Visibility: `hidden`.
- Assets: nullable `avatarURL` (relative image paths resolve against `https://fictionlab.ai/image-cdn/`; absolute HTTP(S), data, and blob URLs are preserved).
- Scene/play flags: `isSceneBackground`, `areaNotification`, `isStartLocation`, `isPlayable`.
- Presentation/metadata: `traits`, `color`.

Known `type` values are `rule`, `character`, `intimacy`, `location`, `faction`, `item`, `lore`, `secret`, `monster`, `starts`, and `event`. Any other string value is also valid and must be retained as an unsupported-but-preserved type. `weight` accepts any non-negative integer; never reject or rewrite an export merely because a weight is outside a presumed ranking range. `avatarURL` is a URI-reference, so absolute CDN URLs and relative paths such as `characters/name.webp` are valid.

### Trigger preservation

Trigger data must be preserved exactly. Leading/trailing whitespace can be meaningful for boundary triggers; date triggers must retain their original representation. Never trim, lowercase, tokenize, or otherwise rewrite the raw trigger values. Derived matching indexes may add normalized forms, but must retain a pointer to the original trigger and must not erase boundary/date semantics.

## Runtime semantics that must be preserved

### Custom instructions placement

`customInstructions` is not ordinary static background text. Inject it near the bottom of the assembled prompt at **Depth 1 / System**. Keep it as a distinct prompt section so its placement and role are preserved; do not flatten it into top-level scenario background text.

### Smart activation and spoiler safety

- When `smartActivation: false`, an entry is eligible only through strict deterministic keyword/phrase/date matching supported by its triggers and runtime rules.
- Such entries must never be sent to semantic/vector retrieval, embedding similarity, or an LLM-based fuzzy retrieval path.
- This is especially important for dated event entries and `News:` pieces: future information must not activate early merely because it is semantically related to the current scene. Future-dated `event` records and entries whose title begins `News:` are spoiler-gated regardless of pinned status, links, or Full-Scenario mode. They are eligible only when their parsed in-world date is on or before `currentStoryDate`; unparseable dates are not auto-activated and are reported for review.
- The extension runtime does not invoke semantic retrieval. External callers may explicitly use the optional evaluateScenarioAsync() provider hook; it remains separate from runtime activation.
- Preserve the original trigger values, including whitespace-boundary and date triggers, for the strict matcher.

### Hidden lore and discovery

- Hidden entries remain excluded from the viewer, search, previews, and ordinary discovery lists until their stable ID is in this chat's `discoveredIds`.
- Undiscovered hidden entries never become normal active lore through pinning, Full-Scenario, links, descriptive matching, or semantic candidates.
- The only normal-activation exceptions are: (a) a valid parsed date window currently matches `currentStoryDate` (for any title prefix or record type, including when futureLoreMode is `blocked`); or (b) the valid date window has fully passed and a direct non-date trigger or cleaned-title match recalls the past public event.
- Future-dated, inter-window-gap, and undated undiscovered hidden entries may enter only the separate concealed consistency section after a direct trigger/cleaned-title match or a one-hop link from an active primary parent, and only when `futureLoreMode` is `concealed`. In `blocked` mode they remain excluded.
- A future window is before the earliest parsed date; a past window is after the latest parsed date; a gap between parsed windows is neither. Undated `News:` titles and `type: "event"` records retain the fail-closed date guard.
- Hidden entries never add themselves to `discoveredIds`. Once explicitly discovered, they follow ordinary activation rules. Concealed lore never cascades as a link parent.


### Character-to-ICA bridge

For every lore piece with `type: "character"`, build an explicit bridge record for NexusMemory-ICA containing:

- source lore-piece `id` as the stable source identity;
- `title` as the canonical display-name candidate;
- first-name dialogue tag in the form `[Name]`, derived from the character title using a documented deterministic rule;
- the original `triggers` without whitespace/date normalization loss;
- nullable `avatarURL` as the explicit portrait reference when present.

ICA matching requires the full character title or an explicitly declared alias. The generated first-name dialogue tag `[Name]` is an output tag only, not a standalone identity-matching key. Detect first-name collisions across character records and flag them for explicit alias/disambiguation; never guess which character a message refers to. Do not infer character identity from filename similarity or incidental prose mentions. Preserve the source record ID and portrait URL through the bridge. If title parsing is ambiguous or the avatar is absent, report the unresolved mapping rather than inventing one. ICA remains optional; lore import and prompt execution must work when ICA is disabled.

## Optional per-scenario runtime adapters

Scenario-specific adaptations are extension-owned configuration, stored separately from the immutable raw/source.json blueprint and keyed by the scenario ID. They never change the native FictionLab payload or core retrieval rules.

The extension exposes the browser-console/developer hook `globalThis.FictionLabRuntime.setScenarioAdapterConfig(scenarioId, config)` and reads these optional keys. Configuration is stored separately in SillyTavern extension settings, keyed by scenario ID; legacy localStorage adapter values remain readable as a fallback:

- `dateExtractor`: an object with `pattern` (regular-expression source), optional `flags`, `group` (capture-group index), and `normalize` map. Story-date precedence is manual > regex > auto-header. A manual date is never overwritten until cleared. When configured, the regex is evaluated against messages throughout the current chat, newest matching message first; auto-header detection is disabled. Without a regex, automatic detection reads assistant messages only and accepts full dates only from a marked (`📅`), labeled (`Date:`), or pipe-structured header among the first three non-empty lines. Regex and auto-header values are recalculated as chat messages change; no match clears the prior detected value.
- dialogueTagOverrides: an object keyed by stable lore-piece ID, with a string dialogue-tag value (for example, character-17 mapped to [Commander]). Only the presentation tag is overridden; identity matching still requires the full title or explicit alias, and collision flags remain active.
- dateTriggerMap: an optional object mapping a scenario's custom/fantasy-calendar trigger string to a supported ISO date or English month/day trigger (for example, Frostwane 4 mapped to 1912-09-02). Without an explicit mapping, unknown calendar names are treated as ordinary trigger text, not guessed dates.

These adapters are opt-in and do not introduce scenario-specific assumptions into the core FictionLab-field retrieval engine.

## Canonical manifest

The root `manifest.json` is validated against the root of [canonical-package.schema.json](../schema/canonical-package.schema.json).

Required top-level fields:

- `packageSchemaVersion`: currently `"1.0.0"`.
- `packageId`: stable identifier for this package instance.
- `createdAt`: ISO 8601 date-time.
- `source`: source platform and optional source format/version/scenario metadata.
- `files.rawSource`: inventory record for exactly `raw/source.json`.
- `files.normalizedIndex`: inventory record for exactly `normalized/index.json`.
- `files.assets`: inventory records for supplied assets.

Each file inventory record includes a safe relative `path`, `sizeBytes`, and SHA-256 checksum. Asset records also include a `role`; optional `characterId`, `sourceRecordId`, and `alias` fields may record explicit associations. These fields must not be populated by filename guessing.

The schema's `$defs/fictionLabScenarioSource` definition is applied separately to `raw/source.json`; the root schema document itself validates `manifest.json`. JSON Schema alone cannot verify that the referenced files exist or that checksums match.

## CDN asset hydration for offline packages

For referenced portrait assets hosted under the FictionLab CDN base (`https://fictionlab.ai`), the exporter should fetch the referenced image through an authorized, user-accessible asset URL and package the bytes under `assets/`. Preserve the original source reference in `raw/source.json`; add an explicit local asset mapping to the normalized index/manifest. Do not rewrite the source `avatarURL` to a local path. Resolve relative references against the verified image CDN base `https://fictionlab.ai/image-cdn/`, stripping leading slashes from relative paths before joining. Absolute HTTP(S), data, and blob URLs remain unchanged. Record fetch failures as warnings and retain the original reference; never substitute an unrelated image. Validate content type, size limits, and safe destination paths.

## Export security: API URL sanitization

Captured `apiPackets[].url` values can contain session-bearing query parameters such as `?token=...`. Before writing any captured packet into `raw/source.json`, the exporter must sanitize the URL:

1. Parse the URL using a standards-compliant URL parser.
2. Remove the entire query string and fragment, not merely parameters named `token`. This prevents unknown credential/session parameters from leaking.
3. Remove embedded username/password credentials if present.
4. Serialize only the sanitized URL; never retain the original URL in a fallback/debug field, manifest, log, error report, or package metadata.
5. Apply the sanitizer before both raw-source serialization and manifest construction. The manifest must not contain unsanitized packet URLs either.
6. Add regression tests for `token`, mixed-case token names, multiple query parameters, fragments, URL credentials, and URLs without query strings.

Treat cookies, authorization headers, API keys, bearer tokens, and session identifiers as secrets. Do not export them in packet headers or other captured request metadata. If a safe sanitized URL cannot be produced, omit the URL value and emit a non-sensitive warning; never fall back to the original.

## Validation responsibilities

JSON Schema validates manifest structure and known source field types. A package validator must additionally:

1. Confirm all required paths exist exactly once in the archive.
2. Reject absolute paths, traversal segments, duplicate normalized paths, and unsafe archive entries.
3. Confirm actual byte sizes and SHA-256 values match the manifest.
4. Confirm every manifest asset path resolves to a packaged file and no packaged asset is silently omitted from the inventory.
5. Parse `raw/source.json` and `normalized/index.json` as JSON without rewriting the raw file.
6. Validate `raw/source.json` against `$defs/fictionLabScenarioSource` in permissive mode; report validation issues without discarding unknown fields.
7. Validate normalized-index source pointers and explicit portrait/character references against available records/assets where possible.
8. Verify trigger strings are preserved byte-for-byte and runtime-derived indexes retain boundary/date trigger semantics.
9. Verify smartActivation=false entries are excluded from semantic/vector retrieval and hidden entries remain absent from player-facing browsers until discovered.
10. Verify customInstructions is inserted as a distinct Depth 1 / System section near the bottom of the prompt.
11. Verify every character lore record's ICA bridge retains source ID, title, dialogue tag, triggers, and avatarURL.
12. Scan all serialized URLs and captured request metadata for credentials/session secrets.
13. Fail atomically: invalid imports/exports must not replace a previously valid package or alter existing playthrough data.

## ICA and portrait ownership

The canonical package owns original supplied asset bytes. ICA may maintain managed references/cache through an adapter, but must not silently become a second competing source of truth.

- Keep explicit stable character IDs and portrait asset paths when available.
- Preserve multiple portraits and source ordering/selection metadata when available.
- Preserve aliases only when explicitly present or manually confirmed.
- Do not classify scene/background assets as character portraits based only on image appearance or filename.
- Missing or ambiguous mappings are warnings, not permission to invent a replacement.
- Deleting an ICA mapping/cache must not delete the canonical package's original asset.

## Versioning and compatibility

- Package wrapper version and FictionLab source-format version are separate.
- Add a new wrapper schema version for breaking changes to required layout or manifest semantics.
- Unknown source and manifest fields must be retained by readers where possible.
- A runtime must reject unsupported major wrapper versions clearly, not partially import them.
- Normalized indexes may be regenerated; raw source and original assets must remain preserved.
- Exporter and runtime must run the same manifest fixtures and package-integrity regression suite.


### Story-date recall and future/hidden lore mode

Automatic assistant-header `Date:` labels are anchored to the beginning of a header line (after optional `📅`, whitespace, and Markdown emphasis markers). Mid-line labels after text or a pipe are ignored; bare-date first pipe segments remain supported. Past-dated lore can be recalled through deterministic non-date triggers or cleaned title candidates: generic category prefixes such as `Event:` are removed, and a leading English article (`The`, `A`, `An`) is also ignored for matching.

The extension setting `futureLoreMode` defaults to `concealed`; `blocked` preserves strict blocking. Undiscovered hidden entries never become normal active lore through pinning, Full-Scenario, links, descriptive matching, or semantic candidates. The normal-activation exceptions are a currently matching valid parsed date window (any title prefix/type, even in blocked mode), or a fully passed date window recalled by a direct non-date trigger/cleaned-title match. Future-dated, inter-window-gap, and undated hidden entries may enter only a separate consistency-only section after a direct trigger/title match or a one-hop link from an active primary parent, and only in concealed mode. Undated `News:` and `type: "event"` entries remain fail-closed. Concealed parents never cascade, and concealed lore never mutates `discoveredIds`. The section is injected at IN_CHAT position 1, Depth 1, System role 0 with `scan = false` to prevent concealed text from activating SillyTavern World Info.

### Semantic retrieval boundary

Semantic retrieval is not wired into the SillyTavern extension runtime. The only implemented semantic surface is the optional, pluggable `evaluateScenarioAsync()` provider hook for callers that explicitly invoke it; the extension generation interceptor continues to use deterministic `evaluateScenario()` and does not call a semantic provider.
