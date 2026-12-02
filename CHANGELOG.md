# Changelog

## 3.2.0 (2026-12-02)

Fixes from a hands-on UX review (`UX.md`). Also includes 3.1.1, which was not released on its own.

### Added
- Undo: for ten seconds after any step (next topic, start voting, end the meeting, a card moved), the host can take it back.
- Meetings can have an optional name, set on the setup page or in Settings. It shows on every screen, in the tab title, as the summary heading and in the Markdown export.
- Near-duplicate topics: participants are asked "A similar topic already exists… Add anyway?", and the host can merge two topics. Their votes and notes are combined, and the host can edit the title.
- A topic still being discussed when the meeting ends is marked "Partly discussed" everywhere, including the summary.
- A "Paused" badge on every screen, announced to participants and to the host's screen reader.
- A friendly not-found page with a box for the meeting code and a link home.

### Changed
- Vote totals are hidden until voting ends by default (`HIDE_VOTES=false` turns this off). The board ranks topics by votes as they come in.
- Per-topic Discuss buttons appear only once voting is over. Starting the discussion with no votes cast asks first.
- Keyboard shortcuts need a second press. The next-step button ignores a second click for a moment after each step.
- Setup settings save as you type, and every invalid field is explained under itself.
- The host header is one tidy grid at every width, and a long topic title stops at two lines (the full text shows on hover and focus). Empty columns shrink so the waiting topics get the room. On the board, empty columns step aside and the current topic is not repeated in a narrow column.
- Generated meeting codes leave out look-alike characters (0/O, 1/I/L, 2/Z, 5/S, 8/B). The custom code box only takes letters and numbers.
- The host count reads "N people + you". More has no second End button, and Chime and Reactions are on/off switches. On phones the sharing icons keep a word under them. "Show join code" shows the code in large type.
- After the meeting ends, "Meeting ended" shows once and controls that no longer apply are disabled.
- Confetti only when every topic was covered. The summary no longer names the same topic as both "Most wanted" and "Longest chat".

### Fixed
- Notes are saved as they are typed, so Escape or a click outside cannot lose them. Notes typed without a connection are kept and saved when it comes back.
- Topics typed and sent quickly are never lost. A refused topic stays on screen with the reason.
- A double click on "Start voting" no longer skips voting.

## 3.1.1 (2026-12-02, released as part of 3.2.0)

### Changed
- A less playful typeface: headings, buttons and labels use Bricolage Grotesque (self-hosted, SIL Open Font License) instead of the rounded Fredoka. The mascot, beans, reactions and confetti are unchanged.

## 3.1.0 (2026-12-02)

### Added
- The host can vote from the host screen. While voting is open each topic there has the same − / bean / + control participants have, and the host's remaining votes are shown with the other numbers. The host has the same number of votes as everyone else and one ballot that follows them to any device they run the meeting from. They count as someone who has voted, and are still not listed or counted as a participant.
- While voting is open the host's waiting list keeps its order, so cards do not move under the pointer.

## 3.0.0 (2026-12-01)

A redesign for fun. The 2.0 look was clear but bland; this release keeps the same meeting flow and gives it a personality.

### Added
- A coffee-cup mascot that says what to do at each step and changes mood with the meeting.
- The timer is a cup that empties as time runs out, with an optional chime when it is empty (the bell on the board and facilitator screens; off until someone turns it on).
- A friendly nickname and coloured face for everyone, or their own name if they tap it and type one. Names are shown once three people have joined and are never linked to topics or votes.
- An End button on the host's main controls, and a proper goodbye on the board ("That's a wrap!") with a button to the summary.
- Reactions: while a topic is discussed, participants can send one of six emoji that float across every screen. The host can switch them off.
- Confetti when the meeting ends and when the board reveals the winning topic; highlights at the top of the summary (most wanted, longest chat, how much was covered).

### Changed
- Much less text on every screen: short headlines instead of paragraphs, pictures for the three steps, the join code shown as a QR on the setup page, timers and votes folded away showing their current values, and help that no longer pops up by itself.
- New visual design in both themes: bright "sticker" style, coloured paper notes for topics, the Fredoka display font (self-hosted).
- Votes are shown as coffee beans: the beans you have left in the header and the beans you gave on each topic.
- Font sizes follow the browser's default-font-size setting.
- New server events and fields: `react`, `set_name`, `set_reactions` (in), `reactions` (out), `people` and `config.reactions` in the meeting state, `you` in a participant's private state. New setting: `NAMES_MIN_PEOPLE` (default 3).

