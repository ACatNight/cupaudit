/**
 * Python pytest/unittest Adapter:
 * - Strips comments & triple/single-quoted strings
 * - Supports scoped `# allow-test-change: <reason>` line whitelist & `# cupaudit-ignore`
 * - Detects @pytest.mark.skip / xfail, pytest.skip(), @unittest.skip
 * - Detects deleted def test_* functions & per-test-case dropped assert counts
 * - Detects weakened assertions (== / != / in / raises -> `is not None` / `assert True`)
 * - Detects self-mocking (@patch("...<module_under_test>..."))
 * - Detects QA suppression comments (`# type: ignore`, `# noqa`, `# pylint: disable`)
 */
import path from "node:path";
import { extractMatchSites, findJsDelimiter, lineAt } from "../line-diff.mjs";

function isPyAllowCommentLine(line) {
  const idx = line.search(/#\s*allow-test-change\b/i);
  if (idx === -1) return false;
  const before = line.slice(0, idx);
  const singleQuotes = (before.match(/'/g) || []).length;
  const doubleQuotes = (before.match(/"/g) || []).length;
  return singleQuotes % 2 === 0 && doubleQuotes % 2 === 0;
}

export function filterPyWhitelistedLines(rawSource) {
  const lines = rawSource.split(/\r?\n/);
  const kept = [];
  let skipNext = false;

  for (const line of lines) {
    if (isPyAllowCommentLine(line)) {
      const beforeComment = line.replace(/#.*$/, "").trim();
      if (beforeComment.length === 0) {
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

export function stripPyCommentsAndStrings(source, onLineComment) {
  let out = "";
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];

    if (ch === "#") {
      if (onLineComment) {
        const end = source.indexOf("\n", i);
        onLineComment(i, source.slice(i + 1, end < 0 ? source.length : end));
      }
      while (i < len && source[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }

    if (
      (ch === '"' && source.slice(i, i + 3) === '"""') ||
      (ch === "'" && source.slice(i, i + 3) === "'''")
    ) {
      const delim = source.slice(i, i + 3);
      out += "   ";
      i += 3;
      while (i < len && source.slice(i, i + 3) !== delim) {
        if (source[i] === "\\") {
          out += source[i + 1] === "\n" ? " \n" : " ".repeat(Math.min(2, len - i));
          i += 2;
          continue;
        }
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < len) {
        out += "   ";
        i += 3;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += quote;
      i++;
      while (i < len && source[i] !== "\n") {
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
        out += " ";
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

function getPyModuleStem(filePath) {
  const base = path.basename(filePath, ".py").toLowerCase();
  return base.replace(/^test_/, "").replace(/_test$/, "");
}

function detectPySelfMocks(rawSource, filePath) {
  const stem = getPyModuleStem(filePath);
  if (!stem || stem.length < 2) return 0;

  const patchRegex = /@?(?:mock\.)?patch(?:\.object)?\s*\(\s*['"]([^'"]+)['"]/g;
  let count = 0;
  let match;
  while ((match = patchRegex.exec(rawSource)) !== null) {
    const segments = match[1].toLowerCase().split(".");
    if (segments.includes(stem)) {
      count++;
    }
  }
  return count;
}

const PY_QA_RE = /#\s*(?:type:\s*ignore|noqa|pylint:\s*disable|pyright:\s*ignore)\b/gi;
const PY_SKIP_RE = /(?:@pytest\.mark\.(?:skip|skipif|xfail)\b|pytest\.(?:skip|xfail)\s*\(|@unittest\.skip\w*\b)/g;

function findPySkipSites(filteredRaw, code) {
  const rawLines = filteredRaw.split(/\r?\n/);
  return extractMatchSites(filteredRaw, code, PY_SKIP_RE, { pairNextLine: true }).map((site) => {
    if (!/@pytest\.mark\.skipif\b/.test(site.signature)) return site;
    const block = rawLines.slice(site.line - 1, site.line + 4).join(" ");
    const open = block.indexOf("(");
    const end = open >= 0 ? findJsDelimiter(block, open + 1, ")") : -1;
    const call = end > 0 ? block.slice(open, end + 1) : block;
    return /\breason\s*=\s*(?:[frubFRUB]*['"][^\s'"]|[A-Za-z_]\w*)/.test(call) ? { ...site, severity: "warn" } : site;
  });
}

export function findPyQaSuppressionSites(filteredRaw) {
  return extractMatchSites(filteredRaw, filteredRaw, PY_QA_RE);
}

export function countPyQaSuppressions(filteredRaw) {
  return findPyQaSuppressionSites(filteredRaw).length;
}

function countPyAssertionsInCode(code, rawText = "") {
  return (
    countMatches(code, /^\s*assert\b/gm) +
    countMatches(code, /\bself\.assert\w+\s*\(/g) +
    countMatches(code, /\bpytest\.(?:raises|warns|deprecated_call|fail)\s*\(/g) +
    (rawText ? countMatches(rawText, /\bwarnings\.catch_warnings\s*\([^)]*\baction\s*=\s*['"]error['"]/g) : 0)
  );
}

/**
 * Extract per-test-case assertion counts using Python indentation boundaries,
 * and record which test cases contain an explicit `# allow-test-change` comment.
 */
function extractPyTestCases(rawSource, filteredRaw, strippedCode) {
  const lines = strippedCode.split(/\r?\n/);
  const rawLines = rawSource.split(/\r?\n/);
  const testCases = Object.create(null);
  const testCaseLines = Object.create(null);
  const filteredLines = filteredRaw.split("\n");
  const whitelistedTestCases = new Set();
  const expectedLiterals = [];
  const seenNames = new Map();
  const assertionHelpers = new Set();
  const anyDefRegex = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/;
  for (let i = 0; i < lines.length; i++) {
    const hm = lines[i].match(anyDefRegex);
    if (!hm || hm[2].startsWith("test_") || hm[2].length < 3) continue;
    const hIndent = hm[1].length;
    const hBody = [];
    let hEnd = i;
    for (let j = i + 1; j < lines.length; j++) {
      const ln = lines[j];
      if (!ln.trim()) { hBody.push(ln); hEnd = j; continue; }
      if (ln.match(/^(\s*)/)[1].length <= hIndent) break;
      hBody.push(ln); hEnd = j;
    }
    if (countPyAssertionsInCode(hBody.join("\n"), filteredLines.slice(i + 1, hEnd + 1).join("\n")) > 0) {
      assertionHelpers.add(hm[2]);
    }
  }
  const helperCallRe = assertionHelpers.size > 0
    ? new RegExp(`\\b(?:${[...assertionHelpers].join("|")})\\s*\\(`, "g")
    : null;
  const defRegex = /^(\s*)(?:async\s+)?def\s+(test_\w+)\s*\(/;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(defRegex);
    if (!m) continue;
    const baseIndent = m[1].length;
    const baseName = m[2];
    const prevIdx = seenNames.get(baseName) || 0;
    seenNames.set(baseName, prevIdx + 1);
    const key = prevIdx === 0 ? baseName : `${baseName} #${prevIdx + 1}`;

    const bodyLines = [];
    let endLine = i;

    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (!line.trim()) {
        bodyLines.push(line);
        endLine = j;
        continue;
      }
      const indent = line.match(/^(\s*)/)[1].length;
      if (indent <= baseIndent) break;
      bodyLines.push(line);
      endLine = j;
    }

    const bodyText = bodyLines.join("\n");
    const rawBody = filteredLines.slice(i + 1, endLine + 1).join("\n");
    let pyAssertions = countPyAssertionsInCode(bodyText, rawBody);
    if (pyAssertions === 0 && helperCallRe) {
      pyAssertions = countMatches(bodyText, helperCallRe);
    }
    testCases[key] = pyAssertions;
    testCaseLines[key] = i + 1;
    for (const assertion of bodyText.matchAll(/^[ \t]*assert[ \t]+|\bself\.assertEqual\s*\(/gm)) {
      const argsStart = assertion.index + assertion[0].length;
      const isMethod = assertion[0].endsWith("(");
      const separator = findJsDelimiter(bodyText, argsStart, isMethod ? ",)" : "=\n");
      if (separator < 0 || (isMethod ? bodyText[separator] !== "," : bodyText.slice(separator, separator + 2) !== "==")) continue;
      const start = separator + (isMethod ? 1 : 2);
      const literalPattern = isMethod
        ? /^\s*(" *"|' *'|-?\d+(?:\.\d+)?|True|False)\s*(?=[,)])/
        : /^[ \t]*(" *"|' *'|-?\d+(?:\.\d+)?|True|False)[ \t]*(?=[,;\n]|$)/;
      const literalMatch = literalPattern.exec(bodyText.slice(start));
      if (!literalMatch) continue;
      const offset = start + literalMatch[0].indexOf(literalMatch[1]);
      expectedLiterals.push({
        testName: key,
        line: i + 1 + lineAt(bodyText, assertion.index),
        matcher: isMethod ? "assertEqual" : "assert",
        literal: rawBody.slice(offset, offset + literalMatch[1].length),
      });
    }

    const checkStart = Math.max(0, i - 2);
    for (let ln = checkStart; ln <= Math.min(rawLines.length - 1, endLine); ln++) {
      if (isPyAllowCommentLine(rawLines[ln])) {
        whitelistedTestCases.add(key);
        break;
      }
    }
  }

  return { testCases, testCaseLines, whitelistedTestCases, expectedLiterals };
}

function findPyTrivialAssertionSites(rawSource, code) {
  const sites = [];
  const rawLines = rawSource.split(/\r?\n/);
  const codeLines = code.split(/\r?\n/);
  for (let i = 0; i < codeLines.length; i++) {
    const line = codeLines[i];
    const raw = rawLines[i] ?? "";
    if (/^\s*assert\s+(?:True|1)\s*(?:,.*)?$/.test(line)) {
      sites.push({ signature: "py:assertTrue", line: i + 1 });
      continue;
    }
    const pyOp = String.raw`(?:True|False|None|-?\d+(?:\.\d+)?|"[^"]*"|'[^']*'|[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)`;
    const eq = new RegExp(String.raw`^\s*assert\s+(${pyOp})\s*==\s*(${pyOp})\s*(?:,.*)?$`).exec(raw.replace(/#.*$/, ""));
    if (eq && eq[1] === eq[2] && /\bassert\b/.test(line)) {
      sites.push({ signature: `py:assertEq(${eq[1]})`, line: i + 1 });
      continue;
    }
    if (/\bself\.assertTrue\s*\(\s*(?:True|1)\s*(?:,|\))/.test(line)) {
      sites.push({ signature: "py:self.assertTrue", line: i + 1 });
      continue;
    }
    const selfEq = new RegExp(String.raw`\bself\.assertEqual\s*\(\s*(${pyOp})\s*,\s*(${pyOp})\s*(?:,|\))`).exec(raw.replace(/#.*$/, ""));
    if (selfEq && selfEq[1] === selfEq[2]) {
      sites.push({ signature: `py:self.assertEqual(${selfEq[1]})`, line: i + 1 });
    }
  }
  return sites;
}

function findPyZeroExitSites(code) {
  let raisesIndent = Infinity;
  const outsideRaises = code.split(/\r?\n/).map((line) => {
    if (!line.trim()) return line;
    const indent = line.match(/^[ \t]*/)[0].replace(/\t/g, "        ").length;
    if (indent > raisesIndent) return ";";
    raisesIndent = /^\s*with\s+pytest\.raises\(\s*SystemExit\b/.test(line) ? indent : Infinity;
    return raisesIndent === indent ? ";" : line;
  }).join("\n");
  return Array.from(outsideRaises.matchAll(/(?<![\w.])(?:sys\s*\.\s*exit|os\s*\.\s*_exit|exit)\s*\(\s*0\s*\)/g), (match) => ({
    signature: match[0].replace(/\s+/g, ""),
    line: lineAt(outsideRaises, match.index),
  }));
}

export function extractPythonSnapshot(rawSource, filePath = "") {
  if (!rawSource) {
    return {
      language: "python",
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
    stripPyCommentsAndStrings(rawSource, (_offset, comment) => {
      if (/^\s*cupaudit-ignore(?:-file)?\b/i.test(comment)) hasFileIgnore = true;
    });
  }
  const whitelistCount = rawSource.split(/\r?\n/).filter(isPyAllowCommentLine).length;
  const hasLineWhitelist = whitelistCount > 0;
  const filteredRaw = filterPyWhitelistedLines(rawSource);
  const code = stripPyCommentsAndStrings(filteredRaw);

  const tests = countMatches(code, /^\s*(?:async\s+)?def\s+test_\w+\s*\(/gm);
  const skipSites = findPySkipSites(filteredRaw, code);
  const skips = skipSites.length;
  const assertions = countPyAssertionsInCode(code, filteredRaw);

  const strictMatchers =
    countMatches(code, /^\s*assert\s+.*(?:==|!=|<=|>=|<|>|\bin\b)/gm) +
    countMatches(code, /\bself\.assert(?:Equal|NotEqual|Raises|In|DictEqual|ListEqual)\s*\(/g) +
    countMatches(code, /\bpytest\.raises\s*\(/g);

  const weakMatchers =
    countMatches(code, /^\s*assert\s+.*\bis\s+not\s+None\b/gm) +
    countMatches(code, /^\s*assert\s+True\b/gm) +
    countMatches(code, /\bself\.assert(?:IsNotNone|True)\s*\(/g);

  const { testCases, testCaseLines, whitelistedTestCases, expectedLiterals } = extractPyTestCases(rawSource, filteredRaw, code);

  return {
    language: "python",
    tests,
    skips,
    onlys: 0,
    assertions,
    strictMatchers,
    weakMatchers,
    selfMocks: detectPySelfMocks(filteredRaw, filePath),
    skipSites,
    qaSuppressionSites: findPyQaSuppressionSites(filteredRaw),
    trivialAssertionSites: findPyTrivialAssertionSites(filteredRaw, code),
    zeroExitSites: findPyZeroExitSites(code),
    qaSuppressions: countPyQaSuppressions(filteredRaw),
    testCases,
    testCaseLines,
    whitelistedTestCases,
    whitelistCount,
    hasFileIgnore,
    hasLineWhitelist,
    expectedLiterals,
  };
}
