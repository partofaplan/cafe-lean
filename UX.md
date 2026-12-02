# Cafe Lean — UX iteration brief

You are iterating on **Cafe Lean**, a web app for running Lean Coffee meetings (participants add topics → vote with a fixed budget → discuss in vote order on a per-topic timer). It has four surfaces: landing page, host/facilitator screen, participant screen, and a big-screen "board", plus a post-meeting summary page. The dev server runs on `localhost:3200`.

A hands-on UX test (host + one participant, desktop and ~400px width) produced the findings below. Your job is to fix them in priority order without regressing what already works.

## How to work

1. **Orient first.** Read the codebase and map each finding below to the files/components involved. Identify how meeting state is stored and synced (the real-time sync is good — don't destabilize it). Report the map and a short plan before writing code.
2. **One finding per commit**, in the priority order below. Each commit message references the item ID (e.g. `P0-3`).
3. **Reproduce before fixing.** Each item has repro steps. Confirm the bug exists, fix it, then confirm it's gone.
4. **Test.** Add or extend automated tests where the project has a test setup (unit tests for state/validation logic; Playwright for flows). For multi-user behavior, drive two browser contexts (host + participant) against the same meeting code.
5. **Visual verification.** For any layout change, take Playwright screenshots at **1440×900, 1280×900, 900×800, and 390×844**, in both light and dark themes, and inspect them before calling the item done.
6. **Ask before changing the meeting model.** Items marked 🔶 change product behavior. Propose the approach (data model + UI) and wait for approval before implementing.
7. Keep the existing voice: plain, friendly copy; one obvious "next step" button for the host.

## Preserve (do not regress)

- No-signup join via QR, link, or typed code; codes are case-insensitive.
- Auto-assigned editable anonymous names; "Nobody sees who added what."
- Live sync of participants, topics, votes, notes, and reactions across all surfaces (~1s).
- Clear error copy on bad join codes; the localhost-on-phone warning.
- Single primary "next step" host button that relabels per phase.
- End-meeting confirmation that states how many topics are undiscussed.
- Summary page with copy/download, decisions per topic, and "Still to discuss."
- Accessibility baseline: no unlabeled controls, `lang` set, `role=timer` and live regions present, `prefers-reduced-motion` honored.

---

## P0 — Fix first (data loss, accidental irreversible actions, core-method gaps)

### P0-1 🔶 Add "continue or move on" voting when a topic's timer expires
Lean Coffee's defining mechanic is missing: when a topic's time is up, the group votes (thumbs up / sideways / down) on whether to keep going.
- When the discussion timer hits zero (and on demand from the host), participants get a prominent vote prompt; host and board show the live tally.
- Host resolves it: **Extend** (by the configured topic length, or a shorter configurable extension) or **Next topic**.
- Make it a setting, on by default.
- **Accept:** with 2 participants, letting a topic's timer expire shows the prompt on both participant screens, the tally on host and board, and either host choice works.

### P0-2 Prevent double-click phase skipping
The "Start voting" button becomes "Discuss the top topic" in the same position, so a double-click skips voting entirely (even at 0 votes).
- Ignore clicks on the primary button for ~1s after a phase transition, and/or confirm when advancing with no votes cast ("No one has voted yet. Start discussing anyway?").
- Apply the same debounce to every phase transition.
- **Accept:** a rapid double-click on "Start voting" leaves the meeting in the Voting phase.

### P0-3 Make keyboard shortcuts safe
Single-key `N` advances the meeting whenever focus isn't in a text field; `P` pauses.
- Require a modifier, or require `N` to be pressed twice within a short window, or show a confirmation toast with **Undo** for ~5s. Pick one and apply it consistently.
- Add an **Undo** for the most recent phase or topic transition regardless of how it was triggered.
- **Accept:** pressing `n` once with focus on the page body does not change the phase irreversibly.

### P0-4 Stop Escape from discarding notes
Typing a decision in the Notes dialog and pressing Esc silently discards it.
- Either autosave the draft (preferred: save on close, debounced autosave while typing) or confirm discarding unsaved changes on Esc, backdrop click, and Cancel.
- **Accept:** type a note → Esc → reopen → the text is still there (or the user was explicitly warned).

### P0-5 Fix dropped topics on rapid submit
Adding three topics quickly with Enter cleared the input on the third, but the topic never appeared and no error showed. Resubmitting slowly worked.
- Find the race (in-flight request lock, rate limit, or optimistic-update bug). Queue submissions or keep the text in the input until the server confirms.
- If something is rejected (rate limit, length, etc.), keep the text and show an inline error.
- **Accept:** a Playwright test submitting 5 topics as fast as possible results in 5 topics on all clients.

### P0-6 🔶 Ending the meeting must not mark the current topic "Done"
A topic discussed for 10s gets marked ✓ Done and counts as "discussed" in the summary. Confetti also fires when topics remain undiscussed.
- On End, a topic that's mid-discussion gets a distinct state (e.g. "Partly discussed"), or the host chooses in the end confirmation.
- The summary reflects that accurately.
- Celebratory confetti only when every topic was covered, or tone it down otherwise.

---

## P1 — Flow and clarity

### P1-1 Make settings saving consistent
Setup-page settings apply without clicking **Save settings**, so that button is misleading. Invalid values show only the first error, in a toast that covers the primary button.
- Pick one model: autosave (remove the button, show a subtle "Saved") or explicit save (warn on navigating away with unsaved changes). Autosave is preferred.
- Validate inline per field (message under the field, `aria-invalid`, `aria-describedby`), and report all invalid fields at once.
- Toasts must never cover the primary action. Reposition the toast region.

### P1-2 🔶 Duplicate detection and merging
- Warn participants when a new topic closely matches an existing one (case- and whitespace-insensitive at minimum): "Similar topic already exists — add anyway?"
- Give the host **Merge** (combine two topics and their votes; keep one title, editable).

### P1-3 🔶 Reduce accidental voting bypass
Every topic has a **Discuss** button during topic collection, which lets the host skip voting.
- Hide per-topic Discuss during Collecting and Voting, or tuck it into an overflow menu labeled "Discuss now (skip voting)".

### P1-4 Sort by votes during voting, and default to hidden totals
- In the host's To discuss column (and on the board), order topics by vote count during voting, with a subtle animation that respects reduced motion.
- Default **Hide vote totals until voting ends** to ON to reduce bandwagoning.

### P1-5 Make the paused state visible to everyone
Only the host sees "(paused)". Participants and the board just see a frozen, dimmed timer.
- Show an explicit "Paused" label or badge next to the timer on every surface, and announce it via the existing live region.

### P1-6 Fix header layout collisions
The hint text above the primary button ("Share the join link, then start.", "Meeting ended. To carry on…") overlaps the "3 Discuss" stepper at ~1275px and ~900px. Long topic titles in "Discussing: …" push the primary button around.
- Rework the host header as a proper grid: stepper and phase title, then the timer, then the hint and primary button. No absolutely positioned text.
- Clamp the current topic title to 2 lines with the full text available on hover/focus.
- **Accept:** no overlap in screenshots at all four verification widths, with a 150-character unbroken topic title.

### P1-7 Use the space on host and board layouts
- Host: during Collecting/Voting, give To discuss the most width (or collapse empty Discussing/Done columns into compact placeholders).
- Board: equalize column widths, or size by content, so Done cards don't wrap to four lines. The board is read from across a room: prioritize the current topic, timer, and join info at large sizes.

---

## P2 — Polish

- **P2-1** Custom meeting code: filter invalid characters as the user types; don't repeat the hint as the error message.
- **P2-2** Generate codes from an unambiguous alphabet (exclude 0/O, 1/I/L, 2/Z, 5/S, 8/B).
- **P2-3** Clarify host counting: either include the host in "taking part" or label it "N participants (+ you)". Show "0 taking part" clearly when everyone has left.
- **P2-4** "More" menu: remove the duplicate **End**; make toggles state-explicit (a switch control, or "Chime: On"/"Reactions: On" with a checked state).
- **P2-5** At phone width, keep text labels (or add visible tooltips) on header icon buttons: Open board, Show join code, Copy join link.
- **P2-6** Show join code dialog: show the code itself in very large type alongside the QR and URL. Hide or disable it after the meeting ends.
- **P2-7** Replace the raw "Not found" page with a branded 404: friendly copy, a link home, and a join-code input.
- **P2-8** After ending: remove the duplicated "Meeting ended" text and disable controls that no longer apply (Settings, Pause, +1 min).
- **P2-9** Summary: hide "Longest chat" when it names the same topic as "Most wanted." Add an optional meeting name (set at creation, editable), shown in the header and summary.

---

## Not yet verified — please test and report

- Behavior when a topic's discussion timer reaches 0 (does anything happen today?).
- 5+ simultaneous participants: vote contention, topic ordering, sync lag.
- Reconnect behavior: participant loses network for 30s, then returns (state restored? votes kept? same anonymous name?).
- Participant screen at 390×844 through every phase, including the reaction bar not covering content.
- Keyboard-only and screen-reader pass through the host flow (focus order, focus return after dialogs close, dialog focus traps).

## Definition of done (per item)

- The repro steps no longer reproduce the issue.
- Tests are added or updated and passing.
- Screenshots are checked at all four widths in both themes for any UI change.
- No regressions to the "Preserve" list.
- A one-line changelog note in the commit describing the user-visible change.