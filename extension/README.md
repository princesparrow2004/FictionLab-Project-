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

## FictionLab Scenario View

The Scenario View (Details / Story / Lore / Settings inside the SillyTavern drawer) renders the FictionLab export as follows:

**Authoritative rendered content**
- Details: scenario title, tags and description from the export metadata; the introduction from `customIntroduction` (Quill HTML, sanitized at render time) or `description`; record, character, monster and asset counts; the character/monster portrait gallery.
- Story: structured story fields (`customGreeting`, `scenario`, `description`).
- Lore: the 11 structured record types (character, intimacy, rule, lore, faction, location, item, monster, starts, event, secret), grouped into collapsible type-based category accordions with live item counts, in source order.
- Settings: scenario ID, source format, record/asset/added/modified/deleted counts and the edit actions (Add Entry, Bulk Pin/Unpin, Export, Reset).

**Preserved snapshots, not authored content**
`tabsData.*.rawText` and `tabsData.*.images` are full-page website captures (navigation, page controls, scenario fields). Every tab of the real export captures the same page, so they cannot be segmented into reliable per-tab authored content. They are preserved on the blueprint for diagnostics, compatibility and data recovery (never deleted), and the view shows them as "preserved, not rendered" notices instead of dumping the same capture into every tab. The 154-image catalogue is never repeated once per tab; only validated assets from the resolved catalogue render as images. Unsupported captured structures (inputs, textareas, rich editors) remain preserved and are explicitly flagged as not rendered. All imported content is escaped text, never executable HTML.

**Lore cards and actions**
Each record is a distinct card in its type category: title, type pill, optional short description, optional long content behind an explicit Show/Hide toggle (text is never destroyed), status badges (Pinned, Hidden, Smart off, weight), linked-piece navigation buttons, and an action area with explicit labeled buttons — Edit, Pin/Unpin, Hide/Show, Smart on/off, Delete — plus aria labels and focus-visible states. Add Entry opens the editor; Edit pre-fills it; Save persists through per-chat edits and re-renders from fresh state; Delete requires confirmation and removes only the selected record. Unknown record types fall back to a visible UNKNOWN category.

**Image rendering rules**
- Rich-text images: `fl-image-inline` — max-width 100%, height: auto, never cropped, bounded max-height, removed on load failure.
- Scenario/gallery portraits: `fl-image` inside explicit aspect-ratio frames; `object-fit: cover` only where cropping is intentional.
- Lore thumbnails: compact 64px `fl-lore-thumb`, removed on load failure, never full viewport.
- No image may overflow its container; verified at 320/360/393/430px viewports.

**Mobile verification (manual; no browser harness is installed)**
The repository has no browser automation dependency, so mobile behaviour is verified by unit/layout tests plus the following repeatable SillyTavern check:
1. Install the extension, import the Lunmare fixture, open the FictionLab drawer on a phone (or DevTools at 320–430px width).
2. Open each tab: no horizontal overflow, no image wider than its parent, no giant blank image areas, no repeated full-page text, no repeated image catalogue.
3. Lore tab: categories show headings and counts; every card is distinct with visible Edit/Pin/Hide/Smart/Delete buttons that are tappable without zoom and not hidden behind accordions.
4. Open Add Entry, edit a record, toggle Pin/Hide/Smart, delete a record: the view re-renders from the persisted state and shows the change immediately.
5. Open the editor; trigger a save failure (e.g. storage unavailable): an inline error shows and the editor input is retained.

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

The automated result is Node/CI coverage only. It does not mark live SillyTavern prompt-hook compatibility, group-chat/swipe/continuation behaviour in the host, or Android layout/performance checks complete. The dedicated FictionLab exporter is a separate unimplemented workstream. Live SillyTavern/provider/Android verification for Conversation Memory remains outstanding after R6.

## Conversation Memory

FictionLab Conversation Memory records what actually happened in a particular chat: scene and chapter summaries, notable events, decisions and promises, relationship changes, and persistent conversational facts. Every accepted claim is validated against exact source evidence spans before publication, and previously valid memory is never replaced by a failed generation.

### Automatic memory generation

Automatic extraction is connected to chat lifecycle events (message sent/received/edited/deleted, chat changed/created/loaded). When the conversation source fingerprint changes, the runtime reconciles evidence, invalidates stale claims, and schedules a durable extraction job through the independent Memory profile worker. Automatic generation is **enabled by default**.

