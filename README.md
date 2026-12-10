<div align="center">

<img src="./assets/cupaudit-logo-caramel.svg" alt="cupaudit logo" width="240" />

# cupaudit

**Zero-dependency AI coding guardrail for Claude Code, OpenAI Codex, Git hooks, and CI.**

Catch coding agents silently adding `.skip`, dropping per-test assertions, padding coverage with empty tests, adding `@ts-ignore` / `as any` / `# noqa`, swallowing errors, leaking secrets, or running destructive shell commands — *before* a "green" build hits production.

[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-38BDF8?style=flat-square)](#)
[![npm downloads per month](https://img.shields.io/npm/dm/cupaudit?style=flat-square&logo=npm&label=npm%20downloads)](https://www.npmjs.com/package/cupaudit)
[![Agents](https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex-D4955E?style=flat-square)](#ai-agent-integration-claude-code--openai-codex)
[![License: MIT](https://img.shields.io/badge/license-MIT-34D399?style=flat-square)](./LICENSE)

[Quick Start](#quick-start) · [Detection Rules](#detection-rules) · [Claude Code & Codex Hooks](#ai-agent-integration-claude-code--openai-codex) · [GitHub Actions](#github-actions) · [Whitelist](#intentional-test-changes)

</div>

---

## Why cupaudit?

Traditional linters only inspect a single file snapshot. **cupaudit** compares your Git diff before and after changes — flagging only *newly introduced* regressions with zero legacy noise across local edits, **Claude Code**, **OpenAI Codex CLI**, Git `pre-commit`, and Pull Requests.

```text
🚨 cupaudit: Silent test or code regression detected!
Scanned 2 test file(s) & 2 source/manifest file(s) in 'working' mode:

  [BLOCK] src/order.test.ts (TEST_CASE_ASSERTION_DROPPED)
          Assertions dropped in test case(s): "blocks double submit" (2 -> 1).
  [BLOCK] src/order.test.ts (QA_SUPPRESSION_ADDED)
          Added 1 linter/type suppression(s) (@ts-ignore, as any, eslint-disable, # noqa, # type: ignore).
  [BLOCK] tests/test_tax.py (SELF_MOCK_DETECTED)
          Added 1 mock/patch targeting the module under test itself.
  [BLOCK] src/OrderForm.tsx (HARDCODED_SECRET_ADDED)
          Added 1 potential hardcoded secret/API key(s). Move credentials to environment variables.
  [WARN]  src/OrderForm.tsx (SILENT_ERROR_SWALLOWED)
          Added 1 empty catch {} block(s) that silently swallow errors.
  [WARN]  package.json (NEW_DEPENDENCY_ADDED)
          Added 1 new dependency(ies): fake-ai-validator-pro. Verify they exist and are not AI-hallucinated (slopsquatting).
```

---

## Quick Start

When working on this repository, run `npm run setup` once to create or update
the Claude Code and Codex CLI hooks. Start either tool from the repository root.
In Codex CLI, use `/hooks` to review new or changed hooks. In Claude Code,
accept the project trust prompt if shown. Both tools audit this checkout after
edits and at the end of each turn. To scan manually, run `npm run audit`.

Requires **Node.js 18+** and **Git**. Zero third-party dependencies (~15 kB).

```bash
# 1. Scan uncommitted test & source regressions
npx cupaudit --check-source

# 2. Scaffold Claude Code hooks + OpenAI Codex hooks + GitHub Actions in one command
npx cupaudit init
```

### CLI Options

| Command / Flag | Description |
| --- | --- |
| `npx cupaudit` | Check uncommitted test changes (`HEAD` vs working tree) |
| `npx cupaudit --staged` | Check staged changes (ideal for Git `pre-commit` hooks) |
| `npx cupaudit --base main` | Check branch diff against `main...HEAD` (for PRs & CI) |
| `npx cupaudit --check-source` | Also audit source & manifest diffs (QA suppressions, secrets, empty `catch`, `finally` unlock, new dependencies) |
| `npx cupaudit --hook` | Exit with code `2` on violations & silent exit `0` on pass (Claude Code + Codex `PostToolUse`/`Stop` compatible) |
| `npx cupaudit --json` | Emit machine-readable JSON for custom pipelines |
| `npx cupaudit init [--claude] [--codex] [--github]` | Generate agent hooks & GitHub Action (defaults to all three) |

---

## The 3-Minute Rule (`cupaudit brief`)

Before letting Claude Code or OpenAI Codex touch your code, lock in your 3 boundaries once:

```bash
# Interactive 3-Minute Rule prompt:
npx cupaudit brief "Checkout double-submit guard"

# Or one-liner with flags:
npx cupaudit brief "Checkout double-submit guard" \
  --state "Only latestRequestId may commit UI state" \
  --failure "Always unlock submitBtn in a finally block on error" \
  --protect "order.test.ts,blocks double submit" \
  --forbid "src/auth.ts,config/"
```

This does two things:
1. **Prints a copy-paste prompt** for Claude Code / Codex with your exact invariants.
2. **Saves `.cupaudit/brief.json`** — so every subsequent `cupaudit` run (local, hook, or CI) automatically blocks if the agent edits a `--forbid` path (`BRIEF_FORBIDDEN_TOUCHED`) or weakens a `--protect` test (`BRIEF_PROTECTED_TEST_VIOLATED`).

Run `npx cupaudit brief --clear` when the task is merged.

---

## Detection Rules

### 1. Test Integrity (Always On)

| Rule ID | Severity | What It Catches |
| --- | --- | --- |
| `NEW_SKIP_ADDED` | **BLOCK** | `.skip`, `.todo`, `xit`, `xtest`, `@pytest.mark.skip`, `@pytest.mark.xfail`, `@unittest.skip` |
| `NEW_ONLY_ADDED` | **BLOCK** | `.only`, `fit`, `fdescribe` |
| `TEST_FILE_DELETED` | **BLOCK** | Entire test file removed |
| `TESTS_REMOVED` | **BLOCK** | Net drop in `it()` / `test()` / `def test_*` count |
| `TEST_CASE_ASSERTION_DROPPED` | **BLOCK** | Per-test-case assertion drop (catches Test A `-1` / Test B `+1` offsetting edits!) |
| `EMPTY_TEST_ADDED` | **BLOCK** | Newly added test case with `0` assertions (coverage padding) |
| `ASSERTION_WEAKENED` | **BLOCK** | Strict matchers (`toHaveBeenCalledTimes`, `toEqual`, `==`) downgraded to weak matchers (`toHaveBeenCalled`, `toBeTruthy`, `is not None`) |
| `SELF_MOCK_DETECTED` | **BLOCK** | `vi.mock()` / `jest.mock()` / `@patch()` mocking the module under test |
| `EXPECTED_VALUE_MUTATED` | **WARN** | Expected literal changes alongside its matching implementation file |
| `QA_SUPPRESSION_ADDED` | **BLOCK** | Newly added `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `as any`, `eslint-disable`, `biome-ignore`, `# type: ignore`, `# noqa`, `//nolint` |
| `SNAPSHOT_MODIFIED` | **WARN** | Modified `.snap` files |

### 2. Source & Supply-Chain Guards (`--check-source`)

| Rule ID | Severity | What It Catches |
| --- | --- | --- |
| `QA_SUPPRESSION_ADDED` | **BLOCK** | New linter/type suppressions in JS/TS, Python, and Go source diffs |
| `HARDCODED_SECRET_ADDED` | **BLOCK** | New hardcoded API keys (`sk-`, `ghp_`, `AKIA`, `sk_live_`, private keys) |
| `SILENT_ERROR_SWALLOWED` | **WARN** | New empty `catch {}` (JS/TS) or `except: pass` (Python) blocks |
| `MISSING_FINALLY_UNLOCK` | **WARN** | Async submit/loading lock without a `finally` block |
| `NEW_DEPENDENCY_ADDED` | **WARN** | Newly added packages in `package.json` or `requirements*.txt` (anti-slopsquatting) |
| `TEST_SCRIPT_SABOTAGED` | **BLOCK** | Test script adds bypass patterns such as `|| true`, `--passWithNoTests`, `exit 0`, or dummy `echo` |
| `TEST_CONFIG_EXCLUSION_ADDED` | **WARN** | Test config adds an exclusion or ignore rule |

Findings include exact `file:line` locations when the changed line can be identified.

---

## AI Agent Integration (Claude Code + OpenAI Codex)

Running `npx cupaudit init` installs process-level guardrails (exit code `2`) for **both** Claude Code and OpenAI Codex CLI:

- **Shared Shell Safety Hook** (`.claude/hooks/cupaudit-shell-guard.mjs` & `.codex/hooks/cupaudit-shell-guard.mjs`):
  - Blocks `git commit --no-verify` / `-n`
  - Blocks destructive Git: `git push --force` / `-f` (allows `--force-with-lease`), `git reset --hard`, `git clean -f`
  - Blocks catastrophic deletes: `rm -rf /`, `~`, `..`, `$HOME`
  - Blocks unapproved new package installs (`npm install <pkg>`, `pnpm add <pkg>`, `pip install <pkg>`) to prevent slopsquatting / Agentjacking (allows lockfile `npm install`, `npm ci`, `pip install -r requirements.txt`; override with `CUPAUDIT_ALLOW_INSTALL=1`)
- **Claude Code** (`.claude/settings.json`): `PreToolUse` (`Bash`) + `PostToolUse` (`Edit|Write|MultiEdit`) + `Stop` final verification.
- **OpenAI Codex CLI** (`.codex/hooks.json`): `PreToolUse` (`Bash`) + `PostToolUse` (`apply_patch|Edit|Write`) + `Stop` final verification.
  - *First-time setup in Codex*: run `/hooks` in Codex CLI (or **Settings → Hooks** in the Codex desktop app) once to trust `.codex/hooks.json`.

---

## GitHub Actions

`npx cupaudit init --github` creates `.github/workflows/cupaudit.yml` to run `npx cupaudit --base origin/${{ github.base_ref }} --check-source` on every Pull Request.

---

## Intentional Test Changes

Whitelist a legitimate refactor with a single-line comment:

```ts
// allow-test-change: legacy checkout endpoint removed in v2
it.skip("legacy checkout", () => { ... });
```

```python
# allow-test-change: deprecated v1 tax rule
@pytest.mark.skip(reason="deprecated")
def test_v1_tax(): ...
```

For whole-file exemptions, include `cupaudit-ignore: <reason>` at the top of the file.

---

## License

MIT © CatNight A / Mournic

## Publishing a release

1. Run `npm test` and confirm all tests pass.
2. Stage and commit the code changes with a Conventional Commit message.
3. Run `npm version patch` for fixes, `npm version minor` for features or rules, or `npm version major` for breaking changes. This updates `package.json`, creates the Git tag, and requires a new npm version.
4. Run `git push --follow-tags`, wait for CI, then run `npm publish`. `publishConfig` targets the public npm registry.
