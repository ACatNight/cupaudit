export function findNewlyAddedLines(beforeSource, afterSource, linePredicate) {
  const counts = new Map();
  for (const line of beforeSource.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (linePredicate(line)) counts.set(trimmed, (counts.get(trimmed) || 0) + 1);
  }
  const added = [];
  afterSource.split(/\r?\n/).forEach((line, index) => {
    if (!linePredicate(line)) return;
    const trimmed = line.trim();
    const count = counts.get(trimmed) || 0;
    if (count > 0) counts.set(trimmed, count - 1);
    else added.push(index + 1);
  });
  return added;
}

export function lineAt(source, offset) {
  return source.slice(0, offset).split("\n").length;
}

// Input has already had comments and literal contents masked.
export function findJsDelimiter(code, start, stops) {
  const closing = { "(": ")", "[": "]", "{": "}" };
  const stack = [];
  for (let index = start; index < code.length; index++) {
    const char = code[index];
    if (stack.length === 0 && stops.includes(char)) return index;
    if (closing[char]) stack.push(closing[char]);
    else if (char === stack.at(-1)) stack.pop();
  }
  return -1;
}

export function diffSites(beforeSites = [], afterSites = []) {
  const counts = new Map();
  for (const site of beforeSites) {
    counts.set(site.signature, (counts.get(site.signature) ?? 0) + 1);
  }
  const added = [];
  for (const site of afterSites) {
    const count = counts.get(site.signature) ?? 0;
    if (count === 0) added.push(site);
    else counts.set(site.signature, count - 1);
  }
  return added;
}

export function extractMatchSites(rawSource, code, regex, { pairNextLine = false, severity = null } = {}) {
  if (!rawSource || !code) return [];
  const rawLines = rawSource.split(/\r?\n/);
  const codeLines = code.split(/\r?\n/);
  const sites = [];
  const flags = regex.flags.includes("g") ? regex.flags : regex.flags + "g";
  const re = new RegExp(regex.source, flags);
  for (const match of code.matchAll(re)) {
    const line = lineAt(code, match.index);
    const curRaw = (rawLines[line - 1] ?? "").trim();
    const curCode = (codeLines[line - 1] ?? "").trim();
    let signature = curRaw.replace(/\s+/g, " ");
    if (pairNextLine) {
      let nextTarget = "";
      for (let i = line; i < rawLines.length; i++) {
        const candidate = rawLines[i].trim();
        if (candidate) {
          nextTarget = candidate.replace(/\s+/g, " ");
          break;
        }
      }
      if (!curCode || /^(?:@|#\[|\/\/|\/\*|#)/.test(curRaw)) {
        signature = `${signature} -> ${nextTarget}`;
      }
    }
    const siteSeverity = severity?.(match);
    sites.push(siteSeverity ? { signature: `${siteSeverity}:${signature}`, line, severity: siteSeverity } : { signature, line });
  }
  return sites;
}
