/**
 * Type-level tests: misuse of the public API fails to compile.
 */
import { describe, expectTypeOf, it } from 'vitest'
import type {
  AgentsMdPlan,
  InputSpec,
  StrutResult,
  ToolArgs,
  ToolDefinition,
} from '../src/index.ts'
import { createRedactor, ToolError } from '../src/index.ts'

describe('public types', () => {
  it('tools answer with an object and take flat checked arguments', () => {
    const ok: ToolDefinition = {
      name: 'x',
      title: 'X',
      description: 'd',
      input: { properties: {} },
      run: async () => ({ a: 1 }),
    }
    expectTypeOf(ok.run).returns.resolves.toEqualTypeOf<Record<string, unknown>>()
    expectTypeOf<ToolArgs[string]>().toEqualTypeOf<string | number | boolean>()
    // @ts-expect-error: a tool must answer with an object, not a string
    const notObject: ToolDefinition = { ...ok, run: async () => 'text' }
    expectTypeOf(notObject).not.toBeAny()
  })

  it('input specs need a description and bounds', () => {
    // @ts-expect-error: a string property without maxLength
    const unbounded: InputSpec = { properties: { q: { type: 'string', description: 'q' } } }
    expectTypeOf(unbounded).not.toBeAny()
    // @ts-expect-error: no nested objects in 0.1
    const nested: InputSpec = { properties: { o: { type: 'object', description: 'o' } } }
    expectTypeOf(nested).not.toBeAny()
  })

  it('results and plans are closed unions', () => {
    expectTypeOf<AgentsMdPlan['action']>().toEqualTypeOf<
      'create' | 'append' | 'replace' | 'unchanged' | 'keep' | 'broken'
    >()
    const result = {} as StrutResult
    if (!result.ok)
      expectTypeOf(result.code).toEqualTypeOf<
        | 'strut_missing'
        | 'spawn_failed'
        | 'timeout'
        | 'cancelled'
        | 'output_too_large'
        | 'no_envelope'
        | 'command_failed'
      >()
    // @ts-expect-error: ToolError needs a code and a message
    const bad = new ToolError('only_code')
    expectTypeOf(bad).not.toBeAny()
    expectTypeOf(createRedactor().text).returns.toEqualTypeOf<string>()
  })
})
