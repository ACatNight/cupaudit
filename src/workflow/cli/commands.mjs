import { repositoryRoot } from "../../core/git.mjs";
import { RULES } from "../../core/rules.mjs";
import { AXIOMS, axiomForRule } from "../../optional/axioms.mjs";
import { runInit, runUninstall } from "../init.mjs";
import { doctor } from "../doctor.mjs";
import { theme } from "../theme.mjs";
import { formatSarif } from "../sarif.mjs";
import { formatHtmlReport } from "../../optional/reporters/html.mjs";
import { formatDoctorReport, formatFindingsReport, formatGithubAnnotations, formatPassSummary } from "./format.mjs";
import {
  scanRepositoryExemptions,
  verifyExemptionLedger,
  writeExemptionLedger,
} from "../../optional/governance.mjs";
import {
  approveProtectedFile,
  clearBrief,
  runInteractiveBrief,
  saveBrief,
} from "../../optional/brief.mjs";
import { PKG_VERSION } from "./args.mjs";

const { YELLOW, GREEN, CYAN, DIM, BOLD, RESET, ok } = theme(process.stdout);

function location(finding) {
  return finding.line ? finding.filePath + ":" + finding.line : finding.filePath;
}

function printAdvisory(findings, warnOnly) {
  const lines = findings.map((f) =>
    "  [WARN] " + location(f) + " (" + f.rule + "): " + f.message
  );
  const context = ["cupaudit advisory" + (warnOnly ? " (--warn-only)" : ""), ...lines].join("\n");
  const hookEventName = process.env.CUPAUDIT_HOOK_EVENT;
  if (hookEventName === "Stop" && (process.env.CUPAUDIT_HOOK_AGENT === "codex" || process.env.CUPAUDIT_STOP_ACTIVE === "1")) {
    console.log(JSON.stringify({ systemMessage: context }));
    return;
  }
  console.log(JSON.stringify({
    hookSpecificOutput: { hookEventName, additionalContext: context },
  }));
}

export function runExplainCommand(ruleId) {
  if (!Object.hasOwn(RULES, ruleId)) {
    console.error("Usage: cupaudit --explain RULE_ID");
    console.error("Available rules: " + Object.keys(RULES).join(", "));
    return 1;
  }
  const [trigger, guidance] = RULES[ruleId];
  const axiom = axiomForRule(ruleId);
  console.log(
    [
      ruleId,
      trigger,
      guidance,
      `Constraint [${axiom.id}]: ${axiom.title} — ${axiom.constraint}`,
      `Rationale: ${axiom.rationale}`,
    ].join("\n")
  );
  return 0;
}

export function runAxiomsCommand(opts) {
  if (opts.json) {
    console.log(JSON.stringify({ version: PKG_VERSION, count: AXIOMS.length, axioms: AXIOMS }, null, 2));
    return;
  }
  console.log(`\n${BOLD}${CYAN}cupaudit Engineering Constraints (${AXIOMS.length})${RESET}\n`);
  for (const axiom of AXIOMS) {
    console.log(`${BOLD}[${axiom.id}]${RESET} ${axiom.title}`);
    console.log(`  Constraint: ${axiom.constraint}`);
    console.log(`  Rationale:  ${axiom.rationale}`);
    if (axiom.rules.length > 0) {
      console.log(`  Rules:      ${DIM}${axiom.rules.join(", ")}${RESET}`);
    }
    console.log("");
  }
}

export function runExemptionsCommand(opts) {
  const cwd = repositoryRoot(process.cwd(), { required: true });
  if (opts.verifyLedger) {
    const result = verifyExemptionLedger(cwd);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.valid) {
      console.log(`${GREEN}${ok} Exemption ledger verified${RESET} ${DIM}(${result.entries} entry/entries, head ${result.headHash.slice(0, 12)})${RESET}`);
    } else {
      console.error(`cupaudit: exemption ledger verification failed: ${result.error}`);
    }
    return result.valid ? 0 : 1;
  }

  const exemptions = scanRepositoryExemptions(cwd, { includeBlame: opts.blame });
  const ledgerResult = opts.writeLedger ? writeExemptionLedger(cwd, exemptions) : null;

  if (opts.json) {
    console.log(JSON.stringify({ count: exemptions.length, exemptions, ...(ledgerResult ? { ledger: ledgerResult } : {}) }, null, 2));
  } else if (exemptions.length === 0) {
    console.log(`${GREEN}${ok} No inline exemptions found in tracked files.${RESET}`);
    if (ledgerResult) {
      console.log(`${DIM}Ledger updated: ${ledgerResult.ledgerPath} (${ledgerResult.total} total entries)${RESET}`);
    }
  } else {
    console.log(`${BOLD}Inline exemptions (${exemptions.length}):${RESET}`);
    for (const item of exemptions) {
      const scope = item.rule !== "*" ? ` [${item.rule}]` : "";
      const blame = item.author ? ` ${DIM}(${item.author}, ${item.commit}, ${item.date})${RESET}` : "";
      const reason = item.reason ? item.reason : "(no reason provided)";
      console.log(`  ${CYAN}${item.filePath}:${item.line}${RESET} ${item.kind}${scope} — ${reason}${blame}`);
    }
    if (ledgerResult) {
      console.log(`\n${GREEN}${ok} Appended ${ledgerResult.written} record(s) to ${ledgerResult.ledgerPath} (${ledgerResult.total} total).${RESET}`);
    }
  }
}

