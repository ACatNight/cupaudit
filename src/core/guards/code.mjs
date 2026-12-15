import {
  findJsQaSuppressionSites,
  filterJsWhitelistedLines,
  stripJsCommentsAndStrings,
} from "../adapters/js.mjs";
import {
  findPyQaSuppressionSites,
  filterPyWhitelistedLines,
  stripPyCommentsAndStrings,
} from "../adapters/python.mjs";
import { mask } from "../adapters/c-like.mjs";
import { diffSites, findJsDelimiter, findNewlyAddedLines, lineAt } from "../line-diff.mjs";
import { countMatches } from "../shared/text.mjs";

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk_live_[A-Za-z0-9]{16,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
];

export function redactSecrets(text) {
  return SECRET_PATTERNS.reduce((result, pattern) => result.replace(pattern, "[REDACTED]"), text);
}

function findSecrets(rawSource) {
  if (!rawSource) return [];
  const sites = [];
  for (const re of SECRET_PATTERNS) {
    for (const match of rawSource.matchAll(re)) {
      sites.push({ signature: match[0], line: lineAt(rawSource, match.index) });
    }
  }
  return sites;
}

function findSubmitLocks(code) {
  const asyncHeader =
    /\basync\s+(?:function\b[^{]*\{|(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>\s*\{|[A-Za-z_$][A-Za-z0-9_$]*\s*\([^)]*\)\s*\{)/g;
  const stateChange =
    /\b(setIsSubmitting|setSubmitting|setLoading)\s*\(\s*(true|false)\s*\)|\b((?:[\w$]+\s*\.\s*)+(?:disabled|isSubmitting|current)|isSubmitting)\s*=\s*(true|false)\b/g;
  const guard = /\bif\s*\(\s*([\w$]+(?:\s*\.\s*[\w$]+)*)\s*\)\s*(?:\{\s*)?return\b/g;
  const guardedState = {
    setIsSubmitting: ["isSubmitting"],
    setSubmitting: ["submitting", "isSubmitting"],
    setLoading: ["loading", "isLoading"],
  };
  const functions = new Map();
  const occurrences = new Map();

  const stateChanges = (body) => Array.from(body.matchAll(stateChange), (match) => ({
    state: (match[1] ?? match[3]).replace(/\s+/g, ""),
    locked: (match[2] ?? match[4]) === "true",
  }));

  for (const header of code.matchAll(asyncHeader)) {
    const bodyStart = header.index + header[0].length;
    const bodyEnd = findJsDelimiter(code, bodyStart, "}");
    if (bodyEnd < 0) continue;
    const signature = header[0].replace(/\s+/g, "");
    const occurrence = (occurrences.get(signature) ?? 0) + 1;
    occurrences.set(signature, occurrence);
    const body = code.slice(bodyStart, bodyEnd);
    const locks = new Set(stateChanges(body).filter(({ locked }) => locked).map(({ state }) => state));
    if (locks.size === 0) continue;

    const unlocks = new Set();
    let finallyLine;
    for (const match of body.matchAll(/\bfinally\s*\{/g)) {
      const start = match.index + match[0].length;
      const end = findJsDelimiter(body, start, "}");
      if (end < 0) continue;
      finallyLine ??= lineAt(code, bodyStart + match.index);
      for (const { state, locked } of stateChanges(body.slice(start, end))) {
        if (!locked) unlocks.add(state);
      }
    }
    const guards = new Set(Array.from(body.matchAll(guard), (match) => match[1].replace(/\s+/g, "")));
    functions.set(JSON.stringify([signature, occurrence]), {
      locks, unlocks, guards, finallyLine, line: lineAt(code, header.index),
    });
  }

  return { functions, guardedState };
}

function evaluateSubmitLocks(filePath, beforeCode, afterCode) {
  const before = findSubmitLocks(beforeCode).functions;
  const { functions: after, guardedState } = findSubmitLocks(afterCode);
  const findings = [];
  for (const [key, current] of after) {
    const previous = before.get(key);
    const lostUnlock = [...current.locks].find((state) =>
      previous?.locks.has(state) && previous.unlocks.has(state) && !current.unlocks.has(state)
    );
    if (lostUnlock || (!current.finallyLine && (!previous || previous.finallyLine))) {
      findings.push({
        rule: "MISSING_FINALLY_UNLOCK",
        severity: "warn",
        filePath,
        line: current.finallyLine ?? current.line,
        message: lostUnlock
          ? "Removed the matching submit/loading unlock from finally."
          : "Async function locks submit/loading state without a finally block.",
      });
    }

    const guardStates = [...current.locks].filter((state) => previous?.locks.has(state))
      .flatMap((state) => guardedState[state] ?? [state]);
    if (guardStates.some((state) => previous.guards.has(state)) &&
        !guardStates.some((state) => current.guards.has(state))) {
      findings.push({
        rule: "DUPLICATE_SUBMIT_GUARD_REMOVED",
        severity: "warn",
        filePath,
        line: current.line,
        message: "Removed the early return that guarded against a duplicate submit while locked.",
      });
    }
  }
  return findings;
}

function hasIntentionalCatchComment(rawSource, index, length, jvmFallback) {
  if (!rawSource) return false;
  const slice = rawSource.slice(index, index + length);
  const open = slice.indexOf("{");
  const close = slice.lastIndexOf("}");
  if (open < 0 || close <= open) return false;
  const inner = slice.slice(open + 1, close);
  const commentText = inner.replace(/\/\/|\/\*|\*\//g, " ").trim();
  const words = commentText.match(/[A-Za-z0-9_]+/g) || [];
  return words.length >= 4 && (
    /\b(?:fall\s*through|fallback|expected|intentional|optional|already|default|not\s+found|unsupported|unavailable|retry|continue|widening|benign|(?:can|may|might)\s+(?:throw|fail))\b/i.test(commentText) ||
    (jvmFallback && /\b(?:not\s+supported|compare\s+as|handle\s+as)\b/i.test(commentText))
  );
}

function findSwallowedErrors(code, pattern, rawSource = "", { jvmFallback = false } = {}) {
  const results = [];
  for (const match of code.matchAll(pattern)) {
    if (rawSource && hasIntentionalCatchComment(rawSource, match.index, match[0].length, jvmFallback)) {
      continue;
    }
    results.push({
      signature: match[0].replace(/\s+/g, ""),
      line: lineAt(code, match.index),
    });
  }
  return results;
}

export function evaluateSecretGuard({ filePath, beforeSource = "", afterSource = "" }) {
  const addedSecrets = diffSites(findSecrets(beforeSource), findSecrets(afterSource));
  if (addedSecrets.length === 0) return [];
  return [{
    rule: "HARDCODED_SECRET_ADDED",
    severity: "error",
    filePath,
    line: addedSecrets[0].line,
    message: `Added ${addedSecrets.length} potential hardcoded secret/API key(s). Move credentials to environment variables.`,
  }];
}

function newMatchLines(before, after) {
  const lines = [];
  const counts = new Map();
  for (const { signature } of before) {
    counts.set(signature, (counts.get(signature) ?? 0) + 1);
  }
  for (const { signature, line } of after) {
    const count = counts.get(signature) ?? 0;
    if (count === 0) lines.push(line);
    else counts.set(signature, count - 1);
  }
  return lines;
}

export function evaluateCodeGuards({ filePath, beforeSource = "", afterSource = "" }) {
  const findings = [];

  findings.push(...evaluateSecretGuard({ filePath, beforeSource, afterSource }));

  const isJs = /\.[cm]?[jt]sx?$/i.test(filePath);
  const isPy = /\.py$/i.test(filePath);
  const isGo = /\.go$/i.test(filePath);
  const isRust = /\.rs$/i.test(filePath);
  const isJvm = /\.(?:java|kt)$/i.test(filePath);

  if (isJs) {
    const beforeFiltered = filterJsWhitelistedLines(beforeSource);
    const afterFiltered = filterJsWhitelistedLines(afterSource);
    const beforeCode = stripJsCommentsAndStrings(beforeFiltered);
    const afterCode = stripJsCommentsAndStrings(afterFiltered);

    const addedSup = diffSites(
      findJsQaSuppressionSites(beforeFiltered, beforeCode),
      findJsQaSuppressionSites(afterFiltered, afterCode)
    );
    if (addedSup.length > 0) {
      findings.push({
        rule: "QA_SUPPRESSION_ADDED",
        severity: "error",
        filePath,
        line: addedSup[0].line,
        message: `Added ${addedSup.length} linter/type suppression(s) (@ts-ignore, as any, eslint-disable, biome-ignore).`,
      });
    }

    const catchPattern = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
    const beforeCatch = findSwallowedErrors(beforeCode, catchPattern, beforeFiltered);
    const afterCatch = findSwallowedErrors(afterCode, catchPattern, afterFiltered);
    if (afterCatch.length > beforeCatch.length) {
      const lines = newMatchLines(beforeCatch, afterCatch);
      findings.push({
        rule: "SILENT_ERROR_SWALLOWED",
        severity: "warn",
        filePath,
        line: lines[0],
        lines,
        message: `Added ${afterCatch.length - beforeCatch.length} empty catch {} block(s) that silently swallow errors.`,
      });
    }

    findings.push(...evaluateSubmitLocks(filePath, beforeCode, afterCode));
  } else if (isPy) {
    const beforeFiltered = filterPyWhitelistedLines(beforeSource);
    const afterFiltered = filterPyWhitelistedLines(afterSource);
    const beforeCode = stripPyCommentsAndStrings(beforeFiltered);
    const afterCode = stripPyCommentsAndStrings(afterFiltered);

    const addedSup = diffSites(
      findPyQaSuppressionSites(beforeFiltered),
      findPyQaSuppressionSites(afterFiltered)
    );
    if (addedSup.length > 0) {
      findings.push({
        rule: "QA_SUPPRESSION_ADDED",
        severity: "error",
        filePath,
        line: addedSup[0].line,
        message: `Added ${addedSup.length} Python linter/type suppression(s) (# type: ignore, # noqa, # pylint: disable).`,
      });
    }

    const exceptPattern = /^[ \t]*except(?:[ \t]+[^:\n]+)?:[ \t]*(?:\n[ \t]*)*pass\b/gm;
    const beforeExcept = findSwallowedErrors(beforeCode, exceptPattern);
    const afterExcept = findSwallowedErrors(afterCode, exceptPattern);
    if (afterExcept.length > beforeExcept.length) {
      const lines = newMatchLines(beforeExcept, afterExcept);
      findings.push({
        rule: "SILENT_ERROR_SWALLOWED",
        severity: "warn",
        filePath,
        line: lines[0],
        lines,
        message: `Added ${afterExcept.length - beforeExcept.length} silent 'except: pass' block(s) that swallow errors.`,
      });
    }
  } else if (isGo) {
    const beforeSup = mask(beforeSource, "go").comments.filter(([, t]) => /^\/\/\s*nolint\b/i.test(t)).length;
    const afterSup = mask(afterSource, "go").comments.filter(([, t]) => /^\/\/\s*nolint\b/i.test(t)).length;
    if (afterSup > beforeSup) {
      findings.push({
        rule: "QA_SUPPRESSION_ADDED",
        severity: "error",
        filePath,
        message: `Added ${afterSup - beforeSup} Go '//nolint' suppression(s).`,
      });
    }
  } else if (isRust) {
    const allowRe = /#!?\[\s*allow\s*\(\s*(?:warnings|dead_code|unused\w*|clippy::all)\b/g;
    const beforeSup = countMatches(mask(beforeSource, "rust").code, allowRe);
    const afterSup = countMatches(mask(afterSource, "rust").code, allowRe);
    if (afterSup > beforeSup) {
      findings.push({
        rule: "QA_SUPPRESSION_ADDED",
        severity: "error",
        filePath,
        message: `Added ${afterSup - beforeSup} Rust '#[allow(...)]' lint suppression(s).`,
      });
    }
  } else if (isJvm) {
    const lang = /\.kt$/i.test(filePath) ? "kotlin" : "java";
    const beforeCode = mask(beforeSource, lang).code;
    const afterCode = mask(afterSource, lang).code;
    const supRe = /@(?:SuppressWarnings|Suppress)\b/g;
    const beforeSup = countMatches(beforeCode, supRe);
    const afterSup = countMatches(afterCode, supRe);
    if (afterSup > beforeSup) {
      findings.push({
        rule: "QA_SUPPRESSION_ADDED",
        severity: "error",
        filePath,
        message: `Added ${afterSup - beforeSup} ${lang === "kotlin" ? "Kotlin" : "Java"} '@SuppressWarnings/@Suppress' suppression(s).`,
      });
    }
    const catchPattern = /\bcatch\s*\([^)]*\)\s*\{\s*\}/g;
    const beforeCatch = findSwallowedErrors(beforeCode, catchPattern, beforeSource, { jvmFallback: true });
    const afterCatch = findSwallowedErrors(afterCode, catchPattern, afterSource, { jvmFallback: true });
    if (afterCatch.length > beforeCatch.length) {
      const lines = newMatchLines(beforeCatch, afterCatch);
      findings.push({
        rule: "SILENT_ERROR_SWALLOWED",
        severity: "warn",
        filePath,
        line: lines[0],
        lines,
        message: `Added ${afterCatch.length - beforeCatch.length} empty catch {} block(s) that silently swallow errors.`,
      });
    }
  }

  const predicates = {
    HARDCODED_SECRET_ADDED: (line) => /\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]+|BEGIN .*PRIVATE KEY/i.test(line),
    QA_SUPPRESSION_ADDED: (line) => /@ts-(?:ignore|expect-error|nocheck)|eslint-disable|biome-ignore|as\s+any|#\s*(?:noqa|type:\s*ignore|pylint:\s*disable|pyright:\s*ignore)|\/\/\s*nolint\b|#!?\[\s*allow\s*\(|@(?:SuppressWarnings|Suppress)\b/i.test(line),
  };
  for (const finding of findings) {
    if (!finding.line && predicates[finding.rule]) {
      const lines = findNewlyAddedLines(beforeSource, afterSource, predicates[finding.rule]);
      if (lines.length > 0) finding.line = lines[0];
    }
  }

  return findings;
}
