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

export function evaluateTestConfigExclusions({ filePath, beforeSource, afterSource }) {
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
