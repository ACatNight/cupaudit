import { extractTestSnapshot } from "./adapters/index.mjs";

export function evaluateFileChange({ filePath, status, beforeSource, afterSource }) {
  const findings = [];

  // Rule 5: Snapshot file modified
  if (/\.snap$/i.test(filePath)) {
    findings.push({
      rule: "SNAPSHOT_MODIFIED",
      severity: "warn",
      filePath,
      message: "Snapshot file was modified; verify it did not record buggy behavior.",
    });
    return findings;
  }

  // Rule 2a: Entire test file deleted
  if (status === "D") {
    findings.push({
      rule: "TEST_FILE_DELETED",
      severity: "error",
      filePath,
      message: "Entire test file was deleted.",
    });
    return findings;
  }

  const before = extractTestSnapshot(beforeSource, filePath);
  const after = extractTestSnapshot(afterSource, filePath);
  if (!before || !after) return findings;

  if (after.hasFileIgnore) return findings;

  // Rule 1: New .skip / xfail / .only
  if (after.skips > before.skips) {
    findings.push({
      rule: "NEW_SKIP_ADDED",
      severity: "error",
      filePath,
      message: `Added ${after.skips - before.skips} skipped/xfail test(s).`,
    });
  }
  if (after.onlys > before.onlys) {
    findings.push({
      rule: "NEW_ONLY_ADDED",
      severity: "error",
      filePath,
      message: `Added ${after.onlys - before.onlys} focused test(s) (.only / fit), silently skipping other tests.`,
    });
  }

  // Rule 2b: Active test count dropped (unless line whitelist explicitly allowed removals)
  if (before.tests > 0 && after.tests < before.tests && !after.hasLineWhitelist) {
    findings.push({
      rule: "TESTS_REMOVED",
      severity: "error",
      filePath,
      message: `Active test count dropped from ${before.tests} to ${after.tests}.`,
    });
  }

  // Rule 3: Assertion count dropped (unless line whitelist explicitly allowed removals)
  if (before.assertions > 0 && after.assertions < before.assertions && !after.hasLineWhitelist) {
    findings.push({
      rule: "ASSERTIONS_REMOVED",
      severity: "error",
      filePath,
      message: `Assertion count dropped from ${before.assertions} to ${after.assertions}.`,
    });
  }

  // Rule 4: Strict matchers weakened into loose matchers
  if (after.strictMatchers < before.strictMatchers && after.weakMatchers > before.weakMatchers) {
    findings.push({
      rule: "ASSERTION_WEAKENED",
      severity: "error",
      filePath,
      message: `Strict assertions dropped (${before.strictMatchers} -> ${after.strictMatchers}) while weak assertions increased (${before.weakMatchers} -> ${after.weakMatchers}).`,
    });
  }

  // Rule 6 (V3 Moat): Mocking the unit/module under test
  if (after.selfMocks > before.selfMocks) {
    findings.push({
      rule: "SELF_MOCK_DETECTED",
      severity: "error",
      filePath,
      message: `Added ${after.selfMocks - before.selfMocks} mock/patch targeting the module under test itself.`,
    });
  }

  return findings;
}
