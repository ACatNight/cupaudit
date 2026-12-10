# Enterprise Governance & SARIF 2.1.0 Integration

`cupaudit` v1.2.3 adds zero-dependency **OASIS SARIF 2.1.0** reporting and **anti-bypass governance** so security teams can route findings into GitHub Security Tab / SIEMs and enforce reviewable exemptions.

## 1. GitHub Code Scanning (SARIF 2.1.0)

Add `--sarif` (or `--format sarif`) in CI and upload the output with `github/codeql-action/upload-sarif@v3`:

```yaml
name: cupaudit (Enterprise Security Gate)

on:
  pull_request:
    branches: [main]

permissions:
  contents: read
  security-events: write

jobs:
  cupaudit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Run cupaudit and emit SARIF 2.1.0
        id: audit
        continue-on-error: true
        run: |
          npx cupaudit --base origin/${{ github.base_ref }} --check-source --audit-governance --sarif > cupaudit.sarif
      - name: Upload SARIF to GitHub Security Tab
        if: always()
        uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: cupaudit.sarif
          category: cupaudit
      - name: Fail PR on blocking regressions
        if: steps.audit.outcome == 'failure'
        run: exit 1
```

## 2. Anti-Bypass Policy Protection (`CODEOWNERS`)

- `--audit-governance`: Blocks any PR that edits `.cupauditrc*`, `.github/workflows/cupaudit.yml`, `.claude/settings.json`, `.claude/hooks/cupaudit-*.mjs`, `.codex/hooks.json`, `.codex/hooks/cupaudit-*.mjs`, or `.cursor/rules/cupaudit.mdc` (`POLICY_CONFIG_MODIFIED`, cannot be disabled via `.cupauditrc`), and flags newly added inline exemptions (`EXEMPTION_ADDED`).
- `--strict-governance`: Escalates `EXEMPTION_ADDED` to a blocking `error`.

Lock policy files in `.github/CODEOWNERS` and enable **Require review from Code Owners** in GitHub Branch Protection / Rulesets:

```text
/.cupauditrc*                     @your-org/security @your-org/tech-leads
/.cupaudit/                       @your-org/security @your-org/tech-leads
/.github/workflows/cupaudit.yml   @your-org/security @your-org/tech-leads
/.claude/                         @your-org/security @your-org/tech-leads
/.codex/                          @your-org/security @your-org/tech-leads
```

## 3. Repository Exemption Inventory & Hash-Chained Ledger

```bash
# Audit every inline exemption across tracked files with git blame attribution
npx cupaudit exemptions --blame

# Optional: append a SHA-256 hash-chained snapshot to .cupaudit/exemptions.jsonl
npx cupaudit exemptions --blame --write-ledger

# Verify the ledger has not been edited, deleted, or reordered
npx cupaudit exemptions --verify-ledger
```
