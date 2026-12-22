/**
 * Redaction for everything the MCP server returns to a coding agent.
 *
 * **Why redact output at all?** What a tool returns goes into the agent's context, and from there
 * to a model provider and its logs. The server only reads files a developer could read anyway, but
 * it must never be the way a secret leaves the machine. So every tool result passes through one
 * redactor at the server boundary (`src/mcp/server.ts`), on top of whatever the tool already did:
 *
 * - **Known secrets:** the values of secret-looking keys in the app's `.env` files (see
 *   `src/project/env.ts`) are replaced wherever they appear, in any string, whatever the
 *   surrounding text looks like. This catches what no pattern can: a password quoted inside a
 *   driver's error message, an API key echoed in a log line.
 * - **Keys** that look sensitive (the framework's `sensitiveKeyMatcher` over
 *   `DEFAULT_SENSITIVE_KEYS`) have their value replaced by `[REDACTED]` at any depth.
 * - **Free text** is scanned for secrets: `Bearer`/`Basic` credentials, credentials in URLs,
 *   sensitive `key=value` / `key: value` / `"key":"value"` pairs, JSON Web Tokens, PEM private
 *   keys and common token formats (GitHub, npm, Slack, AWS, Google, `sk-…` API keys).
 * - **Shape** is bounded: depth, items per array or object, characters per string and in total;
 *   what falls outside is replaced by a marker, never silently dropped.
 *
 * The free-text patterns started as `@strutvane/inspector`'s (themselves the same as
 * `@strutvane/queue-dashboard`'s): the framework's own `redactString` is not exported from `/core`
 * yet (RFC §9). Copied, not imported, because add-ons never import each other.
 *
 * @module
 */
import { DEFAULT_SENSITIVE_KEYS, REDACTED, sensitiveKeyMatcher } from '@strutvane/framework/core'
import { hideUrlCredentials } from './url-credentials.ts'

/** What replaces content cut for depth or size. */
export const ELIDED = '[…]'

/** Longest object key shown, in characters (after redaction). */
export const MAX_KEY_LENGTH = 128

/** Shortest value treated as a known secret: shorter ones (`true`, `5432`) would mangle text. */
export const MIN_SECRET_LENGTH = 6

/**
 * Redaction options.
 *
 * @example
 * const options: RedactOptions = { secrets: ['s3cr3t-value'], maxString: 2_000 }
 */
export interface RedactOptions {
  /** Exact values to hide wherever they appear (shorter than {@link MIN_SECRET_LENGTH}: ignored). */
  readonly secrets?: readonly string[]
  /** More key fragments to redact (matched like the framework's: case and separators ignored). */
  readonly extraKeys?: readonly string[]
  /** Longest string kept, in characters. Default 500. */
  readonly maxString?: number
  /** Deepest nesting shown. Default 8. */
  readonly maxDepth?: number
  /** Items shown per array or object. Default 50. */
  readonly maxItems?: number
  /** Total characters of string content shown per value. Default 16,000. */
  readonly maxChars?: number
}

/**
 * A configured redactor.
 *
 * @example
 * const redactor = createRedactor({ secrets: ['hunter2-hunter2'] })
 * redactor.text('login as admin:hunter2-hunter2') // 'login as admin:[REDACTED]'
 */
export interface Redactor {
  /** Redact and bound any JSON-like value. */
  value(data: unknown): unknown
  /** Redact and bound free text. */
  text(text: string, max?: number): string
  /** Is this key sensitive? */
  sensitive(key: string): boolean
}

/** A JWT: three base64url parts, the first two starting with `{"` encoded (`eyJ`). */
const JWT = /\beyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g
const AUTH_VALUE = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]+/gi
/** A PEM private key block (RSA, EC, OpenSSH, PKCS#8, encrypted), or its unterminated start. */
const PEM_PRIVATE_KEY =
  /-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g
/**
 * Token formats with a recognisable prefix: GitHub (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`,
 * `github_pat_`), npm (`npm_`), Slack (`xox?-`), AWS access key ids (`AKIA…`, `ASIA…`), Google API
 * keys (`AIza…`) and `sk-…` / `sk_live_…` style API keys (OpenAI, Anthropic, Stripe).
 */
const PREFIXED_TOKEN =
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|npm_[A-Za-z0-9]{30,}|xox[abposr]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|(?:sk|rk)[-_](?:live_|test_|ant-|proj-)?[A-Za-z0-9_-]{20,})/g
/**
 * The key half of a `key=value` / `key: value` / `"key":"value"` / `(key)=(value)` pair. The
 * lookbehind only lets a key start at a word boundary, so a long run of letters is scanned once,
 * not once per position. The value is read separately ({@link PAIR_VALUE}) and only after a
 * sensitive key, so text such as `a=a=a=…` costs one pass (linear, not quadratic).
 */
