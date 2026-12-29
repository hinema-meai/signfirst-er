# SignFirst ER - 3 minute demo video script (2 min 50 s)

For **The IRIS 5 Hackathon** submission. Requirements: 3 minutes (180 s) or less, public or unlisted on YouTube or Vimeo, shows the project working, no third-party copyrighted material without permission. English narration with on-screen captions that are always on.

## Rules for recording

- Screen recording 1080p, 16:9. English narration and captions.
- Hook at 0.0 s. Total length at or under 170 s.
- No real Deaf signer's face unless they gave written consent; default is the simulated camera view and the CSS avatar.
- Only show a real Sign-Speak API success shot if the session has been confirmed with a real API call (a short real transcript or the API usage record).
- Remove mouse cursor and desktop notifications; on-screen text at least 20 px; understandable with sound off.
- Recorded in simulated mode unless the live mode path is confirmed and working.

## Storyboard

| Time | Screen | Narration (English) | On-screen captions |
|---|---|---|---|
| 0:00~0:08 | Dark ER waiting-room mood, large text "An ER visit starts with questions. What if you sign?" | "In an emergency room, the first questions decide how fast you get care. For a Deaf patient who signs, those questions often have to wait for an interpreter." | ER check-in starts with questions. For ASL users, it starts with a wait |
| 0:08~0:18 | SignFirst ER welcome screen. Focus on "Use ASL", large text | "This is SignFirst ER. It turns check-in into a sign-first conversation, powered by the Sign-Speak IRIS 5 API." | SignFirst ER: sign-first ER check-in with IRIS 5 |
| 0:18~0:40 | Q1 name. Press "Start signing". Simulated camera with hand-tracking frame and "Watching your signing..." wave. "Stop signing". Transcript panel types "J-A-M-I-E R-I-V-E-R-A", field fills Jamie Rivera | "The patient signs their name. IRIS 5 streams the answer back over WebRTC while they sign, and the field fills in. The patient can check and fix it before moving on." | Live ASL to English over WebRTC. Patient confirms each answer |
| 0:40~1:05 | Q2 reason. Live transcript. Q3 area chip "Chest", pain 7 | "Question two: what brings you in today? The answer arrives as English text. Where does it hurt, and how bad? One tap marks the chest, and the pain scale captures a seven." | Plain-English questions, large targets, one question per screen |
| 1:05~1:30 | Q4 allergies. Transcript then teach-back card "You said: No allergies. Is this right?" Press "Yes, that's right" | "For high-risk answers like allergies and medicines, SignFirst ER always asks back. The patient confirms in their own words before the answer is saved." | Teach-back gate on allergies and medicines |
| 1:30~1:48 | Q5 medicines. "Medium confidence" yellow badge, teach-back, next. Review screen: SBAR 4 lines, yellow flag | "Medicines come back with a confidence flag, so the nurse knows to double-check. Now the whole visit becomes a four-line SBAR handoff." | SBAR handoff summary with confidence flags |
| 1:48~2:10 | Two-way Bedside Board. Nurse phrase chip "We will check your blood pressure now." Patient view large text, signing avatar plays. Patient "Start signing" -> "Please use the ASL interpreter for the doctor." | "At the bedside, the nurse picks a phrase. It appears in large text and as a signing avatar. The patient signs back, and the nurse reads English in real time." | Two-way board: nurse text and avatar, patient signs back |
| 2:10~2:25 | Architecture diagram (text at least 20 px): browser -> serverless function (client secret) -> Sign-Speak. Passcode screen and "150 minute judging budget" meter | "The secret key never reaches the browser. A serverless function mints one short-lived client secret per session, checks the demo passcode, and caps the judging budget to keep the live link alive through January fifth." | One short-lived client secret per session. Passcode and budget caps |
| 2:25~2:40 | High contrast toggle, text size 200%, keyboard-only focus on confirm button, screen reader live region highlighted | "High contrast, two hundred percent text, full keyboard control, and live regions for screen readers. The people this is built for can use it." | High contrast, 200 percent text, keyboard, screen reader live regions |
| 2:40~2:50 | End card: SignFirst ER, "Sign-speak.com API: IRIS 5 realtime and translations. ASL and English only." | "SignFirst ER. Sign first, not last. Built with the Sign-Speak IRIS 5 API, for ASL and English." | SignFirst ER. Sign first, not last. Built with Sign-Speak IRIS 5 |

## Recording checklist

- Total length 170 s or under; caption missing count 0.
- No mouse cursor or notifications.
- On-screen text 20 px or larger.
- Every step is understandable with sound off.
- Real API shots only where a measured log exists.
- Disclaimer visible where possible: "SignFirst ER is a communication aid, not a medical device and not a diagnosis tool."
- Upload as unlisted on YouTube (or Vimeo), get the URL, put it in the submission form.
