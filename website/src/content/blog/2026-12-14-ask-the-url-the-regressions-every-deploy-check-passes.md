---
title: "Ask the URL: the regressions every deploy check passes"
description: "A green pipeline and a broken page are not a contradiction. Five kinds of regression that only the live URL shows, one script that checks for them, and how to prove the script fires."
pubDate: 2026-12-14
authors: dakshesh
---

In [Every check in our CI is a post-mortem](/blog/2026-09-15-every-check-in-our-ci-is-a-post-mortem/), Francesco describes a rollout where every signal agreed the new release was live while the site served a build from two days earlier. One line from it stuck with me: "The only disagreeing witness is the URL, which nobody consults because five other signals just said it was fine."

I build a tool that consults the URL for a living, so this post is about that witness: what can go wrong on a page after every gate has passed, why each failure is invisible to the checks before it, and a small script that asks the page itself.

## Why the pipeline cannot see it

Tests run against code. Health checks ask the server whether it is alive. Neither reads what the page tells a browser or a crawler. A route can return 200, pass every test, and still tell Google not to index it, point its canonical at staging, or hide the one button that makes money. None of those throw. They are the same shape as the RLS bug in [an earlier post here](/blog/2026-09-01-rls-does-not-raise-on-a-write-it-forbids/): a failure that reports success.

So the check has to run after the deploy, against the real URL, in a real browser. These are the five classes I look for first.

### 1. The old build, still serving

**The shape:** the deploy succeeded, but a CDN, a cache layer or a rollout predicate keeps serving the previous build. Every check that inspects the deploy agrees it worked.

**The check:** put the commit SHA in the page and compare. One line in your layout does it:

```html
<meta name="build-sha" content="{{ GIT_SHA }}">
```

Now the question is not "did the deploy succeed" but "is the URL serving the commit I just shipped". Francesco's test for a completion check is to ask what was true one instant before the operation. Before the deploy, this one is false, so it actually dates something.

### 2. A 200 that asks not to be indexed

**The shape:** a `noindex` from a staging config, a preview environment variable that leaked into production, or an `X-Robots-Tag` header added by a proxy rule. The page loads, the status is 200 and users see nothing wrong. Search engines drop the page over the next few weeks, and by the time traffic falls nobody connects it to the release.

**The check:** read both places a page can say it, the meta tag and the response header. Checking only one is the most common gap I see.

### 3. A canonical that points somewhere else

**The shape:** canonical URLs built from an environment variable (`SITE_URL`, `metadataBase` and friends) that is unset or wrong in production, so every page declares `https://staging.example.com/...` or `http://localhost:3000/...` as its real address. Nothing renders differently. Google is simply told the page lives somewhere else.

**The check:** resolve the canonical against the page URL and compare origin and path. A missing canonical is a failure, not a skip.

### 4. A script that never loaded

**The shape:** a Content Security Policy tightened in the same release, a consent banner refactor, a tag manager container removed. The `<script>` tag is still in the HTML, so a check that greps the markup passes. The browser blocked it or never requested it, and analytics or checkout has been dark since the deploy.

**The check:** a script tag is a claim; a 200 for the script is evidence. Record which script hosts actually answered while the page loaded.

### 5. Rendered, but not in front of the user

**The shape:** the signup or checkout button exists in the DOM, so a test that queries for it passes. On a phone it is `display: none` behind a breakpoint, or a cookie wall sits on top of it. This is the class that costs money directly, and it shows up last.

**The check:** run the browser at a phone viewport on purpose, confirm the element is visible, scroll to it, and ask the document which element is actually at its centre. If the answer is not the button or something inside it, something is covering it.

## The script

All five fit in one Playwright script you can run after every deploy. It exits non-zero on any failure, so it can gate the promotion from preview to production, or page someone after a release.

