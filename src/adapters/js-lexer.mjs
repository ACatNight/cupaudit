/**
 * Pure JS/TS lexer helper: masks line comments, block comments, string literals,
 * template literals, and regex literals with spaces while preserving line numbers.
 */
export function stripJsCommentsAndStrings(source, onLineComment) {
  let out = "";
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "/" && next === "/") {
      if (onLineComment) {
        const end = source.indexOf("\n", i);
        onLineComment(i, source.slice(i + 2, end < 0 ? source.length : end));
      }
      while (i < len && source[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }

    if (ch === "/" && next !== "/" && next !== "*") {
      // Detect JS/TS regex literal so quotes/slashes inside /.../ don't corrupt string stripping
      let k = out.length - 1;
      while (k >= 0 && (out[k] === " " || out[k] === "\t" || out[k] === "\n" || out[k] === "\r")) {
        k--;
      }
      let isRegex = k < 0 || "=(,[!:&|?{};~^+-*/%<>".includes(out[k]);
      if (!isRegex && /[A-Za-z0-9_$]/.test(out[k])) {
        let wordEnd = k + 1;
        while (k >= 0 && /[A-Za-z0-9_$]/.test(out[k])) k--;
        const word = out.slice(k + 1, wordEnd);
        isRegex = /^(?:return|typeof|void|delete|throw|case|in|of|await|yield|new|else)$/.test(word);
      }
      if (isRegex) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < len && source[j] !== "\n" && source[j] !== "\r") {
          if (source[j] === "\\") {
            j += 2;
            continue;
          }
          if (source[j] === "[") inClass = true;
          else if (source[j] === "]") inClass = false;
          else if (source[j] === "/" && !inClass) {
            closed = true;
            j++;
            break;
          }
          j++;
        }
        if (closed) {
          out += "/" + " ".repeat(Math.max(0, j - i - 2)) + "/";
          i = j;
          continue;
        }
      }
    }

    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < len) {
        out += "  ";
        i += 2;
      }
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += quote;
      i++;
      while (i < len) {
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
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}
