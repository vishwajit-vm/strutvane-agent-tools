/**
 * Tool input schemas: one small declaration gives both the JSON Schema a client sees in
 * `tools/list` and the strict check every `tools/call` goes through, so the two can never
 * disagree.
 *
 * Deliberately tiny (strings, integers, booleans; no nesting): tool inputs in 0.1 are a few flat
 * filters. The check is strict: unknown keys, wrong types, over-long strings, out-of-range numbers
 * and values outside an enum are all refused, with one message per problem. Only own properties
 * are read, so a `__proto__` key is just an unknown key.
 *
 * @module
 */

/** One property of a tool's input. */
export type PropertySpec =
  | {
      readonly type: 'string'
      readonly description: string
      readonly maxLength: number
      readonly minLength?: number
      readonly enum?: readonly string[]
      /** A regular expression the whole value must match. */
      readonly pattern?: string
    }
  | {
      readonly type: 'integer'
      readonly description: string
      readonly minimum: number
      readonly maximum: number
    }
  | { readonly type: 'boolean'; readonly description: string }

/**
 * A tool's input: flat properties, some required.
 *
 * @example
 * const input: InputSpec = { properties: { model: { type: 'string', description: 'Model name', maxLength: 128 } }, required: ['model'] }
 */
export interface InputSpec {
  readonly properties: Readonly<Record<string, PropertySpec>>
  readonly required?: readonly string[]
}

/** The checked input: every value is a string, a number or a boolean. */
export type ToolArgs = Readonly<Record<string, string | number | boolean>>

/** What {@link checkArgs} gave. */
export type CheckResult =
  | { readonly ok: true; readonly args: ToolArgs }
  | { readonly ok: false; readonly issues: readonly string[] }

/**
 * The JSON Schema for `tools/list`.
 *
 * @example
 * toJsonSchema({ properties: {} }) // { type: 'object', properties: {}, additionalProperties: false }
 */
export function toJsonSchema(spec: InputSpec): Record<string, unknown> {
  return {
    type: 'object',
    properties: Object.fromEntries(Object.entries(spec.properties).map(([k, v]) => [k, { ...v }])),
    ...(spec.required !== undefined && spec.required.length > 0
      ? { required: [...spec.required] }
      : {}),
    additionalProperties: false,
  }
}

/**
 * Check `input` (the `arguments` of a `tools/call`; `undefined` means none) against `spec`.
 *
 * @example
 * checkArgs({ properties: { n: { type: 'integer', description: '', minimum: 1, maximum: 9 } } }, { n: 10 })
 * // { ok: false, issues: ['n: must be at most 9'] }
 */
export function checkArgs(spec: InputSpec, raw: unknown): CheckResult {
  const input = raw === undefined || raw === null ? {} : raw
  if (typeof input !== 'object' || Array.isArray(input))
    return { ok: false, issues: ['arguments: must be an object'] }
  const issues: string[] = []
  const out: Record<string, string | number | boolean> = {}
  const record = input as Record<string, unknown>
  // Unknown keys are counted, never echoed: echoing what the caller sent through the redactor
  // would tell it which of its guesses is a known secret.
  const unknown = Object.keys(record).filter((key) => !Object.hasOwn(spec.properties, key)).length
  if (unknown > 0)
    issues.push(
      `${unknown} unknown argument${unknown === 1 ? '' : 's'} (allowed: ${Object.keys(spec.properties).join(', ') || 'none'})`,
    )
  for (const [key, prop] of Object.entries(spec.properties)) {
    if (!Object.hasOwn(record, key) || record[key] === undefined) {
      if (spec.required?.includes(key) === true) issues.push(`${key}: required`)
      continue
    }
    const value = record[key]
    const problem = checkValue(prop, value)
    if (problem !== undefined) issues.push(`${key}: ${problem}`)
    else out[key] = value as string | number | boolean
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, args: Object.freeze(out) }
}

function checkValue(prop: PropertySpec, value: unknown): string | undefined {
  switch (prop.type) {
    case 'string': {
      if (typeof value !== 'string') return 'must be a string'
      if (value.length > prop.maxLength) return `must be at most ${prop.maxLength} characters`
      if (prop.minLength !== undefined && value.length < prop.minLength)
        return `must be at least ${prop.minLength} characters`
      if (prop.enum !== undefined && !prop.enum.includes(value))
        return `must be one of ${prop.enum.join(', ')}`
      if (prop.pattern !== undefined && !new RegExp(`^(?:${prop.pattern})$`, 'u').test(value))
        return 'has an invalid format'
      return undefined
    }
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) return 'must be an integer'
      if (value < prop.minimum) return `must be at least ${prop.minimum}`
      if (value > prop.maximum) return `must be at most ${prop.maximum}`
      return undefined
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'must be true or false'
  }
}
