<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/cupaudit-logo-caramel.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/cupaudit-logo-caramel-light.svg" />
  <img src="./assets/cupaudit-logo-caramel.svg" alt="cupaudit logo" width="240" />
</picture>

<h3>AI coding agents silently weaken tests. Linters don't catch it. <code>cupaudit</code> does.</h3>

<p>
  Zero-dependency Git-diff guardrail for Claude Code, OpenAI Codex, Cursor, Git hooks, and CI — catches newly added
  <code>.skip</code>, dropped assertions, trivial tautologies, swallowed errors, and leaked secrets in ~200 ms.
</p>

<pre><code>npx cupaudit --check-source --warn-only</code></pre>

<p>
  <a href="https://www.npmjs.com/package/cupaudit"><img src="https://img.shields.io/npm/v/cupaudit?style=for-the-badge&logo=npm&logoColor=white&color=D4955E" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/cupaudit"><img src="https://img.shields.io/npm/dw/cupaudit?style=for-the-badge&logo=npm&logoColor=white&color=222222" alt="npm weekly downloads" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D18-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js >= 18" /></a>
  <a href="#why-cupaudit"><img src="https://img.shields.io/badge/dependencies-0-38BDF8?style=for-the-badge&logo=checkmarx&logoColor=white" alt="Zero Dependencies" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-34D399?style=for-the-badge&logo=open-source-initiative&logoColor=white" alt="MIT License" /></a>
</p>

<p>
  <a href="#quick-start"><b>Quick Start</b></a> &nbsp;·&nbsp;
  <a href="#what-it-catches"><b>What It Catches</b></a> &nbsp;·&nbsp;
  <a href="#cli-options"><b>CLI Options</b></a> &nbsp;·&nbsp;
  <a href="https://github.com/ACatNight/cupaudit/blob/main/docs/enterprise-governance.md"><b>SARIF & Governance</b></a> &nbsp;·&nbsp;
  <a href="#documentation"><b>Docs</b></a>
</p>

<br />

<img src="./assets/cupaudit-demo.gif" alt="cupaudit catching a silent it.skip regression" width="760" />

</div>

---

## GitHub Action & Multi-Language `pre-commit`

Works out of the box for **JS/TS, Python (FastAPI/pytest), Go (Gin/testify), Rust (Tokio/Cargo), Java, and Kotlin** — no local Node.js setup required.

**GitHub Action (2-Line CI):**

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- uses: ACatNight/cupaudit@v1
```

**`pre-commit` (Python / Go / Rust repos):**

```yaml
# .pre-commit-config.yaml
repos:
  - repo: https://github.com/ACatNight/cupaudit
    rev: v1.2.10
    hooks:
      - id: cupaudit
