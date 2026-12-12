/**
 * JS/TS Adapter:
 * - Strips comments, strings, and regex literals
 * - Supports scoped line-level `// allow-test-change: <reason>` & file-level `cupaudit-ignore`
 * - Extracts Vitest/Jest test metrics + per-test-case assertion counts (including test.each & duplicate names)
 * - Detects self-mocking of the module under test
 * - Detects QA/type suppression comments (`@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `as any`, etc.)
 */
import path from "node:path";
import { extractMatchSites, findJsDelimiter, lineAt } from "../line-diff.mjs";

import { stripJsCommentsAndStrings } from "./js-lexer.mjs";

export { stripJsCommentsAndStrings };

const STRICT_MATCHERS = [
  "toHaveBeenCalledTimes",
  "toHaveBeenCalledWith",
  "toHaveBeenLastCalledWith",
  "toStrictEqual",
  "toEqual",
  "toBe",
  "toMatchObject",
  "toThrow",
];

const WEAK_MATCHERS = [
  "toHaveBeenCalled",
  "toBeTruthy",
  "toBeDefined",
  "toBeFalsy",
  "anything",
];

function countMatches(text, regex) {
  const m = text.match(regex);
  return m ? m.length : 0;
}

function isJsAllowCommentLine(line) {
  const idx = line.search(/\/\/\s*allow-test-change\b/i);
  if (idx === -1) return false;
  const before = line.slice(0, idx);
  const singleQuotes = (before.match(/'/g) || []).length;
  const doubleQuotes = (before.match(/"/g) || []).length;
  const backticks = (before.match(/`/g) || []).length;
  return singleQuotes % 2 === 0 && doubleQuotes % 2 === 0 && backticks % 2 === 0;
}

/**
 * Remove lines explicitly whitelisted via `// allow-test-change: <reason>`
 * (either inline or on the immediately preceding line).
 */
export function filterJsWhitelistedLines(rawSource) {
  const lines = rawSource.split(/\r?\n/);
  const kept = [];
  let skipNext = false;

  for (const line of lines) {
    if (isJsAllowCommentLine(line)) {
      const codeBeforeComment = line.replace(/\/\/.*$/, "").trim();
      if (codeBeforeComment.length === 0) {
        skipNext = true;
      }
      kept.push("");
      continue;
    }
    if (skipNext) {
      skipNext = false;
      kept.push("");
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

function getModuleStem(filePath) {
  const base = path.basename(filePath);
  return base.replace(/\.(?:test|spec)\.[cm]?[jt]sx?$/i, "").toLowerCase();
}

function detectSelfMocks(rawSource, filePath) {
  const stem = getModuleStem(filePath);
  if (!stem || stem.length < 2) return 0;

  const mockCallRegex = /\b(?:vi|jest)\s*\.\s*mock\s*\(\s*['"`]([^'"`]+)['"`]/g;
  let count = 0;
  let match;
  while ((match = mockCallRegex.exec(rawSource)) !== null) {
    const target = match[1].replace(/\.[cm]?[jt]sx?$/i, "");
    const targetStem = path.basename(target).toLowerCase();
    if (targetStem === stem) {
      count++;
    }
  }
  return count;
}

/**
 * Count QA / type-safety suppression patterns in JS/TS code.
 */
const JS_QA_COMMENT_RE = /(?:\/\/|\/\*)\s*(?:@ts-ignore|@ts-expect-error|@ts-nocheck|eslint-disable(?:-next-line|-line)?|biome-ignore)\b/gi;
const JS_SKIP_RE = /\b(?:(?:it|test|describe|QUnit)\s*\.\s*(?:skip|todo)|xit|xtest|xdescribe)\s*\(/g;

const SCOPED_ESLINT_LINE_RE = /^\s*eslint-disable-(?:next-line|line)\s+(?:@?[a-z0-9_-]+\/)*[a-z0-9][a-z0-9_-]*(?:\s*,\s*(?:@?[a-z0-9_-]+\/)*[a-z0-9][a-z0-9_-]*)*(?:\s+--.*)?\s*$/i;

export function findJsQaSuppressionSites(filteredRaw, strippedCode, { allowDocumentedTsExpectError = false, downgradeAsAny = false, downgradeScopedLintLine = false } = {}) {
  const scopedLintLines = new Set();
  if (downgradeScopedLintLine && filteredRaw.includes("eslint-disable-")) {
    stripJsCommentsAndStrings(filteredRaw, (offset, comment) => {
      if (SCOPED_ESLINT_LINE_RE.test(comment.trimEnd())) scopedLintLines.add(lineAt(filteredRaw, offset));
    });
  }
  const commentSites = extractMatchSites(filteredRaw, filteredRaw, JS_QA_COMMENT_RE, { pairNextLine: true })
    .filter((site) => !(allowDocumentedTsExpectError && /(?:\/\/|\/\*)\s*@ts-expect-error\s+\S/i.test(site.signature)))
    .map((site) => (scopedLintLines.has(site.line) && [...site.signature.split(" -> ")[0].matchAll(JS_QA_COMMENT_RE)].length === 1 ? { ...site, severity: "warn" } : site));
  const asAnySites = extractMatchSites(filteredRaw, strippedCode, /\bas\s+any\b/g)
    .map((site) => (downgradeAsAny ? { ...site, severity: "warn" } : site));
  return [...commentSites, ...asAnySites];
}

export function countJsQaSuppressions(filteredRaw, strippedCode) {
  return findJsQaSuppressionSites(filteredRaw, strippedCode).length;
}

/**
 * Extract per-test-case assertion counts: { [testKey]: assertionCount }
 * and track which test cases contain an explicit `// allow-test-change` comment.
 * Supports `it(...)`, `test(...)`, `it.each(...)(...)`, `test.each(...)(...)`,
 * and disambiguates duplicate test names as `name`, `name #2`, etc.
 */
const JS_ASSERTION_RE = /\b(?:expectTypeOf|assertType)\s*[<(]|\b(?:expect|assert)\s*(?:\(|\.)|\bt\s*\.\s*(?:pass|fail|truthy|falsy|true|false|is|not|deepEqual|notDeepEqual|like|throws|throwsAsync|notThrows|notThrowsAsync|regex|notRegex|snapshot|assert)\s*\(/g;

function findJsAssertionHelpers(strippedCode) {
  const helpers = new Set();
  const fnRe = /(?:\bfunction\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>)\s*\{/g;
  for (const m of strippedCode.matchAll(fnRe)) {
    const name = m[1] || m[2];
    if (!name || name.length < 3) continue;
    const start = m.index + m[0].length;
    const end = findJsDelimiter(strippedCode, start, "}");
    if (end < 0) continue;
    if (countMatches(strippedCode.slice(start, end), JS_ASSERTION_RE) > 0) {
      helpers.add(name);
    }
  }
  return helpers;
}

function extractJsTestCases(rawSource, filteredRaw, strippedCode, filePath = "") {
  const testCases = Object.create(null);
  const testCaseLines = Object.create(null);
  const expectedLiterals = [];
  const whitelistedTestCases = new Set();
  const seenNames = new Map();
  const assertionHelpers = findJsAssertionHelpers(strippedCode);
  const helperCallRe = assertionHelpers.size > 0
    ? new RegExp(`\\b(?:${[...assertionHelpers].join("|")})\\s*\\(`, "g")
    : null;
  const headerRegex = /(?:(?<![\w$.])(?:it|test)|\bQUnit\s*\.\s*test)\b(?=\s*[.(])/g;
  const rawLines = rawSource.split(/\r?\n/);

  for (const match of strippedCode.matchAll(headerRegex)) {
    let cursor = match.index + match[0].length;
    const each = /^\s*\.\s*each\s*/.exec(strippedCode.slice(cursor));
    if (each) {
      cursor += each[0].length;
      if (strippedCode[cursor] === "(") {
        cursor = findJsDelimiter(strippedCode, cursor + 1, ")") + 1;
      } else if (strippedCode[cursor] === "\x60") {
        cursor = strippedCode.indexOf("\x60", cursor + 1) + 1;
      } else continue;
      if (cursor === 0) continue;
    }
    const call = /^\s*\(\s*(['"\x60]) *\1\s*,/.exec(strippedCode.slice(cursor));
    if (!call) continue;
    const afterComma = cursor + call[0].length;
    const nameStart = cursor + call[0].indexOf(call[1]);
    const nameEnd = strippedCode.indexOf(call[1], nameStart + 1);
    const baseName = filteredRaw.slice(nameStart + 1, nameEnd).trim();
    const callback = /^\s*(?:async\s+)?(?:function(?:\s+[\w$]+)?\s*)?/.exec(strippedCode.slice(afterComma));
    let bodyStart = afterComma + callback[0].length;
    if (strippedCode[bodyStart] === "(") {
      const paramsEnd = findJsDelimiter(strippedCode, bodyStart + 1, ")");
      if (paramsEnd < 0) continue;
      bodyStart = paramsEnd + 1;
    } else {
      const param = /^[\w$]+(?=\s*=>)/.exec(strippedCode.slice(bodyStart));
      if (!param) continue;
      bodyStart += param[0].length;
    }
    const arrow = /^\s*=>\s*|^\s*(?=\{)/.exec(strippedCode.slice(bodyStart));
    if (!arrow) continue;
    bodyStart += arrow[0].length;
    const isBlock = strippedCode[bodyStart] === "{";
    if (isBlock) bodyStart++;
    const bodyEnd = findJsDelimiter(strippedCode, bodyStart, isBlock ? "}" : ",)");
    if (bodyEnd < 0) continue;

    let ordinal = (seenNames.get(baseName) || 0) + 1;
    let key = ordinal === 1 ? baseName : `${baseName} #${ordinal}`;
    while (Object.hasOwn(testCases, key)) {
      ordinal++;
      key = `${baseName} #${ordinal}`;
    }
    seenNames.set(baseName, ordinal);
    const startLine = lineAt(strippedCode, match.index);
    const endLine = lineAt(strippedCode, bodyEnd);
    testCaseLines[key] = startLine;
    const body = strippedCode.slice(bodyStart, bodyEnd);
    let caseAssertions = countMatches(body, JS_ASSERTION_RE);
    if (caseAssertions === 0 && helperCallRe) {
      caseAssertions = countMatches(body, helperCallRe);
    }
    if (caseAssertions === 0 && /\.[cm]?tsx?$/i.test(filePath)) {
      caseAssertions = countMatches(filteredRaw.slice(bodyStart, bodyEnd), /(?:\/\/|\/\*)\s*@ts-expect-error\b/gi);
    }
    testCases[key] = caseAssertions;
    expectedLiterals.push(...extractJsExpectedLiterals(body, filteredRaw, bodyStart, key));

    if (rawLines.slice(Math.max(0, startLine - 2), endLine).some(isJsAllowCommentLine)) {
      whitelistedTestCases.add(key);
    }
  }

  return { testCases, testCaseLines, whitelistedTestCases, expectedLiterals };
}

function extractJsExpectedLiterals(body, source, bodyStart, testName) {
  const literals = [];
  const assertions = /\b(?:expect\s*\(|assert\s*\.\s*(equal|strictEqual)\s*\()/g;
  for (const assertion of body.matchAll(assertions)) {
    const argsStart = assertion.index + assertion[0].length;
    const firstEnd = findJsDelimiter(body, argsStart, assertion[1] ? ",)" : ")");
    if (firstEnd < 0 || (assertion[1] && body[firstEnd] !== ",")) continue;
    const tail = body.slice(firstEnd + 1);
    const matcherCall = assertion[1] ? null : /^\s*\.\s*(toBe|toEqual|toStrictEqual)\s*\(/.exec(tail);
    if (!assertion[1] && !matcherCall) continue;
    const start = firstEnd + 1 + (matcherCall?.[0].length ?? 0);
    const literal = /^\s*(" *"|' *'|-?\d+(?:\.\d+)?|true|false)\s*(?=[,)])/.exec(body.slice(start));
    if (!literal) continue;
    const offset = bodyStart + start + literal[0].indexOf(literal[1]);
    literals.push({
      testName,
      line: lineAt(source, bodyStart + assertion.index),
      matcher: assertion[1] || matcherCall[1],
      literal: source.slice(offset, offset + literal[1].length),
    });
  }
  return literals;
}

function normalizeJsLiteral(raw) {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return JSON.stringify(trimmed.slice(1, -1));
  }
  return trimmed;
}

function findJsTrivialAssertionSites(rawSource, code) {
  const sites = [];
  const lit = String.raw`(?:true|false|null|undefined|-?\d+(?:\.\d+)?|" *"|' *'|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)`;
  const eqRe = new RegExp(
    String.raw`\bexpect\s*\(\s*(${lit})\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(\s*(${lit})\s*\)`,
    "g",
  );
  for (const m of code.matchAll(eqRe)) {
    const leftStart = m.index + m[0].indexOf(m[1]);
    const rightStart = m.index + m[0].lastIndexOf(m[2]);
    const leftRaw = normalizeJsLiteral(rawSource.slice(leftStart, leftStart + m[1].length));
    const rightRaw = normalizeJsLiteral(rawSource.slice(rightStart, rightStart + m[2].length));
    if (leftRaw === rightRaw) {
      sites.push({ signature: `trivial:${leftRaw}`, line: lineAt(rawSource, m.index) });
    }
  }
  const constTruthyRe = /\bexpect\s*\(\s*(true|1)\s*\)\s*\.\s*(?:toBeTruthy|toBeDefined)\s*\(\s*\)|\bexpect\s*\(\s*(false|0|null|undefined)\s*\)\s*\.\s*toBeFalsy\s*\(\s*\)/g;
  for (const m of code.matchAll(constTruthyRe)) {
    sites.push({ signature: `trivial:${m[0].replace(/\s+/g, "")}`, line: lineAt(rawSource, m.index) });
  }
  const assertOkRe = /\bassert(?:\s*\.\s*ok)?\s*\(\s*(true|1)\s*(?:,|\))/g;
  for (const m of code.matchAll(assertOkRe)) {
    sites.push({ signature: `trivial:assert(${m[1]})`, line: lineAt(rawSource, m.index) });
  }
  const assertEqRe = new RegExp(
    String.raw`\bassert\s*\.\s*(?:strictEqual|equal|deepStrictEqual|deepEqual)\s*\(\s*(${lit})\s*,\s*(${lit})\s*(?:,|\))`,
    "g",
  );
  for (const m of code.matchAll(assertEqRe)) {
    const leftStart = m.index + m[0].indexOf(m[1]);
    const rightStart = m.index + m[0].lastIndexOf(m[2]);
    const leftRaw = normalizeJsLiteral(rawSource.slice(leftStart, leftStart + m[1].length));
    const rightRaw = normalizeJsLiteral(rawSource.slice(rightStart, rightStart + m[2].length));
    if (leftRaw === rightRaw) {
      sites.push({ signature: `trivial:assertEq(${leftRaw})`, line: lineAt(rawSource, m.index) });
    }
  }
  return sites;
}

export function extractJsSnapshot(rawSource, filePath = "") {
  if (!rawSource) {
    return {
      language: "js",
      tests: 0,
      skips: 0,
      skipSites: [],
      qaSuppressionSites: [],
      trivialAssertionSites: [],
      onlys: 0,
      assertions: 0,
      strictMatchers: 0,
      weakMatchers: 0,
      selfMocks: 0,
      qaSuppressions: 0,
      testCases: {},
      whitelistedTestCases: new Set(),
      whitelistCount: 0,
      hasFileIgnore: false,
      hasLineWhitelist: false,
      expectedLiterals: [],
    };
  }

  let hasFileIgnore = false;
  if (/cupaudit-ignore\b/i.test(rawSource)) {
    stripJsCommentsAndStrings(rawSource, (_offset, comment) => {
      if (/^\s*cupaudit-ignore(?:-file)?\b/i.test(comment)) hasFileIgnore = true;
    });
  }
  const whitelistCount = rawSource.split(/\r?\n/).filter(isJsAllowCommentLine).length;
  const hasLineWhitelist = whitelistCount > 0;
  const filteredRaw = filterJsWhitelistedLines(rawSource);
  const code = stripJsCommentsAndStrings(filteredRaw);

  const tests = countMatches(
    code,
    /(?:(?<![\w$.])(?:it|test)|\bQUnit\s*\.\s*test)(?:\s*\.\s*each\s*(?:\([^)]*\)|`[^`]*`))?\s*\(/g
  );
  const skipSites = extractMatchSites(filteredRaw, code, JS_SKIP_RE);
  const skips = skipSites.length;
  const onlys = countMatches(
    code,
    /\b(?:(?:it|test|describe)\s*\.\s*only|fit|fdescribe)\s*\(/g
  );
  const assertions = countMatches(code, JS_ASSERTION_RE);

  const strictRegex = new RegExp(`\\.(?:${STRICT_MATCHERS.join("|")})\\s*\\(`, "g");
  const weakRegex = new RegExp(`\\.(?:${WEAK_MATCHERS.join("|")})\\s*\\(`, "g");
  const { testCases, testCaseLines, whitelistedTestCases, expectedLiterals } = extractJsTestCases(rawSource, filteredRaw, code, filePath);
  const qaSuppressionSites = findJsQaSuppressionSites(filteredRaw, code, { allowDocumentedTsExpectError: /\.[cm]?tsx?$/i.test(filePath), downgradeAsAny: true, downgradeScopedLintLine: true });

  return {
    language: "js",
    tests,
    skips,
    onlys,
    assertions,
    strictMatchers: countMatches(code, strictRegex),
    weakMatchers: countMatches(code, weakRegex),
    selfMocks: detectSelfMocks(filteredRaw, filePath),
    skipSites,
    qaSuppressionSites,
    trivialAssertionSites: findJsTrivialAssertionSites(filteredRaw, code),
    zeroExitSites: Array.from(code.matchAll(/(?<![\w$.])(?:process|Deno)\s*\.\s*exit\s*\(\s*0\s*\)/g), (match) => ({
      signature: match[0].replace(/\s+/g, ""),
      line: lineAt(code, match.index),
    })),
    qaSuppressions: qaSuppressionSites.length,
    testCases,
    testCaseLines,
    whitelistedTestCases,
    whitelistCount,
    hasFileIgnore,
    hasLineWhitelist,
    expectedLiterals,
  };
}
