import fs from "node:fs";
import path from "node:path";
import { detectLanguage } from "./adapters/index.mjs";

const LEVELS = new Set(["error", "warn", "off"]);
const LANGUAGES = new Set(["js", "python", "go", "rust", "java", "kotlin", "unknown"]);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function readRules(rules = {}) {
  if (!isObject(rules)) throw new Error("rules must be an object");
  for (const [rule, level] of Object.entries(rules)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(rule) || !LEVELS.has(level)) {
      throw new Error("Invalid rule or severity for " + rule + ". Use error, warn, or off.");
    }
  }
  return rules;
}

function compileGlob(pattern) {
  const tokens = pattern.match(/\*\*\/|\*\*|\*|\?|[^*?]+/g);
  const wildcards = { "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" };
  const regex = tokens.map((token) => Object.hasOwn(wildcards, token) ? wildcards[token] :
    token.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&")).join("");
  return new RegExp("^" + regex + "$");
}

export function loadConfig(cwd) {
  let content;
  try {
    content = fs.readFileSync(path.join(cwd, ".cupauditrc"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { rules: {}, overrides: [], hookWarnings: true };
    throw error;
  }
  let config;
  try {
    config = JSON.parse(content.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("expected valid JSON");
  }
  if (!isObject(config)) throw new Error("configuration must be an object");
  for (const key of Object.keys(config)) {
    if (!["rules", "overrides", "hookWarnings"].includes(key)) {
      throw new Error("unknown configuration key: " + key);
    }
  }
  const { rules, overrides = [], hookWarnings = true } = config;
  if (!Array.isArray(overrides)) throw new Error("overrides must be an array");
  if (typeof hookWarnings !== "boolean") throw new Error("hookWarnings must be a boolean");
  return {
    rules: readRules(rules),
    hookWarnings,
    overrides: overrides.map((override) => {
      if (!isObject(override)) throw new Error("each override must be an object");
      const { files, language, rules } = override;
      if (files === undefined && language === undefined) {
        throw new Error("each override must specify files or language");
      }
      if (files !== undefined && (!Array.isArray(files) || files.length === 0 ||
          files.some((glob) => typeof glob !== "string" || !glob.trim() || glob.includes("\\")))) {
        throw new Error("files must contain repository-relative globs using forward slashes");
      }
      if (language !== undefined && !LANGUAGES.has(language)) {
        throw new Error("language must be one of: " + [...LANGUAGES].join(", "));
      }
      return { files: files?.map(compileGlob), language, rules: readRules(rules) };
    }),
  };
}

export function applyRuleConfig(findings, config) {
  return findings.flatMap((finding) => {
    const filePath = finding.filePath.replace(/\\/g, "/");
    const language = detectLanguage(filePath);
    let severity = config.rules[finding.rule] ?? finding.severity;
    for (const override of config.overrides) {
      if (override.language !== undefined && override.language !== language) continue;
      if (override.files && !override.files.some((glob) => glob.test(filePath))) continue;
      severity = override.rules[finding.rule] ?? severity;
    }
    return severity === "off" ? [] : [{ ...finding, severity }];
  });
}
