/**
 * JS/TS Adapter:
 * - Strips comments, strings, and regex literals
 * - Supports scoped line-level `// allow-test-change: <reason>` & file-level `cupaudit-ignore`
 * - Extracts Vitest/Jest test metrics + per-test-case assertion counts (including test.each & duplicate names)
 * - Detects self-mocking of the module under test
 * - Detects QA/type suppression comments (`@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `as any`, etc.)
 */
import path from "node:path";
import { findJsDelimiter, lineAt } from "../line-diff.mjs";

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

export function stripJsCommentsAndStrings(source, onLineComment) {
  let out = "";
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "/" && next === "/") {
      if (onLineComment) {
        const end = source.indexOf("\n", i);
        onLineComment(i, source.slice(i + 2, end < 0 ? source.length : end));
      }
      while (i < len && source[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }

    if (ch === "/" && next !== "/" && next !== "*") {
      // Detect JS/TS regex literal so quotes/slashes inside /.../ don't corrupt string stripping
      let k = out.length - 1;
      while (k >= 0 && (out[k] === " " || out[k] === "\t" || out[k] === "\n" || out[k] === "\r")) {
        k--;
      }
      let isRegex = k < 0 || "=(,[!:&|?{};~^+-*/%<>".includes(out[k]);
      if (!isRegex && /[A-Za-z0-9_$]/.test(out[k])) {
        let wordEnd = k + 1;
        while (k >= 0 && /[A-Za-z0-9_$]/.test(out[k])) k--;
        const word = out.slice(k + 1, wordEnd);
        isRegex = /^(?:return|typeof|void|delete|throw|case|in|of|await|yield|new|else)$/.test(word);
      }
      if (isRegex) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < len && source[j] !== "\n" && source[j] !== "\r") {
          if (source[j] === "\\") {
            j += 2;
            continue;
          }
          if (source[j] === "[") inClass = true;
          else if (source[j] === "]") inClass = false;
          else if (source[j] === "/" && !inClass) {
            closed = true;
            j++;
            break;
          }
          j++;
        }
        if (closed) {
          out += "/" + " ".repeat(Math.max(0, j - i - 2)) + "/";
          i = j;
          continue;
        }
      }
    }

    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < len) {
        out += "  ";
        i += 2;
      }
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += quote;
      i++;
      while (i < len) {
        if (source[i] === "\\") {
          out += source[i + 1] === "\n" ? " \n" : " ".repeat(Math.min(2, len - i));
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          out += quote;
          i++;
          break;
        }
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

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
export function countJsQaSuppressions(filteredRaw, strippedCode) {
  const commentSuppressions = countMatches(
    filteredRaw,
    /(?:\/\/|\/\*)\s*(?:@ts-ignore|@ts-expect-error|@ts-nocheck|eslint-disable(?:-next-line|-line)?|biome-ignore)\b/gi
  );
  const castSuppressions = countMatches(strippedCode, /\bas\s+any\b/g);
  return commentSuppressions + castSuppressions;
}

/**
 * Extract per-test-case assertion counts: { [testKey]: assertionCount }
 * and track which test cases contain an explicit `// allow-test-change` comment.
 * Supports `it(...)`, `test(...)`, `it.each(...)(...)`, `test.each(...)(...)`,
 * and disambiguates duplicate test names as `name`, `name #2`, etc.
 */
const JS_ASSERTION_RE = /\b(?:expectTypeOf|assertType)\s*[<(]|\b(?:expect|assert)\s*(?:\(|\.)/g;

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

function extractJsTestCases(rawSource, filteredRaw, strippedCode) {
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

export function extractJsSnapshot(rawSource, filePath = "") {
  if (!rawSource) {
    return {
      language: "js",
      tests: 0,
      skips: 0,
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

  const hasFileIgnore = /cupaudit-ignore\b/i.test(rawSource);
  const whitelistCount = rawSource.split(/\r?\n/).filter(isJsAllowCommentLine).length;
  const hasLineWhitelist = whitelistCount > 0;
  const filteredRaw = filterJsWhitelistedLines(rawSource);
  const code = stripJsCommentsAndStrings(filteredRaw);

  const tests = countMatches(
    code,
    /(?:(?<![\w$.])(?:it|test)|\bQUnit\s*\.\s*test)(?:\s*\.\s*each\s*(?:\([^)]*\)|`[^`]*`))?\s*\(/g
  );
  const skips = countMatches(
    code,
    /\b(?:(?:it|test|describe|QUnit)\s*\.\s*(?:skip|todo)|xit|xtest|xdescribe)\s*\(/g
  );
  const onlys = countMatches(
    code,
    /\b(?:(?:it|test|describe)\s*\.\s*only|fit|fdescribe)\s*\(/g
  );
  const assertions = countMatches(code, /\b(?:expectTypeOf|assertType)\s*[<(]|\b(?:expect|assert)\s*(?:\(|\.)/g);

  const strictRegex = new RegExp(`\\.(?:${STRICT_MATCHERS.join("|")})\\s*\\(`, "g");
  const weakRegex = new RegExp(`\\.(?:${WEAK_MATCHERS.join("|")})\\s*\\(`, "g");
  const { testCases, testCaseLines, whitelistedTestCases, expectedLiterals } = extractJsTestCases(rawSource, filteredRaw, code);

  return {
    language: "js",
    tests,
    skips,
    onlys,
    assertions,
    strictMatchers: countMatches(code, strictRegex),
    weakMatchers: countMatches(code, weakRegex),
    selfMocks: detectSelfMocks(filteredRaw, filePath),
    qaSuppressions: countJsQaSuppressions(filteredRaw, code),
    testCases,
    testCaseLines,
    whitelistedTestCases,
    whitelistCount,
    hasFileIgnore,
    hasLineWhitelist,
    expectedLiterals,
  };
}
