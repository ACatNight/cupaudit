# cupaudit reference

[Quick Start](../README.md#quick-start)

## Rule configuration

Place a JSON `.cupauditrc` at the repository root.

```json
{
  "rules": { "NEW_DEPENDENCY_ADDED": "error" },
  "overrides": [
    {
      "files": ["legacy/**"],
      "language": "js",
      "rules": { "SILENT_ERROR_SWALLOWED": "off" }
    }
  ],
  "hookWarnings": true
}
```

Levels are `error` (block), `warn`, and `off`. Overrides apply in order after
global rules. If both `files` and `language` are present, both must match.
Use repository-relative paths with forward slashes. Globs support `*`, `**`,
and `?`. Languages are `js` (including TypeScript), `python`, `go`, and `unknown`
(for files without a recognized language). Brief boundaries remain independent.

`hookWarnings` prints warning-only reports to stdout while keeping exit code
`0`. Visibility depends on the agent's handling of successful hook output.
Checks and configuration reads are local. Launching with `npx` may retrieve
the package from npm. The hardcoded-secret rule reports the file and line
without printing the matched credential. Treat audit output as internal
because other rules may include test literals or project content.

| Exit code | Meaning |
| --- | --- |
| `0` | No blocking finding. Warnings may be present. |
| `1` | Blocking finding or invalid configuration in normal mode. |
| `2` | Blocking finding or invalid configuration in Hook mode. |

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
2. **Saves `.cupaudit/brief.json`** — so every subsequent `cupaudit` run (local, hook, or CI) automatically blocks if the agent edits a `--forbid` path (`BRIEF_FORBIDDEN_TOUCHED`) or violates `--protect` (`BRIEF_PROTECTED_TEST_VIOLATED`).

Give `--protect` an exact repository-relative path such as `src/order.test.ts` to require review of any change, including a rename or deletion. Use a test name such as `blocks double submit` to flag detected test regressions. For an intentional file change, review the diff and rerun `brief` with an updated protection list.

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
| `MISSING_FINALLY_UNLOCK` | **WARN** | Async submit/loading lock without `finally`, or a matching unlock removed from `finally` |
| `DUPLICATE_SUBMIT_GUARD_REMOVED` | **WARN** | Early return removed while the same submit/loading lock remains |
| `NEW_DEPENDENCY_ADDED` | **WARN** | Newly added packages in `package.json` or `requirements*.txt` (anti-slopsquatting) |
| `TEST_SCRIPT_SABOTAGED` | **BLOCK** | Test script adds bypass patterns such as `\|\| true`, `--passWithNoTests`, `exit 0`, or dummy `echo` |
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

For a rule-specific exception in JS, TS, or Python, place a standalone
comment before the reported line. Use `//` in JS/TS and `#` in Python.

```js
// cupaudit:ignore-next-line SILENT_ERROR_SWALLOWED -- telemetry failures are handled upstream
try { sendTelemetry(); } catch {}

// cupaudit:ignore-start SILENT_ERROR_SWALLOWED -- legacy best-effort cleanup
try { cleanTemporaryFiles(); } catch {}
// cupaudit:ignore-end SILENT_ERROR_SWALLOWED
```

A reason is required after `--`. Block directives must have a matching end
for the same rule. Only findings with complete locations support scoped
ignores. All locations must fit in the same exception. Brief boundaries are checked independently.
Use `--json` to inspect scoped directives, their reasons, and how many
findings each suppressed (`hits`). The report includes unused directives
from scanned files. Avoid putting credentials in reasons.

Run `npx cupaudit --explain MISSING_FINALLY_UNLOCK` for a rule's trigger
and remediation guidance.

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

## Publishing a release

1. Run `npm test` and confirm all tests pass.
2. Stage and commit the code changes with a Conventional Commit message.
3. Run `npm version patch` for fixes, `npm version minor` for features or rules, or `npm version major` for breaking changes. This updates `package.json`, creates the Git tag, and requires a new npm version.
4. Push the release commit with `git push` and wait for CI. Run `npm publish`, then push the release tag after npm confirms publication. `publishConfig` targets the public npm registry.
