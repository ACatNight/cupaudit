#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { collectChangedFiles, repositoryRoot } from "../src/core/git.mjs";
import { formatHtmlReport } from "../src/optional/reporters/html.mjs";
import { formatGithubSummary } from "../src/workflow/reporters/github-summary.mjs";
import { hasRustTests } from "../src/core/adapters/rust.mjs";
import { evaluateFileChange } from "../src/core/analyzer.mjs";
import { evaluateSourceGuards } from "../src/core/source-guard.mjs";
import { applyRuleConfig, loadConfig } from "../src/core/config.mjs";
import { applyIgnores, collectIgnores } from "../src/core/ignores.mjs";
import { evaluateGovernanceGuards } from "../src/optional/governance.mjs";
import { evaluateBriefContract, loadActiveBrief } from "../src/optional/brief.mjs";
import { PKG_VERSION, parseArgs, printHelp } from "../src/workflow/cli/args.mjs";
import { recordHookReceipt } from "../src/workflow/hook-receipt.mjs";
import {
  printCheckOutput,
  runAxiomsCommand,
  runBriefCommand,
  runDoctorCommand,
  runExemptionsCommand,
  runExplainCommand,
  runInitCommand,
} from "../src/workflow/cli/commands.mjs";

async function main() {
  const startedAt = Date.now();
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help) {
    printHelp({ all: Boolean(opts.helpAll || opts.initAll) });
    return;
  }
  const finish = (code) => {
    if (typeof code === "number" && code !== 0) process.exitCode = code;
  };
  if (opts.explain !== null) return finish(runExplainCommand(opts.explain));
  if (opts.command === "axioms") return finish(runAxiomsCommand(opts));
  if (opts.command === "exemptions") return finish(runExemptionsCommand(opts));
  if (opts.command === "brief") return finish(await runBriefCommand(opts));
  if (opts.command === "doctor") return finish(runDoctorCommand(opts));
  if (["init", "uninstall"].includes(opts.command)) return finish(runInitCommand(opts));

  const cwd = repositoryRoot(process.cwd(), { required: true });
  const saveHookReceipt = (payload) => {
    if (!opts.hookMode) return;
    recordHookReceipt(cwd, {
      agent: process.env.CUPAUDIT_HOOK_AGENT || null,
      event: opts.hookEvent || process.env.CUPAUDIT_HOOK_EVENT || "hook",
      ...payload,
    });
  };
  let config;
  let activeBrief;
  try {
    config = loadConfig(cwd);
  } catch (error) {
    console.error("cupaudit: invalid .cupauditrc: " + error.message);
    const blockOnConfig = opts.hookMode && !opts.warnOnly && !process.env.CUPAUDIT_HOOK_EVENT;
    saveHookReceipt({
      completed: false,
      outcome: blockOnConfig ? "blocked" : "error",
      detail: "invalid .cupauditrc: " + error.message,
      elapsedMs: Date.now() - startedAt,
    });
    process.exitCode = blockOnConfig ? 2 : 1;
    return;
  }

  try {
    activeBrief = loadActiveBrief(cwd);
  } catch (error) {
    console.error("cupaudit: " + error.message);
    const blockOnBrief = opts.hookMode && !opts.warnOnly;
    saveHookReceipt({
      completed: false,
      outcome: blockOnBrief ? "blocked" : "error",
      detail: error.message,
      elapsedMs: Date.now() - startedAt,
    });
    process.exitCode = blockOnBrief ? 2 : 1;
    return;
  }

  const { testFiles, sourceFiles, allChangedPaths, notScanned = [] } = collectChangedFiles({
    cwd,
    mode: opts.mode,
    base: opts.base,
    includeSource: opts.checkSource,
    hasInlineTests: (filePath, before, after) =>
      /\.rs$/i.test(filePath) && (hasRustTests(before) || hasRustTests(after)),
  });

  const testFindings = testFiles.flatMap((entry) => evaluateFileChange({ ...entry, allChangedPaths }));
  const sourceFindings = sourceFiles.flatMap((entry) => evaluateSourceGuards(entry));
  const briefFindings = activeBrief
    ? evaluateBriefContract({ cwd, mode: opts.mode, brief: activeBrief, allChangedPaths, testFindings })
    : [];
  const governance = opts.auditGovernance
    ? evaluateGovernanceGuards({ allChangedPaths, testFiles, sourceFiles, strict: opts.strictGovernance })
    : { policyFindings: [], exemptionFindings: [] };

  const dedupedEntries = [...new Map([...sourceFiles, ...testFiles].map((entry) => [entry.filePath, entry])).values()];
  const ignores = dedupedEntries.flatMap(collectIgnores);
  const notScannedFindings = notScanned.map((item) => ({
    rule: "FILE_NOT_SCANNED",
    severity: "warn",
    filePath: item.filePath,
    message: `File was not scanned: exceeds ${(item.maxBytes / (1024 * 1024)).toFixed(0)} MiB untracked file limit (${item.sizeBytes} bytes).`,
  }));
  const uniqueFindings = new Map();
  for (const finding of [...testFindings, ...sourceFindings, ...notScannedFindings, ...governance.exemptionFindings]) {
    const key = JSON.stringify([finding.filePath, finding.rule, finding.line ?? null]);
    const previous = uniqueFindings.get(key);
    if (!previous || (previous.severity !== "error" && finding.severity === "error")) {
      uniqueFindings.set(key, finding);
    }
  }
  const configured = applyRuleConfig([...uniqueFindings.values()], config);
  const allFindings = applyIgnores(configured, ignores).concat(briefFindings, governance.policyFindings);
  const errors = allFindings.filter((f) => f.severity === "error");
  const warnings = allFindings.filter((f) => f.severity === "warn");
  const blocking = errors.length > 0 && !opts.warnOnly;

  const elapsedMs = Date.now() - startedAt;
  const sourceMap = new Map(dedupedEntries.map((entry) => [entry.filePath, entry.afterSource || ""]));

  if (opts.htmlOut) {
    const outPath = path.resolve(process.cwd(), opts.htmlOut);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(
      outPath,
      formatHtmlReport({
        findings: allFindings,
        errors,
        warnings,
        testCount: testFiles.length,
        sourceCount: sourceFiles.length,
        mode: opts.mode,
        warnOnly: Boolean(opts.warnOnly),
        activeBrief,
        sourceMap,
        elapsedMs,
        version: PKG_VERSION,
      }),
      "utf8"
    );
  }

  if (!opts.hookMode && (opts.githubSummary || process.env.GITHUB_STEP_SUMMARY)) {
    const summaryMd = formatGithubSummary({
      findings: allFindings,
      errors,
      warnings,
      testCount: testFiles.length,
      sourceCount: sourceFiles.length,
      mode: opts.mode,
      warnOnly: Boolean(opts.warnOnly),
      elapsedMs,
      version: PKG_VERSION,
    });
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMd + "\n", "utf8");
    } else if (opts.format === "text") {
      console.log(summaryMd);
    }
  }

  if (!(opts.githubSummary && !process.env.GITHUB_STEP_SUMMARY && opts.format === "text")) {
    printCheckOutput({
      opts,
      config,
      activeBrief,
      testFiles,
      sourceFiles,
      dedupedEntries,
      allFindings,
      errors,
      warnings,
      ignores,
      notScanned,
      blocking,
      elapsedMs,
    });
  }

  const hookOutcome = blocking
    ? "blocked"
    : warnings.length > 0 || (opts.warnOnly && errors.length > 0)
      ? "warn"
      : "passed";
  saveHookReceipt({
    completed: true,
    outcome: hookOutcome,
    errors: errors.length,
    warnings: warnings.length,
    checkedTestFiles: testFiles.length,
    checkedSourceFiles: sourceFiles.length,
    elapsedMs,
  });

  if (blocking) process.exitCode = opts.hookMode ? 2 : 1;
}

main().catch((error) => {
  console.error("cupaudit: " + error.message);
  process.exitCode = 1;
});
