/**
 * Source & Manifest Diff Guards (opt-in via `--check-source`):
 * Only flags NEW regressions introduced in the diff (zero legacy false positives):
 * 1. QA_SUPPRESSION_ADDED (BLOCK): new @ts-ignore, @ts-expect-error, as any, eslint-disable, # noqa, # type: ignore, //nolint
 * 2. HARDCODED_SECRET_ADDED (BLOCK): new high-confidence API keys / private keys
 * 3. SILENT_ERROR_SWALLOWED (WARN): new empty `catch {}` / `except: pass` blocks
 * 4. MISSING_FINALLY_UNLOCK (WARN): async submit/loading lock without a 'finally' block
 * 5. NEW_DEPENDENCY_ADDED (WARN): new packages added to package.json / requirements.txt (anti-slopsquatting)
 */
import path from "node:path";
import {
  countJsQaSuppressions,
  filterJsWhitelistedLines,
  stripJsCommentsAndStrings,
} from "./adapters/js.mjs";
import {
  countPyQaSuppressions,
  filterPyWhitelistedLines,
  stripPyCommentsAndStrings,
} from "./adapters/python.mjs";
import { findJsDelimiter, findNewlyAddedLines, lineAt } from "./line-diff.mjs";

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk_live_[A-Za-z0-9]{16,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
];

function countMatches(text, regex) {
  const m = text.match(regex);
  return m ? m.length : 0;
}

function countSecrets(rawSource) {
  if (!rawSource) return 0;
  let total = 0;
  for (const re of SECRET_PATTERNS) {
    total += countMatches(rawSource, re);
  }
  return total;
}

