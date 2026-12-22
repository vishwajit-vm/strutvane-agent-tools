# NEXT: `feat/agent-tools-0.1` (@strutvane/agent-tools 0.1)

## 2026-12-23: brought up to framework 0.5.8 (`latest`)

- **Changed:** dev `@strutvane/framework` 0.4.2 → **0.5.8**; peer, `strutvane.framework` and `strutvane.compat` `^0.4.0` → `^0.4.0 || ^0.5.0`. No type error, test failure or deprecation warning with 0.5.8, so no code change was needed; `^0.4.0` stays because the code is the same that was gated against 0.4.2.
- **`install:<name>` gap resolved upstream:** framework 0.5.0 runs an installed package's installer as `node strut install:agent-tools`. README, `src/installer.ts`'s doc and RFC §9's row now say so (the hub draft RFC-0019 in hub#49 still has the old row; not edited here).
- **Other RFC §9 gaps in 0.5.8:** `redactString` is exported from `@strutvane/framework/log` (not `/core`); not swapped, because `src/redact.ts` also handles known secret values and URL credentials, so it is not a like-for-like swap. `migrationStatus` exported from `/database` takes a connection and a replay, not an app root, so `migration_status` keeps the child process. `JsonEnvelope`, `readAppMetadata`/`appModels`, a route-list API and `strutvane.docs` still don't exist.
- **Secrets scan:** example credentials in TSDoc examples and two tests now carry `// trufflehog:ignore` (the CI secrets scan reads every commit of a PR).
- **Lockfile:** every `resolved` is `https://registry.npmjs.org` (284 entries).
- **Synced files:** identical to strutvane-tooling `origin/main` c7c8497 `canonical/`. tooling `manifest.json` has **no `agent-tools` target yet** (not added here).
- **Gate (2026-12-23, after the marking, branch `feat/agent-tools-0.1-fw058`):** `npm ci`, then `npm run ci` 3× in a row, exit 0 each: **193 passed** every run, coverage 96.6 / 92.52 / 97.4 / 97.56 each run, build OK; `npm audit --omit=dev --audit-level=high` 0 vulnerabilities. (Also 3× green with the same numbers before the marking.)
- **CI on PR #2 found a stale test (fixed):** `agents:sync` with `AGENTS.md` as a symbolic link expected the old code `agents_md_outside`; since the hardening, every link is refused earlier as `agents_md_not_plain` (exit 3). The test only runs where file links can be made (CI's Linux, macOS and Windows; not this laptop's Windows without developer mode), so the local gate never ran it. Test-only fix, pushed at the 03:20 deadline without a fresh local 3× run: GitHub CI is its verification.
- **PR:** opened from the one-commit branch `feat/agent-tools-0.1-fw058` (same tree, parent `main`); the full history stays on `feat/agent-tools-0.1`.
- **Next:** the lead accepts RFC-0019 (hub#49) and sets up the npm trusted publisher; add the tooling target; then merge the PR, set `RELEASE_ENABLED`, then the version PR (never before).

Last updated 2026-12-13 ~05:00 IST by an agent (account A coordinator's sub-agent). Pushed to `origin/feat/agent-tools-0.1`.

## Done

- Scaffold: synced library-profile files copied verbatim from strutvane-tooling `origin/main` (`canonical/`), package.json (peer `^0.4.0`, dev `@strutvane/framework` 0.4.2, `strutvane` block with `commands`, `installer`, `installs`, empty `allowConsole`), lockfile, `.changeset/first-release.md` (minor → 0.1.0), CHANGELOG heading, README, CLAUDE.md.
- `RFC.md`: summary, why, the `AGENTS.md` block rules, the MCP server (hand-rolled protocol and why not the SDK, the read-only decision, where it may run, child processes), threat model, connections, alternatives, open questions, framework gaps.
- Code:
  - `AGENTS.md` block: markers, deterministic renderer from committed files, install/sync decision table; installer (`node strut add agent-tools`: block, `CLAUDE.md`, `.mcp.json`) with uninstall;
  - `agents:sync` (`--check`, `--dry-run`; refuses broken markers and a linked or non-regular AGENTS.md) and `agents:mcp` (development `APP_ENV` only unless `--allow-non-local`, `--json` refused, `--timeout`, stops on Ctrl+C);
  - MCP server: strict bounded JSON-RPC over stdio, revisions 2025-11-25 / 2025-06-18 / 2025-03-26 / 2024-11-05, 4 calls in flight (slots held until the work has exited), per-call timeout, cancel, shutdown, redaction of every result;
  - nine read-only tools (`app_info`, `list_routes`, `list_models`, `describe_model`, `migration_status`, `list_config`, `read_logs`, `search_docs`, `read_doc`);
  - redactor with known secrets (every `.env*` file with both parsers, the process environment, URL passwords, refreshed on change), linear URL-credential scan, path containment with real paths, process-tree kill for child CLIs.
- Two security reviews (`security-reviewer`), every finding fixed with regression tests (`test/hardening.test.ts`). Details went to the coordinator only.
- End-to-end run against a copy of a real app (framework 0.4.2, SQLite): `node strut add agent-tools`, re-install no-op, `agents:sync --check` exit 0, `agents:mcp` refused with `APP_ENV=production`, every tool answered over real stdio, stdout only JSON-RPC, 0 secret values in output. Found that `install:<name>` is not a command in framework 0.4.2 (RFC §9).

## Results (*agent-reported* until the coordinator re-runs them)

- 2026-12-13 ~05:00 IST, on the final code: `npm ci` exit 0, `check-code-rules.mjs` and `check-deps.mjs` OK, then `npm run ci` 3× in a row, exit 0 each: 13 files, **193 tests passed**, no type errors, coverage 96.6 / 92.52 (one run 92.61) / 97.4 / 97.56 (stmts / branches / funcs / lines), build OK.
- Earlier: 153 tests (first cut), 185 tests 3× after the first review's fixes.

## Failures / known limits

- None open in the gate.
- Symlink tests skip their file-link half on Windows without developer mode (junction and hard-link cases still run).
- `install:<name>` (the ecosystem docs' name) is not a framework 0.4.2 command; the README uses `node strut add agent-tools`.
- Docker mode (stdio through `strut.js`'s container forwarder) is not verified (RFC open question 5).

## Next

1. Coordinator: re-run the gate 3×, port `RFC.md` to the hub as the next RFC number, add `agent-tools` as a `library` target in strutvane-tooling `manifest.json` (then `sync.mjs --check` should show no drift), answer the RFC's open questions (MCP 2026-07-28, a read-only DB tool, skills, committing `.mcp.json`, command names).
2. Raise the framework gaps of RFC §9 as framework issues (route list and migration status APIs, read-only query seam, `redactString`, `resources.json` reader/types, `JsonEnvelope`, `strutvane.docs`, `install:<name>`).
3. create-strutvane: its catalogue entry still says `framework ^1.0` / `agents:sync` only; update when this is released.
4. Before release: `RELEASE-READINESS.md` gates R1–R9, `RELEASE_ENABLED` + npm trusted publisher (the lead); merge the feature first, then set the variable, then the version PR (lesson of 2026-12-09).

## How to verify

```bash
cd packages/_work/agent-tools-01   # or the repo after merge
npm ci
npm run ci                          # expect 193 tests passed, coverage ≥ 90/90/85/90, build OK
node .github/scripts/check-code-rules.mjs
node .github/scripts/check-deps.mjs
```
