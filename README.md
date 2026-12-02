<img src="public/assets/cafe-lean-banner.svg" alt="Cafe Lean: meetings people actually like" width="720" />

# Cafe Lean

Run a [Lean Coffee](https://leancoffee.org/) in a browser: everyone suggests topics from their phone, votes on what matters, and the group talks through the top ones against a timer. No accounts and nothing to install for participants.

- **Participants** open a link (or scan the code on the board) and follow along: add topics, drop their votes (coffee beans) on the ones they care about, send reactions while a topic is discussed, and say whether to keep going when time runs out. Everyone gets a friendly nickname for the meeting (or types their own name); topics and votes stay anonymous.
- **The facilitator** has one button that always offers the next step, plus pause, add a minute, notes and settings, and can vote from the same screen.
- **The board** goes on a shared screen: how to join, a coffee-cup timer that empties, what is being discussed, who is here, and the reactions floating by.
- **The summary** at the end lists what was discussed with votes, time spent and notes, ready to paste into a chat or email (or download as Markdown).

## Screenshots

<table>
  <tr>
    <td width="50%">
      <img src="demo/board.png" alt="The board on a shared screen during a discussion" />
      <div><sub>The board: timer, the topic under discussion, what is next, and how to join.</sub></div>
    </td>
    <td width="50%">
      <img src="demo/facilitator.png" alt="The facilitator screen with the next-step button" />
      <div><sub>The facilitator screen: one button for the usual next step, notes on each topic.</sub></div>
    </td>
  </tr>
  <tr>
    <td>
      <img src="demo/participant-voting.png" alt="A participant voting on a phone" width="300" />
      <div><sub>Participants vote from their phone; their remaining votes are always in view.</sub></div>
    </td>
    <td>
      <img src="demo/participant-time-up-dark.png" alt="The keep-going question on a phone, dark theme" width="300" />
      <div><sub>When time is up the room says whether to keep going. Dark theme follows the device.</sub></div>
    </td>
  </tr>
</table>

## Run with Docker

- Build image:
  - `docker build -t cafe-lean .`
- Run container:
  - `docker run --rm -p 3000:3000 -e MAX_VOTES=3 --name cafe-lean cafe-lean`
- Open:
  - `http://localhost:3000`

Notes:
- The board is at `/board/:MEETING_ID`.
- Admin controls are at `/admin/:MEETING_ID` and require the admin token created when the meeting is created.
- Participants join at `/join/:MEETING_ID` to submit topics and vote.

## docker-compose (optional)

```yaml
version: '3.8'
services:
  app:
    build: .
    image: cafe-lean
    environment:
      NODE_ENV: production
      MAX_VOTES: 3
    ports:
      - "3000:3000"
    healthcheck:
      test: ["CMD-SHELL", "curl -fsS http://localhost:3000/healthz || exit 1"]
      interval: 30s
      timeout: 3s
      retries: 3
      start_period: 10s
```

## Development (without Docker)

- Install deps: `npm ci`
- Start: `npm run dev`
- Open: `http://localhost:3000`

### Tests

- Unit and integration tests (Node's built-in runner): `npm test`
- Browser end-to-end tests (Playwright): `npx playwright install chromium` once, then `npm run test:e2e`

Both run in GitHub Actions on every pull request (`.github/workflows/ci.yml`). The Docker image is only published from `main`.

### Branching

This repo uses Gitflow: work happens on `feature/*` and `bugfix/*` branches off `develop`; releases are cut from `develop` into `main`, and pushes to `main` build and deploy.

## Environment

- `PORT`: server port (default `3000`)
- `MAX_VOTES`: votes per participant (default `3`)
- `HIDE_VOTES`: set to `false` to show vote totals while people vote (by default they stay hidden until voting ends, so early votes do not sway later ones; the host can change it per meeting)
- `DATA_DIR`: where `state.json` is written (default `./data`)
- `SESSION_SECRET`: secret used to sign the identity cookie (at least 32 characters). If unset, one is generated and kept in `DATA_DIR/secret.key`
- `TRUST_PROXY`: number of reverse proxies in front of the app (default `0`, or `1` on Cloud Run). Set it when running behind an ingress or load balancer so limits apply per visitor; Cloud Run behind an external load balancer needs `2`
- `MIN_PHASE_SECONDS`: shortest timer the server will run (default `60`); only useful for automated tests
- `MEETING_TTL_HOURS`: meetings untouched for this long are deleted (default `720`, 30 days)
- `UNUSED_MEETING_TTL_HOURS`: meetings in which nothing ever happened are deleted after this long (default `24`)
- `MAX_MEETINGS`, `MAX_TOPICS`, `MAX_TOPICS_PER_PARTICIPANT`: caps (defaults `5000`, `200`, `10`). At the meeting cap, the oldest never-used meeting is replaced
- `MAX_CONNECTIONS`, `MAX_CONNECTIONS_PER_IP`, `MAX_ROOM_CONNECTIONS`: open socket connections in total, per address and per meeting (defaults `5000`, `200`, `500`). Raise the per-address value if more than about 150 people join from one office network
- `RATE_CREATE`, `RATE_IDENTITIES`, `RATE_LOOKUPS`: meetings created, new browsers admitted, and code lookups per IP per 10 minutes (defaults `20`, `120`, `300`)

## Design and accessibility

- One stylesheet (`public/css/app.css`) defines the design system: a bright "sticker" look (thick outlines, hard shadows, rounded shapes), the Bricolage Grotesque display font (self-hosted, SIL Open Font License), light by default, dark when the device asks for it, and a switch on every page that remembers the choice.
- Each step of a meeting keeps one colour everywhere (topics yellow, voting blue, discussing pink, done mint), always paired with text or a number. Topics are coloured paper notes.
- The playful layer lives in `public/js/fun.js`: the mascot that says what to do and changes mood with the meeting, confetti, floating reactions, the optional chime when time is up (the bell on the board and facilitator screens), and the faces of who is here. None of it is needed to run a meeting, and all motion is skipped when the device asks for reduced motion.
- Nicknames ("Zippy Latte") are derived on the server from the participant's meeting-specific id with a keyed one-way hash, and anyone can replace theirs with a name of their own (kept in memory only). Names are never attached to topics, votes or answers. To keep it that way the list shows everyone who has joined (not who is connected at this moment), in an order unrelated to arrival, and only once three people have joined (`NAMES_MIN_PEOPLE`); below that there is just a count.
- Reactions are accepted only while a topic is being discussed, at most one per person every 300 ms however many tabs they open, and at most 24 per quarter second for the whole meeting. The host can switch them off under More.
- Pages have no inline scripts or styles, so the Content-Security-Policy allows same-origin resources only.
- Text contrast meets WCAG AA in both themes. Every screen is checked with axe in the browser test suite, in light and dark (both the device-driven dark theme and the one chosen with the switch); the participant and facilitator screens are also checked at phone size. Dialogs trap and return focus, controls have visible focus and text labels, touch targets are at least 44px on touch screens, and motion is reduced when the device asks. Printing is always dark on white.
- These are automated checks. The app has not yet been tried with a real screen reader by someone who relies on one.
- Usability was tested with simulated users (agents driving a real browser as a first-time participant and facilitator). [docs/hallway-test.md](docs/hallway-test.md) is a five-minute script for trying it with real colleagues; [CHANGELOG.md](CHANGELOG.md) lists what changed in each release and what is still limited.

## Security model

- **Facilitator:** creating a meeting returns an admin token once. Only its SHA-256 hash is stored. A browser proves it holds the token when it connects; after that the connection is the facilitator and the token is not sent again.
- **Participants:** opening `/join/:MEETING_ID` sets one signed, HttpOnly cookie that identifies the browser. Who that browser is inside a meeting is derived on the server from the cookie, the meeting and its creation time, so one browser has one ballot however many tabs or connections it opens, identities cannot be linked across meetings, and nothing carries over to a later meeting that reuses a code.
- **What anonymous voting cannot prevent:** someone who clears cookies (or scripts fresh ones) gets a new ballot. The per-address limit on new browsers bounds the rate, and the facilitator screen shows how many different people the votes came from next to how many are connected, so a stuffed tally stands out (the host has one ballot of their own, the same on every device they run the meeting from, and counts as one more person there). Preventing it entirely would need sign-in.
- **Everyone else** (the board, or a facilitator page without the token) is read-only.
- All socket messages are validated; malformed input is rejected, never thrown. Events are rate limited per connection and per address, connections are capped per address and per meeting, and state updates to a meeting are merged to a few per second, so load from one source stays bounded. These are application-level limits; a public deployment should still sit behind a platform that limits connections and bandwidth.
- Responses carry a Content-Security-Policy that only allows same-origin scripts, plus the standard hardening headers.

Meetings are kept in memory and saved to `DATA_DIR/state.json`, so they survive a restart as long as that directory does (see Persistence below). The app is designed to run as a single instance.

## Running a meeting

1. **Start Meeting** on the landing page creates a meeting with its own code and opens the setup page. (You can also choose your own code.)
2. On setup: adjust timers and votes per person, copy the join link for participants, and open the board on a shared screen.
3. The facilitator screen (`/admin/:MEETING_ID`) always shows one large button with the usual next step:
   **Start collecting topics → Start voting → Discuss the top topic → Next topic → End meeting.**
   Pause, +1 min and Settings sit next to it; manual controls are under **More**.
4. Topics can be moved by dragging or with the buttons on each card (Discuss, Done, Back to list, Reopen), so the facilitator screen works on a phone.

Rules worth knowing:
- Participants can add topics only while topics are being collected. The facilitator can add a topic at any time.
- Participants can vote, and take votes back, only while voting is open (3 votes each by default). Only topics still in To Discuss can be voted on.
- One topic is discussed at a time. Bringing another into Discussing finishes the previous one; finishing or deleting the current topic stops its timer.
- When a timer reaches zero the meeting waits: the facilitator adds a minute or moves on. Voting and adding topics are closed while it waits.
- When a *discussion* timer reaches zero, participants are asked **Keep going / Not sure / Move on**. Each person has one answer and can change it; the facilitator and the board see the tally. Adding a minute or moving on closes the question.
- **Hide vote totals until voting ends** (in Settings or on the setup page) keeps per-topic totals secret while people vote, so early votes do not sway later ones. The totals are withheld by the server, not just hidden on screen; everyone still sees their own votes and how many votes have been cast overall.
- Countdowns use the server's clock, and pages reconnect and catch up automatically after losing signal.

### Topics, notes and the summary

- While topics are being collected, participants can reword or delete the topics they added themselves (marked **Yours** on their screen), as long as nobody has voted on, discussed or annotated them yet. Who wrote a topic is kept on the server and never shown to anyone else.
- The facilitator can reword any topic and add **notes and action items** to it at any time (the Notes button on each card). Notes are visible to everyone in the meeting.
- Time spent discussing each topic is recorded while its timer runs (pauses and time waiting after the timer ran out are not counted).
- Who can read what: like the board, the summary is open to anyone who has the meeting's link or code, for as long as the meeting exists (30 days after its last activity by default). There are no accounts. Keep that in mind when writing notes, and prefer the generated codes over short custom ones for meetings whose notes matter.
- **Meeting summary** (`/summary/:MEETING_ID`, linked from the facilitator's More menu, the board, and the participants' screen once the meeting ends) lists what was discussed, votes, time spent and notes. It updates live, prints cleanly, copies as plain text and downloads as Markdown.

### Getting people in

- The board shows a QR code and the join address, large until voting starts and as a strip afterwards for latecomers.
- The facilitator screen has **Copy join link** and **Show join code** (a full-size QR to hold up or share on a call).
- On the landing page people can type the meeting code; it is checked before they are sent anywhere, and lower case, spaces and dashes are accepted.
- A link to a meeting that does not exist lands on the landing page with an explanation and the code filled in for correction.

### Running the meeting from another device

The device that creates a meeting is signed in as its facilitator. To continue on another device (for example your phone), choose **Continue on another device** under More on the facilitator screen (or the third step on the setup page): scan the private code it shows, or copy the private link and open it there. QR codes are drawn in the browser, so the key is never sent to the server. The link carries the meeting's key after the `#`, which browsers never send to the server; the page takes the key and removes it from the address bar. Anyone with the link can run the meeting, so treat it like a password: send it only to yourself or a co-facilitator, and note that the browser that opens it may keep the link in its history. The key cannot be changed once a meeting exists. A device without the key sees the facilitator screen as view only, and a wrong or outdated link never replaces a key the device already holds.

Keyboard shortcuts on the facilitator screen: `N` next step, `P` pause/resume, `+` add a minute.

### Persistence
- Meetings and timers persist to `data/state.json` on the server (written atomically, and flushed on shutdown).
- Timers that were running when the server stopped resume, or show as expired, after a restart.
- In Docker/Kubernetes, mount `/app/data` to keep state across restarts.

## Helm (Kubernetes)

This repo includes a Helm chart for deploying with Traefik Ingress and an sslip.io endpoint.

- Build and tag your image locally:
  - `docker build -t cafe-lean:latest .`
- Load the image to your cluster (optional for kind/minikube):
  - kind: `kind load docker-image cafe-lean:latest`
  - minikube: `minikube image load cafe-lean:latest`
- Install the chart:
  - `helm install lean ./helm/cafe-lean \
      --set image.repository=cafe-lean \
      --set image.tag=latest \
      --set ingress.enabled=true \
      --set ingress.className=traefik \
      --set ingress.host=cafe-lean.127.0.0.1.sslip.io`

Then open: `http://cafe-lean.127.0.0.1.sslip.io`

Notes:
- Ensure Traefik is installed and your cluster can resolve the sslip.io host to the node/ingress IP.
- For a public IP, replace `127.0.0.1` with your ingress IP (e.g., `10.0.0.5.sslip.io`).
- Enable TLS if your Traefik is configured with ACME:
  - `--set ingress.tls.enabled=true --set ingress.tls.secretName=<existingSecret>`

### Helm Values of Interest
- `env.MAX_VOTES`: votes per participant (default 3)
- `env.DEFAULT_CREATE_MIN`: default Create phase minutes (default 5)
- `env.DEFAULT_VOTING_MIN`: default Voting phase minutes (default 3)
- `env.DEFAULT_DISCUSS_MIN`: default Discuss phase minutes (default 5)
- `persistence.enabled`: enable PVC for `/app/data` (default false)
- `persistence.size`: PVC size (default 1Gi)
- `persistence.storageClass`: set storage class if needed

## Google Cloud Run

Cheapest managed option with minimal ops. This app is WebSocket-friendly and binds to `PORT` (default 3000), which Cloud Run supports.

Important notes:
- This app currently stores state in-memory and to a local file under `/app/data`. Cloud Run instances are ephemeral and may scale to zero; use `--max-instances=1` to keep a single instance and accept loss of state on redeploys. For persistent state across restarts, wire Firestore/Redis later.

One-time setup:
- Install gcloud CLI and authenticate: `gcloud auth login && gcloud auth application-default login`
- Set project and enable APIs:
  - `gcloud config set project <PROJECT_ID>`
  - `gcloud services enable run.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com`

Manual deploy script:
- Use your Docker Hub image (no build in GCP):
  - `PROJECT_ID=<PROJECT_ID> REGION=<REGION> SERVICE=cafe-lean IMAGE=docker.io/partofaplan/cafe-lean:0.2.0 ./scripts/deploy-cloudrun.sh`
- Or build to GCR/Artifact Registry (uses Cloud Build):
  - `PROJECT_ID=<PROJECT_ID> REGION=<REGION> SERVICE=cafe-lean IMAGE=gcr.io/<PROJECT_ID>/cafe-lean:$(git rev-parse --short HEAD) ./scripts/deploy-cloudrun.sh`
- Outputs the service URL when complete.

GitHub Actions (how this repository deploys):
- A push to `main` runs the full test suite, then `.github/workflows/build-latest.yml` builds the image and pushes it to Docker Hub under two tags: `1.0.0-latest` and `sha-<commit>`.
- When that succeeds, `.github/workflows/deploy-cloudrun.yml` deploys the `sha-<commit>` image to Cloud Run and then checks that the new revision is ready, was made from that image, receives all traffic, and that the landing page answers. Only the newest commit on `main` is deployed, one deploy at a time. It can also be run by hand from `main`.
- Cloud Run cannot pull this image from Docker Hub directly (it rewrites `docker.io` to a mirror that only carries popular images), so the workflow pulls it through an Artifact Registry remote repository named `dockerhub` in the same project and region. Create it once: `gcloud artifacts repositories create dockerhub --repository-format=docker --mode=remote-repository --remote-docker-repo=docker-hub --location=<REGION>`. The proxy caches tags, which is why the deploy uses the per-commit tag and never `1.0.0-latest`. Each push to `main` adds one tag on Docker Hub and one cached image in the proxy; add a cleanup policy to the `dockerhub` repository if that grows.
- GitHub secrets: `GCP_PROJECT_ID`, `GCP_REGION`, `GCP_SERVICE` (e.g., `cafe-lean`), `GCP_SA_KEY` (a service account key that may deploy to Cloud Run), `DOCKER_USERNAME`, `DOCKER_TOKEN`.
- Public access is granted once by a project owner, not by the workflow (a deploy account with the Editor role cannot change who may open the service): `gcloud run services add-iam-policy-binding <SERVICE> --region <REGION> --member=allUsers --role=roles/run.invoker`. The setting survives later deploys. Until it is in place the deploy's final check fails with a message saying so.
- Set `SESSION_SECRET` on the service once (`gcloud run services update <SERVICE> --region <REGION> --update-env-vars SESSION_SECRET=<32+ random characters>`); deploys keep it. Without it a new secret is generated whenever the instance restarts and participants' browsers are treated as new.
- Cloud Run's front end reserves the path `/healthz`, so it answers 404 from outside even though the container serves it. Check the landing page instead.

Custom domain:
- Cloud Run → Custom Domains to map your domain to the service; or keep the default run.app URL.
