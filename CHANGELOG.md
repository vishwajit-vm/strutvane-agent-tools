# @strutvane/agent-tools

## 0.1.3

### Patch Changes

- dfa8824: Accepts @strutvane/framework 0.8: the peer range and `strutvane.compat` add `^0.8.0` (now `^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0`), so the package installs next to framework 0.8.0 and the 0.8 CLI loads it. The lower bound is unchanged.

## 0.1.2

### Patch Changes

- 573030a: Accepts @strutvane/framework 0.7: the peer range and `strutvane.compat` become `^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0`, so the package installs next to framework 0.7.0 and the 0.7 CLI loads it. The lower bound is unchanged.

## 0.1.1

### Patch Changes

- a92e9de: Accepts `@strutvane/framework` 0.6. The peer range and `strutvane.compat` are now `^0.4.0 || ^0.5.0 || ^0.6.0`, so the package installs next to framework 0.6 and the 0.6 CLI loads it (the CLI refuses a package whose compat range does not accept its version). No code change: framework 0.5 keeps working as before.

## 0.1.0

### Minor Changes

- 67dbd55: First release of `@strutvane/agent-tools`, help for AI coding assistants in the spirit of Laravel Boost, for `@strutvane/framework` 0.4 and 0.5. `node strut add agent-tools` adds a generated block to `AGENTS.md` (stack, packages, commands, folders, models, env key names, security rules, built from the app's files), writes `CLAUDE.md` when missing and registers the server in `.mcp.json`; `node strut agents:sync` refreshes the block (`--check` for CI). `node strut agents:mcp` runs a local, read-only MCP server over stdio with nine tools (`app_info`, `list_routes`, `list_models`, `describe_model`, `migration_status`, `list_config`, `read_logs`, `search_docs`, `read_doc`). It runs only in development environments unless `--allow-non-local` is given, never returns `.env` values (every result is redacted), takes no paths from the agent, and bounds message size, concurrency, time and output.
