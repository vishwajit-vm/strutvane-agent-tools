/**
 * The generated `AGENTS.md` block: markers, every case of the plan table (RFC §3), line endings,
 * deterministic output, no values, and names that try to break out of the block.
 */
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  applyBlock,
  END_MARKER,
  eolOf,
  findBlock,
  removeBlock,
  START_MARKER,
  wrapBlock,
} from '../src/agents-md/block.ts'
import {
  type AgentsMdInput,
  MAX_ENV_KEYS,
  MAX_FIELDS,
  MAX_MODELS,
  readAgentsMdInput,
  renderBlock,
  safe,
} from '../src/agents-md/generate.ts'
import { NEW_FILE_HEADER, planAgentsMd } from '../src/agents-md/plan.ts'
import type { ProjectFacts } from '../src/project/facts.ts'
import type { ModelInfo } from '../src/project/resources.ts'
import { makeApp, SECRET_VALUES, tempDir } from './helpers/app.ts'

describe('block markers', () => {
  it('finds one block, reports none or broken', () => {
    const block = wrapBlock('body\n', '\n')
    expect(findBlock('# Mine\n')).toEqual({ status: 'none' })
    expect(findBlock(`a\n${block}b\n`)).toEqual({ status: 'ok', start: 2, end: 2 + block.length })
    expect(findBlock(`${START_MARKER}\nno end`)).toMatchObject({ status: 'broken' })
    expect(findBlock(`${END_MARKER}\n${START_MARKER}\n`)).toMatchObject({
      status: 'broken',
      reason: expect.stringContaining('before'),
    })
    expect(findBlock(`${block}${block}`)).toMatchObject({ status: 'broken' })
    expect(findBlock(`${START_MARKER}\n${END_MARKER}`)).toMatchObject({
      status: 'ok',
      end: START_MARKER.length + 1 + END_MARKER.length,
    })
  })

  it('appends, replaces, keeps line endings and removes cleanly', () => {
    const appended = applyBlock('# Mine', 'one\n')
    expect(appended).toEqual({ status: 'appended', text: `# Mine\n\n${wrapBlock('one\n', '\n')}` })
    expect(applyBlock('', 'one')).toEqual({ status: 'appended', text: wrapBlock('one', '\n') })
    const replaced = applyBlock(
      `${appended.status === 'broken' ? '' : appended.text}tail\n`,
      'two\n',
    )
    expect(replaced).toEqual({
      status: 'replaced',
      text: `# Mine\n\n${wrapBlock('two\n', '\n')}tail\n`,
    })
    if (replaced.status !== 'broken') {
      expect(applyBlock(replaced.text, 'two\n').status).toBe('unchanged')
      expect(removeBlock(replaced.text)).toBe('# Mine\ntail\n')
    }
    const crlf = applyBlock('# Mine\r\n', 'a\nb\n')
    expect(crlf.status !== 'broken' && crlf.text).toBe(
      `# Mine\r\n\r\n${START_MARKER}\r\na\r\nb\r\n${END_MARKER}\r\n`,
    )
    expect(eolOf('x\r\ny')).toBe('\r\n')
    expect(applyBlock(`${START_MARKER}\n`, 'x').status).toBe('broken')
    expect(removeBlock('no block')).toBe('no block')
  })

  it('never touches text outside the markers (property)', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), (before, after, body) => {
        fc.pre(
          !before.includes('strutvane:agent-tools') && !after.includes('strutvane:agent-tools'),
        )
        fc.pre(!body.includes('strutvane:agent-tools'))
        const doc = `${before}\n${wrapBlock('old\n', '\n')}${after}`
        const applied = applyBlock(doc, body)
        if (applied.status === 'broken') return false
        return applied.text.startsWith(`${before}\n`) && applied.text.endsWith(after)
      }),
      { numRuns: 300 },
    )
  })
})

describe('planAgentsMd', () => {
  const body = '## This app (generated)\n'
  it.each([
    ['install', undefined, 'create'],
    ['sync', undefined, 'create'],
    ['install', '# Mine\n', 'append'],
    ['sync', '# Mine\n', 'append'],
    ['install', `# Mine\n\n${wrapBlock('old\n', '\n')}`, 'keep'],
    ['sync', `# Mine\n\n${wrapBlock('old\n', '\n')}`, 'replace'],
    ['sync', `# Mine\n\n${wrapBlock(body, '\n')}`, 'unchanged'],
    ['install', `${START_MARKER}\n`, 'broken'],
    ['sync', `${END_MARKER}\n`, 'broken'],
  ] as const)('%s with %j → %s', (mode, existing, action) => {
    const plan = planAgentsMd(existing, body, mode)
    expect(plan.action).toBe(action)
    if (plan.action === 'create') expect(plan.text.startsWith(NEW_FILE_HEADER)).toBe(true)
  })
})

