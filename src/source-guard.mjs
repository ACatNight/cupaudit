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

export function evaluateSourceGuards({ filePath, beforeSource = "", afterSource = "" }) {
  const findings = [];
  if (!afterSource) return findings;
  if (/cupaudit-ignore\b/i.test(afterSource)) return findings;

  // 1. Dependency manifest check (package.json / requirements*.txt)
  const base = path.basename(filePath).toLowerCase();
  if (base === "package.json" || /^requirements.*\.txt$/i.test(base)) {
    findings.push(...evaluateManifestDependencies({ filePath, beforeSource, afterSource }));
    return findings;
  }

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

  return findings;
}

// Backwards-compatible alias for v1.0.0 callers
export const evaluateSourceAsyncGuards = evaluateSourceGuards;
