import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadActiveBrief } from "./brief.mjs";
import { integrationStatus } from "./init.mjs";

export function doctor(cwd) {
  const check = (name, ok, detail) => ({ name, ok, detail });
  const git = (args) => spawnSync("git", args, { cwd, encoding: "utf8", timeout: 3000 }).stdout?.trim();
  const version = git(["--version"]);
  const root = version && git(["rev-parse", "--show-toplevel"]);
  const project = root || cwd;
  const entry = fileURLToPath(new URL("../bin/cupaudit.mjs", import.meta.url));
  let briefStatus;
  try {
    briefStatus = check("Active Brief", true, loadActiveBrief(project)?.task ?? "None");
  } catch (error) {
    briefStatus = check("Active Brief", false, error.message);
  }
  return [
    check("Node.js", Number(process.versions.node.split(".")[0]) >= 18, process.version),
    check("Git / repository", Boolean(root), root ? version + " in " + root : version ? "Outside a Git repository" : "Git unavailable"),
    check("cupaudit entry", fs.existsSync(entry), path.normalize(entry)),
    ...integrationStatus(project),
    briefStatus,
  ];
}
