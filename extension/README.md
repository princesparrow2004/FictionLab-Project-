# FictionLab SillyTavern Runtime — Thin-Slice MVP

This is an independent SillyTavern extension. It does not modify SillyTavern core and does not call FictionLab services.

## Install for development

1. Place this folder at `SillyTavern/public/scripts/extensions/third-party/FictionLab`.
2. Restart/reload SillyTavern and enable **FictionLab Scenario Runtime** in the extension manager.
3. Open the FictionLab drawer.
4. Select a canonical package folder or ZIP archive (the runtime validates the manifest, declared paths, file sizes, SHA-256 checksums, and cross-file references), or select a standalone scenario JSON export.
5. A loaded blueprint is bound to the active chat through `chatMetadata`; it is not automatically applied to other chats.

## Runtime behaviour

- Immutable source blueprints are stored once in browser storage, keyed by scenario ID plus SHA-256 content hash. SillyTavern's `SillyTavern.libs.localforage` is preferred; native IndexedDB is the fallback, with in-memory storage for Node tests. Each chat stores only `blueprintId`, `contentHash`, chat/character binding fields, and mutable playthrough state in `chatMetadata`.
- Per-chat `functionlabPlaythroughState` in `context.chatMetadata`, persisted with `context.saveMetadata()`: `currentStoryDate`, `discoveredIds`, and `stateOverlay`.
- Prompt injection uses SillyTavern's numeric enums: IN_CHAT position `1`, System role `0`; custom instructions at depth 1 and lore at depth 2.
- Deterministic trigger scanning covers a configurable recent-message window across user and assistant messages.
- Date gating applies to parseable date triggers on any lore type. ISO and English month-name formats are supported, with surrounding punctuation ignored during parsing while raw triggers remain unchanged. Date-extractor captures use the same parser, including `D MMM YYYY` and `MMM YYYY`. Day triggers fire only on that day; month triggers fire only within that month. Content text and titles are never used as date sources.
- Story-date precedence is manual date, then per-scenario regex, then automatic assistant-header detection. Manual dates persist until cleared; regex and auto-header dates are recalculated from the newest matching message in the full chat. Auto-header detection reads only marked, labeled, or pipe-structured header lines in the first three non-empty lines of assistant messages. Date gating is off when no valid date is available.
- Optional per-scenario date-extractor regex, flags, capture group, and normalization map are configured from the drawer. The newest matching date anywhere in the chat wins; a configured regex disables auto-header fallback.
- Hidden entries stay marked hidden and are not intended for player-facing lists before discovery, but can activate for the model after deterministic trigger/date gates pass.
- Linked expansion is cycle-safe. Intimacy entries are not suppressed unless explicit variant selection or type filters request it.
- Unlimited / Full-Match is the default. Budget cap `0` means unlimited; optional caps measure rendered characters or approximate tokens (four characters per token). `/fl-inspect` reports omitted lore IDs.
- `/fl-inspect` prints the latest activation trace, date-gating status, budget usage, and omitted IDs.

## Deliberate MVP boundaries

- Semantic retrieval, a player-facing lore browser/search, and ICA message-stream rendering are not implemented. ZIP extraction and complete canonical manifest/file inventory validation are implemented; the blueprint viewer is a read-only developer-facing view, not a player-facing lore browser.
- Canonical folder and ZIP imports validate required core paths, safe paths, file inventory, declared sizes and SHA-256 checksums, lore IDs, normalized-index references, and asset bindings. Standalone JSON imports do not have a canonical manifest to validate.
- Scenario-specific date formats must be normalized to ISO by an explicit adapter. Unsupported/custom calendars without a matching adapter use plain trigger matching rather than guessed calendar semantics.
- State overlay is explicit runtime-owned state. No undocumented conditional fields are read from FictionLab source records.
- Browser IndexedDB/localforage stores immutable scenario payloads; SillyTavern extension settings store optional per-scenario adapter configuration (with legacy localStorage configuration still readable). Chat metadata stores the lightweight blueprint reference and mutable playthrough state. Storage failures are shown in the drawer and console. If the referenced blueprint is absent in another browser/device, generation is blocked and the drawer instructs the user to re-import the scenario; there is no silent lore-free fallback.
- The first-name dialogue tag is not used as an identity matcher. Character identity helper matching requires the full title or explicit aliases and flags first-name collisions.

## Tests

Run:

```sh
npm test
```


### Story-date headers, past events, and concealed lore

Automatic `Date:` labels are line-anchored in the first three non-empty assistant-header lines; a mid-line label such as `Letter | Date: 4 May 1920` is not a date header. A leading `📅` marker remains accepted, as do bare-date first pipe segments. Past-dated entries can be recalled when a non-date trigger or cleaned title is mentioned; generic category prefixes (such as `Event:`) and a leading English article (`The`, `A`, or `An`) are ignored for title matching.

`futureLoreMode` is a persisted extension setting: `concealed` is the default and `blocked` restores strict blocking. Concealed future or undiscovered-hidden lore is included only after a deterministic direct trigger/title match, in a separate consistency-only prompt section that explicitly says characters do not know it. The section is injected at IN_CHAT position 1, Depth 1, System role 0 with `scan = false`, so it cannot activate SillyTavern World Info. Concealed entries never update discovery state, obey disabled IDs/type/variant filters, and linked expansion may reach them by one hop only; concealed parents do not cascade.