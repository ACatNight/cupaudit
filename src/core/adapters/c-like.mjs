import { extractMatchSites } from "../line-diff.mjs";
// Preserve offsets and newlines while masking comments and quoted literals.
export function mask(source, language) {
  const tokens = /\/\/[^\r\n]*|\/\*|"""[\s\S]*?(?:"""|$)|\x60[^\x60]*\x60|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\\r\n])'|\br(#*)"/g;
  let code = "";
  let end = 0;
  const comments = [];
  for (let match; (match = tokens.exec(source));) {
    let stop = tokens.lastIndex;
    if (match[0] === "/*") {
      const nested = language === "rust" || language === "kotlin";
      const delimiters = /\/\*|\*\//g;
      delimiters.lastIndex = stop;
      let depth = 1;
      for (let part; (part = delimiters.exec(source));) {
        if (part[0] === "*/") depth--;
        else if (nested) depth++;
        if (!depth) break;
      }
      stop = depth ? source.length : delimiters.lastIndex;
    } else if (match[0].startsWith("r") && language === "rust") {
      const quote = '"' + (match[1] ?? "");
      const close = source.indexOf(quote, stop);
      stop = close < 0 ? source.length : close + quote.length;
    } else if (language === "kotlin" && match[0].charCodeAt(0) === 96) {
      continue;
    } else if (match[0].startsWith("r") && language !== "rust") {
      tokens.lastIndex = stop - 1;
      continue;
    }
    const token = source.slice(match.index, stop);
    if (token.startsWith("//") || token.startsWith("/*")) comments.push([match.index, token]);
    code += source.slice(end, match.index) + token.replace(/[^\r\n]/g, " ");
    end = tokens.lastIndex = stop;
  }
  return { code: code + source.slice(end), comments };
}

function closingBrace(code, start) {
  let depth = 1;
  for (let i = start; i < code.length; i++) {
    if (code[i] === "{") depth++;
    if (code[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

function findCLikeAssertionHelpers(code, language, assertions) {
  const helpers = new Set();
  let fnRe;
  if (language === "go") {
    fnRe = /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\([^)]*\)[^{]*\{/g;
  } else if (language === "rust") {
    fnRe = /\bfn\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\([^)]*\)[^{;]*\{/g;
  } else if (language === "kotlin") {
    fnRe = /\bfun\s+(?:<[^>]*>\s*)?([A-Za-z_]\w*)\s*\([^)]*\)[^{=]*\{/g;
  } else {
    fnRe = /(?:(?:public|private|protected|static|final|synchronized)\s+)+(?:<[^>]+>\s+)?[\w<>\[\],.?\s]+?\s+([A-Za-z_]\w*)\s*\([^)]*\)[^{;]*\{/g;
  }
  for (const m of code.matchAll(fnRe)) {
    const name = m[1];
    if (!name || name.length < 3 || /^(?:if|for|while|switch|catch|return|new)$/.test(name)) continue;
    const start = m.index + m[0].length;
    const end = closingBrace(code, start);
    if (end < 0) continue;
    if (!code.slice(start, end).matchAll(assertions).next().done) {
      helpers.add(name);
    }
  }
  return helpers;
}

export function snapshot(source, language, { tests, assertions, headerAssertions, skips, skipSeverity, suppressions }) {
  const { code, comments } = mask(source, language);
  const testCases = Object.create(null);
  const testCaseLines = Object.create(null);
  const whitelistedTestCases = new Set();
  const line = (offset) => code.slice(0, offset).split("\n").length;
  const allowed = comments.filter(([, text]) => /^\/\/\s*allow-test-change:\s*\S/i.test(text));
  const assertionHelpers = findCLikeAssertionHelpers(code, language, assertions);
  const helperCallRe = assertionHelpers.size > 0
    ? new RegExp(`\\b(?:${[...assertionHelpers].join("|")})\\s*\\(`, "g")
    : null;
  const seen = new Map();
  for (const match of code.matchAll(tests)) {
    const start = match.index + match[0].length;
    const end = closingBrace(code, start);
    if (end < 0) continue;
    const name = match.groups.name.replace(/^\x60|\x60$/g, "");
    const occurrence = (seen.get(name) ?? 0) + 1;
    seen.set(name, occurrence);
    const key = occurrence === 1 ? name : name + " #" + occurrence;
    const firstLine = line(match.index);
    const lastLine = line(end);
    testCaseLines[key] = firstLine;
    const headerCount = headerAssertions ? [...match[0].matchAll(headerAssertions)].length : 0;
    const body = code.slice(start, end);
    let caseCount = headerCount + [...body.matchAll(assertions)].length;
    if (caseCount === 0 && helperCallRe) {
      caseCount = [...body.matchAll(helperCallRe)].length;
    }
    testCases[key] = caseCount;
    if (allowed.some(([offset]) => line(offset) >= firstLine - 1 && line(offset) <= lastLine)) {
      whitelistedTestCases.add(key);
    }
  }
  const count = [...code.matchAll(assertions)].length + (headerAssertions ? [...code.matchAll(headerAssertions)].length : 0);
  return {
    language, testCases, testCaseLines, whitelistedTestCases, tests: Object.keys(testCases).length,
    skipSites: extractMatchSites(source, code, skips, { pairNextLine: true, severity: skipSeverity?.(source, code) }),
    skips: [...code.matchAll(skips)].length, onlys: 0, assertions: count,
    strictMatchers: count, weakMatchers: 0, selfMocks: 0,
    qaSuppressions: suppressions(code, comments), whitelistCount: allowed.length,
    hasFileIgnore: comments.some(([offset, value]) =>
      line(offset) <= 10 && /^\/\/\s*cupaudit-ignore(?:-file)?\b/i.test(value)),
  };
}
