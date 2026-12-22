/**
 * Reading the app: env files (names and secrets to hide), `resources.json`, facts.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  envKeyInfo,
  isSecretKey,
  isValueEnvFile,
  knownSecrets,
  MAX_ENV_FILE_BYTES,
  parseEnv,
  plainEnvValue,
  secretValues,
} from '../src/project/env.ts'
import { installedVersion, readFacts, readPackageJson, readSmall } from '../src/project/facts.ts'
import { isCode, kebabCase, parseResources, readResources } from '../src/project/resources.ts'
import { makeApp, put, SECRET_VALUES, SECRETS, tempDir } from './helpers/app.ts'

describe('parseEnv', () => {
  it('reads dotenv syntax', () => {
    const env = parseEnv(
      [
        '# comment',
        'export A=1',
        ' B = two  # trailing',
        'C="quoted # not a comment"',
        "D='single'",
        'E="multi',
        'line"',
        'F="esc\\"aped\\nline"',
        'G=',
        '=nokey',
        'bad key=1',
        'H="never closed',
        'tail',
      ].join('\r\n'),
    )
    expect(Object.fromEntries(env)).toEqual({
      A: '1',
      B: 'two',
      C: 'quoted # not a comment',
      D: 'single',
      E: 'multi\nline',
      F: 'esc"aped\nline',
      G: '',
      H: 'never closed\ntail',
    })
  })
})

describe('secrets from env files', () => {
  it('collects secret values, URL passwords (raw and decoded), and skips short or plain ones', () => {
    const pw = ['p%40ss', 'word', '99'].join('-')
    const values = secretValues(
      parseEnv(
        [
          'DB_PASSWORD=longenough1', // trufflehog:ignore
          'APP_KEY=abc',
          'APP_NAME=ShopName',
          `DB_URL=${'mysql'}://u:${pw}@h/db`,
          `BAD_URL=${'mysql'}://u:%E0%A4%A@h/db`,
        ].join('\n'),
      ),
    )
    expect(values).toContain('longenough1')
    expect(values).toContain(pw)
    expect(values).toContain(pw.replace('%40', '@'))
    expect(values).not.toContain('abc')
    expect(values).not.toContain('ShopName')
    expect(values).toContain('%E0%A4%A')
    expect(isSecretKey('APP_NAME', 'x')).toBe(false)
    expect(isSecretKey('client_secret')).toBe(true)
  })

  it('reads every value env file at the root, never .env.example', async () => {
    const root = makeApp()
    put(root, '.env.testing', 'TEST_TOKEN=testing-token-value\n')
    put(root, '.env.example', `DB_PASSWORD=example-only-value\n`)
    mkdirSync(join(root, '.env.d'))
    writeFileSync(join(root, '.env.big'), `X_SECRET=${'a'.repeat(MAX_ENV_FILE_BYTES)}\n`)
    const secrets = await knownSecrets(root)
    for (const value of SECRET_VALUES) expect(secrets).toContain(value)
    expect(secrets).toContain('testing-token-value')
    expect(secrets).not.toContain('example-only-value')
    expect(await knownSecrets(join(root, 'missing'), {})).toEqual([])
    expect(isValueEnvFile('.env')).toBe(true)
    expect(isValueEnvFile('.env.example')).toBe(false)
    expect(isValueEnvFile('.envrc')).toBe(false)
  })

  it('lists key names with facts and never values', async () => {
    const root = makeApp()
    const keys = await envKeyInfo(root)
    expect(keys.map((k) => k.name).slice(0, 3)).toEqual(['APP_NAME', 'APP_ENV', 'APP_KEY'])
    expect(keys.find((k) => k.name === 'DB_PASSWORD')).toEqual({
      name: 'DB_PASSWORD',
      documented: true,
      hasLocalValue: true,
      hidden: true,
    })
    expect(keys.find((k) => k.name === 'LOCAL_ONLY_TOKEN')).toMatchObject({ documented: false })
    expect(keys.find((k) => k.name === 'DB_URL')).toMatchObject({ hidden: true })
    expect(JSON.stringify(keys)).not.toContain(SECRETS.dbPassword)
    expect(await plainEnvValue(root, 'DB_CONNECTION')).toBe('postgres')
    expect(await plainEnvValue(root, 'DB_PASSWORD')).toBeUndefined()
    expect(await plainEnvValue(root, 'DB_URL')).toBeUndefined()
    expect(await plainEnvValue(root, 'NOPE')).toBeUndefined()
  })
})

describe('resources.json', () => {
  it('reads models, sorted, with fields and relations', async () => {
    const result = await readResources(makeApp())
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.models.map((m) => m.name)).toEqual(['Customer', 'Order'])
    expect(result.internal).toEqual(['sessions', 'users'])
    const order = result.models[1]
    expect(order?.tenant).toBe('tenant_id')
    expect(order?.fields[1]).toMatchObject({ name: 'customer_id', references: 'customers' })
    expect(order?.fields[2]).toMatchObject({ options: ['open', 'paid'] })
    expect(result.models[0]?.fields[1]).toMatchObject({ maxLength: 255 })
    expect(order?.relations).toEqual([
      { name: 'customer', kind: 'belongsTo', model: 'customers', foreignKey: 'customer_id' },
    ])
  })

  it('reports a missing, unreadable or malformed file without throwing', async () => {
    expect(await readResources(makeApp({ resources: false }))).toEqual({ status: 'missing' })
    const dirInstead = makeApp({ resources: false })
    mkdirSync(join(dirInstead, '.strutvane', 'resources.json'), { recursive: true })
    expect((await readResources(dirInstead)).status).toBe('invalid')
    expect(parseResources('{').status).toBe('invalid')
    expect(parseResources('[]').status).toBe('invalid')
    expect(parseResources('{"version":2,"resources":[]}').status).toBe('invalid')
    const odd = parseResources(
      JSON.stringify({
        version: 1,
        resources: [
          null,
          { model: 'NoTable' },
          {
            model: 'X',
            table: 'xs',
            fields: [null, { kind: 'string' }, { name: 'a' }],
            relations: [{}, 'x'],
          },
          { model: 'x'.repeat(300), table: 't' },
        ],
      }),
    )
    expect(odd).toEqual({
      status: 'ok',
      internal: [],
      models: [
        expect.objectContaining({
          name: 'X',
          fields: [expect.objectContaining({ name: 'a', kind: 'unknown' })],
          relations: [],
        }),
      ],
    })
  })

  it('names files like the framework', () => {
    expect(kebabCase('InvoiceLine')).toBe('invoice-line')
    expect(kebabCase('HTTPRequest')).toBe('http-request')
    expect(kebabCase('order_item')).toBe('order-item')
    expect(isCode(new Error('x'), 'ENOENT')).toBe(false)
  })
})

describe('facts', () => {
  it('reads structure, never data', async () => {
    const root = makeApp()
    const facts = await readFacts(root)
    expect(facts.name).toBe('shop')
    expect(facts.isApplication).toBe(true)
    expect(facts.hasStrut).toBe(true)
    expect(facts.database).toBe('postgres')
    expect(facts.packages).toEqual([
      { name: '@strutvane/agent-tools', range: '^0.1.0', installed: null, dev: true },
      { name: '@strutvane/framework', range: '^0.4.0', installed: '0.4.2', dev: false },
      { name: '@strutvane/ui', range: '^0.4.0', installed: '0.4.1', dev: false },
    ])
    expect(facts.folders).toContain('app/models')
    expect(facts.folders).not.toContain('app/jobs')
    expect(facts.configFiles).toEqual(['app.ts', 'database.ts', 'index.ts'])
    expect(facts.policyFiles).toEqual(['customer.policy.ts'])
    expect(facts.routeFiles).toEqual(['api.ts', 'web.ts'])
    expect(facts.migrationCount).toBe(2)
    expect(facts.scripts.map((s) => s.name)).toEqual(['dev', 'strut', 'test', 'typecheck'])
  })

  it('handles an empty folder, odd drivers and broken package files', async () => {
    const root = tempDir()
    const facts = await readFacts(root)
    expect(facts).toMatchObject({
      name: null,
      packages: [],
      scripts: [],
      database: null,
      hasStrut: false,
    })
    put(root, '.env', 'DB_CONNECTION=oracle\n')
    put(root, 'package.json', '[1]')
    expect((await readFacts(root, { localEnv: true })).database).toBe('other')
    expect((await readFacts(root)).database).toBeNull()
    expect(await readPackageJson(root)).toBeUndefined()
    put(root, 'package.json', '{')
    expect(await readPackageJson(root)).toBeUndefined()
    expect(await installedVersion(root, '@strutvane/../../etc')).toBeNull()
    put(root, 'node_modules/@strutvane/x/package.json', '{')
    expect(await installedVersion(root, '@strutvane/x')).toBeNull()
    put(root, 'node_modules/@strutvane/y/package.json', '{"version":1}')
    expect(await installedVersion(root, '@strutvane/y')).toBeNull()
    expect(await readSmall(join(root, 'package.json'), 0)).toBeUndefined()
  })
})
