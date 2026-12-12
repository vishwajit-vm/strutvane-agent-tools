# NEXT: `feat/agent-tools-0.1` (@strutvane/agent-tools 0.1)

Last updated 2026-12-13 ~04:20 IST by an agent (account A coordinator's sub-agent).

## Done

- Scaffold: synced library-profile files copied verbatim from strutvane-tooling `origin/main` (`canonical/`), package.json (peer `^0.4.0`, dev `@strutvane/framework` 0.4.2, `strutvane` block with `commands`, `installer`, `installs`, empty `allowConsole`), lockfile, `.changeset/first-release.md` (minor → 0.1.0), CHANGELOG heading, README, CLAUDE.md.
- `RFC.md`: summary, why, the `AGENTS.md` block rules, the MCP server (hand-rolled protocol and why not the SDK, read-only decision, where it may run, child processes), threat model, connections, alternatives, open questions, framework gaps.
- Code:
  - `AGENTS.md` block: markers, deterministic renderer from the app's files, install/sync decision table; installer (block, `CLAUDE.md`, `.mcp.json`) with uninstall;
  - `agents:sync` (`--check`, `--dry-run`, broken markers refused, symlinked AGENTS.md out of the app refused) and `agents:mcp` (development `APP_ENV` only unless `--allow-non-local`, `--json` refused, `--timeout`);
  - MCP server: strict bounded JSON-RPC over stdio, versions 2025-11-25 / 2025-06-18 / 2025-03-26 / 2024-11-05, 4 calls in flight, per-call timeout, cancel, shutdown, redaction of every result;
  - nine read-only tools (`app_info`, `list_routes`, `list_models`, `describe_model`, `migration_status`, `list_config`, `read_logs`, `search_docs`, `read_doc`);
  - redactor with known secrets from every `.env*` file, path containment with real paths.
- Tests: 12 files, attack-style (secret leakage end to end, traversal and links, production refusal), fuzzed JSON-RPC reader, splitter and server, type-level tests.

## Results (*agent-reported* until the coordinator re-runs them)

- 2026-12-13 ~04:15 IST: `npm run ci` exit 0: 12 files, 153 tests passed, no type errors, coverage 97.24 / 92.61 / 98.68 / 98.33 (stmts / branches / funcs / lines), build OK. `check-code-rules.mjs` and `check-deps.mjs` OK. One run so far.

## Failures / known limits

- None open in the gate.
- Not yet run against a real app's `node strut` (plugin command loading, real `route:list --json`): next step.
- Symlink tests skip their file-link half on Windows without developer mode (junction cases still run).

## Next

1. End-to-end smoke against a real app with the published framework 0.4.2 (`node strut agents:mcp`, `agents:sync`, `install:agent-tools`).
2. Security review (`security-reviewer`) of the diff; fix findings with whole-class tests; gate 3×.
3. Coordinator: re-run the gate 3×, port `RFC.md` to the hub as the next RFC number, add `agent-tools` as a `library` target in strutvane-tooling `manifest.json`, answer the RFC's open questions.
4. Before release: `RELEASE-READINESS.md` gates R1–R9, `RELEASE_ENABLED` + npm trusted publisher (the lead); merge the feature first, then set the variable, then the version PR (lesson of 2026-12-09).

## How to verify

```bash
cd packages/_work/agent-tools-01   # or the repo after merge
npm ci
npm run ci                          # expect 153+ tests passed, coverage ≥ 90/90/85/90, build OK
node .github/scripts/check-code-rules.mjs
node .github/scripts/check-deps.mjs
```
