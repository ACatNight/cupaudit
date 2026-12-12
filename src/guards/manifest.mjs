import path from "node:path";
import { stripJsCommentsAndStrings } from "../adapters/js.mjs";
import { findJsDelimiter, lineAt } from "../line-diff.mjs";

const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies"];
const LOCAL_PROTOCOL_RE = /^(?:workspace|file|link|portal):/i;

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
        for (const [name, spec] of Object.entries(entries)) {
          if (typeof spec === "string" && LOCAL_PROTOCOL_RE.test(spec.trim())) continue;
          deps.add(name);
        }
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
    if (/\/\/\s*indirect\b/i.test(rawLine)) return;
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
    if (/=\s*\{.*\b(?:path\s*=|workspace\s*=\s*true\b)/.test(line)) return;
    const match = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
    if (match && !deps.has(match[1])) {
      deps.set(match[1], index + 1);
    }
  });
  return deps;
}

export function evaluateManifestDependencies({ filePath, beforeSource, afterSource }) {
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

export function evaluatePackageTestScripts({ filePath, beforeSource, afterSource }) {
  const findings = [];
  let before;
  let after;
  try {
    before = JSON.parse(beforeSource || "{}");
    after = JSON.parse(afterSource || "{}");
  } catch {
    return findings;
  }
  const locations = jsonKeyLocations(afterSource, ["scripts"]);
  for (const [key, script] of Object.entries(after?.scripts || {})) {
    if (!/^test(?::|$)/i.test(key) || typeof script !== "string") continue;
    const previous = before?.scripts?.[key] || "";
    const patterns = [/\|\|\s*true\b/i, /&&\s*true\b/i, /--passWithNoTests\b/i, /\bexit\s+0\b/i];
    const matched = patterns.find((pattern) => pattern.test(script) && !pattern.test(previous));
    const replaced = /^\s*echo\b/i.test(script) && !/^\s*echo\b/i.test(previous);
    if (matched || replaced) {
      const line = locations.get(key);
      findings.push({
        rule: "TEST_SCRIPT_SABOTAGED",
        severity: "error",
        filePath,
        line,
        message: `Test script "${key}" introduced a bypass pattern (${matched ? matched.source : "echo replacement"}) that can make CI pass without running real tests.`,
      });
    }
  }
  return findings;
}
