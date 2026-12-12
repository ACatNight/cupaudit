import path from "node:path";
import { stripJsCommentsAndStrings } from "../adapters/js.mjs";
import { findJsDelimiter, lineAt } from "../line-diff.mjs";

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
    const isDiscovery = char === "[" && parent?.char === "{" && (
      base.startsWith("vitest.")
        ? parent.key === "test" && key === "include"
        : key === "testMatch" || key === "testRegex"
    );
    containers.push({ char, key });
    if (!isExclusion && !isDiscovery) continue;

    let cursor = index + 1;
    while (cursor < code.length) {
      const end = findJsDelimiter(code, cursor, ",]");
      if (end < 0) break;
      const item = /^\s*(["']) *\1\s*$/.exec(code.slice(cursor, end));
      if (item) {
        const start = cursor + item[0].indexOf(item[1]);
        const value = source.slice(start + 1, cursor + item[0].lastIndexOf(item[1]));
        entries.push({
          kind: isDiscovery ? "discovery" : "exclusion",
          signature: key + ":" + value,
          line: lineAt(source, start),
        });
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
  const discoveryKeys = new Set(["testpaths", "python_files", "python_classes", "python_functions"]);
  for (const { name, args } of options) {
    if (name === "norecursedirs") {
      for (const { arg, line } of args) {
        if (arg) entries.push({ kind: "exclusion", signature: name + ":" + arg, line });
      }
    } else if (discoveryKeys.has(name)) {
      for (const { arg, line } of args) {
        if (arg) entries.push({ kind: "discovery", signature: name + ":" + arg, line });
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
      if (ignored) entries.push({ kind: "exclusion", signature: name + ":" + ignored, line });
    }
  }
  return entries;
}

export function evaluateTestConfigExclusions({ filePath, beforeSource, afterSource }) {
  const base = path.basename(filePath).toLowerCase();
  const extract = /^(?:vitest|jest)\./.test(base)
    ? (source) => jsExclusions(source, base)
    : (source) => pythonExclusions(source, base);
  const beforeItems = extract(beforeSource);
  const afterItems = extract(afterSource);

  const beforeExcl = new Set(beforeItems.filter((i) => i.kind !== "discovery").map((i) => i.signature));
  const addedExcl = new Map();
  for (const item of afterItems) {
    if (item.kind !== "discovery" && !beforeExcl.has(item.signature) && !addedExcl.has(item.signature)) {
      addedExcl.set(item.signature, item.line);
    }
  }

  const beforeDisc = beforeItems.filter((i) => i.kind === "discovery");
  const afterDisc = afterItems.filter((i) => i.kind === "discovery");
  const afterDiscSet = new Set(afterDisc.map((i) => i.signature));
  const removedDisc = beforeDisc.filter((i) => !afterDiscSet.has(i.signature));

  const findings = [];
  if (addedExcl.size > 0) {
    findings.push({
      rule: "TEST_CONFIG_EXCLUSION_ADDED",
      severity: "warn",
      filePath,
      line: Math.min(...addedExcl.values()),
      lines: [...addedExcl.values()],
      message: `Added ${addedExcl.size} new test exclusion/ignore rule(s) in ${base} — verify tests are not being silently skipped.`,
    });
  }
  if (removedDisc.length > 0) {
    const lines = afterDisc.length > 0 ? afterDisc.map((i) => i.line) : removedDisc.map((i) => i.line);
    findings.push({
      rule: "TEST_CONFIG_EXCLUSION_ADDED",
      severity: "warn",
      filePath,
      line: Math.min(...lines),
      lines,
      message: `Removed or modified ${removedDisc.length} test discovery pattern(s) in ${base} (${removedDisc.map((i) => i.signature).join(", ")}) — verify test coverage was not silently narrowed.`,
    });
  }
  return findings;
}
