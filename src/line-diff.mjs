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

export function findTestCaseLine(rawSource, testName, language = "js") {
  const lines = rawSource.split(/\r?\n/);
  const escaped = testName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = language === "python"
    ? new RegExp(`^\\s*(?:async\\s+)?def\\s+${escaped}\\s*\\(`)
    : new RegExp(`\\b(?:it|test)(?:\\.each)?\\s*\\(\\s*[\\"']${escaped}[\\"']`);
  const index = lines.findIndex((line) => pattern.test(line));
  return index < 0 ? undefined : index + 1;
}
