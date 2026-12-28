# @strutvane/agent-tools

## 0.1.0

### Minor Changes

- 67dbd55: First release of `@strutvane/agent-tools`, help for AI coding assistants in the spirit of Laravel Boost, for `@strutvane/framework` 0.4 and 0.5. `node strut add agent-tools` adds a generated block to `AGENTS.md` (stack, packages, commands, folders, models, env key names, security rules, built from the app's files), writes `CLAUDE.md` when missing and registers the server in `.mcp.json`; `node strut agents:sync` refreshes the block (`--check` for CI). `node strut agents:mcp` runs a local, read-only MCP server over stdio with nine tools (`app_info`, `list_routes`, `list_models`, `describe_model`, `migration_status`, `list_config`, `read_logs`, `search_docs`, `read_doc`). It runs only in development environments unless `--allow-non-local` is given, never returns `.env` values (every result is redacted), takes no paths from the agent, and bounds message size, concurrency, time and output.
