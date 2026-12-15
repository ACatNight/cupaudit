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
and `?`. Languages include JS/TS, Python, Go, Rust, Java, Kotlin, and unknown
(for files without a recognized language). Brief boundaries remain independent.

`hookWarnings` defaults to true. Warning-only hooks emit JSON and exit `0`.
Set `"hookWarnings": false` for silent warning-only hooks. Clean hooks stay
silent. PostToolUse adds warnings to agent context. Codex Stop shows them in
the UI. Claude Code Stop can add them to context and shows a UI message if
the same turn already continued from Stop.
Checks and configuration reads are local. Launching with `npx` may retrieve
the package from npm. The hardcoded-secret rule reports the file and line
without printing the matched credential. Treat audit output as internal
because other rules may include test literals or project content.

| Exit code | Meaning |
| --- | --- |
| `0` | No blocking finding, or findings in trial mode. |
| `1` | Blocking finding or invalid configuration in normal mode. |
| `2` | Blocking finding or invalid configuration in direct Hook mode. |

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

Example audit output for test and source changes:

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

## Try, diagnose, or remove integrations

- Run `npx cupaudit --check-source --warn-only` (alias `--no-fail`) to see findings without failing. Command or configuration errors still fail. Include `--json` for the report and its `warnOnly` field.
- Run `npx cupaudit doctor` (or `doctor --json`) to check Node, Git, the CLI entry, Claude Code, Codex, the generated GitHub workflow, and the active Brief. Confirm Codex activation and trust with `/hooks`.
- Run `npx cupaudit init --claude --codex` to migrate existing scan hooks. The runner tries the project install, the cupaudit checkout, a global command, and the offline npm cache before allowing a bounded network fallback. Unexpected runner failures return success. Set `CUPAUDIT_DEBUG=1` to show runner diagnostics.
- Add `--warn-only` after the event name in a generated scan command for advisory mode. For Codex, apply it to both `command` and `commandWindows`.
- Run `npx cupaudit uninstall --claude`, `--codex`, or `--github` to remove selected integrations. With no selectors, it removes all three. Custom entries and edited scripts or workflows are preserved.
- Audit reports use plain text when redirected. Set `NO_COLOR=1` to disable color, or `FORCE_COLOR=1` to enable color on redirected output when `NO_COLOR` and `TERM=dumb` do not apply.

## Three-lock Brief and additional integrations

- Create a contract with `cupaudit brief "Fix checkout" --protect tests/checkout.test.ts --max-files 3`. Existing test files get a SHA-256 fingerprint. Named tests continue to use audit findings. The cap excludes Brief metadata.
- After reviewing a protected change, run `cupaudit brief --approve tests/checkout.test.ts`. Add `--staged` to approve the index. Other audit findings still apply. The failure-path text guides the agent. `--check-source` runs existing source checks.
- Go, Rust, Java and Kotlin test files are scanned by default, including inline Rust tests. Adapters recognize common test declarations, skips, assertions and suppressions through source patterns.
- Run `cupaudit init --cursor --git-hook` to add a Cursor project rule and an offline-first pre-commit check. The Cursor rule guides the agent and the Git hook checks staged changes. Use `cupaudit uninstall --cursor --git-hook` to remove them. `init --all` installs every integration.

## Publishing a release

Run `node scripts/pack-release.mjs` to build the same compact tarball used by CI. The build fetches a pinned esbuild version if needed. The installed CLI has no dependencies.

1. Configure the npm trusted publisher for `ACatNight/cupaudit` and `release.yml`, or set the GitHub Actions secret `NPM_TOKEN` to a scoped npm publishing token if using token authentication.
2. Run `npm test`, then commit the release changes. Run `npm version patch`, `minor`, or `major` as appropriate. Keep the tag and package version in sync.
3. Push the release commit and wait for CI, then push its version tag. The publish workflow verifies the tag, runs tests, installs the packed CLI offline, and publishes that same tarball with provenance.
4. Check the GitHub Actions run and the npm version page to confirm the published version and provenance.
