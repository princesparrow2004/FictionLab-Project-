# Initial Testing Issue Log

**Repository:** `princesparrow2004/FictionLab-Project-`  
**Branch:** `main`  
**Purpose:** Record issues and follow-up behaviour questions identified during the initial manual testing phase of the SillyTavern runtime. This log is the source of truth for the items we will review before resuming feature development.

## Testing status

- [ ] Initial testing in the target SillyTavern environment completed.
- [ ] Every reported issue has a reproducible description and expected behaviour.
- [ ] Issues and enhancement candidates have been triaged and prioritised.
- [ ] Fixes and regression tests completed.
- [ ] Retesting confirms reported defects are resolved and agreed behaviour is verified.
- [ ] Feature development may resume.

## Issue register

### Open issues and follow-up candidates

### [TEST-001] Contextual activation continuity for ongoing topics
- **Status:** Open — behaviour to verify; enhancement candidate, not yet a confirmed defect.
- **Priority:** Medium (provisional; reassess after manual testing).
- **Area:** Lore retrieval / Activation lifecycle.
- **Environment:** SillyTavern runtime; exact version, device, and configuration to be recorded during reproduction.
- **Scenario / fixture:** A conversation introduces a topic such as the Winter Ball, activating a lore entry whose trigger matches that topic. The conversation then continues discussing the same subject without repeating the exact trigger phrase.
- **Steps to reproduce:**
  1. Mention a topic that matches a lore entry's trigger (for example, “Are you attending the Winter Ball?”).
  2. Continue the same discussion in later turns without repeating “Winter Ball” (for example, “I haven't decided yet” and “You should come with me”).
  3. Continue beyond the point where the original trigger message falls outside the configured `scanDepth` window.
  4. Observe when the entry stops being included in the evaluated lore output.
- **Expected behaviour to explore:** Once activated, an entry should be able to remain active while the conversation is clearly continuing the same subject, even when the exact trigger phrase is not repeated. It should deactivate when the conversation genuinely moves on.
- **Actual behaviour / current implementation understanding:** The current evaluation scans a bounded recent-message window. An earlier trigger can continue matching while its message remains in that window; after it falls outside the window, topic continuity alone does not currently keep the entry active. This source-level understanding must be confirmed in the actual SillyTavern test environment.
- **Evidence:** Pending initial manual testing. Record the configured `scanDepth`, turn sequence, and `/fl-inspect` output when tested.
- **Frequency:** Not yet tested.
- **Data-loss or safety impact:** No data loss identified. Potential relevance/context omission if an entry drops while its subject is still being discussed.
- **Notes / proposed direction:** Explore contextual activation continuity without requiring exact phrase repetition. Avoid keeping unrelated entries alive indefinitely; continuity should end on a genuine topic change. Do not implement until current runtime behaviour has been verified and the initial testing findings have been reviewed.
- **Regression test required:** Yes. Cover continuation without repeated exact triggers, genuine topic changes, unrelated-topic transitions, and bounded/non-indefinite retention.
- **Resolution:** Deferred for review after initial testing; no implementation yet.

### Resolved issues

<!-- Move an issue here only after its fix and relevant regression/retest are verified. -->

## Issue entry template

Use this structure for each issue:

```markdown
### [TEST-002] Short descriptive title
- **Status:** Open
- **Priority:** Critical / High / Medium / Low (triage after understanding impact)
- **Area:** Import / Retrieval / Prompt assembly / State / UI / Storage / Compatibility / Other
- **Environment:** SillyTavern version, device/browser, and relevant configuration
- **Scenario / fixture:** Scenario and chat conditions needed to reproduce
- **Steps to reproduce:**
  1. ...
- **Expected behaviour:** ...
- **Actual behaviour:** ...
- **Evidence:** Screenshots, logs, prompt excerpts, or relevant /fl-inspect output
- **Frequency:** Always / Intermittent / Once / Not yet tested
- **Data-loss or safety impact:** None / Possible / Confirmed — explain
- **Notes / suspected cause:** Keep hypotheses separate from confirmed facts.
- **Regression test required:** Yes / No — explain
- **Resolution:** Pending
```

## Triage and handling rules

1. Record user-reported behaviour faithfully. Do not convert an unverified suspicion into a confirmed defect.
2. Assign sequential IDs (TEST-001, TEST-002, ...); never reuse an ID.
3. Keep separate issues separate unless investigation proves they share one root cause.
4. Prioritise data loss, incorrect prompt injection, hidden/future lore disclosure, and cross-chat state leakage above cosmetic issues.
5. Do not mark an issue resolved merely because a code change was made. Require a regression test where practical and a successful retest.
6. Preserve reproduction details and evidence when moving an issue to Resolved.
7. During the initial testing phase, focus on identifying and documenting defects. Keep enhancement candidates clearly labelled and defer implementation until the logged findings have been reviewed.
8. Update this file incrementally as issues are reported; do not replace earlier reports with a summary.

## Initial testing scope

Use this as a coverage guide, not as a list of assumed defects:

- Scenario import and source-data preservation.
- Lore matching, scoring, ordering, and linked-record activation.
- Hidden, date-gated, event, secret, and intimacy eligibility.
- Full-Scenario and Unlimited / Full-Match behaviour.
- Prompt contents, ordering, placement, budget, and overflow handling.
- Per-chat state isolation and chat switching.
- Group chats, swipes, rerolls, and continuations.
- /fl-inspect explanations and skipped-record diagnostics.
- Portrait/ICA integration when enabled, and runtime operation when ICA is disabled.
- Android/mobile layout, responsiveness, and performance.
- Activation retention when a topic continues without repeating its exact trigger, and deactivation after a genuine topic change.

---
This is a live testing log. New reports should be appended as individual entries, with status changes and resolution evidence maintained here.
