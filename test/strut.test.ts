/**
 * Running the app's own CLI in a child process (a real `node` child running a fake `strut.js`):
 * envelopes, noise before them, errors, timeouts, cancellation, output caps, missing files.
 */
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { readEnvelope, runStrut, type Spawn } from '../src/project/strut.ts'
import { makeApp, SECRETS } from './helpers/app.ts'

describe('runStrut', () => {
  it('reads the envelope of a real child process', async () => {
    const root = makeApp()
    let stderr = 0
    const result = await runStrut({
      root,
      args: ['route:list'],
      onStderr: (bytes) => (stderr = bytes),
    })
    expect(result).toMatchObject({ ok: true, exitCode: 0, data: { total: 3 } })
    expect(stderr).toBeGreaterThan(0)
  })

  it('skips log lines printed before the envelope', async () => {
    const result = await runStrut({ root: makeApp({ mode: 'noisy' }), args: ['route:list'] })
    expect(result).toMatchObject({ ok: true, data: { requestHooks: ['auth.serve'] } })
  })

  it('reports an error envelope with the CLI code, message and hint', async () => {
    const result = await runStrut({ root: makeApp({ mode: 'error' }), args: ['migrate:status'] })
    expect(result).toMatchObject({
      ok: false,
      code: 'command_failed',
      cliCode: 'database_unreachable',
      hint: 'Check DB_HOST.',
    })
    // The runner returns the message as it is; the server redacts every result (tools.test.ts).
    if (!result.ok) expect(result.message).toContain(SECRETS.dbPassword)
  })

  it('kills a child that never answers', async () => {
    const started = Date.now()
    const result = await runStrut({
      root: makeApp({ mode: 'hang' }),
      args: ['route:list'],
      timeoutMs: 500,
    })
    expect(result).toMatchObject({ ok: false, code: 'timeout' })
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('cancels on abort, before and during the run', async () => {
    const root = makeApp({ mode: 'hang' })
    const before = new AbortController()
    before.abort()
    expect(await runStrut({ root, args: ['route:list'], signal: before.signal })).toMatchObject({
      code: 'cancelled',
    })
    const during = new AbortController()
    const pending = runStrut({ root, args: ['route:list'], signal: during.signal })
    setTimeout(() => during.abort(), 200)
    expect(await pending).toMatchObject({ ok: false, code: 'cancelled' })
  })

  it('stops a child that prints too much', async () => {
    const result = await runStrut({ root: makeApp({ mode: 'huge' }), args: ['route:list'] })
    expect(result).toMatchObject({ ok: false, code: 'output_too_large' })
  })

  it('reports a crash without an envelope, a missing strut.js and a spawn failure', async () => {
    expect(
      await runStrut({ root: makeApp({ mode: 'garbage' }), args: ['route:list'] }),
    ).toMatchObject({
      ok: false,
      code: 'no_envelope',
      message: expect.stringContaining('139'),
    })
    expect(await runStrut({ root: makeApp({ strut: false }), args: ['route:list'] })).toMatchObject(
      {
        code: 'strut_missing',
      },
    )
    const throwing: Spawn = (() => {
      throw new Error('ENOENT')
    }) as unknown as Spawn
    expect(await runStrut({ root: makeApp(), args: ['x'], spawn: throwing })).toMatchObject({
      code: 'spawn_failed',
    })
    const erroring: Spawn = (() => {
      const child = new EventEmitter() as EventEmitter & {
        kill(): void
        stdout: null
        stderr: null
      }
      child.kill = () => undefined
      setTimeout(() => child.emit('error', new Error('EACCES')), 10)
      return child
    }) as unknown as Spawn
    expect(await runStrut({ root: makeApp(), args: ['x'], spawn: erroring })).toMatchObject({
      code: 'spawn_failed',
    })
    expect(
      await runStrut({ root: makeApp(), args: ['x'], execPath: 'C:/no/such/node.exe' }),
    ).toMatchObject({
      ok: false,
    })
  })

  it('does not wait forever for a child that ignores kill', async () => {
    const stubborn: Spawn = (() => {
      const child = new EventEmitter() as EventEmitter & {
        kill(): void
        stdout: EventEmitter
        stderr: EventEmitter
      }
      child.kill = () => undefined
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      return child
    }) as unknown as Spawn
    const started = Date.now()
    const result = await runStrut({ root: makeApp(), args: ['x'], spawn: stubborn, timeoutMs: 100 })
    expect(result).toMatchObject({ code: 'timeout' })
    expect(Date.now() - started).toBeLessThan(4_000)
  })
})

describe('readEnvelope', () => {
  it('reads the last envelope and its fields', () => {
    expect(readEnvelope('{"schemaVersion":1,"ok":true,"data":{"a":1},"exitCode":0}', 0)).toEqual({
      ok: true,
      data: { a: 1 },
      exitCode: 0,
    })
    expect(readEnvelope('{"schemaVersion":1,"ok":true}', 3)).toEqual({
      ok: true,
      data: null,
      exitCode: 3,
    })
    expect(
      readEnvelope('{"schemaVersion":1,"ok":false,"error":{"code":5,"message":7}}', 1),
    ).toMatchObject({ ok: false, cliCode: 'unknown', message: 'The command failed.' })
    expect(readEnvelope('{"schemaVersion": broken', 1)).toMatchObject({ code: 'no_envelope' })
    expect(readEnvelope('', 1)).toMatchObject({ code: 'no_envelope' })
  })
})