const PAIR_KEY = /(?<![\w.-])(["']?)([A-Za-z_][\w.-]*)\1(\)?)(\s*[:=]\s*)/g
/** A pair's value, matched right where its key ended (sticky). */
const PAIR_VALUE = /"[^"]*"|'[^']*'|[^\s,;&)}\]]+/y

/**
 * Create a redactor (see the module docs).
 *
 * @example
 * createRedactor().text('login failed: password=hunter2') // 'login failed: password=[REDACTED]' // trufflehog:ignore
 */
export function createRedactor(options: RedactOptions = {}): Redactor {
  const isSensitive = sensitiveKeyMatcher([...DEFAULT_SENSITIVE_KEYS, ...(options.extraKeys ?? [])])
  const maxString = positive(options.maxString, 500)
  const maxDepth = positive(options.maxDepth, 8)
  const maxItems = positive(options.maxItems, 50)
  const maxChars = positive(options.maxChars, 16_000)
  // Longest first, so a secret that contains another is replaced whole.
  const secrets = [...new Set(options.secrets ?? [])]
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length)

  const text = (input: string, max: number = maxString): string => {
    // Redact before cutting (a cut could split a secret and hide it from the patterns), but scan
    // a bounded prefix so a megabyte string can't cost a megabyte of regex work. The prefix keeps
    // one longest secret of slack, so a known secret straddling the cut is still found.
    const slack = (secrets[0]?.length ?? 0) + 256
    const head = input.length > max * 2 + slack ? input.slice(0, max * 2 + slack) : input
    let redacted = hideKnown(head, secrets)
    redacted = redactPairs(
      hideUrlCredentials(
        redacted
          .replace(PEM_PRIVATE_KEY, REDACTED)
          .replace(JWT, REDACTED)
          .replace(PREFIXED_TOKEN, REDACTED)
          .replace(AUTH_VALUE, (_m, scheme: string) => `${scheme} ${REDACTED}`),
        REDACTED,
      ),
      isSensitive,
    )
    if (redacted.length <= max && head.length === input.length) return redacted
    // The scan stopped at the prefix's end, maybe in the middle of a secret the patterns could
    // then not recognise: drop the last, possibly split, token before showing anything.
    if (head.length < input.length) {
      const space = lastSpace(redacted)
      redacted = space === -1 ? '' : redacted.slice(0, space)
    }
    return `${redacted.slice(0, max)}${ELIDED} (${input.length} characters)`
  }

  const value = (data: unknown): unknown => {
    let budget = maxChars
    const walk = (node: unknown, depth: number): unknown => {
      if (node === null || typeof node === 'boolean') return node
      if (typeof node === 'number') return Number.isFinite(node) ? node : String(node)
      if (typeof node === 'string') {
        if (budget <= 0) return ELIDED
        const out = text(node, Math.min(maxString, Math.max(budget, 16)))
        budget -= out.length
        return out
      }
      if (typeof node !== 'object') return ELIDED
      if (depth >= maxDepth) return ELIDED
      if (Array.isArray(node)) {
        const items: unknown[] = node.slice(0, maxItems).map((item) => walk(item, depth + 1))
        if (node.length > maxItems) items.push(`${ELIDED} (${node.length - maxItems} more)`)
        return items
      }
      const entries: [string, unknown][] = []
      const keys = Object.keys(node)
      for (const key of keys.slice(0, maxItems)) {
        // Sensitivity is decided on the real key; what is shown is the key redacted and bounded.
        const shown = text(key, MAX_KEY_LENGTH)
        budget -= shown.length
        const child = (node as Record<string, unknown>)[key]
        entries.push([shown, isSensitive(key) ? REDACTED : walk(child, depth + 1)])
      }
      if (keys.length > maxItems) entries.push([ELIDED, `${keys.length - maxItems} more`])
      // fromEntries defines own properties, so a "__proto__" key stays plain data.
      return Object.fromEntries(entries)
    }
    return walk(data, 0)
  }

  return { value, text, sensitive: isSensitive }
}

/** The index of the last whitespace character, or -1. */
function lastSpace(text: string): number {
  for (let i = text.length - 1; i >= 0; i--) if (/\s/.test(text.charAt(i))) return i
  return -1
}

/**
 * Replace every occurrence of every known secret, overlapping ones included: the covered ranges
 * are merged first, so two secrets that overlap in the text are hidden together instead of the
 * second one surviving the first one's replacement.
 */
function hideKnown(input: string, secrets: readonly string[]): string {
  if (secrets.length === 0) return input
  const ranges: [number, number][] = []
  for (const secret of secrets) {
    for (let at = input.indexOf(secret); at !== -1; at = input.indexOf(secret, at + 1))
      ranges.push([at, at + secret.length])
  }
  if (ranges.length === 0) return input
  ranges.sort((a, b) => a[0] - b[0])
  let out = ''
  let copied = 0
  let end = -1
  for (const [start, stop] of ranges) {
    if (start > end) {
      if (end !== -1) copied = end
      out += input.slice(copied, start) + REDACTED
      end = stop
    } else if (stop > end) end = stop
  }
  return out + input.slice(end)
}

/**
 * Redact the values of `key=value`-style pairs whose key is sensitive. After a pair whose key
 * isn't, the scan goes on inside its value (`failed: password=x` hides `password`'s value).
 */
function redactPairs(input: string, isSensitive: (key: string) => boolean): string {
  const keys = new RegExp(PAIR_KEY.source, 'g')
  const values = new RegExp(PAIR_VALUE.source, 'y')
  let out = ''
  let copied = 0
  for (let match = keys.exec(input); match !== null; match = keys.exec(input)) {
    const keyEnd = match.index + match[0].length
    if (!isSensitive(match[2] ?? '')) continue
    values.lastIndex = keyEnd
    const value = values.exec(input)
    if (value === null) continue
    out += `${input.slice(copied, keyEnd)}${REDACTED}`
    copied = keyEnd + value[0].length
    keys.lastIndex = copied
  }
  return out + input.slice(copied)
}

function positive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : fallback
}
