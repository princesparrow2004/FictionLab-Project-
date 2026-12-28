# FictionLab SillyTavern Runtime — Thin-Slice MVP

**CI verification baseline:** main at f1c022a — **215/215 automated tests passing**. This is Node-level verification, not confirmation of live SillyTavern or Android runtime behaviour.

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
- ### Hidden lore and discovery

- Hidden entries remain excluded from the viewer, search, previews, and ordinary discovery lists until their stable ID is in this chat's `discoveredIds`.
- Undiscovered hidden entries never become normal active lore through pinning, Full-Scenario, links, descriptive matching, or semantic candidates.
- The only normal-activation exceptions are: (a) a valid parsed date window currently matches `currentStoryDate` (for any title prefix or record type, including when futureLoreMode is `blocked`); or (b) the valid date window has fully passed and a direct non-date trigger or cleaned-title match recalls the past public event.
- Future-dated, inter-window-gap, and undated undiscovered hidden entries may enter only the separate concealed consistency section after a direct trigger/cleaned-title match or a one-hop link from an active primary parent, and only when `futureLoreMode` is `concealed`. In `blocked` mode they remain excluded.
- A future window is before the earliest parsed date; a past window is after the latest parsed date; a gap between parsed windows is neither. Undated `News:` titles and `type: "event"` records retain the fail-closed date guard.
- Hidden entries never add themselves to `discoveredIds`. Once explicitly discovered, they follow ordinary activation rules. Concealed lore never cascades as a link parent.


- Linked expansion is cycle-safe. Intimacy entries are not suppressed unless explicit variant selection or type filters request it.
- Unlimited / Full-Match is the default. Budget cap `0` means unlimited; optional caps measure rendered characters or approximate tokens (four characters per token). `/fl-inspect` reports omitted lore IDs.
- `/fl-inspect` prints the latest activation trace, date-gating status, budget usage, and omitted IDs.

## Verified Phase 0–2 retrieval and prompt behaviour

The automated suite at f1c022a covers deterministic trigger/keyword, cleaned-title, parsed-date, pinned, and Full-Scenario matching; one-hop primary-parent linked traversal with cycle protection and deduplication; hidden-lore and multi-window date gates; corpus-specific descriptive character matching (including demographic nouns, with suppression when more than two character candidates tie); deterministic non-overlapping score bands and merged provenance; immutable fingerprinted index caching; and the optional external `evaluateScenarioAsync()` hook.

Prompt regressions cover immutable pinned-safe trimming, the active date-matched event `SCHEDULED:` prefix (excluding `News:` and past-dated entries), the concealed consistency header ending “Never state or confirm it.”, and per-line `/fl-inspect` skipped-record trace formatting.

## Deliberate MVP boundaries

- Runtime-wired semantic retrieval, built-in embedding models, a player-facing lore browser/search, and ICA message-stream rendering are not implemented. Only the optional pluggable `evaluateScenarioAsync()` hook exists for explicit external callers; the extension runtime does not invoke it. NexusMemory-ICA portrait hooks are not wired into the core extension. ZIP extraction and complete canonical manifest/file inventory validation are implemented; the blueprint viewer is a read-only developer-facing view, not a player-facing lore browser.
- Canonical folder and ZIP imports validate required core paths, safe paths, file inventory, declared sizes and SHA-256 checksums, lore IDs, normalized-index references, and asset bindings. Standalone JSON imports do not have a canonical manifest to validate.
- Scenario-specific date formats must be normalized to ISO by an explicit adapter. Unsupported/custom calendars without a matching adapter use plain trigger matching rather than guessed calendar semantics.
- State overlay is explicit runtime-owned state. No undocumented conditional fields are read from FictionLab source records.
- Browser IndexedDB/localforage stores immutable scenario payloads; SillyTavern extension settings store optional per-scenario adapter configuration (with legacy localStorage configuration still readable). Chat metadata stores the lightweight blueprint reference and mutable playthrough state. Storage failures are shown in the drawer and console. If the referenced blueprint is absent in another browser/device, generation is blocked and the drawer instructs the user to re-import the scenario; there is no silent lore-free fallback.
- The first-name dialogue tag is not used as an identity matcher. Character identity helper matching requires the full title or explicit aliases and flags first-name collisions.

## Verification limits

The 215/215 result is automated Node/CI coverage only. It does not mark live SillyTavern prompt-hook compatibility, group-chat/swipe/continuation behaviour in the host, or Android layout/performance checks complete. The dedicated FictionLab exporter is a separate unimplemented workstream.

## Tests

Run:

```sh
npm test
```


### Story-date headers, past events, and concealed lore

Automatic `Date:` labels are line-anchored in the first three non-empty assistant-header lines; a mid-line label such as `Letter | Date: 4 May 1920` is not a date header. A leading `📅` marker remains accepted, as do bare-date first pipe segments. Past-dated entries can be recalled when a non-date trigger or cleaned title is mentioned; generic category prefixes (such as `Event:`) and a leading English article (`The`, `A`, or `An`) are ignored for title matching.

`futureLoreMode` is a persisted extension setting: `concealed` is the default and `blocked` restores strict blocking. Undiscovered hidden entries never become normal active lore through pinning, Full-Scenario, links, descriptive matching, or semantic candidates. They activate normally only when a valid parsed date window currently matches the in-world date (even in blocked mode), or when a past date window is recalled by a direct non-date trigger/cleaned-title match. Future-dated, inter-window-gap, and undated hidden entries are consistency-only: direct trigger/title matches or one-hop links from active primary parents may place them in concealed context only in concealed mode; blocked mode excludes them. Undated `News:` and `type: "event"` entries remain fail-closed. Hidden entries never auto-discover themselves. The concealed section explicitly says characters do not know it, is injected at IN_CHAT position 1, Depth 1, System role 0 with `scan = false`, and concealed parents do not cascade.

### Semantic retrieval boundary

Semantic retrieval is not wired into the SillyTavern extension runtime. The only implemented semantic surface is the optional, pluggable `evaluateScenarioAsync()` provider hook for callers that explicitly invoke it; the extension generation interceptor continues to use deterministic `evaluateScenario()` and does not call a semantic provider.
