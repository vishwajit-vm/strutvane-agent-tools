/**
 * The installer through the framework's real installer kit (staged, transactional writes):
 * install, re-install (a no-op), every shape of an existing AGENTS.md and .mcp.json, uninstall.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkIdempotent, runInstaller } from '@strutvane/framework/devkit'
import { describe, expect, it } from 'vitest'
import { START_MARKER, wrapBlock } from '../src/agents-md/block.ts'
import { CLAUDE_SOURCE, NEW_FILE_HEADER } from '../src/agents-md/plan.ts'
import { addServer, MCP_SERVER_ENTRY, removeServer } from '../src/install/mcp-json.ts'
import installerDefault, { installer } from '../src/installer.ts'
import { makeApp, SECRET_VALUES } from './helpers/app.ts'

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8')

describe('installer', () => {
  it('writes AGENTS.md, CLAUDE.md and .mcp.json, and nothing else', async () => {
    const root = makeApp()
    const env = read(root, '.env')
    const result = await runInstaller(installer, { projectRoot: root })
    expect(result.committed).toBe(true)
    expect(read(root, 'AGENTS.md').startsWith(NEW_FILE_HEADER)).toBe(true)
    expect(read(root, 'AGENTS.md')).toContain(START_MARKER)
    expect(read(root, 'CLAUDE.md')).toBe(CLAUDE_SOURCE)
    expect(JSON.parse(read(root, '.mcp.json'))).toEqual({
      mcpServers: { strutvane: MCP_SERVER_ENTRY },
    })
    expect(read(root, '.env')).toBe(env)
    for (const secret of SECRET_VALUES) expect(read(root, 'AGENTS.md')).not.toContain(secret)
    expect(installerDefault).toBe(installer)
  })

  it('is idempotent: installing twice changes nothing', async () => {
    const root = makeApp()
    await checkIdempotent(installer, { projectRoot: root })
    const again = await runInstaller(installer, { projectRoot: root })
    expect(again.messages.some((m) => m.message.includes('already has the generated block'))).toBe(
      true,
    )
  })

  it("appends to the installer's AGENTS.md and keeps CLAUDE.md and other MCP servers", async () => {
    const root = makeApp()
    writeFileSync(join(root, 'AGENTS.md'), '# AGENTS.md\r\n\r\nMy rules.\r\n')
    writeFileSync(join(root, 'CLAUDE.md'), '# Mine\n')
    writeFileSync(join(root, '.mcp.json'), '{"mcpServers":{"other":{"command":"x"}},"extra":true}')
    await runInstaller(installer, { projectRoot: root })
    const agents = read(root, 'AGENTS.md')
    expect(agents.startsWith('# AGENTS.md\r\n\r\nMy rules.\r\n\r\n<!--')).toBe(true)
    expect(read(root, 'CLAUDE.md')).toBe('# Mine\n')
    expect(JSON.parse(read(root, '.mcp.json'))).toEqual({
      mcpServers: { other: { command: 'x' }, strutvane: MCP_SERVER_ENTRY },
      extra: true,
    })
  })

  it('leaves broken markers, an unreadable .mcp.json and a changed entry alone, and says so', async () => {
    const root = makeApp()
    writeFileSync(join(root, 'AGENTS.md'), `${START_MARKER}\nmine\n`)
    writeFileSync(join(root, '.mcp.json'), '{ not json')
    const result = await runInstaller(installer, { projectRoot: root })
    expect(read(root, 'AGENTS.md')).toBe(`${START_MARKER}\nmine\n`)
    expect(read(root, '.mcp.json')).toBe('{ not json')
    const warnings = result.messages.filter((m) => m.level === 'warn').map((m) => m.message)
    expect(warnings).toEqual([
      expect.stringContaining('markers are broken'),
      expect.stringContaining('was not changed'),
    ])
  })

  it('uninstalls: removes the block and our entry, keeps the rest', async () => {
    const root = makeApp()
    writeFileSync(join(root, 'AGENTS.md'), '# Mine\n')
    await runInstaller(installer, { projectRoot: root })
    await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    expect(read(root, 'AGENTS.md')).toBe('# Mine\n')
    expect(existsSync(join(root, '.mcp.json'))).toBe(false)
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(true)
    // Uninstalling again (nothing left) is harmless.
    await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    const bare = makeApp()
    await runInstaller(installer, { projectRoot: bare, mode: 'uninstall' })
    expect(existsSync(join(bare, 'AGENTS.md'))).toBe(false)
  })

  it('keeps an entry the developer changed, and other servers', async () => {
    const root = makeApp()
    writeFileSync(
      join(root, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          strutvane: { command: 'node', args: ['strut', 'agents:mcp', '--timeout', '120'] },
        },
      }),
    )
    const result = await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    expect(read(root, '.mcp.json')).toContain('--timeout')
    expect(result.messages.some((m) => m.message.includes('you changed it'))).toBe(true)
    writeFileSync(
      join(root, '.mcp.json'),
      JSON.stringify({ mcpServers: { strutvane: MCP_SERVER_ENTRY, other: {} } }),
    )
    await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    expect(JSON.parse(read(root, '.mcp.json'))).toEqual({ mcpServers: { other: {} } })
  })
})

describe('.mcp.json editing', () => {
  it('handles every shape', () => {
    expect(addServer('{"mcpServers":{"strutvane":{"command":"mine"}}}')).toEqual({
      status: 'present',
      ours: false,
      command: 'mine',
    })
    expect(addServer('{"mcpServers":[]}')).toEqual({ status: 'unreadable' })
    expect(addServer('[]')).toEqual({ status: 'unreadable' })
    expect(addServer('{}')).toMatchObject({ status: 'added' })
    expect(removeServer(undefined)).toEqual({ status: 'absent' })
    expect(removeServer('nope')).toEqual({ status: 'unreadable' })
    expect(removeServer('{"mcpServers":{}}')).toEqual({ status: 'absent' })
    expect(removeServer('{"mcpServers":{"strutvane":"x"}}')).toEqual({ status: 'changed' })
    expect(
      removeServer(JSON.stringify({ mcpServers: { strutvane: { ...MCP_SERVER_ENTRY, env: {} } } })),
    ).toEqual({
      status: 'changed',
    })
    expect(
      removeServer(JSON.stringify({ mcpServers: { strutvane: MCP_SERVER_ENTRY }, x: 1 })),
    ).toMatchObject({
      status: 'removed',
    })
    const polluted = addServer('{"__proto__":{"polluted":true}}')
    expect(polluted.status).toBe('added')
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(wrapBlock('x', '\n')).toContain('x\n')
  })
})
