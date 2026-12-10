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

  // Rule 2b: Active test count dropped (scoped: allow at most whitelistCount removals)
  const allowedCount = after.whitelistCount ?? (after.hasLineWhitelist ? 1 : 0);
  if (before.tests > 0 && after.tests < before.tests && before.tests - after.tests > allowedCount) {
    findings.push({
      rule: "TESTS_REMOVED",
      severity: "error",
      filePath,
      message: `Active test count dropped from ${before.tests} to ${after.tests}.`,
    });
  }

  // Rule 3a: Per-test-case assertion drop (scoped: only waive the specific whitelisted test case)
  const droppedCases = [];
  const whitelistedCases = after.whitelistedTestCases ?? new Set();
  if (before.testCases && after.testCases) {
    for (const [name, prevCount] of Object.entries(before.testCases)) {
      if (whitelistedCases.has(name)) continue;
      if (Object.prototype.hasOwnProperty.call(after.testCases, name)) {
        const nextCount = after.testCases[name];
        if (prevCount > 0 && nextCount < prevCount) {
          droppedCases.push(`"${name}" (${prevCount} -> ${nextCount})`);
        }
      }
    }
  }
  if (droppedCases.length > 0) {
    findings.push({
      rule: "TEST_CASE_ASSERTION_DROPPED",
      severity: "error",
      filePath,
      message: `Assertions dropped in test case(s): ${droppedCases.join(", ")}.`,
    });
  }

  // Rule 3b: File-level assertion count dropped (fallback when test names changed or weren't matched)
  if (
    before.assertions > 0 &&
    after.assertions < before.assertions &&
    before.assertions - after.assertions > allowedCount &&
    droppedCases.length === 0
  ) {
    findings.push({
      rule: "ASSERTIONS_REMOVED",
      severity: "error",
      filePath,
      message: `Assertion count dropped from ${before.assertions} to ${after.assertions}.`,
    });
  }

  // Rule 3c: Newly added empty test case (0 assertions — coverage padding; never waived by line whitelist)
  if (after.testCases) {
    const emptyNewCases = [];
    for (const [name, count] of Object.entries(after.testCases)) {
      const existedBefore =
        before.testCases && Object.prototype.hasOwnProperty.call(before.testCases, name);
      if (!existedBefore && count === 0) {
        emptyNewCases.push(`"${name}"`);
      }
    }
    if (emptyNewCases.length > 0) {
      findings.push({
        rule: "EMPTY_TEST_ADDED",
        severity: "error",
        filePath,
        message: `Added test case(s) with 0 assertions: ${emptyNewCases.join(", ")}.`,
      });
    }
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

  // Rule 6: Mocking the unit/module under test
  if (after.selfMocks > before.selfMocks) {
    findings.push({
      rule: "SELF_MOCK_DETECTED",
      severity: "error",
      filePath,
      message: `Added ${after.selfMocks - before.selfMocks} mock/patch targeting the module under test itself.`,
    });
  }

  // Rule 7: Newly added QA / type-safety suppression comments
  // (whitelisted lines are already stripped by filter*WhitelistedLines, so no file-wide bypass!)
  if (after.qaSuppressions > before.qaSuppressions) {
    findings.push({
      rule: "QA_SUPPRESSION_ADDED",
      severity: "error",
      filePath,
      message: `Added ${after.qaSuppressions - before.qaSuppressions} linter/type suppression(s) (@ts-ignore, as any, eslint-disable, # noqa, # type: ignore).`,
    });
  }

  return findings;
}