### Known limitations
- Unchanged from 2.0.0, except that font sizes now scale with the browser setting.
- Names people type for themselves are not moderated and the host cannot reset one; they are lost if the server restarts (nicknames come back).
- Whether it is fun is a matter of taste: it was judged by simulated first-time users, not yet by real ones (see `docs/hallway-test.md`).

## 2.0.0 (2026-12-01)

A hardening, feature and design release. Meetings created by 1.x keep working after the upgrade (facilitator tokens are migrated); participants of a meeting that is in flight during the upgrade get a fresh identity.

### Security
- Fixed a remote crash: one empty or malformed socket message from any client stopped the server. All messages are now validated and can never throw into the server.
- Participant identity is a signed, HttpOnly browser cookie; per-meeting ids are derived on the server. Client-supplied ids are ignored, so one browser has one ballot.
- Facilitator tokens are longer, stored only as a hash, compared in constant time and checked once per connection.
- Rate limits and caps: meeting creation, new browsers, code lookups, events per connection and per address, connections per address and per meeting, topics, meetings. State updates to a meeting are merged under load. Idle meetings expire.
- Security headers with a strict same-origin Content-Security-Policy (no inline scripts or styles).
- Dependencies updated (`npm audit` clean); CI audits on every pull request.
- Pull requests no longer publish the Docker image; publishing happens only from `main` after the full test suite passes.

### Fixed
- Pages stopped updating after any reconnect (phone sleep, server restart).
- Timers running at shutdown never fired after a restart.
- Votes could be removed after voting closed; votes could be placed on finished topics; topics could be added outside the collecting step.
- Countdown used the device clock; progress bar was wrong after adding a minute.
- Notifications (toasts) never appeared.
- A discussion timer kept running after its topic was finished.
- Participant count included boards and facilitators and never went down.
- A lost connection went unnoticed for up to half a minute while taps were silently dropped; it is now shown at once and controls wait until it is back.
- Setup page could lose settings and navigate before the server confirmed.
- State file is written atomically and flushed on shutdown.

### Added
- Guided facilitator flow: one "next step" button, labelled controls, buttons on each card (works on phones), facilitator can add topics, end-of-meeting state, notes for the current topic one tap away.
- "Continue on another device": a private QR code and link to run the meeting from a phone, on the setup and facilitator screens.
- Landing page forms, generated meeting codes, clear errors for unknown or taken codes.
- QR code and join address on the board; full-size join code from the facilitator screen.
- "Keep going / Not sure / Move on" question when a discussion's time is up.
- Optional hidden vote totals until voting ends.
- Participants can reword or delete their own topics while collecting.
- Facilitator notes and action items per topic; time spent per topic.
- Meeting summary page: copy as plain text, download as Markdown, print.
- Health endpoint used by Docker and Helm probes; graceful shutdown.

### Changed
- New visual design: warm light theme by default, dark theme following the device or chosen manually, phase stepper on every screen, large timer on the board, mobile-first participant and facilitator screens.
- Participants see "host" where the app used to say "facilitator", and plain words wherever a screen used to show a dash.
- Requires Node.js 22 or newer.
- New environment variables: `SESSION_SECRET`, `TRUST_PROXY`, `DATA_DIR`, `MEETING_TTL_HOURS`, `UNUSED_MEETING_TTL_HOURS`, `MAX_*`, `RATE_*` (see README).

### Known limitations
- Anonymous voting can still be gamed by clearing cookies or using several browsers; preventing that needs sign-in.
- State lives in one file on one instance: run a single replica, and expect meetings in progress to be lost if the instance's disk is not persistent (as on Cloud Run).
- Accessibility is checked automatically (axe, keyboard and contrast tests); it has not been tried with a real screen reader. Font sizes are in pixels, so the browser's default-font-size setting has no effect (page zoom works).
- Usability was tested with simulated users only; see `docs/hallway-test.md` for a five-minute check with real colleagues.
- `data/state.json` from before 2.0.0 (test meetings with plaintext facilitator tokens) is no longer tracked but remains in this repository's git history. Those meetings exist on no server.
