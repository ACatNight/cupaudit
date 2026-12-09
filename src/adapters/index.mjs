import { extractJsSnapshot } from "./js.mjs";
import { extractPythonSnapshot } from "./python.mjs";

export function detectLanguage(filePath) {
  if (/\.py$/i.test(filePath)) return "python";
  if (/\.[cm]?[jt]sx?$/i.test(filePath)) return "js";
  return "unknown";
}

export function extractTestSnapshot(rawSource, filePath) {
  const lang = detectLanguage(filePath);
  if (lang === "python") return extractPythonSnapshot(rawSource, filePath);
  if (lang === "js") return extractJsSnapshot(rawSource, filePath);
  return null;
}
