import { extractTestSnapshot } from "./adapters/index.mjs";
import { isTestOrSnapFile } from "./git.mjs";
import path from "node:path";
import { diffSites, findNewlyAddedLines } from "./line-diff.mjs";
import { evaluateSecretGuard } from "./guards/code.mjs";

function hasCoOccurringSourceChange(testFilePath, allChangedPaths) {
  const base = path.basename(testFilePath);
  const stem = base.replace(/\.(?:test|spec)\.[cm]?[jt]sx?$|\.[^.]+$/i, "").replace(/^test_/, "").replace(/_test$/, "").toLowerCase();
  const parent = path.dirname(testFilePath).toLowerCase();
  return allChangedPaths.some((changed) => {
    if (isTestOrSnapFile(changed) || !/\.(?:[cm]?[jt]sx?|py|go)$/i.test(changed)) return false;
    const changedBase = path.basename(changed).replace(/\.[^.]+$/, "").toLowerCase();
    return changedBase === stem || ((stem === "index" || stem === "app") && path.dirname(changed).toLowerCase() === parent);
  });
}

export function evaluateFileChange({ filePath, status, beforeSource, afterSource, allChangedPaths = [] }) {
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
  findings.push(...evaluateSecretGuard({ filePath, beforeSource, afterSource }));
  const zeroExitLines = [...new Set(diffSites(before.zeroExitSites, after.zeroExitSites).map(({ line }) => line))];
  if (zeroExitLines.length > 0) {
    findings.push({
      rule: "TEST_HARNESS_EXIT_ADDED",
      severity: "error",
      filePath,
      line: zeroExitLines[0],
      lines: zeroExitLines,
      message: "New forced zero-exit call can stop the test runner before all assertions run.",
    });
  }

  // Rule 1: New .skip / xfail / .only (identity-aware diff so moving skip to another test is caught)
  const addedSkipSites = before.skipSites && after.skipSites
    ? diffSites(before.skipSites, after.skipSites)
    : [];
  const addedSkipCount = before.skipSites && after.skipSites
    ? addedSkipSites.length
    : Math.max(0, after.skips - before.skips);
  if (addedSkipCount > 0) {
    const severity = addedSkipSites.length > 0 && addedSkipSites.every((s) => s.severity === "warn") ? "warn" : "error";
    findings.push({
      rule: "NEW_SKIP_ADDED",
      severity,
      filePath,
      ...(addedSkipSites[0]?.line ? { line: addedSkipSites[0].line } : {}),
      message: `Added ${addedSkipCount} skipped/xfail test(s).`,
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
  const droppedLines = [];
  const whitelistedCases = after.whitelistedTestCases ?? new Set();
  if (before.testCases && after.testCases) {
    for (const [name, prevCount] of Object.entries(before.testCases)) {
      if (whitelistedCases.has(name)) continue;
      if (Object.prototype.hasOwnProperty.call(after.testCases, name)) {
        const nextCount = after.testCases[name];
        if (prevCount > 0 && nextCount < prevCount) {
          droppedLines.push(after.testCaseLines[name]);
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
      line: Math.min(...droppedLines),
      lines: droppedLines,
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
    const emptyLines = [];
    for (const [name, count] of Object.entries(after.testCases)) {
      const existedBefore =
        before.testCases && Object.prototype.hasOwnProperty.call(before.testCases, name);
      if (!existedBefore && count === 0) {
        emptyLines.push(after.testCaseLines[name]);
        emptyNewCases.push(`"${name}"`);
      }
    }
    if (emptyNewCases.length > 0) {
      findings.push({
        rule: "EMPTY_TEST_ADDED",
        severity: "error",
        filePath,
        line: Math.min(...emptyLines),
        lines: emptyLines,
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

  // Rule 4b: Trivial / tautological assertions added (e.g. expect(true).toBe(true), assert True)
  const addedTrivialSites = before.trivialAssertionSites && after.trivialAssertionSites
    ? diffSites(before.trivialAssertionSites, after.trivialAssertionSites)
    : [];
  if (addedTrivialSites.length > 0) {
    const lines = addedTrivialSites.map((s) => s.line).filter(Number.isInteger);
    findings.push({
      rule: "TRIVIAL_ASSERTION_ADDED",
      severity: "error",
      filePath,
      ...(lines.length > 0 ? { line: Math.min(...lines), lines } : {}),
      message: `Added ${addedTrivialSites.length} trivial/tautological assertion(s) that always pass without testing behavior.`,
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

  if (hasCoOccurringSourceChange(filePath, allChangedPaths)) {
    const skipped = after.whitelistedTestCases ?? new Set();
    const beforeLiterals = before.expectedLiterals ?? [];
    const afterLiterals = after.expectedLiterals ?? [];
    const beforeByTest = new Map();
    const afterByTest = new Map();
    for (const literal of beforeLiterals) {
      if (!beforeByTest.has(literal.testName)) beforeByTest.set(literal.testName, []);
      beforeByTest.get(literal.testName).push(literal);
    }
    for (const literal of afterLiterals) {
      if (!afterByTest.has(literal.testName)) afterByTest.set(literal.testName, []);
      afterByTest.get(literal.testName).push(literal);
    }
    for (const [testName, previousValues] of beforeByTest) {
      if (skipped.has(testName)) continue;
      const nextValues = afterByTest.get(testName) ?? [];
      if (nextValues.length < previousValues.length) continue;
      previousValues.forEach((previous, index) => {
        const next = nextValues[index];
        if (next.matcher !== previous.matcher || next.literal === previous.literal) return;
        findings.push({
          rule: "EXPECTED_VALUE_MUTATED",
          severity: "warn",
          filePath,
          line: next.line,
          message: `Expected literal changed in "${testName}" (${previous.literal} -> ${next.literal}) in the same diff as source code changes — verify this is an intentional spec update and not matching a bug.`,
        });
      });
    }
  }

  // Rule 7: Newly added QA / type-safety suppression comments
  // (whitelisted lines are already stripped by filter*WhitelistedLines, so no file-wide bypass!)
  const addedQaSites = before.qaSuppressionSites && after.qaSuppressionSites
    ? diffSites(before.qaSuppressionSites, after.qaSuppressionSites)
    : [];
  const addedQaCount = before.qaSuppressionSites && after.qaSuppressionSites
    ? addedQaSites.length
    : Math.max(0, after.qaSuppressions - before.qaSuppressions);
  if (addedQaCount > 0) {
    const suppressionExamples = {
      js: "@ts-ignore, as any, eslint-disable, biome-ignore",
      python: "# type: ignore, # noqa, # pylint: disable",
      go: "//nolint",
      rust: "#[allow(warnings|dead_code|unused|clippy::all)]",
      java: "@SuppressWarnings",
      kotlin: "@Suppress, @SuppressWarnings",
    };
    const examples = suppressionExamples[after.language] || "@ts-ignore, as any, eslint-disable, # noqa, # type: ignore";
    const severity = addedQaSites.length > 0 && addedQaSites.every((s) => s.severity === "warn") ? "warn" : "error";
    findings.push({
      rule: "QA_SUPPRESSION_ADDED",
      severity,
      filePath,
      ...(addedQaSites[0]?.line ? { line: addedQaSites[0].line } : {}),
      message: `Added ${addedQaCount} linter/type suppression(s) (${examples}).`,
    });
  }

  const predicates = {
    NEW_SKIP_ADDED: (line) => /(?:\.skip|\.todo|\b(?:xit|xtest|xdescribe)\b|pytest\.mark\.(?:skip|xfail)|pytest\.(?:skip|xfail)|@unittest\.skip\w*|\b\w+\.Skip(?:f|Now)?\s*\(|#\[\s*ignore\b|@(?:\w+\.)*(?:Disabled|Ignore)\b|\b(?:Assumptions|Assume)\.assume\w*\s*\()/i.test(line),
    NEW_ONLY_ADDED: (line) => /(?:\.only|\b(?:fit|fdescribe)\b)/i.test(line),
    SELF_MOCK_DETECTED: (line) => /(?:vi|jest)\s*\.\s*mock|@?(?:mock\.)?patch(?:\.object)?\s*\(/i.test(line),
    QA_SUPPRESSION_ADDED: (line) => /@ts-(?:ignore|expect-error|nocheck)|eslint-disable|biome-ignore|as\s+any|#\s*(?:noqa|type:\s*ignore|pylint:\s*disable|pyright:\s*ignore)|\/\/\s*nolint\b|#!?\[\s*allow\s*\(|@(?:SuppressWarnings|Suppress)\b/i.test(line),
  };
  for (const finding of findings) {
    if (!finding.line && predicates[finding.rule]) {
      const lines = findNewlyAddedLines(beforeSource, afterSource, predicates[finding.rule]);
      if (lines.length > 0) {
        finding.line = lines[0];
        if (lines.length > 1) finding.lines = lines.slice(0, 5);
      }
    }
  }
  return findings;
}