```ts
// post-deploy-check.ts
// CHECK_URL=https://example.com/pricing GIT_SHA=$(git rev-parse HEAD) npx tsx post-deploy-check.ts
import { chromium } from "playwright";

const url = new URL(process.env.CHECK_URL!);
const expectedBuild = process.env.GIT_SHA!;
const requiredScripts = ["js.stripe.com", "www.googletagmanager.com"];
const ctaName = "Start free trial";
const failures: string[] = [];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } }); // a phone, on purpose

// Record which script hosts actually answered, before the page starts loading.
const loadedScripts = new Set<string>();
page.on("response", (r) => {
  if (r.request().resourceType() === "script" && r.ok()) loadedScripts.add(new URL(r.url()).host);
});

const res = await page.goto(url.href, { waitUntil: "load" });
if (!res) throw new Error(`no response from ${url.href}`);

// 1. Status, and no surprise redirect.
if (res.status() !== 200) failures.push(`status ${res.status()}`);
if (res.request().redirectedFrom()) failures.push(`redirected to ${res.url()}`);

const head = await page.evaluate(() => ({
  build: document.querySelector('meta[name="build-sha"]')?.getAttribute("content") ?? "",
  robots: document.querySelector('meta[name="robots"]')?.getAttribute("content") ?? "",
  canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? "",
}));

// 2. The old build, still serving.
if (head.build !== expectedBuild) failures.push(`serving build ${head.build || "(none)"}, expected ${expectedBuild}`);

// 3. A 200 that asks not to be indexed: the header and the tag.
const robots = `${res.headers()["x-robots-tag"] ?? ""} ${head.robots}`.trim();
if (/noindex|none/i.test(robots)) failures.push(`indexing blocked: "${robots}"`);

// 4. A canonical that points somewhere else.
const canonical = head.canonical ? new URL(head.canonical, url) : null;
if (!canonical || canonical.origin !== url.origin || canonical.pathname !== url.pathname) {
  failures.push(`canonical is ${head.canonical || "(missing)"}`);
}

// 5. A script tag is a claim; a 200 for the script is evidence.
for (const host of requiredScripts) {
  if (!loadedScripts.has(host)) failures.push(`script from ${host} never loaded`);
}

// 6. In the DOM is not the same as in front of the user.
const cta = page.getByRole("link", { name: ctaName, includeHidden: true }).first();
if ((await cta.count()) === 0) {
  failures.push(`"${ctaName}" is missing`);
} else if (!(await cta.isVisible())) {
  failures.push(`"${ctaName}" is in the DOM but hidden`);
} else {
  await cta.scrollIntoViewIfNeeded();
  const onTop = await cta.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return hit !== null && el.contains(hit);
  });
  if (!onTop) failures.push(`"${ctaName}" is covered by another element`);
}

await browser.close();
if (failures.length > 0) {
  console.error(`FAIL ${url.href}\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`ok ${url.href} (${expectedBuild})`);
```

Run it once per page that matters:

```bash
CHECK_URL=https://example.com/pricing GIT_SHA=$(git rev-parse HEAD) npx tsx post-deploy-check.ts
```

Three to ten pages covers most sites: the homepage, pricing, signup, and one page per template.

## Prove it fails

A check you have only seen pass is a check you have not tested, and Francesco's rule applies directly: break the fix on purpose and watch the gate fail. Before trusting this script I ran it against a local page with each class planted in turn: a `noindex`, a canonical pointing at a staging host, a script that never loads, a full-screen overlay, a button hidden below 600px, and the wrong SHA. All six failed, and the clean page passed.

One of those runs failed in the wrong way, which was the useful part. The hidden button first reported "missing" instead of "hidden", because Playwright's `getByRole` leaves out elements that are not in the accessibility tree. The check still failed, but it would have sent someone hunting for a deleted button that was only hidden on mobile. Adding `includeHidden: true` to the locator made the message match the cause. You only learn that by watching it fail.

The [docs-gate post](/blog/2026-09-07-the-docs-gate-was-green-and-six-claims-were-wrong/) put the other rule well: "found nothing" and "nothing is wrong" must never render identically. So a CTA selector that matches zero elements is a failure here, not a pass, and a required script host that never answered is reported by name instead of being left out of a success count.

## Rules versus a baseline

The script is a set of rules, and rules only catch what someone thought to write down. That is the same weakness as a gate added after a post-mortem: each one covers one shape.

The other approach is to save the state of each important page once you know it is right, and compare every later deploy against it: status, final URL, indexing signals, canonical, title, scripts, links, key elements and a screenshot. Anything that changed is surfaced whether or not anyone wrote a rule for it, and a person decides whether it was intended. If it was, the new state becomes the baseline. That is the approach I build MyKavo around, because the classes nobody named yet are the ones that ship.

## The honest limits

- **Dynamic content is noise.** Rotating testimonials, timestamps, A/B tests and personalised banners change between runs. Rules avoid most of it; baselines need ignored regions or selectors, or they alert on everything and get muted within a week.
- **Nothing here judges whether a page is readable.** When we redesigned our own homepage hero, the frosted navigation looked right over the new blue sky. Scrolled down onto the white sections on a phone, it was white glass on a white page. The nav was present, visible and on top, so every check above would pass. A person scrolling on a phone found it.
- **It sees what an anonymous visitor sees.** Logged-in pages need a test account and a session, which brings its own security questions.
- **It runs after the fact.** Against production it shortens the time to notice; it does not prevent anything. Run the same script against the preview deployment before you promote it, and the `noindex` never reaches production at all.
- **It tells you what changed, not why.** A failed canonical check points at a page and a value. Finding the environment variable is still your job.

## If you take one thing

After your next deploy, before you close the tab, ask the URL:

```bash
curl -sI https://example.com/ | grep -i x-robots-tag
curl -s https://example.com/ | grep -ioE '<meta[^>]+robots[^>]*>|<link[^>]+canonical[^>]*>'
```

Thirty seconds, and it is the one witness that was not already sure everything was fine.

---

*Dakshesh is the founder of [MyKavo](https://mykavo.app), which monitors websites for the changes that break them quietly: indexing, canonicals, scripts, links and key buttons, compared against an approved baseline.*
