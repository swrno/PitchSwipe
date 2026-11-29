# Contributing to PitchSwipe

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Before you open a pull request

**By submitting a contribution (code, docs, images or anything else) you agree that:**

1. It is your own work, or you have the right to submit it.
2. You grant **the PitchSwipe team**, the owners of this repository, a perpetual, worldwide, non-exclusive,
   royalty-free, irrevocable licence to use, copy, modify, distribute, sublicense and relicense your contribution,
   under [LICENSE.md](LICENSE.md) or **any other terms, including commercial ones**.
3. You keep the copyright in your contribution and may use it elsewhere yourself.

This keeps the whole project under one set of owners, so it can be relicensed or offered under other terms later
without tracking down every contributor. The pull-request template asks you to confirm it.

## Bugs and requests

- Open an [issue](https://github.com/swrno/PitchSwipe/issues). Say what you did, what happened, and which browser or
  app version you used.
- **Don't post personal information, other people's answers, or any key or password.** Issues are public.
- Security problems: see [SECURITY.md](SECURITY.md), not public issues.

## Working on the code

- Start with "Build from source" in the [README](README.md) and the rules in [AGENTS.md](AGENTS.md). The one that
  matters most: Flagsmith alone decides a winner, the founder ships it, and AI never decides, ships or invents a
  number.
- Node 20.19 or newer. Copy `.env.example` to `.env.local` for your own keys; never commit `.env*` files.
- Before you push:

  ```bash
  npm run typecheck
  npm run lint
  npm test
  ```

- If you add or update a dependency, run `npm run notices` and commit the updated
  `public/third-party-notices.txt`. Don't add GPL or AGPL code.
- Keep pull requests focused: one fix or feature each, with a test where it makes sense.
