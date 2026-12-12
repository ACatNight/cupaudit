import { extractGoSnapshot } from "./go.mjs";
import { extractRustSnapshot } from "./rust.mjs";
import { extractJvmSnapshot } from "./jvm.mjs";
import { extractJsSnapshot } from "./js.mjs";
import { extractPythonSnapshot } from "./python.mjs";

export function detectLanguage(filePath) {
  if (/\.py$/i.test(filePath)) return "python";
  if (/\.[cm]?[jt]sx?$/i.test(filePath)) return "js";
  if (/\.go$/i.test(filePath)) return "go";
  if (/\.rs$/i.test(filePath)) return "rust";
  if (/\.java$/i.test(filePath)) return "java";
  if (/\.kt$/i.test(filePath)) return "kotlin";
  return "unknown";
}

export function extractTestSnapshot(rawSource, filePath) {
  const lang = detectLanguage(filePath);
  if (lang === "python") return extractPythonSnapshot(rawSource, filePath);
  if (lang === "js") return extractJsSnapshot(rawSource, filePath);
  if (lang === "go") return extractGoSnapshot(rawSource);
  if (lang === "rust") return extractRustSnapshot(rawSource);
  if (lang === "java" || lang === "kotlin") return extractJvmSnapshot(rawSource, filePath);
  return null;
}
