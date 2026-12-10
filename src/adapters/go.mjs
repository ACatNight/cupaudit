import { snapshot } from "./c-like.mjs";

export function extractGoSnapshot(source) {
  return snapshot(source, "go", {
    tests: /\bfunc\s+(?<name>Test[A-Z0-9_]\w*)\s*\([^)]*\*\s*(?:\w+\.)?T\b[^)]*\)\s*\{/g,
    assertions: /\b(?:\w+\.(?:Errorf?|Fatalf?|Fail(?:Now)?|Equal|NoError|ErrorIs|True|False)|(?:assert|require)\.[A-Z]\w*)\s*\(/g,
    skips: /\b\w+\.Skip(?:f|Now)?\s*\(/g,
    suppressions: (_, comments) => comments.filter(([, text]) => /^\/\/\s*nolint\b/.test(text)).length,
  });
}
