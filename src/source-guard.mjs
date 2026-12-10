/**
 * Source & Manifest Diff Guards (opt-in via `--check-source`):
 * Only flags NEW regressions introduced in the diff (zero legacy false positives):
 * 1. QA_SUPPRESSION_ADDED (BLOCK): new @ts-ignore, @ts-expect-error, as any, eslint-disable, # noqa, # type: ignore, //nolint
 * 2. HARDCODED_SECRET_ADDED (BLOCK): new high-confidence API keys / private keys
 * 3. SILENT_ERROR_SWALLOWED (WARN): new empty `catch {}` / `except: pass` blocks
 * 4. MISSING_FINALLY_UNLOCK (WARN): missing finally or a removed submit/loading unlock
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
import { mask } from "./adapters/c-like.mjs";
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

function findSwallowedErrors(code, pattern) {
  return Array.from(code.matchAll(pattern), (match) => ({
    signature: match[0].replace(/\s+/g, ""),
    line: lineAt(code, match.index),
  }));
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

function extractGoModDeps(source) {
  const deps = new Map();
  let inRequire = false;
  source.split(/\r?\n/).forEach((rawLine, index) => {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) return;
    if (/^require\s*\($/.test(line)) {
      inRequire = true;
      return;
    }
    if (inRequire && line === ")") {
      inRequire = false;
      return;
    }
    const match = inRequire
      ? /^([A-Za-z0-9._~/-]+)\s+v\S+/.exec(line)
      : /^require\s+([A-Za-z0-9._~/-]+)\s+v\S+/.exec(line);
    if (match && !deps.has(match[1])) {
      deps.set(match[1], index + 1);
    }
  });
  return deps;
}

function extractCargoTomlDeps(source) {
  const deps = new Map();
  let inDepSection = false;
  source.split(/\r?\n/).forEach((rawLine, index) => {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) return;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      const section = header[1].trim();
      inDepSection = /^(?:(?:dev-|build-)?dependencies|workspace\.dependencies|target\.[^\]]+\.(?:dev-|build-)?dependencies)$/.test(section);
      return;
    }
    if (!inDepSection) return;
    const match = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
    if (match && !deps.has(match[1])) {
      deps.set(match[1], index + 1);
    }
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
  } else if (base === "go.mod") {
    beforeDeps = extractGoModDeps(beforeSource);
    afterDeps = extractGoModDeps(afterSource);
  } else if (base === "cargo.toml") {
    beforeDeps = extractCargoTomlDeps(beforeSource);
    afterDeps = extractCargoTomlDeps(afterSource);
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

function jsExclusions(source, base) {
  const code = stripJsCommentsAndStrings(source);
  const entries = [];
  const containers = [];
  const property = /(?:([A-Za-z_$][\w$]*)|(["']) *\2)\s*:\s*(?=[{\[])/y;
  let propertyValueIndex = -1;
  let propertyName;
  for (let index = 0; index < code.length; index++) {
    const char = code[index];
    if (char === '"' || char === "'" || char === "\x60" || /[A-Za-z_$]/.test(char)) {
      property.lastIndex = index;
      const match = property.exec(code);
      if (match) {
        propertyValueIndex = property.lastIndex;
        propertyName = match[1] ?? source.slice(index + 1, code.indexOf(char, index + 1));
        index = propertyValueIndex - 1;
        continue;
      }
      if (char === '"' || char === "'" || char === "\x60") {
        const end = code.indexOf(char, index + 1);
        if (end >= 0) index = end;
      } else {
        while (index + 1 < code.length && /[\w$]/.test(code[index + 1])) index++;
      }
      continue;
    }
    if (char === "}" || char === ")" || char === "]") {
      containers.pop();
      continue;
    }
    if (char !== "{" && char !== "(" && char !== "[") continue;
    const key = index === propertyValueIndex ? propertyName : undefined;
    const parent = containers.at(-1);
    const isExclusion = char === "[" && parent?.char === "{" && (
      base.startsWith("vitest.") ? parent.key === "test" && key === "exclude" : key === "testPathIgnorePatterns"
    );
    containers.push({ char, key });
    if (!isExclusion) continue;

    let cursor = index + 1;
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

function splitConfigArgs(value) {
  const words = /(?:[^\s#;"']+|"(?:\\.|[^"\\])*"|'[^']*')+|[#;]/g;
  const args = [];
  for (const [word] of value.matchAll(words)) {
    if (word === "#" || word === ";") break;
    args.push(word.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, (_, double, single) => double ?? single));
  }
  return args;
}

function pythonExclusions(source, base) {
  const sectionName = {
    "pytest.ini": "pytest",
    "setup.cfg": "tool:pytest",
    "pyproject.toml": "tool.pytest.ini_options",
  }[base];
  const options = [];
  let section;
  let option;
  let inArray = false;
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const header = /^\s*\[([^\]]+)\]\s*(?:[#;].*)?$/.exec(line);
    if (header && !inArray) {
      section = header[1].trim();
      option = undefined;
      continue;
    }
    if (section !== sectionName || /^\s*[#;]/.test(line) || !line.trim()) continue;
    let value = line;
    if (!inArray) {
      const assignment = /^(\s*)([A-Za-z_][\w-]*)\s*[=:]\s*(.*)$/.exec(line);
      if (assignment) {
        const [, indent, name, assignedValue] = assignment;
        option = { indent: indent.length, name, args: [] };
        options.push(option);
        value = assignedValue;
      } else if (!option || line.search(/\S/) <= option.indent) continue;
    }

    let args;
    if (base === "pyproject.toml" && (inArray || /^\s*\[/.test(value))) {
      inArray = true;
      const tokens = /"((?:\\.|[^"\\])*)"|'([^']*)'|([#\]])/g;
      args = [];
      for (const token of value.matchAll(tokens)) {
        if (token[3] === "#") break;
        if (token[3] === "]") {
          inArray = false;
          break;
        }
        args.push(token[1] ?? token[2]);
      }
    } else {
      if (base === "pyproject.toml") {
        const scalar = /^\s*("(?:\\.|[^"\\])*"|'[^']*')\s*(?:#.*)?$/.exec(value);
        if (scalar) value = scalar[1][0] === '"' ? scalar[1].slice(1, -1).replace(/\\(["\\])/g, "$1") : scalar[1].slice(1, -1);
      }
      args = splitConfigArgs(value);
    }
    option.args.push(...args.map((arg) => ({ arg, line: index + 1 })));
  }

  const entries = [];
  for (const { name, args } of options) {
    if (name === "norecursedirs") {
      for (const { arg, line } of args) {
        if (arg) entries.push({ signature: name + ":" + arg, line });
      }
    }
    if (name !== "addopts") continue;
    for (let index = 0; index < args.length; index++) {
      const { arg, line } = args[index];
      let ignored;
      if (arg.startsWith("--ignore=")) ignored = arg.slice("--ignore=".length);
      else if (arg === "--ignore" && args[index + 1] && !args[index + 1].arg.startsWith("-")) {
        ignored = args[++index].arg;
      }
      if (ignored) entries.push({ signature: name + ":" + ignored, line });
    }
  }
  return entries;
}

function evaluateTestConfigExclusions({ filePath, beforeSource, afterSource }) {
  const base = path.basename(filePath).toLowerCase();
  const extract = /^(?:vitest|jest)\./.test(base)
    ? (source) => jsExclusions(source, base)
    : (source) => pythonExclusions(source, base);
  const before = new Set(extract(beforeSource).map(({ signature }) => signature));
  const after = new Map();
  for (const { signature, line } of extract(afterSource)) {
    if (!before.has(signature) && !after.has(signature)) after.set(signature, line);
  }
  if (after.size === 0) return [];
  return [{
    rule: "TEST_CONFIG_EXCLUSION_ADDED",
    severity: "warn",
    filePath,
    line: Math.min(...after.values()),
    lines: [...after.values()],
    message: `Added ${after.size} new test exclusion/ignore rule(s) in ${base} — verify tests are not being silently skipped.`,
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
  if (/^requirements.*\.txt$/i.test(base) || base === "go.mod" || base === "cargo.toml") {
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
  const isRust = /\.rs$/i.test(filePath);
  const isJvm = /\.(?:java|kt)$/i.test(filePath);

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
    const beforeCatch = findSwallowedErrors(beforeCode, catchPattern);
    const afterCatch = findSwallowedErrors(afterCode, catchPattern);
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

// Backwards-compatible alias for v1.0.0 callers
export const evaluateSourceAsyncGuards = evaluateSourceGuards;
