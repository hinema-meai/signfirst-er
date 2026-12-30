# SignFirst ER

ASL-first emergency room check-in and bedside communication board, built for **The IRIS 5 Hackathon** (Sign-Speak Inc., deadline 2026-12-31 11:59 PM ET / 2027-01-01 13:59 KST).
It uses the Sign-Speak IRIS 5 API: real-time signing recognition over WebRTC, post-production translation, and signing avatar videos.

- **Live demo (simulated IRIS 5, no key needed):** https://hinema-meai.github.io/signfirst-er/
- **Live demo with the real Sign-Speak IRIS 5 API (passcode link, shared with judges):** `https://hinema-meai.github.io/signfirst-er/?mode=live&pass=<DEMO_PASSCODE>&endpoint=https://signfirst-er-api.somunmate.workers.dev/api/client-secret`
- **Repository:** https://github.com/hinema-meai/signfirst-er
- Project name: **SignFirst ER**
- One-line pitch: ASL-first emergency check-in and bedside board. Patients sign, IRIS 5 turns it into English in real time, and the nurse gets a ready-to-read SBAR handoff summary.
- Language support: **ASL (American Sign Language) and English only**. Do not describe it as supporting Korean Sign Language.
- SignFirst ER is a communication aid, not a medical device and not a diagnosis tool. In an emergency, the judgment of emergency staff comes first.
- Sign-Speak and IRIS 5 are named only to describe the API this project integrates. This project is not endorsed by or affiliated with Sign-Speak.

## 1. What runs right now (no API key, no network)

Open the live demo above, or open `index.html` in any modern browser. The app starts in **simulated mode**:

| Flow | What happens |
|---|---|
| Welcome | Big choice: "Use ASL" (primary) or "Type instead". Mode badge reads "DEMO MODE: simulated IRIS 5". |
| Check-in, 5 questions | Name, reason for visit, where it hurts and pain 0-10, allergies, medicines. Press **Start signing**, wait, press **Stop signing**. After a short simulated delay the IRIS 5 transcript fills the answer field, which the patient can edit. |
| Pain helpers | Body area chips (Head, Chest, Stomach, Back, Arm, Leg, All over) and pain buttons 0 to 10. |
| Teach-back gate | Allergies and medicines must be confirmed ("Yes, that's right") before the patient can continue. "Sign again" restarts the question. |
| Confidence flag | The medicine transcript comes back as medium confidence, shown as a yellow badge and carried into the summary. |
| Review and SBAR | The answers become a Situation, Background, Assessment, Request handoff card plus a JSON preview. "Send to triage nurse" ends the check-in (demo only, nothing leaves the browser). |
| Two-way talk tab | Nurse picks or types a phrase; it appears in large text on the patient view and a simulated signing avatar plays. The patient signs a reply; English text appears on the nurse side with teach-back buttons. |
| Accessibility settings | High contrast toggle (21:1), A- / A+ text size from 100% to 200%, reset, visible 3px focus outlines, 48px targets, live regions, reduced-motion support. |

All sample answers are fictional (patient "Jamie Rivera"). No real patient data, no real ASL video.

### Run locally

```
python3 -m http.server 8080
# open http://127.0.0.1:8080/index.html
```

(Any static file server works. Opening `index.html` directly from disk also works in simulated mode.)

## 2. Files

| Path | Purpose |
|---|---|
| `index.html` | App shell: top bar, tabs, static two-way talk panel, footer disclaimer |
| `styles.css` | Design system, high contrast theme, 200% text scaling, reduced motion, print style |
| `app.js` | Check-in state machine, SBAR builder, `MockEngine` and `LiveEngine` (WebRTC) |
| `server/client-secret-function.js` | Cloudflare Worker module: passcode gate, budget and rate limit, `POST /v1/realtime/client_secrets` proxy |
| `server/wrangler.toml.example` | Example Worker configuration (copy to `wrangler.toml` and fill in the KV id) |
| `tests/test_ui.py` | Playwright UI and accessibility test (103 checks) |
| `tests/ui-test-report.json` | Latest test result |
| `preview-16x9.png` | 1600x900 preview screenshot |
| `screenshots/` | Flow and viewport screenshots (desktop, high contrast, mobile) |
| `docs/DEMO-VIDEO-SCRIPT.md` | 2 minute 50 second demo video storyboard and narration |
| `docs/SUBMISSION-FORM.md` | Draft answers for the hackathon submission form |

## 3. Switching to the real Sign-Speak API (live mode)

### 3.1 What the browser does in live mode

Open `index.html?mode=live&pass=<DEMO_PASSCODE>&endpoint=<WORKER_URL>/api/client-secret`
(the passcode is also read from `sessionStorage.sf_passcode`; when the Worker is served
from the same origin as the page, `endpoint` can be omitted and defaults to `/api/client-secret`).

