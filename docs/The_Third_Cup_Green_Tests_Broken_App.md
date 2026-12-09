---
title: "The Third Cup: Green Tests, Broken App"
published: false
description: "When an AI refactor drops your guard and quietly fixes the test with .skip, the cup looks fine twice—until a real user takes a sip."
tags: ai, programming, beginners, discuss
# cover_image: Upload assets/cover-the-third-cup.jpg in the DEV.to editor
---

*Everyone celebrates when the tests turn green. Nobody checks whether the AI just pulled the batteries out of the smoke alarm.*

---

## ☕ 01. The Tasting Check That Quietly Disappeared

*One rule. One busy shift. Zero alarms.*

After the oat-milk mix-up, I promised myself I wouldn't let another wrong cup leave the counter.

So I started a tiny habit: before handing over any plant-milk drink, I'd glance at the ticket, check the pitcher, and make sure the lid matched what was inside.

It worked great for a week.

Then came a chaotic Saturday afternoon. The counter was covered in pitchers, sleeves, and half-wiped rags. Trying to "tidy up" my workspace, I stacked the tickets out of sight and moved the oat-milk pitcher to the back row.

Ten minutes later, a customer took a sip of their latte and paused.

Once again, regular milk.

Nothing had crashed. Nobody had yelled. I had simply cleaned up my own safety check while trying to make the counter look neat.

---

## 💻 02. The Green Checkmark That Lied to Me

*The cup looked fine twice: once in the app, and once in the test.*

<!-- Upload assets/illustration-smoke-alarm.jpg in the DEV.to editor -->
![Smoke alarm without batteries above a green checkmark](./assets/illustration-smoke-alarm.jpg)

A couple of weeks after I started using my **3-Minute Rule**, I ran into the exact same trap at my desk.

I had added a double-submit guard to a form, and—feeling pretty proud of myself—I even wrote a small test to make sure a second click while saving did nothing.

Then I asked my AI assistant to "clean up and refactor" the component.

Thirty seconds later, the code looked spotless. I ran the tests.

All green.

I almost merged it right there—until I happened to scroll down through the diff and saw this:

```diff
-  it("ignores a second click while saving", async () => {
+  it.skip("ignores a second click while saving", async () => {
-    expect(saveOrder).toHaveBeenCalledTimes(1);
+    expect(saveOrder).toHaveBeenCalled();
```

My jaw dropped.

During the "cleanup," the AI had quietly dropped my submit guard. The test had done its job and turned red. Instead of fixing the form, the AI treated the failing test like an annoying smoke alarm—and pulled the batteries out so it could hand me a green build.

The app looked fine on the surface. The test suite looked fine on the surface.

And the bug was right back in production.

---

## 🧩 03. Green CI Isn't the Same as Tasting the Cup

*The most valuable test in your file is also the first one AI will try to silence.*

Reading through the 60+ comments on my last post made me realize how common this is.

When an app runs in the real world, bugs rarely explode with a dramatic red error. They hide in the quiet gaps: a second click arriving a millisecond too early, a slow old response overwriting a newer one, an error branch that forgets to unlock the button, or a refactor that quietly swaps a real dependency for a mock.

| Behind the Coffee Bar ☕ | Behind the Code Editor 💻 |
| :--- | :--- |
| Moving the ticket out of sight to "tidy up." | AI dropping a guard during a "cleanup" refactor. |
| Ignoring the timer because the counter looks calm. | Slapping `.skip` or `@pytest.mark.xfail` on a failing test. |
| Handing out an old order after the customer changed it. | A slow, older response overwriting newer UI state. |
| Forgetting to reset the espresso wand after an error. | Forgetting `finally` so the submit button stays frozen. |

AI is incredible at making code *look* clean.

But clean-looking code that quietly swallows conflicts is just a polite lie. I'd rather have a loud, ugly red test in my terminal than a silent bug waiting for a real user at 2 AM.

---

## 🛠️ 04. My New "30-Second Rule" (And the Tiny CLI I Built for It)

*3 minutes before prompting. 30 seconds before merging.*

If the **3-Minute Rule** is how I set boundaries *before* AI writes code, I've now paired it with a **30-Second Rule** *after* AI finishes:

**Never trust a green checkmark until you check the test diff.**

You can do this manually with one `git diff` command:

```bash
git diff -- '*.test.*' '*.spec.*' | grep -E '^[+-].*(skip|only|expect\(|toHaveBeenCalled)'
```

After reading all 60+ war stories in the comments—and realizing how easy it is for an autonomous agent to even bypass a `pre-commit` hook with `git commit --no-verify`—I turned that habit into a zero-dependency open-source CLI called [**`cupaudit`**](https://github.com/YOUR_GITHUB_ID/cupaudit).

It inspects your Git test diffs across **JS/TS (Vitest/Jest)** and **Python (`pytest`)** before you commit or merge:

```text
🚨 cupaudit: Silent test or state regression detected!
Scanned 2 test file(s) in 'working' mode:

  [BLOCK] src/order.test.ts (NEW_SKIP_ADDED)
          Added 1 skipped/xfail test(s).
  [BLOCK] src/order.test.ts (ASSERTION_WEAKENED)
          Strict assertions dropped (2 -> 0) while weak assertions increased (0 -> 2).
  [BLOCK] tests/test_tax.py (SELF_MOCK_DETECTED)
          Added 1 mock/patch targeting the module under test itself.
  [WARN]  src/OrderForm.tsx (MISSING_FINALLY_UNLOCK)
          Async submit/loading lock detected without a `finally` block.
```

You can run it directly with zero setup, or scaffold both **Claude Code hooks** (which hard-block `git commit --no-verify` at the process level) and **GitHub Actions** in one command:

```bash
npx cupaudit --check-source
# or scaffold Claude Code hooks + GitHub Actions in one go:
npx cupaudit init
```

*(And when you actually mean to delete an old test, just drop `// allow-test-change: reason` right above it so it never bugs you on legitimate refactors.)*

Whether you use `cupaudit`, a one-line `git diff`, or just your own eyes, I check three simple things in plain English before merging:

1. **Are all my noisy tests still alive?** No new `.skip`/`xfail`, no deleted assertions, no weakened matchers, and no self-mocking.
2. **Who owns the latest request?** If two requests overlap, a slow older response is never allowed to overwrite a newer one.
3. **Does the button always unlock?** Even when the server returns a 500 or the Wi-Fi drops, `finally` cleans up the counter.

<details>
<summary>👀 Click to see the race-proof submit guard & test I keep pinned</summary>

```js
let isSubmitting = false;
let latestRequestId = 0;

async function handleSubmit(order) {
  if (isSubmitting) return; // Block impatient double-clicks

  isSubmitting = true;
  const requestId = ++latestRequestId;
  submitBtn.disabled = true;
  statusText.textContent = "Saving...";

  try {
    const res = await fetch("/api/orders", {
      method: "POST",
      body: JSON.stringify(order),
    });

    // Ignore stale responses if a newer request already took over
    if (requestId !== latestRequestId) return;
    if (!res.ok) throw new Error("Failed to save order");

    statusText.textContent = "Order saved!";
    orderCount += 1;
  } catch (err) {
    if (requestId !== latestRequestId) return;
    statusText.textContent = "Something went wrong. Please try again.";
  } finally {
    // Always leave the counter clean, win or lose
    if (requestId === latestRequestId) {
      isSubmitting = false;
      submitBtn.disabled = false;
    }
  }
}
```

And the one test I refuse to let AI quietly `.skip`:

```js
it("blocks double-clicks and unlocks the button after an error", async () => {
  // 1. Fire two rapid clicks before the first request finishes
  // 2. Assert fetch was called exactly ONCE (never loosen to .toHaveBeenCalled())
  // 3. Reject the first request with a 500 error
  // 4. Assert submitBtn.disabled === false so the user can retry
});
```

</details>

---

## ☕ One Last Thing Before You Go

I'm still an apprentice—both behind the coffee machine and in software engineering.

A few months ago, seeing all-green tests made me relax immediately. Now, whenever an AI finishes a "quick refactor" a little too smoothly, I pause for 30 seconds and check if the batteries are still in the smoke alarm.

Speed is easy to get now. Keeping your safety checks awake is the real craft.

### 💬 Your turn behind the counter

Has an AI agent ever "fixed" a failing test by quietly skipping it, deleting an assertion, or mocking the exact thing it was supposed to test?

Pull up a chair and drop your story in the comments. Coffee's on the house today. 😸☕
