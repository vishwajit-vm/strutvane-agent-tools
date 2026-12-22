/**
 * `@strutvane/agent-tools/installer`: what `node strut add agent-tools` does to an app (the
 * same installer runs as `node strut install:agent-tools` once the package is installed, from framework
 * 0.5.0; framework 0.4 runs installers through `add` only).
 * Declared in package.json `strutvane.installer`.
 *
 * Install:
 * 1. adds the generated block to `AGENTS.md` (creating the file when there is none; appending to
 *    the installer's or your own file; leaving an existing block alone, so installing twice
 *    changes nothing);
 * 2. writes `CLAUDE.md` with `@AGENTS.md` when there is no `CLAUDE.md` (Claude Code reads it);
 * 3. adds the `strutvane` server to `.mcp.json` (creating it when missing).
 *
 * No provider, route, migration or env key: the package has no runtime footprint. Every step is
 * idempotent and independent of other packages, so the install order never changes the result
 * (ECOSYSTEM rule 3). A file in a shape the installer doesn't recognise is left untouched, with
 * what to do printed instead.
 *
 * Uninstall removes the block and the `.mcp.json` entry, and keeps everything else (your text in
 * `AGENTS.md`, `CLAUDE.md`).
 *
 * @module
 */
import type { DevkitInstallContext, DevkitInstaller } from '@strutvane/framework/devkit'
import { removeBlock } from './agents-md/block.ts'
import { readAgentsMdInput, renderBlock } from './agents-md/generate.ts'
import { AGENTS_FILE, CLAUDE_FILE, CLAUDE_SOURCE, planAgentsMd } from './agents-md/plan.ts'
import { addServer, MCP_JSON_FILE, removeServer } from './install/mcp-json.ts'

/**
 * The installer (see the module docs).
 *
 * @example
 * await runInstaller(installer, { projectRoot: '/srv/shop' })
 */
export const installer: DevkitInstaller = {
  name: '@strutvane/agent-tools',
  description: 'AI coding assistants: AGENTS.md block, CLAUDE.md and the local MCP server entry',
  async install(ctx: DevkitInstallContext): Promise<void> {
    const body = renderBlock(await readAgentsMdInput(ctx.projectRoot))
    const existing = (await ctx.fs.exists(AGENTS_FILE)) ? await ctx.fs.read(AGENTS_FILE) : undefined
    const plan = planAgentsMd(existing, body, 'install')
    switch (plan.action) {
      case 'create':
      case 'append':
      case 'replace':
        await ctx.fs.write(AGENTS_FILE, plan.text, { overwrite: true })
        break
      case 'keep':
      case 'unchanged':
        ctx.log.info(
          `${AGENTS_FILE} already has the generated block; kept. Refresh it with node strut agents:sync.`,
        )
        break
      case 'broken':
        ctx.log.warn(
          `${AGENTS_FILE} was not changed: its strutvane:agent-tools markers are broken (${plan.reason}). Delete both marker lines (and the text between them), then run node strut agents:sync.`,
        )
        break
    }
    if (!(await ctx.fs.exists(CLAUDE_FILE))) await ctx.fs.write(CLAUDE_FILE, CLAUDE_SOURCE)
    const mcp = addServer(
      (await ctx.fs.exists(MCP_JSON_FILE)) ? await ctx.fs.read(MCP_JSON_FILE) : undefined,
    )
    if (mcp.status === 'create' || mcp.status === 'added')
      await ctx.fs.write(MCP_JSON_FILE, mcp.text, { overwrite: true })
    else if (mcp.status === 'present' && !mcp.ours)
      ctx.log.warn(
        `${MCP_JSON_FILE} already has a "strutvane" server, kept as it is. It runs: ${mcp.command}. This package's server is node strut agents:mcp: check the entry before you approve it in your coding agent.`,
      )
    else if (mcp.status === 'unreadable')
      ctx.log.warn(
        `${MCP_JSON_FILE} is not a JSON object with an "mcpServers" object, so it was not changed. Add by hand: "strutvane": { "command": "node", "args": ["strut", "agents:mcp"] } under "mcpServers".`,
      )
    if (mcp.status !== 'unreadable' && (mcp.status !== 'present' || mcp.ours))
      ctx.log.info(
        'Coding agents that read .mcp.json (Claude Code and others) will offer the read-only "strutvane" MCP server (node strut agents:mcp, which runs this project\'s own CLI). It runs only with APP_ENV=local, development, testing or test.',
      )
  },
  async uninstall(ctx: DevkitInstallContext): Promise<void> {
    if (await ctx.fs.exists(AGENTS_FILE)) {
      const text = await ctx.fs.read(AGENTS_FILE)
      const next = removeBlock(text)
      if (next !== text) await ctx.fs.write(AGENTS_FILE, next, { overwrite: true })
    }
    const mcp = removeServer(
      (await ctx.fs.exists(MCP_JSON_FILE)) ? await ctx.fs.read(MCP_JSON_FILE) : undefined,
    )
    if (mcp.status === 'removed') await ctx.fs.write(MCP_JSON_FILE, mcp.text, { overwrite: true })
    else if (mcp.status === 'delete-file') await ctx.fs.remove(MCP_JSON_FILE)
    else if (mcp.status === 'changed')
      ctx.log.info(`Kept the "strutvane" entry in ${MCP_JSON_FILE}: you changed it.`)
    ctx.log.info(`Kept ${CLAUDE_FILE} and your text in ${AGENTS_FILE}.`)
  },
}

export default installer
