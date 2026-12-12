/**
 * Pure Python lexer helper: masks # comments, triple-quoted strings/docstrings,
 * and single/double-quoted strings while preserving exact character offsets & newlines.
 */
export function stripPyCommentsAndStrings(source, onLineComment) {
  let out = "";
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];

    if (ch === "#") {
      if (onLineComment) {
        const end = source.indexOf("\n", i);
        onLineComment(i, source.slice(i + 1, end < 0 ? source.length : end));
      }
      while (i < len && source[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }

    if (
      (ch === '"' && source.slice(i, i + 3) === '"""') ||
      (ch === "'" && source.slice(i, i + 3) === "'''")
    ) {
      const delim = source.slice(i, i + 3);
      out += "   ";
      i += 3;
      while (i < len && source.slice(i, i + 3) !== delim) {
        if (source[i] === "\\") {
          out += source[i + 1] === "\n" ? " \n" : " ".repeat(Math.min(2, len - i));
          i += 2;
          continue;
        }
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < len) {
        out += "   ";
        i += 3;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += quote;
      i++;
      while (i < len && source[i] !== "\n") {
        if (source[i] === "\\") {
          out += source[i + 1] === "\n" ? " \n" : " ".repeat(Math.min(2, len - i));
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          out += quote;
          i++;
          break;
        }
        out += " ";
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}
