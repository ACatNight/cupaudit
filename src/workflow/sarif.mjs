import crypto from "node:crypto";
import { axiomForRule } from "../optional/axioms.mjs";
import { RULE_REGISTRY } from "../core/rules.mjs";
import { PKG_VERSION } from "./version.mjs";

function normalizeUri(filePath) {
  return String(filePath || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

function mapLevel(severity) {
  if (severity === "error") return "error";
  if (severity === "warn") return "warning";
  return "note";
}

function fingerprintFor(finding, uri, sourceMap) {
  let lineText = "";
  if (finding.line && sourceMap?.has(finding.filePath)) {
    const lines = sourceMap.get(finding.filePath).split(/\r?\n/);
    lineText = (lines[finding.line - 1] ?? "").trim();
  }
  const basis = `${finding.rule}\0${uri}\0${lineText || finding.message}`;
  return crypto.createHash("sha256").update(basis).digest("hex").slice(0, 32);
}

export function formatSarif({ findings = [], version = PKG_VERSION, sourceMap = null } = {}) {
  const seenRules = new Map();

  for (const finding of findings) {
    if (seenRules.has(finding.rule)) continue;
    const entry = RULE_REGISTRY[finding.rule] ?? {
      trigger: `Rule ${finding.rule} triggered.`,
      guidance: "Review the flagged diff and address or justify the change.",
      securitySeverity: "5.0",
      tags: ["cupaudit"],
    };
    const { trigger, guidance } = entry;
    const axiom = axiomForRule(finding.rule);
    seenRules.set(finding.rule, {
      id: finding.rule,
      name: finding.rule,
      shortDescription: { text: trigger },
      fullDescription: { text: `${trigger} ${guidance}` },
      help: {
        text: `${trigger}\n${guidance}\nConstraint [${axiom.id}]: ${axiom.constraint}`,
      },
      defaultConfiguration: { level: mapLevel(finding.severity) },
      properties: {
        tags: [...new Set(["cupaudit", ...entry.tags])],
        "security-severity": entry.securitySeverity,
        constraint: axiom.id,
      },
    });
  }

  const results = findings.map((finding) => {
    const uri = normalizeUri(finding.filePath);
    const physicalLocation = {
      artifactLocation: {
        uri,
        uriBaseId: "%SRCROOT%",
      },
    };
    if (Number.isInteger(finding.line) && finding.line > 0) {
      physicalLocation.region = { startLine: finding.line };
    }

    const entry = RULE_REGISTRY[finding.rule] ?? { securitySeverity: "5.0" };
    return {
      ruleId: finding.rule,
      level: mapLevel(finding.severity),
      message: { text: finding.message },
      locations: [{ physicalLocation }],
      partialFingerprints: {
        primaryLocationLineHash: fingerprintFor(finding, uri, sourceMap),
      },
      properties: {
        "security-severity": entry.securitySeverity,
      },
    };
  });

  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "cupaudit",
            version,
            informationUri: "https://github.com/ACatNight/cupaudit",
            rules: [...seenRules.values()],
          },
        },
        results,
        invocations: [{ executionSuccessful: true }],
      },
    ],
  };
}
