import { extractMatchSites } from "../line-diff.mjs";

export const ALLOW_TEST_CHANGE_WORD_RE = /\ballow-test-change\b/i;
export const CUPAUDIT_IGNORE_WORD_RE = /\bcupaudit-ignore\b/i;

export function splitLines(text) {
  return String(text ?? "").split(/\r?\n/);
}

export function countMatches(text, regex) {
  const m = text.match(regex);
  return m ? m.length : 0;
}

export function isAllowCommentLine(line, prefix = "//") {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const idx = line.search(new RegExp(`${escaped}\\s*allow-test-change\\b`, "i"));
  if (idx === -1) return false;
  const before = line.slice(0, idx);
  const singleQuotes = (before.match(/'/g) || []).length;
  const doubleQuotes = (before.match(/"/g) || []).length;
  const backticks = prefix === "//" ? (before.match(/`/g) || []).length : 0;
  return singleQuotes % 2 === 0 && doubleQuotes % 2 === 0 && backticks % 2 === 0;
}

export function filterWhitelistedLines(rawSource, prefix = "//") {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripCommentRe = new RegExp(`${escaped}.*$`);
  const kept = [];
  let skipNext = false;

  for (const line of splitLines(rawSource)) {
    if (isAllowCommentLine(line, prefix)) {
      if (line.replace(stripCommentRe, "").trim().length === 0) {
        skipNext = true;
      }
      kept.push("");
      continue;
    }
    if (skipNext) {
      skipNext = false;
      kept.push("");
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

export function findQaSuppressionSites(filteredRaw, strippedCode, {
  commentRe,
  pairNextLine = false,
  codeRe = null,
  filterComment = null,
  mapComment = null,
  mapCode = null,
}) {
  let commentSites = extractMatchSites(filteredRaw, filteredRaw, commentRe, { pairNextLine });
  if (filterComment) commentSites = commentSites.filter(filterComment);
  if (mapComment) commentSites = commentSites.map(mapComment);
  if (!codeRe) return commentSites;
  let codeSites = extractMatchSites(filteredRaw, strippedCode, codeRe);
  if (mapCode) codeSites = codeSites.map(mapCode);
  return [...commentSites, ...codeSites];
}