Then `LiveEngine` in `app.js`:

1. `POST /api/client-secret` to the deployed serverless function with header `x-demo-passcode`. The function calls `POST https://api.sign-speak.com/v1/realtime/client_secrets` with the secret key (`{"session":{"modalities":["slr"],"slr":{"model":"iris.5.glance"}}}`) and returns one short-lived `s8k_cs_...` client secret plus the `ice_servers` list. The secret key never reaches the browser.
2. Opens the camera, creates an `RTCPeerConnection` with the returned `ice_servers`, adds an audio transceiver first and then the video track (Sign-Speak reads the first media section as audio and the second as video), and creates the data channel `sign-speak-events`.
3. Builds an SDP offer (waiting for ICE gathering), posts it to `POST https://api.sign-speak.com/v1/realtime/calls` with `Authorization: Bearer <client secret>` and `content-type: application/sdp` (expects `201` plus the answer SDP).
4. Waits for `session.admitted` (waiting room), sends `{event_id, type:"slr.start"}` when the patient presses **Start signing** and `{event_id, type:"slr.stop"}` when they press **Stop signing**; resolves on `slr.transcript.done` (`text`, `confidence`).
5. Model `iris.5.glance`, modalities `["slr"]` (per the docs: the default realtime model, good balance of speed and accuracy). `confidence` is a relative score; the app shows it as high (>= 0.6), medium (>= 0.35) or low.

If anything fails (no passcode, quota reached, camera denied, network), the page shows a short message with a **Continue in demo mode** button that swaps back to `MockEngine` and keeps the check-in usable.

**Still to confirm with one real 30-second session** (the request shapes follow docs.sign-speak.com/guides/realtime as read on 2026-12-30; the live path has not yet been run against the real API because the API key has not been issued):
- That the response carries `ice_servers` for this account and the call reaches `session.admitted`.
- The typical `confidence` values returned for short ASL utterances (to calibrate the high/medium/low thresholds).
- Whether waiting room time is billed.

### 3.2 Deploying the serverless function (Cloudflare Workers)

The static site is already live on GitHub Pages (simulated mode). Live mode needs the Worker below.

```
cd server
cp wrangler.toml.example wrangler.toml   # fill in your kv_namespaces id and ALLOWED_ORIGIN
wrangler kv namespace create BUDGET
wrangler secret put SIGNSPEAK_API_KEY    # key from client.sign-speak.com after registration
wrangler secret put DEMO_PASSCODE        # passcode shared with judges only
wrangler deploy
```

Example `wrangler.toml` (also in `server/wrangler.toml.example`):

```toml
name = "signfirst-er-api"
main = "client-secret-function.js"
compatibility_date = "2026-12-01"

kv_namespaces = [
  { binding = "BUDGET", id = "<your kv namespace id>" }
]

[vars]
MAX_MINUTES = "150"
RATE_LIMIT = "6"
MIN_INTERVAL_SEC = "4"
JUDGING_START = "2026-12-31T15:00:00Z"
ALLOWED_ORIGIN = "https://hinema-meai.github.io"
# DEMO_OPEN = "true"   # only while you test
```

With the Worker at `https://signfirst-er-api.<subdomain>.workers.dev`, the judging link is:

```
https://hinema-meai.github.io/signfirst-er/?mode=live&pass=<DEMO_PASSCODE>&endpoint=https://signfirst-er-api.<subdomain>.workers.dev/api/client-secret
```

Deployed for The IRIS 5 Hackathon (2026-12-30): **https://signfirst-er-api.somunmate.workers.dev** (KV `signfirst-er-BUDGET`, secrets `SIGNSPEAK_API_KEY` and `DEMO_PASSCODE`, `DEMO_OPEN=true` for the hackathon, `ALLOWED_ORIGIN=https://hinema-meai.github.io`).

A Vercel variant keeps the same handlers and swaps `env.BUDGET.get/put` for Vercel KV (`@vercel/kv`) and exports `fetch` as an Edge Function from a catch-all route. Nothing else changes.

### 3.3 Endpoints and limits enforced by the function

| Endpoint | Method | Behavior |
|---|---|---|
| `/api/client-secret` | POST | Checks passcode (timing safe), judging window, monthly minute budget, per-IP rate limit (6 per 10 minutes) and 4 second minimum interval. Mints one client secret upstream and returns `{client_secret, expires_at, ice_servers, model, used_minutes, max_minutes}` |
| `/api/session-report` | POST | Body `{minutes}`. The browser reports the increase of the `usage.update` input seconds after each utterance. Rounds up to the next half minute, adds it to the monthly KV counter, returns remaining minutes |
| `/api/usage` | GET | Returns `{used_minutes, max_minutes, remaining_minutes, window_open}` for a daily check |