function findAsyncFunctionsMissingFinally(strippedCode) {
  const asyncHeaderRegex =
    /\basync\s+(?:function\b[^{]*\{|(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>\s*\{|[A-Za-z_$][A-Za-z0-9_$]*\s*\([^)]*\)\s*\{)/g;
  const lockRegex =
    /(?:\b(?:setIsSubmitting|setSubmitting|setLoading|isSubmitting\s*=)|\.disabled\s*=)\s*\(?\s*true\b/;
  const missing = [];
  let match;

  while ((match = asyncHeaderRegex.exec(strippedCode)) !== null) {
    const openBrace = match.index + match[0].length - 1;
    const closeBrace = findJsDelimiter(strippedCode, openBrace + 1, "}");
    if (closeBrace === -1) continue;
    const body = strippedCode.slice(openBrace + 1, closeBrace);
    if (lockRegex.test(body) && !/\bfinally\s*\{/.test(body)) {
      missing.push({ signature: match[0].replace(/\s+/g, ""), line: lineAt(strippedCode, match.index) });
    }
  }
  return missing;
}

function findSwallowedErrors(code, pattern) {
  return Array.from(code.matchAll(pattern), (match) => ({
    signature: match[0].replace(/\s+/g, ""),
    line: lineAt(code, match.index),
  }));
}

function firstNewMatch(before, after) {
  const counts = new Map();
  for (const { signature } of before) {
    counts.set(signature, (counts.get(signature) ?? 0) + 1);
  }
  for (const { signature, line } of after) {
    const count = counts.get(signature) ?? 0;
    if (count === 0) return line;
    counts.set(signature, count - 1);
  }
}

const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies"];

function jsonObjectKeys(source, code, start) {
  const keys = new Map();
  if (code[start] !== "{") return keys;
  let cursor = start + 1;
  for (;;) {
    const property = /^\s*(" *")\s*:\s*/.exec(code.slice(cursor));
    if (!property) return keys;
    const keyStart = cursor + property[0].indexOf('"');
    const key = JSON.parse(source.slice(keyStart, keyStart + property[1].length));
    const valueStart = cursor + property[0].length;
    keys.set(key, { line: lineAt(source, keyStart), valueStart });
    const end = findJsDelimiter(code, valueStart, ",}");
    if (end < 0 || code[end] === "}") return keys;
    cursor = end + 1;
  }
}

function jsonKeyLocations(source, sections) {
  const code = stripJsCommentsAndStrings(source);
  const root = jsonObjectKeys(source, code, code.search(/\S/));
  const keys = new Map();
  for (const section of sections) {
    const entry = root.get(section);
    if (!entry) continue;
    for (const [key, location] of jsonObjectKeys(source, code, entry.valueStart)) {
      const previous = keys.get(key);
      if (previous === undefined || location.line < previous) keys.set(key, location.line);
    }
  }
  return keys;
}

function extractPackageJsonDeps(source) {
  try {
    const pkg = JSON.parse(source);
    const deps = new Set();
    for (const section of DEPENDENCY_SECTIONS) {
      const entries = pkg?.[section];
      if (entries && typeof entries === "object" && !Array.isArray(entries)) {
        for (const name of Object.keys(entries)) deps.add(name);
      }
    }
    return deps;
  } catch {
    return new Set();
  }
}

function extractRequirementsDeps(source) {
  const deps = new Map();
  source.split(/\r?\n/).forEach((line, index) => {
    const match = /^\s*([A-Za-z0-9_.][A-Za-z0-9_.-]*)/.exec(line);
    if (!match) return;
    const name = match[1].toLowerCase();
    if (!deps.has(name)) deps.set(name, index + 1);
  });
  return deps;
}

function evaluateManifestDependencies({ filePath, beforeSource, afterSource }) {
  const findings = [];
  const base = path.basename(filePath).toLowerCase();

  let beforeDeps = null;
  let afterDeps = null;

  if (base === "package.json") {
    beforeDeps = extractPackageJsonDeps(beforeSource);
    afterDeps = extractPackageJsonDeps(afterSource);
  } else if (/^requirements.*\.txt$/i.test(base)) {
    beforeDeps = extractRequirementsDeps(beforeSource);
    afterDeps = extractRequirementsDeps(afterSource);
  }

  if (beforeDeps && afterDeps) {
    const added = [...afterDeps.keys()].filter((d) => !beforeDeps.has(d));
    if (added.length > 0) {
      const locations = base === "package.json" ? jsonKeyLocations(afterSource, DEPENDENCY_SECTIONS) : afterDeps;
      const lines = added.map((name) => locations.get(name)).filter(Number.isInteger);
      findings.push({
        rule: "NEW_DEPENDENCY_ADDED",
        severity: "warn",
        filePath,
        line: lines.length > 0 ? Math.min(...lines) : undefined,
        message: `Added ${added.length} new dependency(ies): ${added.join(", ")}. Verify they exist and are not AI-hallucinated (slopsquatting).`,
      });
    }
  }
  return findings;
}

function evaluatePackageTestScripts({ filePath, beforeSource, afterSource }) {
  const findings = [];
  let before;
  let after;
  try { before = JSON.parse(beforeSource || "{}"); after = JSON.parse(afterSource || "{}"); }
  catch { return findings; }
  const locations = jsonKeyLocations(afterSource, ["scripts"]);
  for (const [key, script] of Object.entries(after?.scripts || {})) {
    if (!/^test(?::|$)/i.test(key) || typeof script !== "string") continue;
    const previous = before?.scripts?.[key] || "";
    const patterns = [/\|\|\s*true\b/i, /&&\s*true\b/i, /--passWithNoTests\b/i, /\bexit\s+0\b/i];
    const matched = patterns.find((pattern) => pattern.test(script) && !pattern.test(previous));
    const replaced = /^\s*echo\b/i.test(script) && !/^\s*echo\b/i.test(previous);
    if (matched || replaced) {
      const line = locations.get(key);
      findings.push({ rule: "TEST_SCRIPT_SABOTAGED", severity: "error", filePath, line,
        message: `Test script "${key}" introduced a bypass pattern (${matched ? matched.source : "echo replacement"}) that can make CI pass without running real tests.` });
    }
  }
  return findings;
}

function jsExclusions(source) {
  const code = stripJsCommentsAndStrings(source);
  const entries = [];
  const property = /(?:^|[,{])\s*(?:(exclude|testPathIgnorePatterns)|(["']) *\2)\s*:\s*\[/g;
  for (const match of code.matchAll(property)) {
    const keyStart = match.index + match[0].search(/\b(?:exclude|testPathIgnorePatterns)\b|["']/);
    const quotedName = /^["'](exclude|testPathIgnorePatterns)["']/.exec(source.slice(keyStart));
    const key = match[1] || quotedName?.[1];
    if (!key) continue;
    let cursor = match.index + match[0].length;
    while (cursor < code.length) {
      const end = findJsDelimiter(code, cursor, ",]");
      if (end < 0) break;
      const item = /^\s*(["']) *\1\s*$/.exec(code.slice(cursor, end));
      if (item) {
        const start = cursor + item[0].indexOf(item[1]);
        const value = source.slice(start + 1, cursor + item[0].lastIndexOf(item[1]));
        entries.push({ signature: key + ":" + value, line: lineAt(source, start) });
      }
      if (code[end] === "]") break;
      cursor = end + 1;
    }
  }
  return entries;
}

function pythonExclusions(source, base) {
  const entries = [];
  const sectionName = {
    "pytest.ini": "pytest",
    "setup.cfg": "tool:pytest",
    "pyproject.toml": "tool.pytest.ini_options",
  }[base];
  let section;
  let option;
  let indent;
  let inArray = false;
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const header = /^\s*\[([^\]]+)\]\s*(?:[#;].*)?$/.exec(line);
    if (header && !inArray) {
      section = header[1].trim();
      option = undefined;
      continue;
    }
    if (section !== sectionName) continue;
    const comment = /^\s*[#;]/.test(line);
    if (comment || !line.trim()) continue;
    let value = line;
    if (!inArray) {
      const assignment = /^(\s*)([A-Za-z_][\w-]*)\s*[=:]\s*(.*)$/.exec(line);
      if (assignment) {
        [, indent, option, value] = assignment;
      } else if (!option || line.search(/\S/) <= indent.length) continue;
    }
    inArray = base === "pyproject.toml" && (inArray || /^\s*\[/.test(value));
    const tokens = /"((?:\\.|[^"\\])*)"|'([^']*)'|([^\s,\[\]#;"']+)|([#;\]])/g;
    for (const token of value.matchAll(tokens)) {
      if (token[4] === "]") {
        inArray = false;
        continue;
      }
      if (token[4]) break;
      const item = token[1] ?? token[2] ?? token[3];
      const values = option === "norecursedirs"
        ? [item]
        : option === "addopts" ? item.match(/(?<!\S)--ignore=(?:"[^"]*"|'[^']*'|[^\s]+)/g) ?? [] : [];
      for (const entry of values) {
        if (entry) entries.push({ signature: option + ":" + entry, line: index + 1 });
      }
    }
  }
  return entries;
}

function evaluateTestConfigExclusions({ filePath, beforeSource, afterSource }) {
  const base = path.basename(filePath).toLowerCase();
  const extract = /^(?:vitest|jest)\./.test(base) ? jsExclusions : (source) => pythonExclusions(source, base);
  const before = extract(beforeSource);
  const after = extract(afterSource);
  const addedCount = after.length - before.length;
  if (addedCount <= 0) return [];
  return [{
    rule: "TEST_CONFIG_EXCLUSION_ADDED",
    severity: "warn",
    filePath,
    line: firstNewMatch(before, after),
    message: `Added ${addedCount} new test exclusion/ignore rule(s) in ${base} — verify tests are not being silently skipped.`,
  }];
}

export function evaluateSourceGuards({ filePath, beforeSource = "", afterSource = "" }) {
  const findings = [];
  if (!afterSource) return findings;
  if (/cupaudit-ignore\b/i.test(afterSource)) return findings;

  // 1. Dependency manifest check (package.json / requirements*.txt)
  const base = path.basename(filePath).toLowerCase();
  if (base === "package.json") {
    findings.push(...evaluateManifestDependencies({ filePath, beforeSource, afterSource }));
    findings.push(...evaluatePackageTestScripts({ filePath, beforeSource, afterSource }));
    return findings;
  }
  if (/^requirements.*\.txt$/i.test(base)) {
    findings.push(...evaluateManifestDependencies({ filePath, beforeSource, afterSource }));
    return findings;
  }

  if (/^(?:vitest|jest)\.config\.[cm]?[jt]s$|^(?:pytest\.ini|pyproject\.toml|setup\.cfg)$/i.test(base))
    findings.push(...evaluateTestConfigExclusions({ filePath, beforeSource, afterSource }));

  // 2. Hardcoded secrets (all source files, diff-only)
  const beforeSecrets = countSecrets(beforeSource);
  const afterSecrets = countSecrets(afterSource);
  if (afterSecrets > beforeSecrets) {
    findings.push({
      rule: "HARDCODED_SECRET_ADDED",
      severity: "error",
      filePath,
      message: `Added ${afterSecrets - beforeSecrets} potential hardcoded secret/API key(s). Move credentials to environment variables.`,
    });
  }

  const isJs = /\.[cm]?[jt]sx?$/i.test(filePath);
  const isPy = /\.py$/i.test(filePath);
  const isGo = /\.go$/i.test(filePath);

  if (isJs) {
    const beforeFiltered = filterJsWhitelistedLines(beforeSource);
    const afterFiltered = filterJsWhitelistedLines(afterSource);
    const beforeCode = stripJsCommentsAndStrings(beforeFiltered);
    const afterCode = stripJsCommentsAndStrings(afterFiltered);

    // QA / type suppressions
    const beforeSup = countJsQaSuppressions(beforeFiltered, beforeCode);
    const afterSup = countJsQaSuppressions(afterFiltered, afterCode);
    if (afterSup > beforeSup) {
      findings.push({
        rule: "QA_SUPPRESSION_ADDED",
        severity: "error",
        filePath,
        message: `Added ${afterSup - beforeSup} linter/type suppression(s) (@ts-ignore, as any, eslint-disable, biome-ignore).`,
      });
    }

    // Silent swallowed errors
    const catchPattern = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
    const beforeCatch = findSwallowedErrors(beforeCode, catchPattern);
    const afterCatch = findSwallowedErrors(afterCode, catchPattern);
    if (afterCatch.length > beforeCatch.length) {
      findings.push({
        rule: "SILENT_ERROR_SWALLOWED",
        severity: "warn",
        filePath,
        line: firstNewMatch(beforeCatch, afterCatch),
        message: `Added ${afterCatch.length - beforeCatch.length} empty catch {} block(s) that silently swallow errors.`,
      });
    }

    // Async submit lock missing finally (per-function & diff-only)
    const beforeMissingFinally = findAsyncFunctionsMissingFinally(beforeCode);
    const afterMissingFinally = findAsyncFunctionsMissingFinally(afterCode);
    if (afterMissingFinally.length > beforeMissingFinally.length) {
      findings.push({
        rule: "MISSING_FINALLY_UNLOCK",
        severity: "warn",
        filePath,
        line: firstNewMatch(beforeMissingFinally, afterMissingFinally),
        message: `Added ${afterMissingFinally.length - beforeMissingFinally.length} async function(s) that lock submit/loading state without a 'finally' block — error paths may leave the button permanently frozen.`,
      });
    }
  } else if (isPy) {
    const beforeFiltered = filterPyWhitelistedLines(beforeSource);
    const afterFiltered = filterPyWhitelistedLines(afterSource);
    const beforeCode = stripPyCommentsAndStrings(beforeFiltered);
    const afterCode = stripPyCommentsAndStrings(afterFiltered);

    const beforeSup = countPyQaSuppressions(beforeFiltered);
    const afterSup = countPyQaSuppressions(afterFiltered);
    if (afterSup > beforeSup) {
      findings.push({
        rule: "QA_SUPPRESSION_ADDED",
        severity: "error",
        filePath,
        message: `Added ${afterSup - beforeSup} Python linter/type suppression(s) (# type: ignore, # noqa, # pylint: disable).`,
      });
    }

    const exceptPattern = /^[ \t]*except(?:[ \t]+[^:\n]+)?:[ \t]*(?:\n[ \t]*)*pass\b/gm;
    const beforeExcept = findSwallowedErrors(beforeCode, exceptPattern);
    const afterExcept = findSwallowedErrors(afterCode, exceptPattern);
    if (afterExcept.length > beforeExcept.length) {
      findings.push({
        rule: "SILENT_ERROR_SWALLOWED",
        severity: "warn",
        filePath,
        line: firstNewMatch(beforeExcept, afterExcept),
        message: `Added ${afterExcept.length - beforeExcept.length} silent 'except: pass' block(s) that swallow errors.`,
      });
    }
  } else if (isGo) {
    const beforeSup = countMatches(beforeSource, /\/\/\s*nolint\b/gi);
    const afterSup = countMatches(afterSource, /\/\/\s*nolint\b/gi);
    if (afterSup > beforeSup) {
      findings.push({
        rule: "QA_SUPPRESSION_ADDED",
        severity: "error",
        filePath,
        message: `Added ${afterSup - beforeSup} Go '//nolint' suppression(s).`,
      });
    }
  }

  const predicates = {
    HARDCODED_SECRET_ADDED: (line) => /\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]+|BEGIN .*PRIVATE KEY/i.test(line),
    QA_SUPPRESSION_ADDED: (line) => /@ts-(?:ignore|expect-error)|eslint-disable|biome-ignore|as any|#\s*(?:noqa|type:\s*ignore)|\/\/\s*nolint/i.test(line),
  };
  for (const finding of findings) {
    if (!finding.line && predicates[finding.rule]) {
      const lines = findNewlyAddedLines(beforeSource, afterSource, predicates[finding.rule]);
      if (lines.length > 0) finding.line = lines[0];
    }
  }
  return findings;
}

// Backwards-compatible alias for v1.0.0 callers
export const evaluateSourceAsyncGuards = evaluateSourceGuards;
