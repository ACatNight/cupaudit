/**
 * Source & Manifest Diff Guards (opt-in via `--check-source`).
 * Orchestrates modular manifest, test-config exclusion, and source-code guards.
 */
import path from "node:path";
import { evaluateManifestDependencies, evaluatePackageTestScripts } from "./guards/manifest.mjs";
import { evaluateTestConfigExclusions } from "./guards/config-exclusions.mjs";
import { evaluateCodeGuards } from "./guards/code.mjs";
import { hasFileIgnoreComment } from "./ignores.mjs";

export function evaluateSourceGuards({ filePath, beforeSource = "", afterSource = "" }) {
  const findings = [];
  if (!afterSource) return findings;
  if (hasFileIgnoreComment(afterSource, filePath)) return findings;

  const base = path.basename(filePath).toLowerCase();
  if (base === "package.json") {
    findings.push(...evaluateManifestDependencies({ filePath, beforeSource, afterSource }));
    findings.push(...evaluatePackageTestScripts({ filePath, beforeSource, afterSource }));
    return findings;
  }
  if (/^requirements.*\.txt$/i.test(base) || base === "go.mod" || base === "cargo.toml") {
    findings.push(...evaluateManifestDependencies({ filePath, beforeSource, afterSource }));
    return findings;
  }

  if (/^(?:vitest|jest)\.config\.[cm]?[jt]s$|^(?:pytest\.ini|pyproject\.toml|setup\.cfg)$/i.test(base)) {
    findings.push(...evaluateTestConfigExclusions({ filePath, beforeSource, afterSource }));
  }

  findings.push(...evaluateCodeGuards({ filePath, beforeSource, afterSource }));
  return findings;
}

// Backwards-compatible alias for v1.0.0 callers
export const evaluateSourceAsyncGuards = evaluateSourceGuards;
