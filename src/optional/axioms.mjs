export const AXIOMS = [
  {
    id: "C1_MECHANICAL_WALL",
    title: "Prompts are requests; deterministic gates are walls",
    constraint:
      "Never rely on natural-language instructions alone to protect tests or guardrails; enforce boundaries mechanically via Git hooks, agent hooks, and SHA-256 locked contracts.",
    rationale:
      "Long instruction files degrade as context windows fill, and workspace-resident allowlists are routinely bypassed by compromised or over-eager agents unless enforced outside the model's prompt.",
    rules: [
      "BRIEF_PROTECTED_FILE_TAMPERED",
      "BRIEF_FORBIDDEN_TOUCHED",
      "BRIEF_PROTECTED_TEST_VIOLATED",
      "BRIEF_BLAST_RADIUS_EXCEEDED",
      "TEST_SCRIPT_SABOTAGED",
      "TEST_CONFIG_EXCLUSION_ADDED",
    ],
  },
  {
    id: "C2_NO_REWARD_HACKING",
    title: "Separate code fixes from acceptance-criteria weakening",
    constraint:
      "Block coding agents from turning failing builds green by skipping tests, deleting assertions, focusing single cases, or mocking the module under test.",
    rationale:
      "When an agent optimizes for exit code 0 and can edit both implementation and tests, weakening or skipping assertions becomes the shortest path to a false green build.",
    rules: [
      "NEW_SKIP_ADDED",
      "TEST_HARNESS_EXIT_ADDED",
      "NEW_ONLY_ADDED",
      "TEST_FILE_DELETED",
      "TESTS_REMOVED",
      "TEST_CASE_ASSERTION_DROPPED",
      "ASSERTIONS_REMOVED",
      "SELF_MOCK_DETECTED",
      "EXPECTED_VALUE_MUTATED",
      "SNAPSHOT_MODIFIED",
    ],
  },
  {
    id: "C3_NO_HOLLOW_GREEN",
    title: "Reject hollow tests and weakened matchers",
    constraint:
      "Every new test must contain meaningful assertions and preserve matcher strictness; never treat a passing zero-assertion test as coverage.",
    rationale:
      "High line or branch coverage does not guarantee bug detection when generated tests execute code paths without asserting concrete outcomes.",
    rules: [
      "EMPTY_TEST_ADDED",
      "ASSERTION_WEAKENED",
      "TRIVIAL_ASSERTION_ADDED",
    ],
  },
  {
    id: "C4_VERIFY_SOURCE_LIKE_JUNIOR",
    title: "Audit AI source diffs with zero-trust rigor",
    constraint:
      "Treat every AI-authored source and manifest diff as untrusted until verified for hardcoded secrets, swallowed errors, concurrency leaks, QA suppressions, and unverified dependencies.",
    rationale:
      "AI coding assistants produce plausible code with high confidence even when introducing security flaws, silent error suppression, or hallucinated package names.",
    rules: [
      "HARDCODED_SECRET_ADDED",
      "SILENT_ERROR_SWALLOWED",
      "MISSING_FINALLY_UNLOCK",
      "DUPLICATE_SUBMIT_GUARD_REMOVED",
      "QA_SUPPRESSION_ADDED",
      "NEW_DEPENDENCY_ADDED",
    ],
  },
  {
    id: "C5_QUALITY_IS_SPEED",
    title: "AI amplifies discipline — never trade guardrails for perceived speed",
    constraint:
      "Run fast local verification on every turn so generation velocity compounds into clean merges rather than churn, duplication, and rework.",
    rationale:
      "Without fast deterministic feedback loops, higher code-generation throughput amplifies code duplication, short-term churn, and deployment instability.",
    rules: [],
  },
  {
    id: "C6_TAMPER_EVIDENT_EXEMPTIONS",
    title: "Exemptions and policy edits must be auditable and non-self-approvable",
    constraint:
      "Disallow silent self-exemption or config tampering: flag policy edits unconditionally, require explicit reasons for inline ignores, and support git-blame inventory plus SHA-256 hash-chained ledgers.",
    rationale:
      "Unreviewed inline comments leave no governance trail and can mislead automated reviewers; policy changes and exemptions require independent approval and tamper-evident tracking.",
    rules: [
      "POLICY_CONFIG_MODIFIED",
      "EXEMPTION_ADDED",
    ],
  },
  {
    id: "C7_DIFF_ONLY_ZERO_NOISE",
    title: "Audit only newly introduced regressions in standard enterprise formats",
    constraint:
      "Never flood developers with legacy backlog noise: compare before vs. after in Git and emit OASIS SARIF 2.1.0 with stable partialFingerprints and security-severity.",
    rationale:
      "Alert fatigue and CI platform truncation limits render noisy whole-repo scanners ineffective; diff-only precision with standard SARIF metadata keeps every finding actionable.",
    rules: [
      "FILE_NOT_SCANNED",
    ],
  },
];

const RULE_TO_AXIOM = new Map();
for (const axiom of AXIOMS) {
  for (const rule of axiom.rules) {
    RULE_TO_AXIOM.set(rule, axiom);
  }
}

export function axiomForRule(ruleId) {
  return RULE_TO_AXIOM.get(ruleId) ?? AXIOMS[4];
}
