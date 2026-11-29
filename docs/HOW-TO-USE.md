# How to use PitchSwipe

PitchSwipe helps you find out whether people want your idea **before you build it**. You put your idea on a card,
change one thing (the headline, the price, the reward...), and real people swipe Yes or No. Flagsmith tells you
which version wins, and the people who liked it join your waitlist.

There are two ways to use it, and one account does both:

- **Founders** test their ideas. Jump to [Test an idea](#test-an-idea).
- **Swipers** answer cards about other people's ideas. Jump to [Swipe on ideas](#swipe-on-ideas).

Open the app at **[noor-api.centralindia.cloudapp.azure.com](https://noor-api.centralindia.cloudapp.azure.com)**.
It works in any browser, on a computer or a phone.

---

## Get started

1. On the home page, click **Get started** (or **Sign in**, then **Create a profile**).
2. Fill in **Full name**, **Email**, a **Password** (6 characters or more), your **State** and **What do you do?**.
   Pick the industries under **Show me ideas for** if you like (optional): you'll see ideas from those first.
3. Tick the box to accept the terms and privacy notice, then click **Continue**.
4. **Check your email** and click the link we sent you. Back in the app, click **I have verified my email** (the
   page also notices by itself when you come back to it).

You can click **Skip for now** and start swiping straight away, but you need a verified email to create tests, to
claim rewards and to leave voice notes.

**Signing in later:** **Sign in** with your email and password. Forgot it? Click **Forgot password?**.

---

## Find your way around

The menu on the left has these (on a phone, the bar at the bottom shows Swipe, Earnings, Products and Settings):

| Item | What it's for |
|---|---|
| **Overview** | Your tests and products at a glance, and anything that needs your review. |
| **Products** | Your ideas. Each product holds its tests. |
| **Swipe** | Answer cards about other people's ideas. |
| **History** | Every card you've answered. |
| **Earnings** | What swiping would earn you. Payouts are **coming soon**: no real money moves yet. |
| **Settings** | Your profile, colours and plan. |

At the bottom: **N of 1,000 tests left** (your plan), a **New test** button, and **Collapse** to shrink the menu.
At the top right: a sun/moon button for light or dark mode, and your account menu (Profile, Appearance, Plan,
Sign out).

![The Overview page](images/screens/2-overview.jpg)

---

## Test an idea

### 1. Describe your idea

Click **New test**. In **Describe your idea**, write a few sentences about it (at least 20 characters). For
example: *"A voice ledger for kirana shop owners. They speak each sale and it is written down for them, in Hindi."*

- **Generate with AI** drafts the card for you: name, industry, audience, headline, description and reward. AI
  never invents prices or numbers, and you can change everything before anything goes live.
- **Skip, fill it in myself** opens an empty form instead.

If you used **Generate with AI**, choose whether this test is for one of your existing products (**Add this test
to ...**) or a new one (**Create a new product from this idea**), and click **Continue**.

![New test, step 1](images/screens/5-new-test.jpg)

### 2. Build your test

**What are you testing?** Pick **one** thing to change. Everything else on the card stays the same, so you know
exactly what made the difference:

| Test type | What changes between versions |
|---|---|
| Headline | The big line at the top of the card |
| Description | The text under it |
| Reward | What people get for joining your waitlist |
| Price | **Find the best price** (2 to 4 prices) or **Test framing** (the same price, said differently) |
| Product UI | The product screens shown on the card |
| Logo | Your logo |
| Language | The card in English, Hindi or Bengali |

**Your versions** are labelled A, B, C (and D for prices). Write them yourself, or let AI fill them in
(**Draft ... with AI**, or **Suggest prices** for a price test). Version A is the control: the one you'd use today.

Not ready? **Save draft**: nothing goes live, and you'll find it under the **Drafts** filter on **Products**.

### 3. Publish

Click **Publish test**. It takes about 8 to 18 seconds while PitchSwipe sets up the Flagsmith experiment. Then
your test is live, and you can **Copy share link**, **View results** or **Create another test**.

Once published, the cards are locked, so every swiper sees exactly what you tested.

### 4. Get people to swipe

Your test appears in the swipe feed automatically. To get answers faster, open the test's **Share** tab:

- **Copy** your personal link, or share it on **WhatsApp** or **LinkedIn**, or show the **QR code**.
- People who open your link don't need an account. In your results their answers show as **Your link**, separate
  from the feed.

### 5. Read the results

Open your test from **Overview** or **Products**. The **Results** tab shows Flagsmith's verdict:

| Verdict | What it means |
|---|---|
| **Not enough data yet** | Fewer than 50 people per version so far. Keep sharing. |
| **Leading, not decided yet** | One version is ahead, but it isn't sure enough yet. |
| **Too close to call** | The versions are doing about the same. |
| **Winner found** | A new version (B, C or D) has at least a 95% chance to beat version A, with at least 50 people on every version. If A stays best, there is no new winner to ship. |

The winner is the version that gets the most people to **claim your reward** (join your waitlist). The other tabs,
and the **Download** button:

- **Audience & who swiped**: who answered, by role, state and interests (only in groups big enough to stay
  anonymous).
- **Waitlist users**: the emails of people who claimed your reward. **Copy all emails** to contact them.
- **Share**: your link, WhatsApp and LinkedIn sharing, and a QR code (see step 4).
- The **Download** button: a PDF report, an Excel table, the waitlist emails (CSV), all answers (CSV) or everything
  as a zip.

Answers given in under 2 seconds don't count, so people who didn't read the card can't skew your results.

![A test's results](images/screens/4-test-results.jpg)

### 6. Ship the winner

When Flagsmith finds a winner, **Ship winner** turns on (before that it's greyed out). Click it, check the
summary, then **Approve and ship**. The winning version is now what everyone sees, including your own website if
you connected it. Your waitlist emails stay.

Changed your mind? **Undo: switch back** shows the original version again.

PitchSwipe never ships anything by itself: you always approve the winner.

### 7. Put the winner on your real website (optional)

Open your product, then the **Website** tab:

1. Enter your site's address and click **Get my snippet**. Pick what your site is built with (HTML, React, Next.js,
   Vue, WordPress, Webflow / Framer or Shopify) to see where to paste it.
2. **Add this snippet to your site, once**: click **Copy snippet** and paste it just before `</body>`.
3. **Mark what each test controls**: add `data-pitchswipe="<flag name>"` to the element on your page, such as your
   headline. The page shows the exact line to copy for each test.
4. **Check the connection**: when it says **Snippet seen**, you're done.

From then on, when you ship a winner, your site shows the winning text with no deploy: on the next page load, or
within about 30 seconds on pages that are already open. This works
for text tests: headline, description, reward and price.

### Work with co-founders

Open your product, then **Settings**, then **Co-founders**. Type their email and click **Invite**. (If the email
doesn't arrive, use **Copy invite link** on their row and send it yourself.) They sign in with that same email,
verified, and click **Accept invite**. Co-founders work on the product's tests with you, including results and
waitlist emails; only you manage the team and edit the product. An invite works once and expires after 14 days.

---

## Swipe on ideas

1. Click **Swipe** in the menu.
2. Under **Show me ideas for**, tap the categories you care about (or pick none to see every category).
3. Click **Start swiping**.

![The Swipe page](images/screens/7-swipe.jpg)

### Answering a card

Read the card. The answer buttons unlock after 2 seconds, so you have time to read it. Then:

- Tap **Yes** (the heart) or **No** (the X), **or**
- swipe the card right for Yes or left for No, **or**
- on a computer, press the **Right arrow** for Yes or the **Left arrow** for No.

Answer honestly: Yes and No count the same. You answer each idea once. Cards marked **Example** are sample ideas
from PitchSwipe.

![A card](images/screens/8-card.jpg)

### Claim a reward

Like an idea? Tap its reward button (for example **Get first access if this gets built**), or say Yes and then
**Claim**. Your verified email goes to **that founder and their co-founders only**, so they can tell you when it
launches. Nothing is
shared unless you tap.

### Leave a comment or a voice note

After you answer, tap **Comment** to tell the founder what would make you more likely to use it. Type it, or tap
the microphone (**Or say it out loud**, up to 30 seconds) and pick your language: English or one of ten Indian
languages. Your speech is turned into text and translated to English, and you can check and edit both before you
send.

- Voice notes work in Chrome, Edge and Safari, and in the Android app. They need a verified email.
- The recording is kept only if you tick **Let the founder play my voice note** (off by default), and is deleted
  after 30 days. In the Android app no recording is kept at all.

### Your history and earnings

- **History** lists every card you've answered, newest first. Filter by **Yes**, **No** or **Claimed**.
- **Earnings** shows your balance. **Payouts are coming soon:** withdrawing is switched off, no real money moves
  yet, and PitchSwipe never asks for bank or UPI details.

---

## Ask PitchSwipe

Click **Ask PitchSwipe** at the bottom right (or press **Ctrl+K**, **Cmd+K** on a Mac) and ask in plain words:

- *"Which of my tests is closest to a winner?"*
- *"Draft a new headline test"*
- *"Invite a co-founder"*
- *"Switch to the Midnight theme"*

Type **@** to mention one of your tests. Ask PitchSwipe can also create products, save drafts, publish tests and
invite co-founders, but **for every change it shows you what it's about to do, with a Cancel button, and waits for
you to confirm.** (Opening a page, a download or a new theme happens straight away.) It never ships a winner. It can be wrong, so check what matters. Chats are kept for 90 days.

![Ask PitchSwipe](images/screens/6-ask.jpg)

---

## Settings

Open **Settings** (or your account menu at the top right):

- **Profile**: change your name, role, state and interests. **Delete account** is here too; it needs a verified
  email and can't be undone.
- **Appearance**: 12 colour themes (PitchSwipe, Paper, Graphite, Midnight and more) or your own **Custom colours**.
  They're saved on this device.
- **Plan**: your plan, with 1,000 free tests. Other plans are coming soon.

---

## On your phone

- **Any phone:** open the site in your browser and choose **Add to Home Screen**. It opens like an app.
- **Android app:** download the APK from the
  [latest release](https://github.com/swrno/PitchSwipe/releases/latest) (under Assets), open it, and allow your
  browser to install apps when Android asks. Needs Android 7.0 or newer and an internet connection.
- **iPhone:** use the website for now. The iPhone app isn't signed yet, so it can't be installed.

---

## Questions

**My test says "Not enough data yet".** Each version needs at least 50 people. Share your link from the **Share**
tab to get there faster.

**Ship winner is greyed out.** It turns on only when Flagsmith gives a new version at least a 95% chance to beat
version A, with at least 50 people on every version.

**The Yes and No buttons don't work.** Wait 2 seconds: they unlock once you've had time to read the card.

**I can't create a test, claim a reward or leave a voice note.** Verify your email first. Didn't get the email?
Check spam, or use **Resend email** on the verify page.

**The microphone doesn't appear.** Use Chrome, Edge or Safari, or the Android app, and allow microphone access when
asked.

**My answers didn't count.** Answers in under 2 seconds don't count, and neither do feed answers given without an
account.

**Something is wrong or broken.** Open an [issue](https://github.com/swrno/PitchSwipe/issues). Issues are public:
don't include your email or other personal details. Security problems go to [SECURITY.md](../SECURITY.md).
