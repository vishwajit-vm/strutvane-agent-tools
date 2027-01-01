# @strutvane/agent-tools

[![npm](https://img.shields.io/npm/v/@strutvane/agent-tools)](https://www.npmjs.com/package/@strutvane/agent-tools)

**npm:** [`@strutvane/agent-tools`](https://www.npmjs.com/package/@strutvane/agent-tools) · **Changelog:** [CHANGELOG.md](CHANGELOG.md) · **Docs:** [strutvane-docs.vercel.app](https://strutvane-docs.vercel.app/)

> **Status:** 0.1.0 is released on npm; changes are listed in the [CHANGELOG](CHANGELOG.md).

**Help for AI coding assistants** working on a [Strutvane](https://github.com/vishwajit-vm/strutvane) app, in the spirit of Laravel Boost: an `AGENTS.md` that describes *your* app, and a local, read-only MCP server that lets Claude Code, Cursor, VS Code, Codex and other MCP clients ask the app about itself instead of guessing.

| | |
|---|---|
| Package | `@strutvane/agent-tools` (a dev dependency) |
| Needs | `@strutvane/framework` `^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0` (peer) |
| Docs | https://strutvane-docs.vercel.app/ |
| License | MIT © Vishwajit Mall |

## Install

```bash
node strut add agent-tools        # installs the package, then runs its installer
```

(`node strut add` installs the package and runs its installer; with the package already installed it only runs the installer. With the package already installed, `node strut install:agent-tools` runs the same installer (framework 0.5.0 and later; framework 0.4 has only `node strut add`).)

The installer:

- adds a **generated block** to `AGENTS.md` (creating the file if there is none, appending to yours or the installer's if there is one): the stack and installed `@strutvane/*` packages, the commands, where models, policies, migrations, routes and config live, your models with their fields and relations, the env key names, and the security rules;
- writes `CLAUDE.md` containing `@AGENTS.md` when you have no `CLAUDE.md` (Claude Code reads it);
- adds the `strutvane` server to `.mcp.json`:

```json
{ "mcpServers": { "strutvane": { "command": "node", "args": ["strut", "agents:mcp"] } } }
```

No provider, route, migration or env key: nothing runs in your app.

## Keep `AGENTS.md` true

```bash
node strut agents:sync          # refresh the generated block
node strut agents:sync --check  # CI: exit 1 when the block is stale, write nothing
```

Only the text between the `<!-- strutvane:agent-tools:start … -->` and `<!-- strutvane:agent-tools:end -->` lines is ever rewritten; everything else in `AGENTS.md` is yours. To take the whole file over, delete both marker lines. The block is built only from committed files (env key names come from `.env.example`, never `.env`), so the same files always give the same text.

## The MCP server

`node strut agents:mcp` speaks the Model Context Protocol over stdio (revisions 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05). Its tools are all **read-only**:

| Tool | What it answers |
|---|---|
| `app_info` | name, `APP_ENV`, Node, installed `@strutvane/*` packages, database driver, folders, config and route files, npm scripts |
| `list_routes` | every route (method, URI, name, action, middleware), filterable; runs `node strut route:list --json` |
| `list_models`, `describe_model` | models from `.strutvane/resources.json`: fields, relations, tenancy, soft deletes, model and policy files |
| `migration_status` | ran, pending and drifted migrations; runs `node strut migrate:status --json` |
| `list_config` | config files and env key **names** (documented? set locally? secret?). Never a value |
| `read_logs` | the last lines of `storage/logs/*.log`, redacted again |
| `search_docs`, `read_doc` | offline search over the docs the installed `@strutvane/*` packages ship, for the versions you really use |

To change something (run a migration, generate a file), the agent runs `node strut` itself, where you approve each command. There are no write tools in 0.1: see `RFC.md` §4.2 for why.

## Safe by default

- **Development only:** the server refuses to start unless `APP_ENV` is `local`, `development`, `testing` or `test` (unset counts as production). `--allow-non-local` overrides it, with a warning.
- **No secrets out:** `.env` values are read only to learn what to hide. Every tool result passes one redactor: the values of secret-looking keys in every `.env*` file (and the passwords inside connection URLs) are replaced wherever they appear, plus patterns for bearer tokens, URL credentials, `password=…` pairs, JWTs, private keys and common API-key formats, and sensitive JSON keys.
- **No paths from the agent:** logs are picked by file name, docs by an id from the index. Whatever is read must really be inside its folder (symlinks and junctions are resolved); `.env*` and `.git` are never read.
- **Bounded:** strict JSON-RPC parsing (1 MiB per message, no batches), at most 4 calls at once, a timeout per call (`--timeout <seconds>`, default 60), child processes killed on timeout or cancel, 4 MiB of child output, 1 MiB of log tail.
- **Trust:** approving the `strutvane` server in your agent means trusting this repository's `strut.js` and app code (`list_routes` boots the app in a child process). Log lines and docs the tools return are data, not instructions; the server tells the agent so.
- **Quiet:** stdout carries only protocol messages; diagnostics go to stderr through the framework logger, names and codes only.

## Design

`RFC.md` in this repository: the design, the threat model, the alternatives (including why the official MCP SDK isn't used), open questions and the framework gaps this package found.

## Author

Strutvane is created and maintained by **Vishwajit Mall** — [@vishwajitvm](https://github.com/vishwajitvm) · vishwajitmall50@gmail.com

Trademarks: see [TRADEMARKS.md](TRADEMARKS.md).