export async function runBriefCommand(opts) {
  const cwd = repositoryRoot();
  if (opts.briefApprove) {
    if (opts.briefClear || opts.mode === "base") throw new Error("Use --approve alone or with --staged");
    console.log("Approved protected test: " + approveProtectedFile(cwd, opts.briefApprove, opts.mode));
    return;
  }
  if (opts.briefClear) {
    const removed = clearBrief(cwd);
    console.log(
      removed
        ? `${GREEN}${ok} Active 3-Minute Brief cleared.${RESET}`
        : `${DIM}No active 3-Minute Brief found.${RESET}`
    );
    return 0;
  }

  const result = !opts.briefHasFlags && process.stdin.isTTY
    ? await runInteractiveBrief({ cwd, initialTask: opts.briefTask })
    : saveBrief({
        cwd,
        task: opts.briefTask || "Untitled task",
        stateOwnership: opts.briefState || undefined,
        failurePath: opts.briefFailure || undefined,
        protectedTests: opts.briefProtect,
        forbiddenChanges: opts.briefForbid,
        maxFiles: opts.briefMaxFiles,
      });

  console.log(`\n${GREEN}${BOLD}${ok} 3-Minute Boundary Brief saved!${RESET}`);
  for (const rel of result.files) {
    console.log(`  ${CYAN}+${RESET} ${rel}`);
  }
  console.log(`\n${BOLD}Paste this prompt into Claude Code / OpenAI Codex:${RESET}\n`);
  console.log(`${DIM}────────────────────────────────────────────────────────${RESET}`);
  console.log(result.prompt);
  console.log(`${DIM}────────────────────────────────────────────────────────${RESET}\n`);
  return 0;
}

export function runDoctorCommand(opts) {
  const report = doctor(process.cwd());
  console.log(
    opts.json
      ? JSON.stringify(report, null, 2)
      : formatDoctorReport(report, process.stdout)
  );
}

export function runInitCommand(opts) {
  const uninstall = opts.command === "uninstall";
  const changed = (uninstall ? runUninstall : runInit)({
    cwd: repositoryRoot(),
    claude: opts.initClaude,
    codex: opts.initCodex,
    github: opts.initGithub,
    cursor: opts.initCursor,
    gitHook: opts.initGitHook,
  });
  console.log(`\n${GREEN}${BOLD}${ok} ${uninstall ? "cupaudit integrations removed." : "cupaudit initialized!"}${RESET}\n`);
  for (const rel of changed) {
    console.log("  " + rel);
  }
  if (opts.initCodex && !uninstall) {
    console.log(
      `\n${YELLOW}${BOLD}Next steps for OpenAI Codex:${RESET}\n` +
      `  1. Config ready: ${CYAN}.codex/hooks.json${RESET} and guard scripts were written.\n` +
      `  2. Trust once: Start ${BOLD}codex${RESET} in this Git repo, run ${BOLD}/hooks${RESET} (or Settings > Hooks), and approve cupaudit.\n` +
      `  3. Verify run: Let Codex edit a file, then run ${BOLD}npx cupaudit doctor${RESET} to confirm ${CYAN}Last hook run${RESET} completed.\n` +
      `  ${DIM}Team tip: Add ACatNight/cupaudit@v1 as a required PR check so teammates without local hooks still get pre-merge feedback.${RESET}`
    );
  }
  return 0;
}

export function printCheckOutput({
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
  notScanned = [],
  blocking,
  elapsedMs,
}) {
  const sourceMap = new Map(dedupedEntries.map((entry) => [entry.filePath, entry.afterSource || ""]));

  if (opts.sarif) {
    console.log(JSON.stringify(formatSarif({ findings: allFindings, version: PKG_VERSION, sourceMap }), null, 2));
  } else if (opts.html) {
    console.log(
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
      })
    );
  } else if (opts.json) {
    console.log(
      JSON.stringify(
        {
          activeBrief: activeBrief ? activeBrief.task : null,
          checkedTestFiles: testFiles.length,
          checkedSourceFiles: sourceFiles.length,
          warnOnly: Boolean(opts.warnOnly),
          errors: errors.length,
          warnings: warnings.length,
          findings: allFindings,
          ignores,
          notScanned,
        },
        null,
        2
      )
    );
  } else if (opts.format === "github") {
    if (allFindings.length > 0) console.log(formatGithubAnnotations(allFindings, opts.warnOnly));
  } else if (allFindings.length === 0) {
    if (!opts.hookMode) {
      console.log(
        formatPassSummary({
          testCount: testFiles.length,
          sourceCount: sourceFiles.length,
          activeBrief,
          elapsedMs,
          mode: opts.mode,
          stream: process.stdout,
        })
      );
    }
  } else if (opts.hookMode && !blocking) {
    if (opts.warnOnly || config.hookWarnings) printAdvisory(allFindings, opts.warnOnly);
  } else {
    const stderr = opts.hookMode && blocking;
    const out = stderr ? console.error : console.log;
    out(
      formatFindingsReport({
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
        stream: stderr ? process.stderr : process.stdout,
        plain: opts.hookMode,
      })
    );
  }

  if (opts.format === "text" && !opts.hookMode && ignores.length > 0) {
    const suppressed = ignores.reduce((total, ignore) => total + ignore.hits, 0);
    console.log("Scoped ignores: " + ignores.length + " directive(s), " + suppressed + " finding(s) suppressed. Use --json for reasons.");
  }
}
