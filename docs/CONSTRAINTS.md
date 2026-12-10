# Engineering Constraints

Every guardrail rule and CLI mode in `cupaudit` is governed by 7 core engineering constraints designed to keep AI-assisted development fast, deterministic, and auditable.

Inspect these constraints directly from the CLI:

```bash
npx cupaudit axioms
npx cupaudit axioms --json
npx cupaudit --explain NEW_SKIP_ADDED
```

## C1 — Prompts Are Requests; Deterministic Gates Are Walls (`C1_MECHANICAL_WALL`)
- **Constraint**: Never rely on natural-language instructions alone to protect tests or guardrails; enforce boundaries mechanically via Git hooks, agent hooks, and SHA-256 locked contracts.
- **Rationale**: Long instruction files degrade as context windows fill, and workspace-resident allowlists can be bypassed unless boundaries are enforced mechanically outside the prompt.
- **Enforced by**: `BRIEF_PROTECTED_FILE_TAMPERED`, `BRIEF_FORBIDDEN_TOUCHED`, `BRIEF_PROTECTED_TEST_VIOLATED`, `BRIEF_BLAST_RADIUS_EXCEEDED`, `TEST_SCRIPT_SABOTAGED`, `TEST_CONFIG_EXCLUSION_ADDED`.

## C2 — Separate Code Fixes from Acceptance-Criteria Weakening (`C2_NO_REWARD_HACKING`)
- **Constraint**: Block coding agents from turning failing builds green by skipping tests, deleting assertions, focusing single cases, or mocking the module under test.
- **Rationale**: When an agent optimizes for exit code `0` and can edit both implementation and tests, weakening or skipping assertions becomes the shortest path to a false green build.
- **Enforced by**: `NEW_SKIP_ADDED`, `NEW_ONLY_ADDED`, `TEST_FILE_DELETED`, `TESTS_REMOVED`, `TEST_CASE_ASSERTION_DROPPED`, `ASSERTIONS_REMOVED`, `SELF_MOCK_DETECTED`, `EXPECTED_VALUE_MUTATED`, `SNAPSHOT_MODIFIED`.

## C3 — Reject Hollow Tests and Weakened Matchers (`C3_NO_HOLLOW_GREEN`)
- **Constraint**: Every new test must contain meaningful assertions and preserve matcher strictness; never treat a passing zero-assertion test as coverage.
- **Rationale**: High line or branch coverage does not guarantee bug detection when generated tests execute code paths without asserting concrete outcomes.
- **Enforced by**: `EMPTY_TEST_ADDED`, `ASSERTION_WEAKENED`.

## C4 — Audit AI Source Diffs with Zero-Trust Rigor (`C4_VERIFY_SOURCE_LIKE_JUNIOR`)
- **Constraint**: Treat every AI-authored source and manifest diff as untrusted until verified for hardcoded secrets, swallowed errors, concurrency leaks, QA suppressions, and unverified dependencies.
- **Rationale**: AI coding assistants produce plausible code with high confidence even when introducing security flaws, silent error suppression, or unverified dependencies.
- **Enforced by**: `HARDCODED_SECRET_ADDED`, `SILENT_ERROR_SWALLOWED`, `MISSING_FINALLY_UNLOCK`, `DUPLICATE_SUBMIT_GUARD_REMOVED`, `QA_SUPPRESSION_ADDED`, `NEW_DEPENDENCY_ADDED`.

## C5 — AI Amplifies Discipline; Never Trade Guardrails for Perceived Speed (`C5_QUALITY_IS_SPEED`)
- **Constraint**: Run fast local verification on every turn so generation velocity compounds into clean merges rather than churn, duplication, and rework.
- **Rationale**: Without fast deterministic feedback loops, higher code-generation throughput amplifies duplication, short-term churn, and deployment instability.
- **Enforced by**: Zero-dependency ~150–300ms local execution across `PostToolUse`, `Stop`, and Git `pre-commit` hooks.

## C6 — Exemptions and Policy Edits Must Be Auditable and Non-Self-Approvable (`C6_TAMPER_EVIDENT_EXEMPTIONS`)
- **Constraint**: Disallow silent self-exemption or config tampering: flag policy edits unconditionally, require explicit reasons for inline ignores, and support `git blame` inventory plus SHA-256 hash-chained ledgers.
- **Rationale**: Unreviewed inline comments leave no governance trail and can mislead automated reviewers; policy changes and exemptions require independent approval and tamper-evident tracking.
- **Enforced by**: `POLICY_CONFIG_MODIFIED`, `EXEMPTION_ADDED`, `cupaudit exemptions --blame --write-ledger --verify-ledger`.

## C7 — Audit Only Newly Introduced Regressions in Standard Enterprise Formats (`C7_DIFF_ONLY_ZERO_NOISE`)
- **Constraint**: Never flood developers with legacy backlog noise: compare before vs. after in Git and emit OASIS SARIF 2.1.0 with stable `partialFingerprints` and `security-severity`.
- **Rationale**: Alert fatigue and CI platform truncation limits render noisy whole-repo scanners ineffective; diff-only precision with standard SARIF metadata keeps every finding actionable.
- **Enforced by**: Git diff-only architecture and `--sarif` / `--format sarif` (OASIS SARIF 2.1.0).
