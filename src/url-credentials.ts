/**
 * Find the passwords inside URLs (`scheme://user:password@host`) in free text, in one linear pass. // trufflehog:ignore
 *
 * Used twice: by the env reader, to learn each URL password as a known secret, and by the
 * redactor, to hide URL passwords it has never seen. A regular expression is not used on purpose:
 * the obvious pattern backtracks from every `://` to the end of the token, which is quadratic on
 * hostile input (`a://:a://:…`), and the redactor scans whole documents.
 *
 * Rules (when in doubt, more is hidden, never less):
 * - the user may be empty (`redis://:password@cache`); // trufflehog:ignore
 * - the password runs to the **last** `@` of its URL, so an unencoded `@` or `/` in it is covered;
 * - one token may hold several URLs (`redis://:a@h1,redis://:b@h2`): each ends where the next // trufflehog:ignore
 *   one's scheme starts (or at a `,` / `;` before it), and each password is found;
 * - a URL ends at whitespace.
 *
 * @module
 */

/** Characters a URL scheme is made of. */
const SCHEME_CHAR = /[A-Za-z0-9+.-]/

/**
 * The start and end (exclusive) of one password in the text.
 *
 * @example
 * const span: CredentialSpan = { start: 9, end: 17 }
 */
export interface CredentialSpan {
  readonly start: number
  readonly end: number
}

/**
 * Every URL password in `text`, as index ranges, in order (see the module docs).
 *
 * @example
 * const text = 'redis://:s3cret-pw@cache:6379' // trufflehog:ignore
 * credentialSpans(text).map((s) => text.slice(s.start, s.end)) // ['s3cret-pw']
 */
export function credentialSpans(text: string): CredentialSpan[] {
  const spans: CredentialSpan[] = []
  let tokenEnd = -1
  for (let sep = text.indexOf('://'); sep !== -1; sep = text.indexOf('://', sep + 3)) {
    const begin = sep + 3
    // The end of the whitespace-delimited token, found once per token (amortised linear).
    if (begin > tokenEnd) {
      tokenEnd = begin
      while (tokenEnd < text.length && !isSpace(text.charCodeAt(tokenEnd))) tokenEnd++
    }
    let end = tokenEnd
    const next = text.indexOf('://', begin)
    if (next !== -1 && next < tokenEnd) {
      // The next URL in the same token: this one ends at its scheme, or at a separator before it.
      let schemeStart = next
      while (schemeStart > begin && SCHEME_CHAR.test(text.charAt(schemeStart - 1))) schemeStart--
      end = schemeStart
      for (let i = schemeStart - 1; i >= begin; i--) {
        const c = text.charAt(i)
        if (c === ',' || c === ';') {
          end = i
          break
        }
      }
    }
    let at = -1
    for (let i = end - 1; i >= begin; i--) {
      if (text.charAt(i) === '@') {
        at = i
        break
      }
    }
    if (at === -1) continue
    let colon = -1
    for (let i = begin; i < at; i++) {
      if (text.charAt(i) === ':') {
        colon = i
        break
      }
    }
    if (colon !== -1 && colon + 1 < at) spans.push({ start: colon + 1, end: at })
  }
  return spans
}

/**
 * The URL passwords in `text`, raw and percent-decoded (drivers often print the decoded form).
 *
 * @example
 * urlPasswords('redis://:p%40ss-word@cache') // ['p%40ss-word', 'p@ss-word'] // trufflehog:ignore
 */
export function urlPasswords(text: string): string[] {
  const out = new Set<string>()
  const add = (password: string): void => {
    if (password === '') return
    out.add(password)
    try {
      out.add(decodeURIComponent(password))
    } catch {
      // Not percent-encoded: the raw form is listed.
    }
  }
  for (const span of credentialSpans(text)) add(text.slice(span.start, span.end))
  try {
    add(new URL(text.trim()).password)
  } catch {
    // Not a single URL: the scan above covers it.
  }
  return [...out]
}

/**
 * `text` with every URL password replaced by `replacement`.
 *
 * @example
 * hideUrlCredentials('postgres://app:pw-123@db/app', '[REDACTED]') // 'postgres://app:[REDACTED]@db/app' // trufflehog:ignore
 */
export function hideUrlCredentials(text: string, replacement: string): string {
  const spans = credentialSpans(text)
  if (spans.length === 0) return text
  let out = ''
  let copied = 0
  for (const span of spans) {
    if (span.start < copied) continue
    out += text.slice(copied, span.start) + replacement
    copied = span.end
  }
  return out + text.slice(copied)
}

function isSpace(code: number): boolean {
  return (
    code === 32 || (code >= 9 && code <= 13) || code === 160 || code === 0x2028 || code === 0x2029
  )
}
