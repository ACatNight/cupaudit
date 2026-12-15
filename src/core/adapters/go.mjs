import { snapshot } from "./c-like.mjs";
import { findJsDelimiter } from "../line-diff.mjs";

function goSkipSeverity(source, code) {
  const tokens = code.matchAll(/\bif\b|[{}]/g);
  const conditionalStarts = new Set();
  const blocks = [];
  const elseBlock = /\s*else\s*\{/y;
  const argumentTrivia = /(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*)*/y;
  const reason = /"((?:\\[^\r\n]|[^"\\\r\n])*)"|\x60([^\x60]*)\x60/y;
  let next = tokens.next();

  return (match) => {
    while (!next.done && next.value.index < match.index) {
      const { 0: token, index } = next.value;
      next = tokens.next();

      if (token === "if") {
        const start = index + token.length;
        const separator = findJsDelimiter(code, start, ";{");
        const hasInitializer = code[separator] === ";";
        const conditionStart = hasInitializer ? separator + 1 : start;
        const open = hasInitializer ? findJsDelimiter(code, conditionStart, "{") : separator;
        if (open < 0) continue;

        const condition = code.slice(conditionStart, open).replace(/[()\s]/g, "");
        if (condition && !/^!*(?:true|false)$/.test(condition) && !/\b(?:func|struct|interface)\b/.test(code.slice(start, open))) {
          conditionalStarts.add(open);
        }
      } else if (token === "{") {
        const conditional = conditionalStarts.delete(index);
        blocks.push({ conditional, guarded: conditional || blocks.at(-1)?.guarded });
      } else if (blocks.pop()?.conditional) {
        elseBlock.lastIndex = index + 1;
        if (elseBlock.test(code)) conditionalStarts.add(elseBlock.lastIndex - 1);
      }
    }

    if (!blocks.at(-1)?.guarded || /\.SkipNow\b/.test(match[0])) return "error";
    argumentTrivia.lastIndex = match.index + match[0].length;
    argumentTrivia.exec(source);
    reason.lastIndex = argumentTrivia.lastIndex;
    const literal = reason.exec(source);
    return (literal?.[1] ?? literal?.[2])?.trim() ? "warn" : "error";
  };
}

export function extractGoSnapshot(source) {
  return snapshot(source, "go", {
    tests: /\bfunc\s+(?<name>Test[A-Z0-9_]\w*)\s*\([^)]*\*\s*(?:\w+\.)?T\b[^)]*\)\s*\{/g,
    assertions: /\b(?:\w+\.(?:Errorf?|Fatalf?|Fail(?:Now)?|Equal|NoError|ErrorIs|True|False)|(?:assert|require)\.[A-Z]\w*)\s*\(/g,
    skips: /\b\w+\.Skip(?:f|Now)?\s*\(/g,
    skipSeverity: goSkipSeverity,
    suppressions: (_, comments) => comments.filter(([, text]) => /^\/\/\s*nolint\b/.test(text)).length,
  });
}
