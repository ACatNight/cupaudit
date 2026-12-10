# Architecture & Engineering Standards

`cupaudit` is a zero-dependency Node.js ESM CLI (`>=18.0.0`). Its codebase is organized into four strict, unidirectional layers so analysis logic stays fast, deterministic, and easy to test without spawning Git or touching the filesystem.

## Layering & Dependency Direction

Dependencies may only point downward (`Entry -> Application -> Domain -> Infra`):

1. **Entry / CLI (`bin/cupaudit.mjs`, `src/cli/*`)**
   - Parses CLI arguments, routes subcommands, renders text / JSON / SARIF output.
   - `bin/cupaudit.mjs` is the **only** module allowed to set `process.exitCode` or exit the process. Command handlers in `src/cli/commands.mjs` return numeric exit codes instead of calling `process.exit()`.
2. **Application / Orchestration (`src/analyzer.mjs`, `src/source-guard.mjs`, `src/brief.mjs`, `src/governance.mjs`, `src/init.mjs`, `src/doctor.mjs`)**
   - Wires changed files, configs, briefs, and governance policies into domain evaluators.
3. **Domain / Pure Analysis (`src/adapters/*`, `src/guards/*`, `src/rules.mjs`, `src/axioms.mjs`, `src/ignores.mjs`, `src/sarif.mjs`, `src/line-diff.mjs`)**
   - **Pure functions only**: no `node:fs`, no `node:child_process`, no `process.exit()`, no mutable global state. Inputs are strings and plain data objects.
4. **Infrastructure (`src/git.mjs`, `src/config.mjs`)**
   - `src/git.mjs` is the single Git execution gateway (`runGit` / `tryRunGit`). Other modules must not import `node:child_process` directly (the standalone hook runner template `src/diff-guard.mjs` is the sole exception because it is copied verbatim into user `.claude/` / `.codex/` directories).
   - Infrastructure modules must not import language-specific adapters (`src/adapters/*`).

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
