<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
    <img src="docs/images/banner-light.png" width="100%" alt="PitchSwipe: on the left, a card with the PitchSwipe wordmark, the card character logo and a lime badge reading A/B tests on Flagsmith, joined to a lime card with the tagline Test your pitch. Then build. On the right, a yellow tile with the smiling card character and the words Swipe on ideas, a lilac tile with a black Yes pill and a blue tile with a Not for me pill.">
  </picture>
</p>

PitchSwipe lets founders A/B test their pitch before they build. Change one thing on a pitch card, like the
headline, the price or the launch reward, and real people swipe on it. Each person sees one version, Flagsmith
decides which version wins, and the people who liked it join your waitlist. Swipers see new ideas first and earn
a little for every honest answer.

[![Live site](https://img.shields.io/badge/live-noor--api.centralindia.cloudapp.azure.com-111111?style=flat-square&labelColor=c8f35e)](https://noor-api.centralindia.cloudapp.azure.com)
[![Latest release](https://img.shields.io/github/v/release/swrno/PitchSwipe?style=flat-square&label=release&labelColor=c8f35e&color=111111)](https://github.com/swrno/PitchSwipe/releases/latest)
[![Deploy](https://img.shields.io/github/actions/workflow/status/swrno/PitchSwipe/deploy.yml?branch=main&style=flat-square&label=deploy&labelColor=c8f35e&color=111111)](https://github.com/swrno/PitchSwipe/actions/workflows/deploy.yml)
[![Android 7.0 or newer](https://img.shields.io/badge/Android-7.0%2B-111111?style=flat-square&labelColor=c8f35e)](#download)

**New here? Read [How to use PitchSwipe](docs/HOW-TO-USE.md)**: a step-by-step guide for founders and swipers.

## How we use Flagsmith

> **Not the same project as the other GitHub repo named PitchSwipe.** That one is a ByteBank hackathon winner. This
> project is separate and was built for Flagsmith Toggle Wars, Track 01. Source:
> [github.com/swrno/PitchSwipe](https://github.com/swrno/PitchSwipe).

**Demo video:** *link to be added.* The app's footer shows it once `DEMO_VIDEO_URL` in
[`src/shared/lib/links.ts`](src/shared/lib/links.ts) is set; it stays empty (and the link stays hidden) until the
video is public. Put the same URL here then.

Flagsmith is the whole decision engine. The app never picks a winner itself, AI never decides or ships anything,
and every number comes from Flagsmith's results. The loop: **test on swipers, Flagsmith picks the winner, your real
site updates through the same flag, with no deploy.**

The five steps, and the Flagsmith API calls each one makes (all in `src/features/flagsmith/`, the only code that talks
to Flagsmith; full detail in [`src/features/flagsmith/README.md`](src/features/flagsmith/README.md)):

1. **Publish.** Publishing a test creates and starts a Flagsmith experiment.
   - `POST projects/{p}/features/` creates a multivariate flag whose initial value is the control card.
   - `POST projects/{p}/features/{f}/mv-options/` adds one option per challenger version.
   - `GET` or `POST environments/{e}/experiment-metrics/` finds or creates the `reward_claim` and `answer_positive` metrics.
   - `POST environments/{e}/experiments/`, then `POST .../{id}/start/`, creates and starts the experiment.
   - If any call fails, the flag is archived and the test runs on a local split that never calls a winner.
2. **Assign.** Each swiper gets exactly one version: `POST /api/v1/identities/` with a `source` trait, then read the flag's `variant`.
3. **Exposure and conversions.** Events go to Flagsmith's events endpoint: `$flag_exposure` for each counted answer, then `answer_positive` for a positive answer and `reward_claim` when the reward is claimed. The exposure always goes first, so conversions are matched to the right version.
4. **Results.** `POST .../{id}/results/refresh/` (at most every 5 minutes), then `GET .../{id}/results/`. A winner is called only with at least 50 identities per card, a 95% chance of being best, and no sample-ratio mismatch.
5. **Ship, with the founder's approval.** `POST .../{id}/complete/` records the rollout decision, then `PUT featurestates/{id}/` makes the winning text the flag's value for everyone, including the founder's website. Undo `PUT`s the control text back. Archiving a test is `PATCH features/{f}/ {is_archived: true}`.

Founders connect their site with a small snippet that reads the same flag (the Website tab), so the winner goes live
on their real site, no deploy needed.

### Try it

- **Try as guest:** the Swipe page has a "Try as guest" entry, so a judge can swipe without making an account. Guest
  swipes are not counted or paid.
- **Simulated traffic:** `npm run simulate:experiment -- --deck <id or slug>` sends simulated swipers through one test you
  choose, for a clearly labelled demo test. It writes fake swipers marked `sim-` (database-only users with `example.com`
  emails, never Firebase accounts), so their answers, claims and Flagsmith events show up in Results like real ones. It is a
  dry run until you add `--yes`. With `--aa` it makes (or, with `--fresh`, restarts) an unlisted "A/A check" test whose two
  versions are identical, where no winner should be found. Read the script's header for its flags. (Commands to run; this
  README makes no claim about their results.)
- **Live smoke test of the Flagsmith code path:** `node --env-file=.env.local --import ./scripts/register-ts.mjs scripts/flagsmith-lifecycle.mjs --yes --traffic 12`

## Download

<a href="https://github.com/swrno/PitchSwipe/releases/latest"><img src="docs/images/qr-latest-release.svg" width="144" align="right" alt="QR code that opens the latest PitchSwipe release on GitHub"></a>

**Web:** open **[noor-api.centralindia.cloudapp.azure.com](https://noor-api.centralindia.cloudapp.azure.com)**
in any browser. On a phone you can add it to your home screen; it installs as an app.

**Android:** download the APK from the **[latest release](https://github.com/swrno/PitchSwipe/releases/latest)**,
listed under Assets. On a computer, scan the code with your phone to open the release there. To install, open the
APK on your phone and allow your browser or file manager to install unknown apps when Android asks. The app needs
Android 7.0 or newer and an internet connection: it opens the live site inside a native shell.

**iOS:** each release includes a Simulator build and an unsigned device build. An iPhone only installs the
device build after it is signed with an Apple Developer certificate, which this project does not have yet. Until
then, use the web app on iPhone.

## Screenshots

The redesigned app, taken from the live site on 29 Nov 2026 in a team member's account (the account name is
blurred). The numbers are that account's real ones, so its new tests show zero swipers so far.

| | |
|---|---|
| <img src="docs/images/screens/1-landing.jpg" alt="The landing page in the dark theme: the PitchSwipe logo with For founders, For swipers and Pricing links and an Open the app button; a pill reading Experiments run on Flagsmith; the headline Your winning headline goes live on your real site; Test an idea and Swipe on ideas buttons; on the right, an example Voice Khata pitch card with No and Yes buttons and the card character peeking over it."> | <img src="docs/images/screens/2-overview.jpg" alt="Overview: a sidebar with Overview, Products, Swipe, History, Earnings marked Coming soon, Settings and a New test button; tiles for 3 live tests, 0 swipers, 0 joined waitlist and 996 of 1,000 tests left; a list of live tests and a list of products; an Ask PitchSwipe button in the corner."> |
| **Landing page:** what PitchSwipe does, for founders and swipers. | **Overview:** your live tests and products at a glance. |
| <img src="docs/images/screens/3-product.jpg" alt="The Tiffin Sunday product page with Overview, Tests, Website and Settings tabs, a Download button, tiles for tests live, swipers, said yes and joined waitlist, and Tests at a glance listing a live Headline test, a live Price test and a Headline draft."> | <img src="docs/images/screens/4-test-results.jpg" alt="A headline test's Results tab: the hypothesis B or C gets more reward claims than A; the verdict Not enough data yet; a bar for 0 of 50 swipers per card; tiles for Headline A, B and C with likely ranges; a disabled Ship winner button; tabs for Audience and who swiped, Waitlist users and Share."> |
| **Product:** every test for one idea, and the Website tab that connects your real site. | **Test results:** Flagsmith's verdict; Ship winner unlocks once a version has won. |
| <img src="docs/images/screens/5-new-test.jpg" alt="New test, step 1 of 3, Describe your idea: a large text box with an example idea, a Generate with AI button, a Skip, fill it in myself link, and the note AI never invents prices or numbers."> | <img src="docs/images/screens/6-ask.jpg" alt="The Ask PitchSwipe panel open beside the New test page: the question Which of my tests is closest to a winner, and what should I test next for KisanCall?; the assistant looked up the tests and checked the verdict, shows the live KisanCall Language test, says none has a winner yet and suggests a price or headline test; suggestion buttons and a message box."> |
| **New test:** describe the idea; AI drafts the card and you edit it. | **Ask PitchSwipe:** ask about your tests in plain words. |
| <img src="docs/images/screens/7-swipe.jpg" alt="The Swipe page: category chips such as Retail, Finance, Food and Healthcare, a lime Start swiping button with the note Yes and no pay the same. Answer honestly., and tiles for Earned today, Valid swipes today and Wallet balance, all zero."> | <img src="docs/images/screens/8-card.jpg" alt="A swipe card labelled Example for Train Seat Alert: the headline Know the moment your ticket confirms, a description, Made for Student and Salaried, Rs 59 per ticket and a Get first access if this gets built button; on the left the question Would you pay for this?; round No and Yes buttons below the card."> |
| **Swipe:** pick categories and start. | **A card:** read it and answer Yes or No. |

## Features

### For founders

- Test one thing at a time: headline, description, launch reward, price, product UI, logo or language.
  Everything else stays locked and identical on every card, so you know what made the difference.
- Write 2 or 3 versions (up to 4 prices) yourself, or draft them with AI (Groq today, or Claude). Code checks every draft: drafted copy may not
  invent figures, and translations must keep every figure unchanged.
- Each swiper sees exactly one version, assigned at random, so there is no order bias.
- People who like a version claim your launch reward with their email and join your waitlist. The version that
  earns the most claims wins.
- A winner is called only with at least 50 people per card and a 95% chance to beat the control, and nothing
  ships until you approve it.
- Results per price with likely ranges, who swiped (state, role, interests, only in groups of 10 or more), and
  downloads (PDF report, Excel table, waitlist emails).
- **Ask PitchSwipe**, an assistant across the whole app: ask about your tests, or have it draft, publish or invite.
  Every change it makes shows a Cancel button first and waits for you to confirm, and it never ships a winner.
- Put the winning text on your real website with a small snippet (the Website tab), and invite co-founders.
- Share a personal link or a QR code; the feed sends everyone else.

### For swipers

- See new ideas before they launch. Read a card, answer one question, and claim early rewards from founders you
  like.
- Paid cards are marked as paid: Rs 0.25 for every valid swipe, meaning you read the card for at least 2 seconds.
  A yes and a no pay the same, so the only thing that pays is honesty. No test has a paid budget yet, so every card
  is unpaid for now, and payouts are not live: no real money moves.
- An optional practice round and quality check (off by default; `NEXT_PUBLIC_QUALITY_CHECK=on` turns it on) can
  stop careless swipes from counting. A low score never locks you out.
- Swipe the card with your thumb or tap the buttons, with haptics on supported phones.
- Leave a comment by typing, or say it out loud in English or one of ten Indian languages (Chrome, Edge or
  Safari, or the Android app). Your browser, or in the app your phone's own speech service, turns speech into text,
  and AI (Groq today) translates it to English for the founder. You check both before sending.

### The app

- Light and dark mode, 12 colour themes and custom colours, saved on the device.
- Works as a website, an installable web app, and an Android app.
- Email and password sign-in (Firebase Authentication) with email verification and password reset. Delete your
  account and your data from Profile at any time.

## Privacy

- Founders only ever see totals and groups of 10 or more people, never who answered, unless the swiper claims a reward: that shares their email with that founder, and only that founder.
- Accounts use Firebase Authentication; everything else is stored in our own MongoDB database on the server.
- Voice notes (signed in, verified email) are turned into text by your browser's own speech service, or in the app
  by the phone's own speech service (usually Google's on Android). Only the text is sent to us (and, for the English translation,
  to the AI provider the server is set up with: Groq today, or Anthropic). On the website the audio is uploaded only if you let the founder play it, and is
  deleted after 30 days by a daily job; the text stays. In the app no audio is kept at all.
- Deleting your account deletes your profile, wallet and reward claims, and anonymises your answers on other
  founders' decks so their results stay correct.
- The [privacy notice](https://noor-api.centralindia.cloudapp.azure.com/privacy) and
  [terms](https://noor-api.centralindia.cloudapp.azure.com/terms) are drafts that have not been legally reviewed.

## Status

PitchSwipe was built for the Flagsmith Toggle Wars hackathon. It runs in production on one Azure VM with real
accounts and a real database.

### Known limitations

- Payouts are not live yet: the wallet shows "Withdraw: coming soon", and paid plans are marked coming soon.
- Without Flagsmith keys, versions are assigned by the app itself rather than by a Flagsmith experiment.
- AI drafting, Ask PitchSwipe and the English translation of voice notes need an AI key (Groq, or Anthropic for
  Claude); email needs a Resend key.
  Without a key, that feature says so (a voice note asks the swiper to type the English) and the rest of the app
  works.
- The Android app is a debug build that opens the live site. A release-signed build for the Play Store is not
  set up yet. Voice notes in the Android app (on the phone's speech service) are built but not yet tested on a real
  phone, and reach users only with a new app build; older builds ask the swiper to type the comment. They keep no
  audio, so the founder cannot play them.
- Voice notes are not in the iOS app: the speech plugin (7.0.1) has no Swift Package Manager support, which the iOS
  project uses, so it is not linked there. The iOS app asks the swiper to type the comment.
- The iOS app is compiled but not signed, so it cannot be installed on an iPhone yet.
- The terms and privacy notice need a legal review, and the support contact is not published yet.

### Ideas for later

- Real payouts for swipers, and paid deck packs.
- Signed Android and iOS releases in the stores.

## How it works

- **Web app:** Next.js 16 (App Router), React 19 and Tailwind CSS 4, served by `next start` behind nginx on an
  Azure VM (Ubuntu 22.04), with HTTPS from Let's Encrypt.
- **Accounts:** Firebase Authentication in the browser; API routes verify the ID token with the Firebase Admin
  SDK.
- **Data:** MongoDB Atlas through Mongoose, with nightly backups to the VM and an encrypted off-site copy (MongoDB 7
  on the VM itself until 28 Nov 2026).
- **Experiments:** Flagsmith decides the winner: at least 50 identities per card, a 95% chance, and no
  sample-ratio mismatch.
- **AI:** the AI SDK with Groq today (`openai/gpt-oss-120b`, falling back to `openai/gpt-oss-20b`), or Anthropic's
  Claude, for drafting, Ask PitchSwipe, insight wording and voice-note translation.
  Every number in AI text comes from code and is checked against the source data.
- **Mobile:** a Capacitor 8 shell for Android and iOS that loads the live site, with native haptics and
  edge-to-edge status bars.
- **Deploys:** every push to `main` runs CI. When it passes, GitHub Actions builds the app, installs it on the VM,
  health-checks it and rolls back automatically if the check fails ([infra/vm/README.md](infra/vm/README.md)).

More detail is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and the product spec and designs are in
[`docs/spec/`](docs/spec/README.md) and [`docs/designs/`](docs/designs/README.md).

## Repository layout

The Next.js app lives at the repository root; everything else sits in a few top-level folders.

```
.github/      CI, deploy-to-VM, iOS build, uptime check and off-site backup workflows
docs/         architecture, deploy and handover notes; spec/ (product spec, build plan), designs/, marketing/, releases/, images/ (README screenshots)
infra/        server setup: vm/ holds the nginx, systemd, cron, sudoers, release-activate and backup-export files for the Azure VM
mobile/       Capacitor shell: android/ and ios/ native projects, www/ offline fallback page
public/       static files served by the app (icons, service worker, offline page, third-party notices)
scripts/      test runner, seed data, index sync, service doctor, Flagsmith lifecycle check, icon tools
src/          the app: app/ (routes and API), features/ (one folder per feature), shared/ (UI, shell, lib; shared/lib/ai is the AI layer), models/, types/
```

## Build from source

You need Node.js 22 or newer and npm.

```bash
npm install
cp .env.example .env.local   # fill in MongoDB and Firebase; without them the app answers 503 "Server not configured"
npm run dev                  # http://localhost:3000
```

Other scripts:

```bash
npm run build          # production build
npm run start          # serve the production build
npm run lint           # ESLint
npm run typecheck      # tsc --noEmit
npm test               # all test suites
npm run doctor         # read-only check of every configured service
npm run db:sync-indexes -- --yes   # create the MongoDB indexes (once per database)
```

**Environment.** Every variable is listed and explained in [.env.example](.env.example). Server secrets stay on
the server; the only values the browser sees are the public Firebase web config and the Flagsmith client key.
There is no demo mode: storage is always MongoDB and sign-in is always Firebase. Without `MONGODB_URI` and the Firebase keys the API answers 503 ("Server not configured: set MONGODB_URI and the Firebase keys in .env") and pages show that message.

**Android.** With the Android SDK and a JDK installed:

```bash
CAP_SERVER_URL=https://noor-api.centralindia.cloudapp.azure.com npx cap sync android
cd mobile/android && ./gradlew assembleDebug    # mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

**iOS.** No Mac is needed: the **iOS build** workflow compiles the app on a GitHub macOS runner. Run it from the
Actions tab, or push a tag like `ios-v0.1.0`. [docs/mobile.md](docs/mobile.md) covers both platforms.

## Releases

Each release on the [releases page](https://github.com/swrno/PitchSwipe/releases) has the Android APK, the iOS
Simulator build and the unsigned iOS device build. Release notes are in [docs/releases](docs/releases).

## Licence

The source code is under the **[PolyForm Noncommercial License 1.0.0](LICENSE.md)**: you may use, change and share
it for any noncommercial purpose, such as study, research, a hobby project, or a charity, school or government body.
Commercial use needs written permission from the PitchSwipe team.

- **Name and logo:** "PitchSwipe", the card character and the app icon are not covered by the licence. See
  [TRADEMARKS.md](TRADEMARKS.md).
- **Open-source parts:** PitchSwipe is built on open-source packages, each under its own licence. They are listed in
  [`public/third-party-notices.txt`](public/third-party-notices.txt), also served by the site at
  `/third-party-notices.txt`. Regenerate it with `npm run notices` after changing dependencies.
- **Security problems:** report them privately, as described in [SECURITY.md](SECURITY.md).
- **Privacy:** a summary is in [PRIVACY.md](PRIVACY.md); the full notice is the app's
  [privacy page](https://noor-api.centralindia.cloudapp.azure.com/privacy).
- **Contributing:** see [CONTRIBUTING.md](CONTRIBUTING.md), including the contribution terms.