```

## False Positive?

Real repositories are messy. If `cupaudit` flags legitimate code:

- **Skip one line** with a documented reason: `// cupaudit:ignore-next-line SILENT_ERROR_SWALLOWED -- intentional fallback`
- **Skip directories or globs** by adding them to a `.cupauditignore` file at your repo root (e.g. `generated/`, `vendor/`, `*.snap.js`).
- **Report it**: [Open a False Positive issue](https://github.com/ACatNight/cupaudit/issues/new/choose) — every real-world edge case becomes a permanent regression test.

## Why `cupaudit`?

Traditional linters only inspect a single file snapshot. **`cupaudit`** audits your **Git diff before and after changes** — flagging *only* newly introduced regressions with zero legacy noise across local edits, **Claude Code**, **OpenAI Codex CLI**, **Cursor**, Git `pre-commit`, and Pull Requests (with native **OASIS SARIF 2.1.0** output for GitHub Code Scanning).

<table>
  <tr>
    <td width="50%">
      <h4>Diff-Only Precision</h4>
      Compares <code>before</code> vs <code>after</code> in Git so existing tech debt never creates noise.
    </td>
    <td width="50%">
      <h4>Test Integrity Guard</h4>
      Catches <code>.skip</code>, dropped per-test assertions, empty tests, and self-mocking tests across JS/TS, Python, Go, Rust, and Java/Kotlin.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h4>Source, Secret &amp; Governance Shield</h4>
      Flags new <code>@ts-ignore</code> / <code>as any</code> / <code># noqa</code>, hardcoded secrets, empty <code>catch {}</code>, hallucinated packages, and unauthorized policy or hook edits.
    </td>
    <td width="50%">
      <h4>1-Command Hooks + SARIF 2.1.0</h4>
      Scaffolds <b>Claude Code</b>, <b>OpenAI Codex</b>, and <b>GitHub Actions</b> in one command, and emits <b>SARIF 2.1.0</b> for GitHub Security Tab. Pure Node 18+ ESM, ~150 ms, zero deps.
    </td>
  </tr>
</table>

```text
[!] cupaudit: Silent test or code regression detected!
Working diff: 2 test files, 2 source/manifest files.

  [BLOCK] src/order.test.ts (TEST_CASE_ASSERTION_DROPPED)
          Assertions in "blocks double submit": 2 -> 1.
  [BLOCK] src/order.test.ts (QA_SUPPRESSION_ADDED)
          Added 1 lint or type suppression.
  [BLOCK] tests/test_tax.py (SELF_MOCK_DETECTED)
          Added a mock of the module under test.
  [BLOCK] src/OrderForm.tsx (HARDCODED_SECRET_ADDED)
          Possible hardcoded secret. Use an environment variable.
  [WARN]  src/OrderForm.tsx (SILENT_ERROR_SWALLOWED)
          Added an empty catch block.
  [WARN]  package.json (NEW_DEPENDENCY_ADDED)
          Verify new dependency: fake-ai-validator-pro.
```

---

## Quick Start

Requires **Node.js 18+** and **Git**. Zero third-party dependencies.

Start with the Claude Code hooks:

```bash
npx cupaudit init --claude
```

When Claude Code adds a test skip, drops an assertion, or adds a blocking suppression such as `@ts-ignore`, the `PostToolUse` and `Stop` hooks return exit code `2` and send the findings back to Claude Code so it can fix the change.

```bash
# 1. Zero-arg check on uncommitted test diffs
npx cupaudit

# 2. Audit uncommitted test, source & manifest regressions right now
npx cupaudit --check-source

# 3. Scan the last 20 commits in read-only mode
npx cupaudit --base HEAD~20 --check-source --warn-only

# 4. Scaffold Claude Code hooks + OpenAI Codex hooks + GitHub Actions in one command
npx cupaudit init
```

> **Hit an npm `EOVERRIDE` error with `npx`?** That comes from strict `overrides` in a local project `package.json`, not `cupaudit` (which has 0 runtime dependencies). Install globally with `npm install -g cupaudit` or run it in CI via `uses: ACatNight/cupaudit@v1`.

### Multi-Language Coverage & 25-Repo Real-World Benchmark

| Ecosystem | Examples Caught | Real-World Benchmark (`HEAD~15..HEAD`, 25 OSS Repos) |
| --- | --- | --- |
| **JS / TS** | `it.skip`, dropped `expect`/`t.is` (AVA), `process.exit(0)`, `@ts-ignore` | Tested on `hono`, `zod`, `ky`, `zustand`, `fastify`, `express`, `chalk`, `repomix` |
| **Python** | `@pytest.mark.skip`, `assert True`, `sys.exit(0)`, `# noqa`, `except: pass` | Tested on `fastapi`, `httpx`, `requests`, `flask`, `click`, `typer` |
| **Go** | `t.Skip()`, dropped assertions, `//nolint`, direct `go.mod` deps (`// indirect` ignored) | Tested on `gin`, `cobra`, `bubbletea`, `testify` |
| **Rust / Java** | `#[ignore]`, `#[allow(warnings)]`, `@Disabled`, `@SuppressWarnings`, `Cargo.toml` | Tested on `ripgrep`, `fd`, `serde`, `axum`, `gson`, `junit5`, `spring-petclinic` |

Across all **25 repositories (561 files)**, default mode runs at **331 ms p50** (0 external runtime dependencies, ~61 kB tarball), with **0% false positives** on `TEST_HARNESS_EXIT_ADDED` and **-38.9% blocking noise** after real-world OSS hardening.

---

## What It Catches

| Layer | Severity | Examples |
| --- | :---: | --- |
| **Test Regressions** | `BLOCK` | New `.skip` / `.only` / `xit`, dropped per-test assertions, empty test bodies, self-mocking (`vi.mock` / `jest.mock` / `@patch` on module under test) |
| **Test Harness** | `BLOCK` | Newly added calls that force a test process to exit with code `0` |
| **QA Suppressions** | `BLOCK` | Newly added `@ts-ignore`, `as any`, `eslint-disable`, `# noqa`, `# type: ignore`, `#[allow(warnings)]` |
| **Secrets & Shell Safety** | `BLOCK` | Hardcoded API keys/tokens, `git commit --no-verify`, destructive shell commands |
| **Governance & Anti-Bypass** | `BLOCK` | Unauthorized edits to `.cupauditrc`, agent hooks, or CI workflows (`--audit-governance`), plus newly added inline exemptions (`--strict-governance`) |
| **Silent Code Smells** | `WARN` | Empty `catch {}` blocks swallowing errors, missing `finally` lock cleanup, newly added packages (slopsquatting check) |

> Need to make an intentional test change? See [Scoped Ignores & Exemptions](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#intentional-test-changes) and [Enterprise Governance & SARIF](https://github.com/ACatNight/cupaudit/blob/main/docs/enterprise-governance.md).

---

## CLI Options

| Command / Flag | What It Does |
| --- | --- |
| `npx cupaudit` | Audit uncommitted test changes (`HEAD` vs working tree) |
| `npx cupaudit --staged` | Audit staged changes (ideal for Git `pre-commit` hooks) |
| `npx cupaudit --base main` | Audit branch diff against `main...HEAD` (for PRs & CI) |
| `npx cupaudit --check-source` | Also audit source & manifest diffs (suppressions, secrets, empty `catch`, `finally` unlock, new deps) |
| `npx cupaudit --audit-governance` | Block policy/hook config edits (`POLICY_CONFIG_MODIFIED`) and flag newly added inline exemptions (`EXEMPTION_ADDED`; add `--strict-governance` to block exemptions) |
| `npx cupaudit --sarif` | Emit **OASIS SARIF 2.1.0** with `partialFingerprints` & `security-severity` for GitHub Code Scanning / SIEMs |
| `npx cupaudit --hook` | Exit `2` on violations & silent `0` on pass (Claude Code + Codex `PostToolUse` / `Stop` compatible) |
| `npx cupaudit --json` | Emit machine-readable JSON for custom pipelines |
| `npx cupaudit --html report.html` | Generate a zero-dependency single-file dark-caramel HTML audit report |
| `npx cupaudit --github-summary` | Emit GitHub Actions Step Summary Markdown (auto-writes when `GITHUB_STEP_SUMMARY` is set) |
| `npx cupaudit exemptions --blame` | Inventory all inline exemptions across tracked files (supports `--write-ledger` / `--verify-ledger` SHA-256 hash chain) |
| `npx cupaudit axioms` | Display the 7 core engineering constraints governing `cupaudit` rules |
| `npx cupaudit init [--claude] [--codex] [--github]` | Generate agent hooks & GitHub Action (defaults to all three) |

---

## Documentation

- [Enterprise Governance & SARIF 2.1.0 Integration](https://github.com/ACatNight/cupaudit/blob/main/docs/enterprise-governance.md)
- [Engineering Constraints (`cupaudit axioms`)](https://github.com/ACatNight/cupaudit/blob/main/docs/CONSTRAINTS.md)
- [Rule configuration & exit codes](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#rule-configuration)
- [The 3-Minute Rule (`cupaudit brief` & protected tests)](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#the-3-minute-rule-cupaudit-brief)
- [Full detection rules reference](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#detection-rules)
- [Claude Code & OpenAI Codex hooks](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#ai-agent-integration-claude-code--openai-codex)
- [GitHub Actions CI integration](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#github-actions)
- [Scoped ignores & exemptions](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#intentional-test-changes)
- [Publishing a release](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#publishing-a-release)

<details>
<summary><b>Contributing / Developing <code>cupaudit</code> from this checkout</b></summary>

<br />

Run `npm run setup` once to create or update the Claude Code and Codex CLI hooks, then start either tool from the repository root:

- **Codex CLI**: run `/hooks` to review new or changed hooks.
- **Claude Code**: accept the project trust prompt if shown.
- **Manual audit**: run `npm run audit` at any time.

Both tools automatically audit this checkout after edits and at the end of each turn.

</details>

---

<div align="center">

☕ Born from **[The Third Cup](https://dev.to/thethirdcup/the-third-cup-30-seconds-to-write-3-hours-to-debug-32om)** series on DEV.to.

Rolling out `cupaudit` across a team or need custom SARIF / governance rules? Reach out at **[acatnight@gmail.com](mailto:acatnight@gmail.com)**.

**MIT © CatNight A / Mournic**

</div>
