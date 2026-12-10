<div align="center">

<img src="./assets/cupaudit-logo-caramel.svg" alt="cupaudit logo" width="240" />

<h3>Zero-dependency AI coding guardrail for Claude Code, OpenAI Codex, Git hooks, and CI.</h3>

<p>
  Catch coding agents silently adding <code>.skip</code>, dropping assertions, self-mocking tests,
  suppressing linters, or leaking secrets — <em>before</em> a "green" build hits production.
</p>

<p>
  <a href="https://www.npmjs.com/package/cupaudit"><img src="https://img.shields.io/npm/v/cupaudit?style=for-the-badge&logo=npm&logoColor=white&color=D4955E" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/cupaudit"><img src="https://img.shields.io/npm/dm/cupaudit?style=for-the-badge&logo=npm&logoColor=white&color=222222" alt="npm downloads" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D18-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js >= 18" /></a>
  <a href="#-why-cupaudit"><img src="https://img.shields.io/badge/dependencies-0-38BDF8?style=for-the-badge&logo=checkmarx&logoColor=white" alt="Zero Dependencies" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-34D399?style=for-the-badge" alt="MIT License" /></a>
</p>

<p>
  <a href="#-quick-start"><b>⚡ Quick Start</b></a> &nbsp;·&nbsp;
  <a href="#-what-it-catches"><b>🛡️ What It Catches</b></a> &nbsp;·&nbsp;
  <a href="#-cli-options"><b>⚙️ CLI Options</b></a> &nbsp;·&nbsp;
  <a href="https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#ai-agent-integration-claude-code--openai-codex"><b>🤖 Agent Hooks</b></a> &nbsp;·&nbsp;
  <a href="#-documentation"><b>📚 Docs</b></a>
</p>

<br />

<img src="./assets/cupaudit-demo.gif" alt="cupaudit catching a silent it.skip regression" width="760" />

</div>

---

## ✨ Why `cupaudit`?

Traditional linters only inspect a single file snapshot. **`cupaudit`** audits your **Git diff before and after changes** — flagging *only* newly introduced regressions with zero legacy noise across local edits, **Claude Code**, **OpenAI Codex CLI**, Git `pre-commit`, and Pull Requests.

<table>
  <tr>
    <td width="50%">
      <h4>🎯 Diff-Only Precision</h4>
      Compares <code>before</code> vs <code>after</code> in Git so existing tech debt never creates noise.
    </td>
    <td width="50%">
      <h4>🧪 Test Integrity Guard</h4>
      Catches <code>.skip</code>, dropped per-test assertions, empty tests, and self-mocking tests.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h4>🛡️ Source & Secret Shield</h4>
      Flags new <code>@ts-ignore</code> / <code>as any</code> / <code># noqa</code>, hardcoded secrets, empty <code>catch {}</code>, and AI-hallucinated packages.
    </td>
    <td width="50%">
      <h4>🤖 1-Command Agent Hooks</h4>
      Scaffolds <b>Claude Code</b>, <b>OpenAI Codex</b>, and <b>GitHub Actions</b> in one command. Pure Node 18+ ESM, ~150 ms, zero deps.
    </td>
  </tr>
</table>

```text
🚨 cupaudit: Silent test or code regression detected!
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

## ⚡ Quick Start

Requires **Node.js 18+** and **Git**. Zero third-party dependencies.

```bash
# 1. Audit uncommitted test & source regressions right now
npx cupaudit --check-source

# 2. Scaffold Claude Code hooks + OpenAI Codex hooks + GitHub Actions in one command
npx cupaudit init
```

---

## 🛡️ What It Catches

| Layer | Severity | Examples |
| --- | :---: | --- |
| 🧪 **Test Regressions** | <code>🚫&nbsp;BLOCK</code> | New `.skip` / `.only` / `xit`, dropped per-test assertions, empty test bodies, self-mocking (`vi.mock` / `jest.mock` / `@patch` on module under test) |
| 🧹 **QA Suppressions** | <code>🚫&nbsp;BLOCK</code> | Newly added `@ts-ignore`, `as any`, `eslint-disable`, `# noqa`, `# type: ignore` |
| 🔐 **Secrets & Shell Safety** | <code>🚫&nbsp;BLOCK</code> | Hardcoded API keys/tokens, `git commit --no-verify`, destructive shell commands |
| ⚠️ **Silent Code Smells** | <code>⚠️&nbsp;WARN</code> | Empty `catch {}` blocks swallowing errors, missing `finally` lock cleanup, newly added packages (slopsquatting check) |

> Need to make an intentional test change? See [Scoped Ignores & Exemptions](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#intentional-test-changes).

---

## ⚙️ CLI Options

| Command / Flag | What It Does |
| --- | --- |
| `npx cupaudit` | Audit uncommitted test changes (`HEAD` vs working tree) |
| `npx cupaudit --staged` | Audit staged changes (ideal for Git `pre-commit` hooks) |
| `npx cupaudit --base main` | Audit branch diff against `main...HEAD` (for PRs & CI) |
| `npx cupaudit --check-source` | Also audit source & manifest diffs (suppressions, secrets, empty `catch`, `finally` unlock, new deps) |
| `npx cupaudit --audit-governance` | Block guardrail policy edits and report newly added inline exemptions |
| `npx cupaudit --strict-governance` | Block policy edits and newly added inline exemptions |
| `npx cupaudit --hook` | Exit `2` on violations & silent `0` on pass (Claude Code + Codex `PostToolUse` / `Stop` compatible) |
| `npx cupaudit --json` | Emit machine-readable JSON for custom pipelines |
| `npx cupaudit --sarif` | Emit SARIF 2.1.0 for GitHub Code Scanning and SIEM pipelines |
| `npx cupaudit axioms` | Show the engineering constraints behind cupaudit's rules |
| `npx cupaudit exemptions --blame` | Inventory tracked inline exemptions with Git attribution |
| `npx cupaudit init [--claude] [--codex] [--github]` | Generate agent hooks & GitHub Action (defaults to all three) |

---

## 📚 Documentation

- ⚙️ [Rule configuration & exit codes](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#rule-configuration)
- ☕ [The 3-Minute Rule (`cupaudit brief` & protected tests)](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#the-3-minute-rule-cupaudit-brief)
- 🛡️ [Full detection rules reference](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#detection-rules)
- 🤖 [Claude Code & OpenAI Codex hooks](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#ai-agent-integration-claude-code--openai-codex)
- 🔄 [GitHub Actions CI integration](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#github-actions)
- ✅ [Scoped ignores & exemptions](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#intentional-test-changes)
- 🏢 [Enterprise governance & SARIF 2.1.0](https://github.com/ACatNight/cupaudit/blob/main/docs/enterprise-governance.md)
- 📦 [Publishing a release](https://github.com/ACatNight/cupaudit/blob/main/docs/usage.md#publishing-a-release)

<details>
<summary><b>🛠️ Contributing / Developing <code>cupaudit</code> from this checkout</b></summary>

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

**MIT © CatNight A / Mournic**

*If `cupaudit` caught a silent regression before it hit prod, consider dropping a ⭐!*

</div>
