/**
 * JS/TS Adapter: strips comments & strings, supports line-level
 * `// allow-test-change: <reason>`, extracts Vitest/Jest test metrics,
 * and detects self-mocking of the module under test.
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

function stripJsCommentsAndStrings(source) {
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

/**
 * Remove lines explicitly whitelisted via `// allow-test-change: <reason>`
 * (either inline or on the immediately preceding line).
 */
function filterWhitelistedLines(rawSource) {
  const lines = rawSource.split(/\r?\n/);
  const kept = [];
  let skipNext = false;

  for (const line of lines) {
    const hasInlineAllow = /\/\/\s*allow-test-change\b/i.test(line);
    if (hasInlineAllow) {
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

  // Look for vi.mock('...'), jest.mock('...') targeting the same stem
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
      hasFileIgnore: false,
      hasLineWhitelist: false,
    };
  }

  const hasFileIgnore = /cupaudit-ignore\b/i.test(rawSource);
  const hasLineWhitelist = /\/\/\s*allow-test-change\b/i.test(rawSource);
  const filteredRaw = filterWhitelistedLines(rawSource);
  const code = stripJsCommentsAndStrings(filteredRaw);

  const tests = countMatches(code, /\b(?:it|test)\s*\(/g);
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

  return {
    language: "js",
    tests,
    skips,
    onlys,
    assertions,
    strictMatchers: countMatches(code, strictRegex),
    weakMatchers: countMatches(code, weakRegex),
    selfMocks: detectSelfMocks(filteredRaw, filePath),
    hasFileIgnore,
    hasLineWhitelist,
  };
}