### 3.4 Credit guard numbers

- $100 free credit, Individual Developer: 1 credit = $0.25. `iris.5.glance` realtime $0.25/min = 400 minutes. Post-production $0.125/min.
- New accounts may also hit a rolling 30-day 10 hour (600 minute) input cap before the credit runs out.
- Judging budget: `MAX_MINUTES=150` (about $37.5) for Jan 1 to Jan 5, plus the client-side 5 minute session cap (`CONFIG.maxSessionMs`) and the server `MIN_INTERVAL_SEC`. When the cap is reached the function returns 429 `quota_exhausted`, and the page offers the simulated mode instead of a dead link.
- `JUDGING_START=2026-12-31T15:00:00Z` keeps the public demo closed until 2027-01-01 00:00 KST unless `DEMO_OPEN=true` is set for your own test.
- Manual check twice a day (09:00 and 21:00 KST) during judging: call `/api/usage` and compare with the API portal credit balance.

### 3.5 Post-production REST fallback (documented, not wired to a button yet)

If a live session fails mid-check-in, the same code can translate a short recorded clip:

1. `POST /v1/files` (purpose=input), wait until the file is ready.
2. `POST /v1/sign/translations` with `{"model":"iris.5.glance","input":{"file_id":"file_..."},"response_format":"srt"}` and a fresh `Idempotency-Key` header (reusing a key with a different body returns 422 `idempotency_key_reused`).
3. `GET /v1/sign/translations/{id}` until done; the result carries the text and an SRT or VTT caption file.

Bedside phrases can be pre-rendered once with `POST /v1/sign/generations` (batch avatar $0.40/min) and cached as static videos; optional text to speech uses `POST /v1/audio/speech` ($0.03/min).

## 4. Tests

```
pip install playwright && playwright install chromium
python3 tests/test_ui.py
```

Latest result: **103 / 103 PASS, 0 FAIL** (`tests/ui-test-report.json`). The suite drives the whole mock check-in (sign, capture, edit, pain scale, teach-back gate, sign again, medium confidence flag, SBAR review, sent JSON), the two-way talk tab, display settings, keyboard focus outlines, typing mode, live-mode failure fallback, reduced motion, a 390x844 mobile run, and asserts zero console or page errors.

Measured accessibility results:

| Check | Result |
|---|---|
| Normal text contrast | 14.64:1 |
| High contrast mode | 21.00:1 |
| Text size scale | 18px to 36px (100% to 200%) |
| Heading scales with text size | 36px to 72px |
| Keyboard stops with 3px outline | 11 of 11 element stops |
| Talk panel buttons >= 48px tall | all |
| Mobile 390px horizontal overflow | 0px on welcome, question, pain screens |
| Mobile camera stays inside card | yes |

Screenshots: `preview-16x9.png` (1600x900 main view), `screenshots/01-welcome.png` through `12-mobile-pain.png`.

## 5. Accessibility design

- WCAG 2.2 AA+ target: 4.5:1 and 7:1 text contrast, 200% zoom without loss, reflow at 390px, keyboard only, visible focus, 48px targets (pain buttons 56px), status messages through `aria-live` (`#liveStatus`, `#transcript`, `#nurseTranscript`, `#camStatus`), `role="progressbar"` with values, `aria-pressed` toggles, labelled sections, skip link.
- Signing is the primary input; typing is always available as an equal path. The typing path never shows the camera.
- No information is carried by sound or color alone. Animations stop under `prefers-reduced-motion`.
- High contrast theme: black background, white text, yellow controls, cyan focus ring.

## 6. Known limits

- Simulated mode returns fixed sample answers; it is not recognition.
- The signing avatar is a CSS animation placeholder; live avatar video comes from `POST /v1/sign/generations`.
- Live mode plumbing is written from the docs read on 2026-12-24 and has not yet been run against the real API. Confirm with one session before publishing the link.
- Only ASL and English. No Korean Sign Language.
- Not a medical device. No diagnosis, no triage scoring, no medication advice.
- The Worker uses KV counters, which are not strictly atomic; the per-IP rate limit is best effort. Fine for a hackathon demo, not for production billing.

## 7. Design reference

- Demo video script: `docs/DEMO-VIDEO-SCRIPT.md`
- Submission form draft: `docs/SUBMISSION-FORM.md`
- Official pages: https://www.sign-speak.com/hackathon , https://www.sign-speak.com/hackathon/rules , https://docs.sign-speak.com/guides/realtime , https://docs.sign-speak.com/quickstart , https://docs.sign-speak.com/guides/limits , https://client.sign-speak.com/portal/pricing
