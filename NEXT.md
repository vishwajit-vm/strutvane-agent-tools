# NEXT: `feat/agent-tools-0.1` (@strutvane/agent-tools 0.1)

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
