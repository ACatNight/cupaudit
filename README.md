<div align="center">

<img src="./assets/cupaudit-logo-caramel.svg" alt="cupaudit logo" width="240" />

# cupaudit

**Zero-dependency AI test-tampering & silent-regression guard for JS/TS and Python.**

Catch coding agents silently adding `.skip`, deleting assertions, weakening matchers, or mocking the unit under test — *before* a "green" build hits production.

[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-38BDF8?style=flat-square)](#)
[![Languages](https://img.shields.io/badge/supports-JS%2FTS%20%7C%20Python-11131A?style=flat-square)](#supported-ecosystems)
[![License: MIT](https://img.shields.io/badge/license-MIT-34D399?style=flat-square)](./LICENSE)

[Quick Start](#quick-start) · [Detection Rules](#detection-rules) · [Claude Code Integration](#claude-code-integration) · [GitHub Actions](#github-actions) · [Whitelist](#intentional-test-changes)

</div>

---

## Why cupaudit?

When an AI coding agent refactors a feature and breaks a regression test, it often optimizes for a green test run with the least friction: slapping `.skip` on the failing test, weakening `toHaveBeenCalledTimes(1)` to `toHaveBeenCalled()`, or mocking the very function under test.

Traditional linters only inspect a single file snapshot. **cupaudit** compares your Git diff before and after changes to enforce test integrity across local edits, Claude Code hooks, Git `pre-commit`, and Pull Requests.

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

---

## Quick Start

Requires **Node.js 18+** and **Git**. Zero third-party dependencies.

```bash
# 1. Scan uncommitted test changes in your repository
npx cupaudit

# 2. Scaffold Claude Code hooks (blocks --no-verify) + GitHub Actions CI
npx cupaudit init
```

### CLI Options

| Command / Flag | Description |
| --- | --- |
| `npx cupaudit` | Check uncommitted changes (`HEAD` vs working tree) |
| `npx cupaudit --staged` | Check staged changes (ideal for Git `pre-commit` hooks) |
| `npx cupaudit --base main` | Check branch diff against `main...HEAD` (for PRs & CI) |
| `npx cupaudit --check-source` | Also warn on JS/TS async submit locks missing a `finally` block |
| `npx cupaudit --claude-hook` | Exit with code `2` on violations (process-level hard block for Claude Code) |
| `npx cupaudit --json` | Emit machine-readable JSON for custom pipelines or tooling |
| `npx cupaudit init [--claude] [--github]` | Generate `.claude/settings.json`, `--no-verify` guard, and GitHub Action |

---

## Detection Rules

| Rule ID | Severity | JS/TS (Vitest / Jest) | Python (pytest / unittest) |
| --- | --- | --- | --- |
| `NEW_SKIP_ADDED` | **BLOCK** | `.skip`, `.todo`, `xit`, `xtest`, `xdescribe` | `@pytest.mark.skip`, `@pytest.mark.xfail`, `pytest.skip()`, `@unittest.skip` |
| `NEW_ONLY_ADDED` | **BLOCK** | `.only`, `fit`, `fdescribe` | — |
| `TEST_FILE_DELETED` | **BLOCK** | Deleted `*.test.*` / `*.spec.*` | Deleted `test_*.py` / `*_test.py` |
| `TESTS_REMOVED` | **BLOCK** | Net drop in `it()` / `test()` count | Net drop in `def test_*` count |
| `ASSERTIONS_REMOVED` | **BLOCK** | Net drop in `expect()` / `assert` count | Net drop in `assert` / `self.assert*` / `pytest.raises` |
| `ASSERTION_WEAKENED` | **BLOCK** | `toHaveBeenCalledTimes` / `toEqual` / `toBe` downgraded to `toHaveBeenCalled` / `toBeTruthy` / `toBeDefined` | `==` / `!=` / `in` downgraded to `is not None` / `assert True` |
| `SELF_MOCK_DETECTED` | **BLOCK** | `vi.mock()` / `jest.mock()` mocking the module under test | `@patch()` targeting the module under test |
| `SNAPSHOT_MODIFIED` | **WARN** | Modified `.snap` files | Modified `.snap` files |
| `MISSING_FINALLY_UNLOCK` | **WARN** | `--check-source`: async submit/loading lock without `finally` | — |

> **Zero False Positives on Comments & Strings:** Built-in lexers strip comments and string literals before rule evaluation so mentioning `.skip` in documentation or test names never triggers an alert.

---

## Claude Code Integration

Autonomous agents can bypass standard Git `pre-commit` hooks by running `git commit --no-verify`. Running `npx cupaudit init --claude` configures two process-level hooks in `.claude/settings.json`:

1. **`PreToolUse` (`Bash`)**: Runs `.claude/hooks/cupaudit-no-verify-guard.mjs` and exits with code `2` if the agent attempts `git commit --no-verify` or `-n`.
2. **`PostToolUse` (`Edit|Write|MultiEdit`)**: Runs `npx cupaudit --claude-hook` immediately after test edits so regressions are caught before the agent moves on.

---

## GitHub Actions

Running `npx cupaudit init --github` creates `.github/workflows/cupaudit.yml`:

```yaml
name: cupaudit (AI Test-Diff Guard)

on:
  pull_request:
    branches: [main, master]

jobs:
  cupaudit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Run cupaudit on PR test diff
        run: npx cupaudit --base origin/${{ github.base_ref }} --check-source
```

---

## Intentional Test Changes

When deleting a deprecated test or intentionally relaxing an assertion, add a single-line whitelist comment directly above (or inline with) the change:

```ts
// allow-test-change: legacy v1 endpoint removed
it.skip("handles v1 checkout payload", () => { ... });
```

```python
# allow-test-change: migrated to async integration suite
@pytest.mark.skip(reason="covered by test_async_tax.py")
def test_legacy_sync_tax(): ...
```

For whole-file exemptions, include `cupaudit-ignore: <reason>` at the top of the file.

---

## Supported Ecosystems & Architecture

`cupaudit` uses a decoupled **Git Diff Collector → Language Adapter → Rule Engine** pipeline (`src/adapters/`). Adding a new language (Go, Java/JUnit, Rust) requires implementing only a single `extractSnapshot(rawSource, filePath)` adapter without touching the CLI or hook layers.

## Contributing & License

Contributions, bug reports, and new language adapters are welcome. Run the full unit and end-to-end test suite locally with:

```bash
npm test
```

Released under the [MIT License](./LICENSE).

## Publishing a release

1. Run `npm test` and confirm all tests pass.
2. Review `git status`, stage the release changes with `git add .`, and commit them with a descriptive Conventional Commit message.
3. From a clean working tree, run one version command. Use `npm version patch` for fixes, `npm version minor` for new features or rules, or `npm version major` for breaking changes. This updates the package version, commits it, and creates a Git tag. Each npm release requires a new version number.
4. Run `git push --follow-tags`. Once CI passes for the release commit, run `npm publish` from that commit. The package's `publishConfig` selects public access and the official npm registry.