describe('renderBlock', () => {
  it('describes the fixture app from its files, deterministically and without values', async () => {
    const root = makeApp()
    const text = renderBlock(await readAgentsMdInput(root))
    expect(text).toBe(renderBlock(await readAgentsMdInput(root)))
    expect(text).toContain('## This app (generated)')
    expect(text).toContain('`@strutvane/framework` 0.4.2')
    expect(text).toContain('`@strutvane/agent-tools` ^0.1.0 (not installed) (dev)')
    expect(text).toContain('Database: postgres.')
    expect(text).toContain('`npm run test`, then `npm run typecheck`')
    expect(text).toContain('- `app/policies/`: policies')
    expect(text).not.toContain('`app/jobs/`')
    expect(text).toContain('Migrations: 2 files')
    expect(text).toContain(
      '- `Order` (table `orders`, tenant, soft deletes): `id` uuid, `customer_id` uuid → `customers`',
    )
    expect(text).toContain('relations `customer` (belongsTo `customers`)')
    expect(text).toContain('row-level security')
    expect(text).toContain('`DB_PASSWORD`')
    expect(text).not.toContain('LOCAL_ONLY_TOKEN') // .env only: differs per machine
    for (const secret of SECRET_VALUES) expect(text).not.toContain(secret)
    expect(text).not.toContain(root)
  })

  it('covers empty, missing and broken inputs, and big apps', () => {
    const facts: ProjectFacts = {
      name: null,
      packages: [],
      scripts: [],
      folders: ['database/migrations'],
      configFiles: [],
      policyFiles: [],
      routeFiles: [],
      migrationCount: 1,
      database: null,
      hasStrut: false,
      isApplication: false,
    }
    const base: AgentsMdInput = { facts, resources: { status: 'missing' }, envKeys: [] }
    const empty = renderBlock(base)
    expect(empty).toContain('A Strutvane project:')
    expect(empty).toContain('Migrations: 1 file in')
    expect(empty).toContain('No `.strutvane/resources.json` yet')
    expect(empty).toContain('No `.env.example` keys found.')
    expect(empty).not.toContain('row-level security')
    expect(
      renderBlock({ ...base, resources: { status: 'invalid', reason: 'bad json' } }),
    ).toContain('could not be used: bad?json')
    expect(
      renderBlock({ ...base, resources: { status: 'ok', models: [], internal: [] } }),
    ).toContain('No models yet')
    const model = (i: number): ModelInfo => ({
      name: `M${i}`,
      table: `m${i}`,
      route: null,
      primaryKey: null,
      softDeletes: false,
      timestamps: false,
      tenant: null,
      fields: Array.from({ length: MAX_FIELDS + 2 }, (_, f) => ({
        name: `f${f}`,
        kind: 'string',
        nullable: false,
        required: false,
        unique: false,
        fillable: true,
        hidden: false,
        references: null,
      })),
      relations: [],
    })
    const big = renderBlock({
      ...base,
      resources: {
        status: 'ok',
        models: Array.from({ length: MAX_MODELS + 3 }, (_, i) => model(i)),
        internal: [],
      },
      envKeys: Array.from({ length: MAX_ENV_KEYS + 4 }, (_, i) => `K${i}`),
    })
    expect(big).toContain('…and 3 more (call the MCP tool `list_models`)')
    expect(big).toContain('…2 more')
    expect(big).toContain(', and 4 more.')
    const bare = renderBlock({
      ...base,
      resources: { status: 'ok', models: [{ ...model(0), fields: [] }], internal: [] },
    })
    expect(bare).toContain('no fields')
  })

  it('reduces hostile names to plain characters (no marker or Markdown injection)', () => {
    expect(safe('a`b-->c\n<!-- x')).toBe('a?b--?c???--?x')
    expect(safe('x'.repeat(150))).toHaveLength(101)
    const facts: ProjectFacts = {
      name: `evil\n${END_MARKER}\n# Injected`,
      packages: [],
      scripts: [{ name: 'x`; rm -rf /', command: 'x' }],
      folders: [],
      configFiles: [`${START_MARKER}.ts`],
      policyFiles: [],
      routeFiles: [],
      migrationCount: 0,
      database: null,
      hasStrut: true,
      isApplication: true,
    }
    const text = renderBlock({
      facts,
      resources: { status: 'missing' },
      envKeys: ['`KEY`', '-->'],
    })
    expect(findBlock(wrapBlock(text, '\n'))).toMatchObject({ status: 'ok' })
    expect(text).not.toContain('\n# Injected')
    expect(text).not.toContain('-->')
    expect(text).not.toContain('<!--')
  })

  it('reads an app with no .env.example', async () => {
    const input = await readAgentsMdInput(tempDir())
    expect(input.envKeys).toEqual([])
  })
})
