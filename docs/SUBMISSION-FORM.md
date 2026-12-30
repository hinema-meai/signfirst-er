# SignFirst ER - submission form draft (The IRIS 5 Hackathon)

Deadline: 2026-12-31 11:59 PM ET = 2027-01-01 13:59 KST. One entry per person or team, final once submitted.

Fill in the `<...>` values before submitting.

## Registration (sign-speak.com/hackathon)

- Name: Suyeob Jin
- Email: (the email used to register for the hackathon)
- Country of residence: South Korea
- Accept Official Rules.

## Submission fields

**Project name** (max 100 chars):
`SignFirst ER`

**Short description / one-line pitch** (max 300 chars):
> ASL-first emergency check-in and bedside board: patients sign, IRIS 5 turns it into English in real time, and the nurse gets a ready-to-read SBAR handoff summary.

**What problem does it solve, and who is it for?** (max 1000 chars):
> Deaf ASL users often face a wait for an interpreter before emergency check-in even begins. SignFirst ER makes signing the first input. On a tablet or phone, the patient answers five triage questions by signing; Sign-Speak IRIS 5 streams English text back while they sign. Each answer is shown for confirmation. Allergies and medicines use a mandatory teach-back step, and low-confidence transcripts are flagged. The result is compiled into a four-line SBAR handoff for the triage nurse. A two-way bedside board lets nurses show large text and a signing avatar while the patient signs replies. The interface targets WCAG 2.2 AA+: high contrast, 200 percent text, keyboard control, screen-reader live regions, and 48px targets. Current API support is ASL and English only. SignFirst ER is a communication aid, not a medical device.

**Which parts are new?** (max 1000 chars):
> SignFirst ER is a new project built during the Submission Period (December 16 to 31, 2026). All of its code is new. It reuses no earlier contest prototype. The only external components are the Sign-Speak API and open web standards (WebRTC, the Web Accessibility guidelines).

**Working prototype** (live link, test build or install steps):
> Live link (passcode shared with judges only): https://hinema-meai.github.io/signfirst-er/?mode=live&pass=<DEMO_PASSCODE>&endpoint=https://signfirst-er-api.somunmate.workers.dev/api/client-secret
> (simulated demo without a key: https://hinema-meai.github.io/signfirst-er/ )
> Open in Chrome or Edge, press "Use ASL", then "Start signing" and "Stop signing" to see a transcribed answer. A simulated mode runs when the real-time quota is reached.
> The passcode is shared with the judges only and is not stored in this public repository.

**Demo video** (YouTube or Vimeo URL, 3 minutes or less):
> <YOUTUBE_OR_VIMEO_URL>

**How is Sign-Speak's technology integrated?** (max 1000 chars):
> Realtime ASL recognition: a serverless function calls POST /v1/realtime/client_secrets and returns a short-lived s8k_cs_ client secret to the browser; the browser posts a WebRTC offer to POST /v1/realtime/calls, listens on the sign-speak-events data channel, and sends slr.start and slr.stop while the patient signs, using the iris.5.glance model with language ase. Recorded fallback: uploads go through POST /v1/files, then POST /v1/sign/translations with response_format srt, then GET /v1/sign/translations/{id}. Bedside phrases use cached POST /v1/sign/generations avatar videos. Text-to-speech uses POST /v1/audio/speech. The demo passcode and a per-minute budget counter run in the same serverless function.

**Technical verification** (max 1000 chars):
> Public GitHub repository https://github.com/hinema-meai/signfirst-er with the full client, the serverless function, and the Playwright accessibility test log (high contrast, keyboard order, live regions, 48px targets, mobile reflow). A hosted live demo at https://hinema-meai.github.io/signfirst-er/ uses the same code with the Sign-Speak API. The repository README shows the request flow and a sample API usage record.

**Feedback** (optional): write after testing the real API.

## Notices to keep

- ASL and English only. Never say Korean Sign Language is supported.
- "SignFirst ER is a communication aid, not a medical device and not a diagnosis tool."
- Do not claim endorsement or affiliation with Sign-Speak.
- Do not use any real patient data or real ASL video without consent.
