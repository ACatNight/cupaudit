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
