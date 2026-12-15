# Architecture & Engineering Standards

`cupaudit` is a zero-dependency Node.js ESM CLI (`>=18.0.0`) with three source layers and a CLI entry point (`bin/cupaudit.mjs`).

## Layering & Dependency Direction

The CLI composes the layers. `src/core/` cannot import from `src/workflow/` or `src/optional/`, so the analysis can run independently of the CLI and governance features.

1. **Core (`src/core/`)** collects Git diffs, reads configuration, and runs the test and source analyzers. Adapters, guards, and shared analysis modules work on strings and plain data objects.
2. **Workflow (`src/workflow/`)** parses arguments, handles commands and hook setup, and formats output. Command handlers return exit codes to `bin/cupaudit.mjs`.
3. **Optional (`src/optional/`)** provides briefs, governance, axioms, and the HTML reporter.

`scripts/check-arch.mjs` checks these boundaries. Pure analysis and reporting modules cannot import `node:fs` or `node:child_process`. `src/core/git.mjs` is the Git execution gateway and cannot import language adapters. The standalone `src/workflow/diff-guard.mjs` also uses child processes because it runs after being copied into a target repository.

## Module Hygiene Rules

- **Zero runtime dependencies**: `dependencies` in `package.json` stays empty.
- **File size limit**: soft target <= 300 lines, hard cap **400 lines** per `.mjs` file under `bin/` and `src/`.
- **Cross-platform paths & line endings**: normalize reported paths to POSIX `/` and handle both `\n` and `\r\n` when computing line numbers.
- **Definition of Done for new rules or language adapters**:
  1. Register the rule ID, guidance, severity, SARIF security-severity, and governing constraint (`C1`–`C7`).
  2. Emit exact line numbers and honor scoped `cupaudit-ignore` directives and `.cupauditrc` overrides (except non-disableable governance rules).
  3. Add positive unit tests, false-positive regression tests (`test/false-positive.test.mjs`), and verify against at least one real OSS repository diff.

## Automated Enforcement

Run the zero-dependency architecture check before committing:

```bash
npm run check:arch
npm test
```
