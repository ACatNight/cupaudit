/**
 * Python pytest/unittest Adapter:
 * - Strips comments & triple/single-quoted strings
 * - Supports `# allow-test-change: <reason>` line whitelist & `# cupaudit-ignore`
 * - Detects @pytest.mark.skip / xfail, pytest.skip(), @unittest.skip
 * - Detects deleted def test_* functions & dropped assert counts
 * - Detects weakened assertions (== / != / in / raises -> `is not None` / `assert True`)
 * - Detects self-mocking (@patch("...<module_under_test>..."))
 */
import path from "node:path";

function filterPyWhitelistedLines(rawSource) {
  const lines = rawSource.split(/\r?\n/);
  const kept = [];
  let skipNext = false;

  for (const line of lines) {
    const hasAllow = /#\s*allow-test-change\b/i.test(line);
    if (hasAllow) {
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

function stripPyCommentsAndStrings(source) {
  let out = "";
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];

    // Comment
    if (ch === "#") {
      while (i < len && source[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }

    // Triple-quoted strings
    if (
      (ch === '"' && source.slice(i, i + 3) === '"""') ||
      (ch === "'" && source.slice(i, i + 3) === "'''")
    ) {
      const delim = source.slice(i, i + 3);
      out += "   ";
      i += 3;
      while (i < len && source.slice(i, i + 3) !== delim) {
        if (source[i] === "\\") {
          out += "  ";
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

    // Single/double quoted strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += quote;
      i++;
      while (i < len && source[i] !== "\n") {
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

export function extractPythonSnapshot(rawSource, filePath = "") {
  if (!rawSource) {
    return {
      language: "python",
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
  const hasLineWhitelist = /#\s*allow-test-change\b/i.test(rawSource);
  const filteredRaw = filterPyWhitelistedLines(rawSource);
  const code = stripPyCommentsAndStrings(filteredRaw);

  const tests = countMatches(code, /^\s*(?:async\s+)?def\s+test_\w+\s*\(/gm);
  const skips = countMatches(
    code,
    /(?:@pytest\.mark\.(?:skip|skipif|xfail)\b|pytest\.(?:skip|xfail)\s*\(|@unittest\.skip\w*\b)/g
  );
  const assertions =
    countMatches(code, /^\s*assert\b/gm) +
    countMatches(code, /\bself\.assert\w+\s*\(/g) +
    countMatches(code, /\bpytest\.raises\s*\(/g);

  // Strict vs weak Python assertions
  const strictMatchers =
    countMatches(code, /^\s*assert\s+.*(?:==|!=|<=|>=|<|>|\bin\b)/gm) +
    countMatches(code, /\bself\.assert(?:Equal|NotEqual|Raises|In|DictEqual|ListEqual)\s*\(/g) +
    countMatches(code, /\bpytest\.raises\s*\(/g);

  const weakMatchers =
    countMatches(code, /^\s*assert\s+.*\bis\s+not\s+None\b/gm) +
    countMatches(code, /^\s*assert\s+True\b/gm) +
    countMatches(code, /\bself\.assert(?:IsNotNone|True)\s*\(/g);

  return {
    language: "python",
    tests,
    skips,
    onlys: 0,
    assertions,
    strictMatchers,
    weakMatchers,
    selfMocks: detectPySelfMocks(filteredRaw, filePath),
    hasFileIgnore,
    hasLineWhitelist,
  };
}
