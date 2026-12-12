import fs from "node:fs";
import path from "node:path";
import { tryRunGit } from "../core/git.mjs";
import { fileURLToPath } from "node:url";
import { loadActiveBrief } from "../optional/brief.mjs";
import { integrationStatus } from "./init.mjs";
import { formatHookReceiptDetail, readHookReceipt } from "./hook-receipt.mjs";

export function doctor(cwd) {
  const check = (name, ok, detail, extra) => (extra ? { name, ok, detail, ...extra } : { name, ok, detail });
  const git = (args) => tryRunGit(args, cwd, { timeout: 3000 });
  const version = git(["--version"]);
  const root = version && git(["rev-parse", "--show-toplevel"]);
  const project = root || cwd;
  const entry = fileURLToPath(new URL("../../bin/cupaudit.mjs", import.meta.url));
  let briefStatus;
  try {
    briefStatus = check("Active Brief", true, loadActiveBrief(project)?.task ?? "None");
  } catch (error) {
    briefStatus = check("Active Brief", false, error.message);
  }
  const receipt = root ? readHookReceipt(project) : null;
  return [
    check("Node.js", Number(process.versions.node.split(".")[0]) >= 18, process.version),
    check("Git / repository", Boolean(root), root ? version + " in " + root : version ? "Outside a Git repository" : "Git unavailable"),
    check("cupaudit entry", fs.existsSync(entry), path.normalize(entry)),
    ...integrationStatus(project),
    check("Last hook run", Boolean(receipt?.completed), formatHookReceiptDetail(receipt), { receipt }),
    briefStatus,
  ];
}
