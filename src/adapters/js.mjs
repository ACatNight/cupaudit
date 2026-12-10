/**
 * JS/TS Adapter:
 * - Strips comments, strings, and regex literals
 * - Supports scoped line-level `// allow-test-change: <reason>` & file-level `cupaudit-ignore`
 * - Extracts Vitest/Jest test metrics + per-test-case assertion counts (including test.each & duplicate names)
 * - Detects self-mocking of the module under test
 * - Detects QA/type suppression comments (`@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `as any`, etc.)
 */
import path from "node:path";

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

export function stripJsCommentsAndStrings(source) {
  let out = "";
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "/" && next === "/") {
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
          out += "  ";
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
function extractJsTestCases(rawSource, filteredRaw, strippedCode) {
  const testCases = {};
  const expectedLiterals = [];
  const whitelistedTestCases = new Set();
  const seenNames = new Map();
  const headerRegex =
    /\b(?:it|test)(?:\s*\.\s*each\s*(?:\([^)]*\)|`[^`]*`))?\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\\r\n])+)\1\s*,/g;
  let match;

  while ((match = headerRegex.exec(filteredRaw)) !== null) {
    const baseName = match[2].trim();
    const prevIdx = seenNames.get(baseName) || 0;
    seenNames.set(baseName, prevIdx + 1);
    const key = prevIdx === 0 ? baseName : `${baseName} #${prevIdx + 1}`;

    const afterComma = match.index + match[0].length;
    const openBrace = strippedCode.indexOf("{", afterComma);
    if (openBrace === -1) {
      const lineEnd = rawSource.indexOf("\n", afterComma);
      const rawBody = rawSource.slice(afterComma, lineEnd < 0 ? rawSource.length : lineEnd);
      const literalPattern = /(?:expect\([^\n]*\)\.(toBe|toEqual|toStrictEqual)\s*\(\s*|assert\.(equal|strictEqual)\s*\([^,\n]+,\s*)(["'][^"'\n]*["']|-?\d+(?:\.\d+)?|true|false)/g;
      let literalMatch;
      while ((literalMatch = literalPattern.exec(rawBody)) !== null) {
        expectedLiterals.push({ testName: key, line: rawSource.slice(0, afterComma + literalMatch.index).split(/\r?\n/).length, matcher: literalMatch[1] || literalMatch[2], literal: literalMatch[3] });
      }
      testCases[key] = countMatches(stripJsCommentsAndStrings(rawBody), /\b(?:expect|assert)\s*(?:\(|\.)/g);
      continue;
    }
    const between = strippedCode.slice(afterComma, openBrace);
    if (between.includes("\n\n")) continue;

    let depth = 0;
    let closeBrace = -1;
    for (let i = openBrace; i < strippedCode.length; i++) {
      if (strippedCode[i] === "{") depth++;
      else if (strippedCode[i] === "}") {
        depth--;
        if (depth === 0) {
          closeBrace = i;
          break;
        }
      }
    }
    if (closeBrace === -1) continue;

    const body = strippedCode.slice(openBrace + 1, closeBrace);
    const assertions = countMatches(body, /\b(?:expect|assert)\s*(?:\(|\.)/g);
    testCases[key] = assertions;

    const rawBody = rawSource.slice(openBrace + 1, closeBrace);
    const literalPattern = /(?:expect\([^\n]*\)\.(toBe|toEqual|toStrictEqual)\s*\(\s*|assert\.(equal|strictEqual)\s*\([^,\n]+,\s*)(["'][^"'\n]*["']|-?\d+(?:\.\d+)?|true|false)/g;
    let literalMatch;
    while ((literalMatch = literalPattern.exec(rawBody)) !== null) {
      expectedLiterals.push({
        testName: key,
        line: rawSource.slice(0, openBrace + 1 + literalMatch.index).split(/\r?\n/).length,
        matcher: literalMatch[1] || literalMatch[2],
        literal: literalMatch[3],
      });
    }

    // Check if the corresponding raw slice (same line numbers) contains an allow-test-change comment
    const startLine = filteredRaw.slice(0, match.index).split("\n").length - 1;
    const endLine = filteredRaw.slice(0, closeBrace).split("\n").length - 1;
    const rawLines = rawSource.split(/\r?\n/);
    const checkStart = Math.max(0, startLine - 1);
    for (let ln = checkStart; ln <= Math.min(rawLines.length - 1, endLine); ln++) {
      if (isJsAllowCommentLine(rawLines[ln])) {
        whitelistedTestCases.add(key);
        break;
      }
    }
  }

  return { testCases, whitelistedTestCases, expectedLiterals };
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
    /\b(?:it|test)(?:\s*\.\s*each\s*(?:\([^)]*\)|`[^`]*`))?\s*\(/g
  );
  const skips = countMatches(
    code,
    /\b(?:(?:it|test|describe)\s*\.\s*(?:skip|todo)|xit|xtest|xdescribe)\s*\(/g
  );
  const onlys = countMatches(
    code,
    /\b(?:(?:it|test|describe)\s*\.\s*only|fit|fdescribe)\s*\(/g
  );
  const assertions = countMatches(code, /\b(?:expect|assert)\s*(?:\(|\.)/g);

  const strictRegex = new RegExp(`\\.(?:${STRICT_MATCHERS.join("|")})\\s*\\(`, "g");
  const weakRegex = new RegExp(`\\.(?:${WEAK_MATCHERS.join("|")})\\s*\\(`, "g");
  const { testCases, whitelistedTestCases, expectedLiterals } = extractJsTestCases(rawSource, filteredRaw, code);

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
    whitelistedTestCases,
    whitelistCount,
    hasFileIgnore,
    hasLineWhitelist,
    expectedLiterals,
  };
}
