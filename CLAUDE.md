# CLAUDE.md: Strutvane agent tools (`@strutvane/agent-tools`)

Project memory for Claude Code in this repository. Keep it short, accurate and current.

## Ecosystem memory (shared by every Strutvane repo)

@.claude/ECOSYSTEM.md

## What this repo is

Help for AI coding assistants working on a Strutvane app (Laravel Boost): a generated block in `AGENTS.md` (`node strut add agent-tools`, `node strut agents:sync`) and a local, read-only MCP server over stdio (`node strut agents:mcp`). An **add-on**: depends only on `@strutvane/framework` (peer + dev, `^0.4.0`) through its public subpaths (`/core`, `/contracts`, `/console`, `/devkit`), never on another add-on. Design: `RFC.md` (to be ported to the hub).

## Status

- 0.1 in development on `feat/agent-tools-0.1` (version `0.0.0` + a minor changeset → `0.1.0`). Not on npm. See `NEXT.md` and `RELEASE-READINESS.md`.
- Not yet a target in strutvane-tooling's `manifest.json`: the synced files were copied verbatim from tooling `origin/main`.

## Code map

| Path | What |
|---|---|
| `src/agents-md/*` | The generated block: markers (`block.ts`), renderer from the app's files (`generate.ts`), install/sync decision table (`plan.ts`) |
| `src/installer.ts`, `src/install/mcp-json.ts` | `node strut add agent-tools` (AGENTS.md block, CLAUDE.md, `.mcp.json` entry) and uninstall |
| `src/commands.ts` | `agents:sync` and `agents:mcp` (package.json `strutvane.commands`) |
| `src/activation.ts` | Where the server may run (development `APP_ENV` or `--allow-non-local`) |
| `src/mcp/jsonrpc.ts` | Strict, bounded JSON-RPC over newline-delimited stdio |
| `src/mcp/server.ts` | The MCP server: lifecycle, version negotiation, tools, concurrency/timeout/cancel, **redaction of every result** |
| `src/mcp/start.ts` | Wires the server for one app (known secrets, tools context) |
| `src/mcp/schema.ts`, `src/mcp/tool.ts` | Tool input specs (JSON Schema + strict check from one declaration), tool shape |
| `src/tools/*` | The nine read-only tools |
| `src/project/*` | Reading the app: env files (names, secrets to hide), `resources.json`, facts, `node strut … --json` child runner |
| `src/docs/index-docs.ts` | Offline docs index over installed `@strutvane/*` packages |
| `src/redact.ts`, `src/url-credentials.ts`, `src/paths.ts` | Redactor (known secrets + patterns + keys), linear URL-password scan, path containment |

## Commands

- `npm run ci`: Biome → tsc → Vitest with coverage (90/90/85/90) → tsdown. No Docker, no database: the tests use a fixture app with a fake `strut.js` run as a real child process.

## Gotchas

- **stdout is the protocol.** Nothing but `McpServer`'s single-line messages may go there; diagnostics go to `ctx.log` (stderr), names and codes only.
- **Redact at the boundary.** Every tool result and error message goes through the server's redactor; tools may also redact, but must never rely on being the only layer.
- **No paths from the agent.** Tools take names or index ids, then `resolveInside` / real-path checks. Never join agent input into a path.
- **Deterministic block.** `renderBlock` reads only committed files (`.env.example`, never `.env`), sorted; no clock, no machine paths.
- **Fake secrets in tests** are assembled from pieces (`test/helpers/app.ts`), so no credential-shaped literal reaches the secrets scan.
- The concurrency bound (4 calls) is real: a test that sends many calls at once gets `-32000` for the extra ones.

## Boundaries (non-negotiable)

- Connections used: contracts (types), installer, CLI commands (`strutvane.commands`), and the framework's published outputs (`--json` envelopes, `.strutvane/resources.json`). No provider, hook, route or migration.
