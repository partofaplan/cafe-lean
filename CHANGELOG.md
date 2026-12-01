# Changelog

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
