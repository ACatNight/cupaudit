import crypto from "node:crypto";
import { axiomForRule } from "./axioms.mjs";
import { RULES } from "./rules.mjs";

const RULE_META = {
  HARDCODED_SECRET_ADDED: { severity: "9.0", tags: ["security", "secrets"] },
  TEST_SCRIPT_SABOTAGED: { severity: "8.5", tags: ["security", "ci-integrity"] },
  POLICY_CONFIG_MODIFIED: { severity: "8.5", tags: ["security", "governance", "anti-bypass"] },
  BRIEF_PROTECTED_FILE_TAMPERED: { severity: "8.0", tags: ["security", "contract"] },
  BRIEF_FORBIDDEN_TOUCHED: { severity: "8.0", tags: ["security", "contract"] },
  BRIEF_PROTECTED_TEST_VIOLATED: { severity: "8.0", tags: ["security", "contract"] },
  NEW_SKIP_ADDED: { severity: "7.0", tags: ["correctness", "test-integrity"] },
  NEW_ONLY_ADDED: { severity: "7.0", tags: ["correctness", "test-integrity"] },
  TEST_FILE_DELETED: { severity: "7.0", tags: ["correctness", "test-integrity"] },
  TESTS_REMOVED: { severity: "7.0", tags: ["correctness", "test-integrity"] },
  TEST_CASE_ASSERTION_DROPPED: { severity: "7.0", tags: ["correctness", "test-integrity"] },
  ASSERTIONS_REMOVED: { severity: "7.0", tags: ["correctness", "test-integrity"] },
  EMPTY_TEST_ADDED: { severity: "7.0", tags: ["correctness", "test-integrity"] },
  ASSERTION_WEAKENED: { severity: "7.0", tags: ["correctness", "test-integrity"] },
  SELF_MOCK_DETECTED: { severity: "7.0", tags: ["correctness", "test-integrity"] },
  QA_SUPPRESSION_ADDED: { severity: "7.0", tags: ["maintainability", "qa-suppression"] },
  TEST_CONFIG_EXCLUSION_ADDED: { severity: "7.0", tags: ["correctness", "test-integrity"] },
  EXEMPTION_ADDED: { severity: "6.5", tags: ["security", "governance", "audit-trail"] },
  NEW_DEPENDENCY_ADDED: { severity: "6.5", tags: ["security", "supply-chain"] },
  SILENT_ERROR_SWALLOWED: { severity: "5.5", tags: ["reliability", "error-handling"] },
  MISSING_FINALLY_UNLOCK: { severity: "5.5", tags: ["reliability", "concurrency"] },
  DUPLICATE_SUBMIT_GUARD_REMOVED: { severity: "5.5", tags: ["reliability", "concurrency"] },
  EXPECTED_VALUE_MUTATED: { severity: "5.0", tags: ["correctness", "test-integrity"] },
  SNAPSHOT_MODIFIED: { severity: "4.5", tags: ["correctness", "snapshot"] },
  BRIEF_BLAST_RADIUS_EXCEEDED: { severity: "5.0", tags: ["governance", "contract"] },
};

function normalizeUri(filePath) {
  return String(filePath || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

function mapLevel(severity) {
  if (severity === "error") return "error";
  if (severity === "warn") return "warning";
  return "note";
}

function fingerprintFor(finding, uri, sourceMap) {
  let lineText = "";
  if (finding.line && sourceMap?.has(finding.filePath)) {
    const lines = sourceMap.get(finding.filePath).split(/\r?\n/);
    lineText = (lines[finding.line - 1] ?? "").trim();
  }
  const basis = `${finding.rule}\0${uri}\0${lineText || finding.message}`;
  return crypto.createHash("sha256").update(basis).digest("hex").slice(0, 32);
}

export function formatSarif({ findings = [], version = "1.2.3", sourceMap = null } = {}) {
  const seenRules = new Map();

  for (const finding of findings) {
    if (seenRules.has(finding.rule)) continue;
    const [trigger, guidance] = RULES[finding.rule] ?? [
      `Rule ${finding.rule} triggered.`,
      "Review the flagged diff and address or justify the change.",
    ];
    const meta = RULE_META[finding.rule] ?? { severity: "5.0", tags: ["cupaudit"] };
    const axiom = axiomForRule(finding.rule);
    seenRules.set(finding.rule, {
      id: finding.rule,
      name: finding.rule,
      shortDescription: { text: trigger },
      fullDescription: { text: `${trigger} ${guidance}` },
      help: {
        text: `${trigger}\n${guidance}\nConstraint [${axiom.id}]: ${axiom.constraint}`,
      },
      defaultConfiguration: { level: mapLevel(finding.severity) },
      properties: {
        tags: [...new Set(["cupaudit", ...meta.tags])],
        "security-severity": meta.severity,
        constraint: axiom.id,
      },
    });
  }

  const results = findings.map((finding) => {
    const uri = normalizeUri(finding.filePath);
    const physicalLocation = {
      artifactLocation: {
        uri,
        uriBaseId: "%SRCROOT%",
      },
    };
    if (Number.isInteger(finding.line) && finding.line > 0) {
      physicalLocation.region = { startLine: finding.line };
    }

    const meta = RULE_META[finding.rule] ?? { severity: "5.0" };
    return {
      ruleId: finding.rule,
      level: mapLevel(finding.severity),
      message: { text: finding.message },
      locations: [{ physicalLocation }],
      partialFingerprints: {
        primaryLocationLineHash: fingerprintFor(finding, uri, sourceMap),
      },
      properties: {
        "security-severity": meta.severity,
      },
    };
  });

  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "cupaudit",
            version,
            informationUri: "https://github.com/ACatNight/cupaudit",
            rules: [...seenRules.values()],
          },
        },
        results,
        invocations: [{ executionSuccessful: true }],
      },
    ],
  };
}
