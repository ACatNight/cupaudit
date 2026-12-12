#!/usr/bin/env node
/**
 * bench-oss-repos.mjs
 * Zero-dependency benchmark & false-positive audit harness for cupaudit.
 *
 * Scans up to 50 real open-source repositories (JS/TS, Python, Go, Rust, Java/Kotlin)
 * using shallow blobless clones (--depth + --filter=blob:none), runs cupaudit across
 * recent commit history, and outputs:
 *   1. bench-report.md   — Latency (p50/p95/max), rule hit counts, top noisy rules
 *   2. bench-review.csv  — Sampled findings for human TP/FP labeling (Google Tricorder 5%/10% gate)
 *   3. bench-raw.json    — Full structured run data
 *
 * Usage:
 *   node bench-oss-repos.mjs [options]
 *
 * Options:
 *   --cupaudit <path>   Path to cupaudit bin/cupaudit.mjs (default: ./bin/cupaudit.mjs or npx cupaudit)
 *   --commits <N>       Commit window per repo: HEAD~N..HEAD (default: 20)
 *   --limit <N>         Only run first N repos (default: 50; use 5 for a quick smoke test)
 *   --tier <1|2|all>    Filter by Tier 1 (JS/TS/Py) or Tier 2 (Go/Rust/Java/Kt) (default: all)
 *   --out <dir>         Output directory (default: ./bench-out)
 *   --workdir <dir>     Temp clone directory (default: OS tmpdir/cupaudit-bench)
 *   --keep-clones       Keep this run's clones for review
 *   --full-blobs        Fetch blobs during clone to avoid on-demand fetches during audit
 *   --no-check-source   Scan test files only (source checks are on by default)
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const REPOS = [
  // --- Tier 1: JavaScript / TypeScript (20 repos) ---
  { slug: "vitest-dev/vitest", lang: "ts", tier: 1 },
  { slug: "vitejs/vite", lang: "ts", tier: 1 },
  { slug: "honojs/hono", lang: "ts", tier: 1 },
  { slug: "colinhacks/zod", lang: "ts", tier: 1 },
  { slug: "trpc/trpc", lang: "ts", tier: 1 },
  { slug: "drizzle-team/drizzle-orm", lang: "ts", tier: 1 },
  { slug: "fastify/fastify", lang: "js", tier: 1 },
  { slug: "expressjs/express", lang: "js", tier: 1 },
  { slug: "sindresorhus/ky", lang: "ts", tier: 1 },
  { slug: "sindresorhus/execa", lang: "js", tier: 1 },
  { slug: "unjs/nitro", lang: "ts", tier: 1 },
  { slug: "unjs/ofetch", lang: "ts", tier: 1 },
  { slug: "TanStack/query", lang: "ts", tier: 1 },
  { slug: "pmndrs/zustand", lang: "ts", tier: 1 },
  { slug: "shadcn-ui/ui", lang: "ts", tier: 1 },
  { slug: "yamadashy/repomix", lang: "ts", tier: 1 },
  { slug: "webpro-nl/knip", lang: "ts", tier: 1 },
  { slug: "chalk/chalk", lang: "js", tier: 1 },
  { slug: "yargs/yargs", lang: "ts", tier: 1 },
  { slug: "date-fns/date-fns", lang: "ts", tier: 1 },

  // --- Tier 1: Python (12 repos) ---
  { slug: "fastapi/fastapi", lang: "py", tier: 1 },
  { slug: "pydantic/pydantic", lang: "py", tier: 1 },
  { slug: "encode/httpx", lang: "py", tier: 1 },
  { slug: "psf/requests", lang: "py", tier: 1 },
  { slug: "pallets/flask", lang: "py", tier: 1 },
  { slug: "pallets/click", lang: "py", tier: 1 },
  { slug: "Textualize/rich", lang: "py", tier: 1 },
  { slug: "pytest-dev/pytest", lang: "py", tier: 1 },
  { slug: "tiangolo/typer", lang: "py", tier: 1 },
  { slug: "sqlalchemy/sqlalchemy", lang: "py", tier: 1 },
  { slug: "astral-sh/ruff", lang: "py", tier: 1 },
  { slug: "celery/celery", lang: "py", tier: 1 },

  // --- Tier 2: Go (6 repos) ---
  { slug: "gin-gonic/gin", lang: "go", tier: 2 },
  { slug: "gofiber/fiber", lang: "go", tier: 2 },
  { slug: "spf13/cobra", lang: "go", tier: 2 },
  { slug: "cli/cli", lang: "go", tier: 2 },
  { slug: "charmbracelet/bubbletea", lang: "go", tier: 2 },
  { slug: "stretchr/testify", lang: "go", tier: 2 },

  // --- Tier 2: Rust (6 repos) ---
  { slug: "BurntSushi/ripgrep", lang: "rs", tier: 2 },
  { slug: "sharkdp/fd", lang: "rs", tier: 2 },
  { slug: "sharkdp/bat", lang: "rs", tier: 2 },
  { slug: "tokio-rs/axum", lang: "rs", tier: 2 },
  { slug: "clap-rs/clap", lang: "rs", tier: 2 },
  { slug: "serde-rs/serde", lang: "rs", tier: 2 },

  // --- Tier 2: Java / Kotlin (6 repos) ---
  { slug: "google/gson", lang: "java", tier: 2 },
  { slug: "square/okhttp", lang: "kt", tier: 2 },
  { slug: "square/retrofit", lang: "java", tier: 2 },
  { slug: "junit-team/junit5", lang: "java", tier: 2 },
  { slug: "ktorio/ktor", lang: "kt", tier: 2 },
  { slug: "InsertKoinIO/koin", lang: "kt", tier: 2 },
];

function parseCli(argv) {
  const opts = {
    cupaudit: fs.existsSync(path.resolve("bin/cupaudit.mjs"))
      ? path.resolve("bin/cupaudit.mjs")
      : null,
    commits: 20,
    limit: REPOS.length,
    tier: "all",
    outDir: path.resolve("bench-out"),
    workDir: path.join(os.tmpdir(), "cupaudit-oss-bench"),
    keepClones: false,
    fullBlobs: false,
    checkSource: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--cupaudit" && argv[i + 1]) opts.cupaudit = path.resolve(argv[++i]);
    else if (a === "--commits" && argv[i + 1]) opts.commits = Math.max(1, Number(argv[++i]) || 20);
    else if (a === "--limit" && argv[i + 1]) opts.limit = Math.max(1, Number(argv[++i]) || 50);
    else if (a === "--tier" && argv[i + 1]) opts.tier = argv[++i];
    else if (a === "--out" && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (a === "--workdir" && argv[i + 1]) opts.workDir = path.resolve(argv[++i]);
    else if (a === "--keep-clones") opts.keepClones = true;
    else if (a === "--full-blobs") opts.fullBlobs = true;
    else if (a === "--no-check-source") opts.checkSource = false;
  }
  return opts;
}

function run(cmd, args, cwd, timeoutMs = 120_000) {
  const start = performance.now();
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error ? res.error.message : null,
    elapsedMs: Math.round(performance.now() - start),
  };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function csvEscape(v) {
  const s = String(v ?? "").replace(/\r?\n/g, " ");
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function main() {
  const opts = parseCli(process.argv.slice(2));
  fs.mkdirSync(opts.outDir, { recursive: true });
  fs.mkdirSync(opts.workDir, { recursive: true });
  const runDir = fs.mkdtempSync(path.join(fs.realpathSync(opts.workDir), "run-"));

  const targets = REPOS.filter((r) => opts.tier === "all" || String(r.tier) === opts.tier).slice(
    0,
    opts.limit
  );

  console.log(
    `[bench] Scanning ${targets.length} OSS repos (window: HEAD~${opts.commits}..HEAD, checkSource: ${opts.checkSource})`
  );

  const results = [];
  const ruleStats = new Map();
  const allFindings = [];

  for (let i = 0; i < targets.length; i++) {
    const repo = targets[i];
    const dirName = repo.slug.replace("/", "__");
    const repoDir = path.join(runDir, dirName);
    const label = `[${i + 1}/${targets.length}] ${repo.slug}`;

    try {
      const clone = run(
        "git",
        [
          "clone",
          "--quiet",
          "--no-checkout",
          ...(opts.fullBlobs ? [] : ["--filter=blob:none"]),
          `--depth=${opts.commits + 2}`,
          `https://github.com/${repo.slug}.git`,
          repoDir,
        ],
        runDir,
        90_000
      );
      if (clone.status !== 0) {
        console.log(label + " -> CLONE FAILED (" + (clone.error ?? clone.stderr.trim()).slice(0, 160) + ")");
        results.push({ ...repo, ok: false, stage: "clone", error: clone.error ?? clone.stderr.trim() });
        continue;
      }

      // Determine actual available commit depth
      const revCount = run("git", ["rev-list", "--first-parent", "--count", "HEAD"], repoDir, 10_000);
      const available = Math.max(1, Number(revCount.stdout.trim()) || 1);
      const span = Math.min(opts.commits, available - 1);
      if (span < 1) {
        results.push({ ...repo, ok: false, stage: "history", error: revCount.error ?? (revCount.stderr.trim() || "Fewer than two commits") });
        console.log(`${label} -> SKIPPED (<2 commits)`);
        continue;
      }

      const baseRef = `HEAD~${span}`;
      const auditArgs = ["--base", baseRef, "--json", "--warn-only"];
      const revisions = run("git", ["rev-parse", baseRef, "HEAD"], repoDir, 10_000);
      const [base, head] = revisions.stdout.trim().split(/\r?\n/);
      if (opts.checkSource) auditArgs.push("--check-source");

      const audit = opts.cupaudit
        ? run(process.execPath, [opts.cupaudit, ...auditArgs], repoDir, 60_000)
        : run("npx", ["-y", "cupaudit", ...auditArgs], repoDir, 60_000);

      let parsed = null;
      try {
        if (audit.status !== 0) throw new Error("Audit failed");
        parsed = JSON.parse(audit.stdout);
      } catch {
        console.log(`${label} -> PARSE FAILED (exit=${audit.status}, ${audit.elapsedMs}ms)`);
        results.push({
          ...repo,
          ok: false,
          stage: "audit",
          exit: audit.status,
          elapsedMs: audit.elapsedMs,
          error: audit.error ?? audit.stderr.trim().slice(0, 300),
        });
        continue;
      }

      const findings = Array.isArray(parsed.findings) ? parsed.findings : [];
      for (const f of findings) {
        const cur = ruleStats.get(f.rule) || { rule: f.rule, count: 0, errors: 0, warnings: 0, repos: new Set() };
        cur.count += 1;
        if (f.severity === "error") cur.errors += 1;
        else cur.warnings += 1;
        cur.repos.add(repo.slug);
        ruleStats.set(f.rule, cur);

        allFindings.push({
          repo: repo.slug,
          lang: repo.lang,
          tier: repo.tier,
          severity: f.severity,
          rule: f.rule,
          filePath: f.filePath,
          line: f.line || "",
          message: f.message,
          label_TP_or_FP: "",
          notes: "",
        });
      }

      console.log(
        `${label} -> ${audit.elapsedMs}ms | files=${(parsed.checkedTestFiles || 0) + (parsed.checkedSourceFiles || 0)} | errors=${parsed.errors || 0} warnings=${parsed.warnings || 0}`
      );

      results.push({
        ...repo,
        ok: true,
        commitsScanned: span,
        base,
        head,
        elapsedMs: audit.elapsedMs,
        checkedTestFiles: parsed.checkedTestFiles || 0,
        checkedSourceFiles: parsed.checkedSourceFiles || 0,
        errors: parsed.errors || 0,
        warnings: parsed.warnings || 0,
        findingCount: findings.length,
      });
    } finally {
      if (!opts.keepClones) {
        try {
          fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        } catch (error) {
          console.warn("[bench] Could not remove " + repoDir + ": " + error.message);
        }
      }
    }
  }
  if (opts.keepClones) console.log("[bench] Clones retained in " + runDir);
  else if (fs.readdirSync(runDir).length === 0) fs.rmdirSync(runDir);

  // Compute summary metrics
  const okRuns = results.filter((r) => r.ok);
  const latencies = okRuns.map((r) => r.elapsedMs).sort((a, b) => a - b);
  const sortedRules = [...ruleStats.values()]
    .map(({ repos, ...stats }) => ({ ...stats, repos: [...repos], repoCount: repos.size }))
    .sort((a, b) => b.count - a.count);

  const md = [
    `# cupaudit Real-World OSS Benchmark Report`,
    ``,
    `- **Repos attempted**: ${targets.length} (succeeded: ${okRuns.length}, failed: ${results.length - okRuns.length})`,
    `- **Commit window**: \`HEAD~${opts.commits}..HEAD\` (\`--check-source=${opts.checkSource}\`)`,
    `- **Latency**: p50 = **${percentile(latencies, 50)}ms**, p95 = **${percentile(latencies, 95)}ms**, max = **${latencies[latencies.length - 1] || 0}ms**`,
    `- **Total findings**: ${allFindings.length} (errors: ${okRuns.reduce((s, r) => s + r.errors, 0)}, warnings: ${okRuns.reduce((s, r) => s + r.warnings, 0)})`,
    ``,
    `## Rule Hit Breakdown (Audit Top Noisy Rules First)`,
    ``,
    `| Rule | Total Hits | Errors | Warnings | Repos Affected |`,
    `| --- | ---: | ---: | ---: | ---: |`,
    ...sortedRules.map(
      (r) => `| \`${r.rule}\` | ${r.count} | ${r.errors} | ${r.warnings} | ${r.repoCount} |`
    ),
    ``,
    `## Per-Repo Results`,
    ``,
    `| Repo | Lang | Tier | Latency (ms) | Test Files | Source Files | Errors | Warnings |`,
    `| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |`,
    ...okRuns.map(
      (r) =>
        `| ${r.slug} | ${r.lang} | T${r.tier} | ${r.elapsedMs} | ${r.checkedTestFiles} | ${r.checkedSourceFiles} | ${r.errors} | ${r.warnings} |`
    ),
    ``,
    `## How to Compute Effective False-Positive Rate (Google Tricorder Gate)`,
    `1. Open \`bench-review.csv\` and label \`label_TP_or_FP\` as \`TP\` (actionable) or \`FP\` (false positive / noise).`,
    `2. Target: **< 5% FP** for default-blocking rules; any rule **> 10% FP** should be demoted to \`warn\` or tightened.`,
    ``,
  ].join("\n");

  const csvHeader = [
    "repo",
    "lang",
    "tier",
    "severity",
    "rule",
    "filePath",
    "line",
    "message",
    "label_TP_or_FP",
    "notes",
  ].join(",");
  const csvRows = allFindings.map((f) =>
    [f.repo, f.lang, f.tier, f.severity, f.rule, f.filePath, f.line, f.message, "", ""]
      .map(csvEscape)
      .join(",")
  );

  fs.writeFileSync(path.join(opts.outDir, "bench-report.md"), md, "utf8");
  fs.writeFileSync(path.join(opts.outDir, "bench-review.csv"), [csvHeader, ...csvRows].join("\n"), "utf8");
  fs.writeFileSync(
    path.join(opts.outDir, "bench-raw.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), opts, results, ruleStats: sortedRules, findings: allFindings }, null, 2),
    "utf8"
  );
  if (okRuns.length !== targets.length || targets.length === 0) process.exitCode = 1;

  console.log(`\n[bench] Done! Reports written to ${opts.outDir}`);
}

main();
