import { detectLanguage } from "./adapters/index.mjs";
import { stripJsCommentsAndStrings } from "./adapters/js.mjs";
import { stripPyCommentsAndStrings } from "./adapters/python.mjs";
import { mask } from "./adapters/c-like.mjs";
import { lineAt } from "./line-diff.mjs";
import { RULES } from "./rules.mjs";

export function collectIgnores({ filePath, afterSource }) {
  const language = detectLanguage(filePath);
  const scan = language === "js" ? stripJsCommentsAndStrings :
    language === "python" ? stripPyCommentsAndStrings : null;
  if (!scan || !afterSource.includes("cupaudit:")) return [];

  const ignores = [];
  const open = new Map();
  const directive = /^cupaudit:(ignore-next-line|ignore-start|ignore-end)\s+([A-Z][A-Z0-9_]*)(?:\s+--\s+(.+))?$/;
  scan(afterSource, (offset, comment) => {
    const start = afterSource.lastIndexOf("\n", offset - 1) + 1;
    if (afterSource.slice(start, offset).trim()) return;
    const match = directive.exec(comment.trim());
    if (!match) return;
    const [, kind, rule, reason] = match;
    if (!Object.hasOwn(RULES, rule) || rule.startsWith("BRIEF_")) return;
    const line = lineAt(afterSource, offset);
    if (kind === "ignore-end") {
      if (reason) return;
      const stack = open.get(rule);
      const entry = stack?.pop();
      if (entry) {
        entry.endLine = line - 1;
        ignores.push(entry);
      }
      return;
    }
    if (!reason) return;
    const entry = { filePath, rule, reason, line, startLine: line + 1, endLine: line + 1, hits: 0 };
    if (kind === "ignore-next-line") {
      ignores.push(entry);
    } else {
      if (!open.has(rule)) open.set(rule, []);
      open.get(rule).push(entry);
    }
  });
  return ignores.sort((a, b) => a.line - b.line);
}

// These findings either describe one occurrence or retain their full location list.
const LOCATED_RULES = new Set([
  "DUPLICATE_SUBMIT_GUARD_REMOVED",
  "EMPTY_TEST_ADDED",
  "EXPECTED_VALUE_MUTATED",
  "MISSING_FINALLY_UNLOCK",
  "SILENT_ERROR_SWALLOWED",
  "TEST_CASE_ASSERTION_DROPPED",
  "TEST_CONFIG_EXCLUSION_ADDED",
  "TEST_SCRIPT_SABOTAGED",
]);

export function applyIgnores(findings, ignores) {
  return findings.filter((finding) => {
    if (!finding.line || !LOCATED_RULES.has(finding.rule)) return true;
    const lines = finding.lines?.length ? finding.lines : [finding.line];
    const entry = ignores.find(({ filePath, rule, startLine, endLine }) =>
      finding.filePath === filePath && finding.rule === rule &&
      lines.every((line) => line >= startLine && line <= endLine)
    );
    if (!entry) return true;
    entry.hits++;
    return false;
  });
}

const FILE_IGNORE_RE = /^\s*cupaudit-ignore(?:-file)?\b/i;

export function hasFileIgnoreComment(rawSource, filePath = "") {
  if (!rawSource || !/cupaudit-ignore\b/i.test(rawSource)) return false;
  const language = detectLanguage(filePath);
  let found = false;
  if (language === "js") {
    stripJsCommentsAndStrings(rawSource, (_offset, comment) => {
      if (FILE_IGNORE_RE.test(comment)) found = true;
    });
    if (!found) {
      for (const [, text] of mask(rawSource, "js").comments) {
        if (/^(?:\/\/|\/\*)\s*cupaudit-ignore(?:-file)?\b/i.test(text)) return true;
      }
    }
    return found;
  }
  if (language === "python") {
    stripPyCommentsAndStrings(rawSource, (_offset, comment) => {
      if (FILE_IGNORE_RE.test(comment)) found = true;
    });
    return found;
  }
  if (["go", "rust", "java", "kotlin"].includes(language)) {
    return mask(rawSource, language).comments.some(([, text]) =>
      /^(?:\/\/|\/\*)\s*cupaudit-ignore(?:-file)?\b/i.test(text)
    );
  }
  return /^\s*#\s*cupaudit-ignore(?:-file)?\b/im.test(rawSource);
}
