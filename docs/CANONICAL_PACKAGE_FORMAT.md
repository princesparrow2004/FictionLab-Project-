# Canonical Package Format

**Status:** initial shared wrapper contract, version 1.0.0. This defines FunctionLab's package envelope, not FictionLab's still-unverified source schema.

Exporter and runtime must use this same layout and validate it independently. The original source payload remains opaque and lossless until real authorized fixtures establish its schema.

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

- **`manifest.json`** — package identity, wrapper schema version, source metadata, and inventory/checksums for all payload files.
- **`raw/source.json`** — complete source JSON payload, preserved without schema-normalizing rewrites.
- **`assets/`** — supplied binary assets. Preserve safe relative paths where practical. Portraits and other ICA-related images remain ordinary package assets; explicit mappings belong in the normalized index and/or manifest metadata.
- **`normalized/index.json`** — rebuildable derived index for runtime lookup. It must retain stable source IDs and pointers to raw source records. It is not a replacement for raw data.

## Manifest shape

The root manifest is validated by [`schema/canonical-package.schema.json`](../schema/canonical-package.schema.json).

Required top-level fields:

- `packageSchemaVersion`: currently `"1.0.0"`.
- `packageId`: stable identifier for this package instance.
- `createdAt`: ISO 8601 date-time.
- `source`: source platform and optional source format/version/scenario metadata.
- `files.rawSource`: inventory record for exactly `raw/source.json`.
- `files.normalizedIndex`: inventory record for exactly `normalized/index.json`.
- `files.assets`: array of inventory records for supplied assets.

Each file inventory record includes a safe relative `path`, `sizeBytes`, and SHA-256 checksum. Asset records also include a `role`; optional `characterId`, `sourceRecordId`, and `alias` fields may record explicit associations. These fields must not be populated by filename guessing.

## Validation responsibilities

JSON Schema validates manifest structure and field types. A package validator must additionally:

1. Confirm all required paths exist exactly once in the archive.
2. Reject absolute paths, traversal segments, duplicate normalized paths, and unsafe archive entries.
3. Confirm actual byte sizes and SHA-256 values match the manifest.
4. Confirm every manifest asset path resolves to a packaged file and no packaged asset is silently omitted from the inventory.
5. Parse `raw/source.json` and `normalized/index.json` as JSON without rewriting the raw file.
6. Validate normalized-index source pointers and explicit portrait/character references against available records/assets where the source schema makes that possible.
7. Report unknown source fields and unsupported record types without deleting them.
8. Fail atomically: invalid imports/exports must not replace a previously valid package or alter existing playthrough data.

## ICA and portrait handling

The canonical package owns the original supplied asset bytes. ICA may maintain its own managed references/cache through an adapter, but must not silently become a second competing source of truth.

- Keep explicit stable character IDs and portrait asset paths when available.
- Preserve multiple portraits and source ordering/selection metadata when available.
- Preserve aliases only when explicitly present or manually confirmed.
- Do not classify scene/background assets as character portraits based only on image appearance or filename.
- Missing or ambiguous mappings are warnings, not permission to invent a replacement.
- Deleting an ICA mapping/cache must not delete the canonical package's original asset.

The exact normalized-index representation for character/lore records will be finalized only after authorized source fixtures are inspected. The wrapper schema deliberately does not pretend to define FictionLab's internal record model.

## Versioning and compatibility

- Package wrapper version and FictionLab source-format version are separate.
- Add a new wrapper schema version for breaking changes to required layout or manifest semantics.
- Unknown manifest fields should be retained by readers where possible.
- A runtime must reject unsupported major wrapper versions clearly, not partially import them.
- Normalized indexes may be regenerated; raw source and original assets must remain preserved.
- Both exporter and runtime must run the same manifest fixtures and package-integrity regression suite.
