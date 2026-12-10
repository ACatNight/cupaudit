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
import { findNewlyAddedLines } from "./line-diff.mjs";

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

function countAsyncFunctionsMissingFinally(strippedCode) {
  if (!strippedCode) return 0;
  const asyncHeaderRegex =
    /\basync\s+(?:function\b[^{]*\{|(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>\s*\{|[A-Za-z_$][A-Za-z0-9_$]*\s*\([^)]*\)\s*\{)/g;
  const lockRegex =
    /\b(?:setIsSubmitting|setSubmitting|setLoading|isSubmitting\s*=|\.disabled\s*=)\s*\(?\s*true\b/;
  let missing = 0;
  let match;

  while ((match = asyncHeaderRegex.exec(strippedCode)) !== null) {
    const openBrace = match.index + match[0].length - 1;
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
    if (lockRegex.test(body) && !/\bfinally\s*\{/.test(body)) {
      missing++;
    }
  }
  return missing;
}

function countJsEmptyCatches(strippedCode) {
  if (!strippedCode) return 0;
  return countMatches(strippedCode, /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g);
}

function countPySwallowedExcepts(strippedCode) {
  if (!strippedCode) return 0;
  return countMatches(strippedCode, /^\s*except(?:\s+[^:\n]+)?:\s*(?:\r?\n\s*pass\b|pass\b)/gm);
}

function extractPackageJsonDeps(rawSource) {
  if (!rawSource) return new Set();
  try {
    const pkg = JSON.parse(rawSource);
    const deps = new Set();
    for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
      if (pkg[section] && typeof pkg[section] === "object") {
        for (const name of Object.keys(pkg[section])) {
          deps.add(name);
        }
      }
    }
    return deps;
  } catch {
    return new Set();
  }
}

function extractRequirementsDeps(rawSource) {
  const deps = new Set();
  if (!rawSource) return deps;
  for (const line of rawSource.split(/\r?\n/)) {
    const trimmed = line.replace(/#.*$/, "").trim();
    if (!trimmed || trimmed.startsWith("-")) continue;
    const match = trimmed.match(/^([A-Za-z0-9_.-]+)/);
    if (match) deps.add(match[1].toLowerCase());
  }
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
    const added = [...afterDeps].filter((d) => !beforeDeps.has(d));
    if (added.length > 0) {
      findings.push({
        rule: "NEW_DEPENDENCY_ADDED",
        severity: "warn",
        filePath,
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
  for (const [key, script] of Object.entries(after.scripts || {})) {
    if (!/^test(?::|$)/i.test(key) || typeof script !== "string") continue;
    const previous = before.scripts?.[key] || "";
    const patterns = [/\|\|\s*true\b/i, /&&\s*true\b/i, /--passWithNoTests\b/i, /\bexit\s+0\b/i];
    const matched = patterns.find((pattern) => pattern.test(script) && !pattern.test(previous));
    const replaced = /^\s*echo\b/i.test(script) && !/^\s*echo\b/i.test(previous);
    if (matched || replaced) {
      const line = afterSource.split(/\r?\n/).findIndex((line) => line.includes(`"${key}"`)) + 1;
      findings.push({ rule: "TEST_SCRIPT_SABOTAGED", severity: "error", filePath, line,
        message: `Test script "${key}" introduced a bypass pattern (${matched ? matched.source : "echo replacement"}) that can make CI pass without running real tests.` });
    }
  }
  return findings;
}

function evaluateTestConfigExclusions({ filePath, beforeSource, afterSource }) {
  const count = (source) => (source.match(/(?:exclude|testPathIgnorePatterns|norecursedirs|--ignore=)[^\n]*/gi) || []).join(" ").match(/['"][^'"]+['"]|\S+/g)?.length || 0;
  const beforeCount = count(beforeSource);
  const afterCount = count(afterSource);
  if (afterCount <= beforeCount) return [];
  const line = findNewlyAddedLines(beforeSource, afterSource, (value) => /exclude|testPathIgnorePatterns|norecursedirs|--ignore=/i.test(value))[0];
  return [{ rule: "TEST_CONFIG_EXCLUSION_ADDED", severity: "warn", filePath, line,
    message: `Added ${afterCount - beforeCount} new test exclusion/ignore rule(s) in ${path.basename(filePath)} — verify tests are not being silently skipped.` }];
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
  if (base === "package.json" || /^requirements.*\.txt$/i.test(base)) {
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
    const beforeCatch = countJsEmptyCatches(beforeCode);
    const afterCatch = countJsEmptyCatches(afterCode);
    if (afterCatch > beforeCatch) {
      findings.push({
        rule: "SILENT_ERROR_SWALLOWED",
        severity: "warn",
        filePath,
        message: `Added ${afterCatch - beforeCatch} empty catch {} block(s) that silently swallow errors.`,
      });
    }

    // Async submit lock missing finally (per-function & diff-only)
    const beforeMissingFinally = countAsyncFunctionsMissingFinally(beforeCode);
    const afterMissingFinally = countAsyncFunctionsMissingFinally(afterCode);
    if (afterMissingFinally > beforeMissingFinally) {
      findings.push({
        rule: "MISSING_FINALLY_UNLOCK",
        severity: "warn",
        filePath,
        message: `Added ${afterMissingFinally - beforeMissingFinally} async function(s) that lock submit/loading state without a 'finally' block — error paths may leave the button permanently frozen.`,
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

    const beforeExcept = countPySwallowedExcepts(beforeCode);
    const afterExcept = countPySwallowedExcepts(afterCode);
    if (afterExcept > beforeExcept) {
      findings.push({
        rule: "SILENT_ERROR_SWALLOWED",
        severity: "warn",
        filePath,
        message: `Added ${afterExcept - beforeExcept} silent 'except: pass' block(s) that swallow errors.`,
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
    SILENT_ERROR_SWALLOWED: (line) => /catch\s*\{\s*\}|except.*:\s*(?:pass)?/i.test(line),
    NEW_DEPENDENCY_ADDED: (line) => /["'][^"']+["']\s*:/i.test(line) || /^[A-Za-z0-9_.-]+(?:[<>=!~]|$)/.test(line.trim()),
    TEST_SCRIPT_SABOTAGED: (line) => /\|\|\s*true|&&\s*true|--passWithNoTests|\bexit\s+0|^[\s"']*echo\b/i.test(line),
    TEST_CONFIG_EXCLUSION_ADDED: (line) => /exclude|testPathIgnorePatterns|norecursedirs|--ignore=/i.test(line),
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
