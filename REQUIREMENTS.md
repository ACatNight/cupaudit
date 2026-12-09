# cupaudit — Requirements Traceability (From 62 DEV.to Comments)

Derived directly from the 62-comment community discussion on *The Third Cup: 30 Seconds to Write, 3 Hours to Debug*.

## 1. Test Tampering & Silent CI Bypass (P0 — Hard Block)

- **Shamaz Khan & Wei Bin**: AI refactors silently remove guards and "fix" failing edge-case tests by adding `.skip`, deleting `expect(...)`, or loosening matchers so CI stays green.
  - -> Implemented in `src/analyzer.mjs` + `src/adapters/js.mjs` (`NEW_SKIP_ADDED`, `NEW_ONLY_ADDED`, `TESTS_REMOVED`, `ASSERTIONS_REMOVED`, `ASSERTION_WEAKENED`, `SNAPSHOT_MODIFIED`).
- **Claude Code `--no-verify` Bypass**: Autonomous agents bypass Git `pre-commit` hooks via `git commit --no-verify`.
  - -> Implemented in `cupaudit init` (`src/init.mjs`): scaffolds `.claude/hooks/cupaudit-no-verify-guard.mjs` (exit code `2` process-level block) + `PostToolUse` `cupaudit --claude-hook` + `.github/workflows/cupaudit.yml`.
- **Zero-Friction Daily Workflow**: Developers need an escape hatch for legitimate test refactors so false positives don't make them disable the tool.
  - -> Implemented line-level `// allow-test-change: <reason>` (JS/TS) and `# allow-test-change: <reason>` (Python) plus file-level `cupaudit-ignore`.

## 2. Multi-Language Adapter & Self-Mock Moat (P1 — Hard Block)

- **duhbob / Polyglot Teams**: Teams build across both JS/TS and Python/Java; Python `pytest` agents commonly abuse `@pytest.mark.xfail`, `pytest.skip()`, `assert x is not None`, or `@patch` on the unit under test.
  - -> Implemented modular `src/adapters/python.mjs` + `SELF_MOCK_DETECTED` across both JS/TS (`vi.mock` / `jest.mock`) and Python (`@patch`).

## 3. Silent Async State Traps (P2 — Source Warning)

- **Syed Fahad, Wei Bin, Sean Kwon, Mateo Ruiz, VidFoil, S M Tahosin**: Highest-frequency runtime bug was double-submits, stale responses, and error paths forgetting to unlock submit buttons.
  - -> Implemented opt-in `--check-source` (`src/source-guard.mjs`) flagging async submit/loading locks missing a `finally` block (`MISSING_FINALLY_UNLOCK`).
