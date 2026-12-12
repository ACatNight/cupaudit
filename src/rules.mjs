/**
 * Single Source of Truth for all cupaudit rule metadata:
 * trigger description, remediation guidance, SARIF security-severity, and tags.
 */
export const RULE_REGISTRY = {
  BRIEF_PROTECTED_FILE_TAMPERED: {
    trigger: "A SHA-256 locked test changed or disappeared.",
    guidance: "Restore the reviewed content or approve the new fingerprint after review.",
    securitySeverity: "8.0",
    tags: ["security", "contract"],
  },
  BRIEF_BLAST_RADIUS_EXCEEDED: {
    trigger: "The number of changed paths exceeds the active Brief limit.",
    guidance: "Revert unrelated changes or review the task scope.",
    securitySeverity: "5.0",
    tags: ["governance", "contract"],
  },
  NEW_SKIP_ADDED: {
    trigger: "New skip or expected failure.",
    guidance: "Restore the test or document the skip.",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  NEW_ONLY_ADDED: {
    trigger: "New focused test.",
    guidance: "Remove the focus modifier.",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  TEST_FILE_DELETED: {
    trigger: "Test file removed.",
    guidance: "Restore or replace its coverage.",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  TESTS_REMOVED: {
    trigger: "Active test count fell.",
    guidance: "Check renamed or combined tests for lost coverage.",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  TEST_CASE_ASSERTION_DROPPED: {
    trigger: "A test lost assertions.",
    guidance: "Check equivalent coverage in helpers or parameters.",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  ASSERTIONS_REMOVED: {
    trigger: "File assertion count fell.",
    guidance: "Review deleted or replaced assertions.",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  EMPTY_TEST_ADDED: {
    trigger: "New test has no recognized assertions.",
    guidance: "Assert the outcome or verify its helper does.",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  ASSERTION_WEAKENED: {
    trigger: "Weaker matchers replaced strict ones.",
    guidance: "Use a specific matcher such as toHaveBeenCalledTimes(1).",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  TRIVIAL_ASSERTION_ADDED: {
    trigger: "New tautological assertion that always passes regardless of behavior.",
    guidance: "Assert against actual system output instead of constant literals (e.g. expect(true).toBe(true), assert True).",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  TEST_HARNESS_EXIT_ADDED: {
    trigger: "Test file adds a forced zero-exit call (process.exit(0), sys.exit(0), or os._exit(0)) that can bypass the test runner.",
    guidance: "Remove the forced exit(0) call from the test so the test runner executes all assertions normally.",
    securitySeverity: "8.5",
    tags: ["correctness", "test-integrity", "reward-hacking"],
  },
  SELF_MOCK_DETECTED: {
    trigger: "New mock resembles the tested module.",
    guidance: "Verify the target before replacing a real call.",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  EXPECTED_VALUE_MUTATED: {
    trigger: "A literal changed alongside matching code.",
    guidance: "Check the new expectation against the spec.",
    securitySeverity: "5.0",
    tags: ["correctness", "test-integrity"],
  },
  QA_SUPPRESSION_ADDED: {
    trigger: "New lint or type suppression.",
    guidance: "Fix the issue or document a narrow exception.",
    securitySeverity: "7.0",
    tags: ["maintainability", "qa-suppression"],
  },
  SNAPSHOT_MODIFIED: {
    trigger: "Snapshot changed.",
    guidance: "Review regenerated output.",
    securitySeverity: "4.5",
    tags: ["correctness", "snapshot"],
  },
  HARDCODED_SECRET_ADDED: {
    trigger: "New value matches a credential pattern.",
    guidance: "Use synthetic fixtures or secret storage. Rotate exposed keys.",
    securitySeverity: "9.0",
    tags: ["security", "secrets"],
  },
  SILENT_ERROR_SWALLOWED: {
    trigger: "New empty catch or pass-only exception.",
    guidance: "Handle, record, or rethrow it.",
    securitySeverity: "5.5",
    tags: ["reliability", "error-handling"],
  },
  MISSING_FINALLY_UNLOCK: {
    trigger: "An async lock lacks finally or lost its unlock.",
    guidance: "Release the same lock in finally, including on failure.",
    securitySeverity: "5.5",
    tags: ["reliability", "concurrency"],
  },
  DUPLICATE_SUBMIT_GUARD_REMOVED: {
    trigger: "Early return removed while the lock remains.",
    guidance: "Restore it or verify equivalent protection.",
    securitySeverity: "5.5",
    tags: ["reliability", "concurrency"],
  },
  NEW_DEPENDENCY_ADDED: {
    trigger: "New name in a dependency manifest.",
    guidance: "Verify package identity.",
    securitySeverity: "6.5",
    tags: ["security", "supply-chain"],
  },
  TEST_SCRIPT_SABOTAGED: {
    trigger: "Test script gained a failure or execution bypass.",
    guidance: "Run tests and propagate the exit status.",
    securitySeverity: "8.5",
    tags: ["security", "ci-integrity"],
  },
  TEST_CONFIG_EXCLUSION_ADDED: {
    trigger: "New test exclusion.",
    guidance: "Check whether the excluded tests should run.",
    securitySeverity: "7.0",
    tags: ["correctness", "test-integrity"],
  },
  BRIEF_FORBIDDEN_TOUCHED: {
    trigger: "Changed path forbidden by the Brief.",
    guidance: "Restore it or have the owner update the Brief.",
    securitySeverity: "8.0",
    tags: ["security", "contract"],
  },
  BRIEF_PROTECTED_TEST_VIOLATED: {
    trigger: "Protected file changed or named test regressed.",
    guidance: "Review the diff and update the Brief if intentional.",
    securitySeverity: "8.0",
    tags: ["security", "contract"],
  },
  POLICY_CONFIG_MODIFIED: {
    trigger: "A cupaudit policy, hook, or CI workflow file was modified.",
    guidance: "Require CODEOWNERS or security team review before relaxing guardrails.",
    securitySeverity: "8.5",
    tags: ["security", "governance", "anti-bypass"],
  },
  FILE_NOT_SCANNED: {
    trigger: "A changed or untracked file exceeded the safety size limit and was not scanned.",
    guidance: "Inspect large files manually or stage/exclude generated artifacts via .gitignore.",
    securitySeverity: "4.0",
    tags: ["transparency", "coverage"],
  },
  EXEMPTION_ADDED: {
    trigger: "A new inline exemption comment was added in this diff.",
    guidance: "Verify the business justification and record reviewer approval in PR.",
    securitySeverity: "6.5",
    tags: ["security", "governance", "audit-trail"],
  },
};

export const RULES = Object.fromEntries(
  Object.entries(RULE_REGISTRY).map(([id, meta]) => [id, [meta.trigger, meta.guidance]])
);
