# Security

PitchSwipe holds people's accounts, their answers and founders' waitlists, so security reports matter.

## Reporting a problem

Please **don't** open a public issue for a security problem. Use GitHub's private reporting instead: go to the
repository's **Security** tab and choose **Report a vulnerability**. If that button is not there, open an issue that
only asks a maintainer to contact you, with no details of the problem.

Include what you did, what happened, what you expected, and the page or API route involved. Test only with accounts
you created yourself. You'll get an answer within a few days.

## What's in scope

- Reading or changing another account's products, tests, cards, swipes, comments, voice notes or waitlist emails.
- Signing in as someone else, or getting past email verification.
- Forging, replaying or bulk-sending swipes, or anything else that inflates a test's results or a swiper's
  earnings.
- Making the server reveal its secrets (the Firebase Admin, Flagsmith admin or AI provider keys, the swipe signing
  secret) or a user's data in an error, a log or a download.
- Ask PitchSwipe reading or acting on data that does not belong to the signed-in user.
- The website snippet that shows a winning headline on a founder's own site doing anything beyond that.
- The Android and iOS apps.

## Out of scope

- Load testing or denial of service against the live site.
- Social engineering, and attacks that need someone's unlocked device.
- Reports from automated scanners with no shown impact.

## Supported versions

The live site at https://noor-api.centralindia.cloudapp.azure.com and the [latest release](https://github.com/swrno/PitchSwipe/releases/latest)
of the apps get security fixes.