Automatic generation does not regenerate unchanged sources unnecessarily. Ordinary source reconciliation (evidence invalidation, deletion handling, erasure protection) continues regardless of the automatic-generation setting.

### Manual generation

A **Generate Memories** button in the Memory panel triggers forced regeneration of the recent conversation history (not merely the last message). It:
- Requires a valid chat and branch identity.
- Requires a valid, supported Memory profile.
- Captures a fresh canonical source snapshot and source fingerprint.
- Reuses the existing durable job store and chunk workers.
- Supports forced regeneration of unchanged sources.
- Preserves existing valid memory until successful replacement publication.
- Prevents duplicate concurrent manual requests (in-flight deduplication).
- Prevents stale jobs from publishing into another chat (storage-key and lease fencing).
- Preserves revision, lease and erasure-ledger fencing.
- Supports cancellation where safely supported.
- Displays meaningful failure information.

For large conversations, the chunk worker splits the source range into bounded chunks, extracts each independently with lease fencing, and publishes atomically only after all chunks complete and evidence validation passes.

### Automatic generation toggle

A persistent automatic-generation toggle is stored in FictionLab-owned extension settings (`memoryAutoGeneration`). It is enabled by default.

- Disabled: no new automatic extraction jobs are scheduled on chat/message events.
- Enabled (default): automatic extraction jobs are scheduled when sources change.
- Manual generation remains available regardless of the toggle.
- Source reconciliation, message edit/deletion invalidation, and erasure protection continue while disabled.
- Pending work is not silently discarded; re-enabling resumes eligible work.
- Chat switching does not transfer settings or jobs across chat identities.

### Execution status

The Memory panel displays live execution status scoped to the active chat identity:

Idle, Waiting for profile, Queued, Planning extraction, Extracting chunks, Generating summaries, Publishing, Completed, Retry scheduled, Failed, Cancelled.

Manual generation publishes `Queued` immediately when the job is enqueued, and the panel refreshes execution status periodically while a job is queued or active so worker transitions (queued → extracting → publishing → completed/failed) appear without a page reload. Progress is shown only where the worker can establish it (completed/total chunks); no percentages are fabricated. Polling stops when the operation reaches a terminal state or the active chat identity changes, and stale status reads never overwrite another chat's UI. On completion, the saved claims and summaries are re-rendered from the newly published memory.

Form controls in the Memory panel (such as the Automatic memory generation checkbox) use compact native checkbox dimensions and dark-themed inputs, selects, textareas and buttons with visible borders and high-contrast text.

### Provider compatibility

Memory generation uses SillyTavern's public-but-undocumented `ConnectionManagerRequestService` to send requests to an independently selected saved profile. The active chat connection, credentials and sampler settings are never switched. Minimum verified host release: SillyTavern 1.20.2.

Chat Completion provider mappings (sampler allowlists):
- OpenAI, OpenRouter (no provider-routing overrides), DeepSeek, Mistral, Groq, xAI: temperature, top_p, frequency_penalty, presence_penalty.
- Claude: temperature, top_p, top_k (requires a `claude-*` model ID).
- Gemini via Makersuite / Vertex AI: temperature, top_p only (requires a `gemini-*` model ID; no Gemini safety settings are sent). `gemini-3.5-flash-lite` is a supported configuration, not a mandatory dependency.
- Azure OpenAI: temperature, top_p, frequency_penalty, presence_penalty (requires a saved endpoint/region URL).

Text Completion backend mappings (sampler allowlists):
- KoboldCpp: temperature, top_p, top_k, min_p, rep_pen (requires a saved endpoint).
- Ooba, Tabby, Aphrodite, vLLM: temperature, top_p, top_k, min_p, repetition_penalty (requires a saved endpoint).

Custom profiles are rejected because SillyTavern rebuilds Custom request settings from active chat settings, so independent sampler isolation cannot be guaranteed. This is an intentional isolation safeguard and is not weakened.

Provider-enforced JSON schema (responseSchema) support is not assumed. All provider responses are validated after return against exact source evidence, source hashes, branch identity, evidence spans, and claim ownership. Invalid or partially grounded output is never accepted merely because it is syntactically valid JSON.

AI Credits, CallMissed and NanoGPT are provider display names; their actual API-map family and compatibility cannot be determined from display name alone and require live-host verification.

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
