# PitchSwipe privacy

The full privacy notice is in the app at
**[noor-api.centralindia.cloudapp.azure.com/privacy](https://noor-api.centralindia.cloudapp.azure.com/privacy)**
(source: `src/app/(legal)/privacy/page.tsx`). That page is the one that applies. This file is a short summary of it
for people reading the code. **The notice is still a draft:** the operating entity, the grievance officer, hosting
regions and a few retention periods are marked "to confirm" and need a legal review.

## The short version

- **Your account:** your email and whether it is verified. Sign-in is handled by Firebase Authentication (Google);
  PitchSwipe never sees your password.
- **Your profile:** name, role, state, and optional interests that decide which ideas you see.
- **Your answers:** which card you saw, yes or no, how long it was on screen, where you came from (the feed or a
  shared link) and an estimated state when the host can supply one. Your IP address is not stored with your answers.
- **Comments and voice notes** are optional. Speech is turned into text by your browser's or phone's own speech
  service. Audio is kept only if you tick "Let the founder play my voice note", and is deleted automatically after a
  set number of days. In the apps no audio is kept at all.
- **Founders and their co-founders see** totals, charts and individual answers **without your name, email or user
  id.** They get your email only if you tap to claim the reward on their idea.
- **Ask PitchSwipe chats** are kept for 90 days after the last message.
- **No ads, no analytics cookies, and your data is not sold.**
- **No real money moves yet.** Paid cards show what you would earn, but payouts and withdrawals are switched off, and
  PitchSwipe never asks for bank or UPI details.

## Services that process data

Firebase Authentication (sign-in), MongoDB (the database), Flagsmith (which version of a card you see, and the
results), Groq (AI drafting, the Ask PitchSwipe assistant and voice-note translation; never the audio), Resend
(emails to founders, and co-founder invites), Microsoft Azure (hosting) and Google Fonts. Each gets only what its job needs; the full notice
says exactly what.

## Deleting your data

Delete your account yourself from your **Profile** page (it needs a verified email and cannot be undone). The full
notice lists what is erased and what stays in other founders' results, cut off from you.

## Contact

- **Questions:** [GitHub Issues](https://github.com/swrno/PitchSwipe/issues). Issues are public: don't post personal
  information there.
- **Security problems:** see [SECURITY.md](SECURITY.md).
