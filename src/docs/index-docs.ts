/**
 * Offline docs search over what the installed `@strutvane/*` packages ship.
 *
 * **Why the installed packages:** their docs match the versions the app really uses, work without
 * a network, and need no hosted service (Laravel Boost queries a hosted API). Each package's
 * tarball carries its `README.md`; a package may also ship `docs/**\/*.md` and `ai/**\/*.md`
 * (guidelines and skills, the catalogue's agent-resources convention), which are indexed too.
 * There is no manifest key for docs yet (RFC §9), so the convention is fixed.
 *
 * **Bounded and contained:** only `node_modules/@strutvane/<name>` folders whose `package.json`
 * names them are read; every file's real path must stay inside its package's real folder
 * (symlinks out are skipped); `.md` files only, at most {@link MAX_DOC_FILES} files of
 * {@link MAX_DOC_BYTES} each, {@link MAX_DEPTH} folders deep. Sections are addressed by ids built
 * here; `read_doc` accepts nothing else, so a doc id can never become a path.
 *
 * Search is plain term scoring (term frequency × inverse document frequency, title matches
 * weighted up, the whole query as a phrase weighted up again): small, predictable, no
 * dependencies, and good enough for "how do I write a policy".
 *
 * @module
 */
import type { Dirent } from 'node:fs'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isInside } from '../paths.ts'
import { isRecord } from '../project/resources.ts'

/** Most Markdown files indexed. */
export const MAX_DOC_FILES = 2_000
/** Biggest Markdown file indexed, in bytes. */
export const MAX_DOC_BYTES: number = 512 * 1024
/** Deepest folder searched under `docs/` and `ai/`. */
export const MAX_DEPTH = 6
/** Most bytes of Markdown indexed in total (memory bound). */
export const MAX_TOTAL_BYTES: number = 32 * 1024 * 1024
/** Longest line read as a heading; longer lines are body text. */
const MAX_HEADING_LINE = 300

const PACKAGE_DIR = /^[a-z0-9][a-z0-9._-]{0,100}$/
const DOC_FOLDERS = ['docs', 'ai'] as const

/**
 * One section of one Markdown file: a heading and the text up to the next heading.
 *
 * @example
 * const section: DocSection = { id: 'framework/README.md#policies', package: '@strutvane/framework', version: '0.4.2', file: 'README.md', title: 'Policies', text: '…' }
 */
export interface DocSection {
  /** `<package>/<file>#<slug>`: the id `read_doc` takes. */
  readonly id: string
  readonly package: string
  readonly version: string | null
  /** The file, relative to the package folder, with `/`. */
  readonly file: string
  readonly title: string
  readonly text: string
}

/**
 * One search hit.
 *
 * @example
 * const hit: DocHit = { id: 'framework/README.md#policies', package: '@strutvane/framework', title: 'Policies', score: 4.2, snippet: '…deny by default…' }
 */
export interface DocHit {
  readonly id: string
  readonly package: string
  readonly title: string
  readonly score: number
  readonly snippet: string
}

/**
 * The index.
 *
 * @example
 * const index = await buildDocsIndex('/srv/shop')
 * index.search('policy deny by default', 5)
 */
export interface DocsIndex {
  /** Packages indexed, with their versions. */
  readonly packages: readonly { readonly name: string; readonly version: string | null }[]
  readonly sections: readonly DocSection[]
  /** Files skipped for size, count, depth or because they lead outside their package. */
  readonly skipped: number
  /** The best sections for `query`, best first. */
  search(query: string, limit: number): DocHit[]
  /** One section by id, or `undefined`. */
  get(id: string): DocSection | undefined
}

interface Indexed {
  readonly section: DocSection
  readonly terms: ReadonlyMap<string, number>
  readonly titleTerms: ReadonlySet<string>
  readonly lower: string
}

/**
 * Build the index for the app at `root` (see the module docs). Never throws: what can't be read
 * is skipped and counted.
 *
 * @example
 * const index = await buildDocsIndex('/srv/shop')
 */
export async function buildDocsIndex(
  root: string,
  redact: (text: string) => string = (text) => text,
): Promise<DocsIndex> {
  const packages: { name: string; version: string | null }[] = []
  const sections: DocSection[] = []
  const budget = { files: 0, skipped: 0, bytes: 0 }
  const scope = join(root, 'node_modules', '@strutvane')
  let dirs: string[] = []
  try {
    dirs = (await readdir(scope)).filter((d) => PACKAGE_DIR.test(d)).sort()
  } catch {
    dirs = []
  }
  for (const dir of dirs) {
    const name = `@strutvane/${dir}`
    let realDir: string
    let version: string | null = null
    try {
      realDir = await realpath(join(scope, dir))
      const pkg: unknown = JSON.parse(await readFile(join(realDir, 'package.json'), 'utf8'))
      if (!isRecord(pkg) || pkg['name'] !== name) continue
      if (typeof pkg['version'] === 'string') version = pkg['version'].slice(0, 64)
    } catch {
      continue
    }
    packages.push({ name, version })
    const files: string[] = []
    for (const readme of ['README.md', 'readme.md', 'Readme.md']) {
      if (await isFile(join(realDir, readme))) {
        files.push(readme)
        break
      }
    }
    for (const folder of DOC_FOLDERS) await collect(realDir, folder, 0, files, budget)
    for (const file of files) {
      if (budget.files >= MAX_DOC_FILES) {
        budget.skipped++
        continue
      }
      const text = await readContained(realDir, file)
      if (text === undefined) {
        budget.skipped++
        continue
      }
      if (budget.bytes + text.length > MAX_TOTAL_BYTES) {
        budget.skipped++
        continue
      }
      budget.files++
      budget.bytes += text.length
      // Redacted before indexing: what can be searched is exactly what can be shown.
      sections.push(...splitSections(dir, name, version, file, redact(text)))
    }
  }
  return createIndex(packages, sections, budget.skipped)
}

/** Collect `.md` files under `realDir/folder`, contained and bounded. */
async function collect(
  realDir: string,
  folder: string,
  depth: number,
  out: string[],
  budget: { files: number; skipped: number },
): Promise<void> {
  if (depth > MAX_DEPTH) {
    budget.skipped++
    return
  }
  let entries: Dirent[]
  try {
    entries = await readdir(join(realDir, folder), { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const rel = `${folder}/${entry.name}`
    if (entry.isDirectory()) await collect(realDir, rel, depth + 1, out, budget)
    else if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.toLowerCase().endsWith('.md'))
      out.push(rel)
  }
}

/** A file's text when its real path stays inside `realDir` and it is small enough. */
async function readContained(realDir: string, file: string): Promise<string | undefined> {
  try {
    const real = await realpath(join(realDir, file))
    if (!isInside(realDir, real)) return undefined
    const info = await stat(real)
    if (!info.isFile() || info.size > MAX_DOC_BYTES) return undefined
    return await readFile(real, 'utf8')
  } catch {
    return undefined
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * Split Markdown into sections at headings (`#` to `####`), ignoring headings inside fenced code.
 * Text before the first heading becomes a section titled after the file.
 *
 * @example
 * splitSections('framework', '@strutvane/framework', '0.4.2', 'README.md', '# Title\nIntro\n## Policies\nDeny…')
 * // two sections: 'framework/README.md#title' and 'framework/README.md#policies'
 */
export function splitSections(
  dir: string,
  name: string,
  version: string | null,
  file: string,
  text: string,
): DocSection[] {
  const out: DocSection[] = []
  const used = new Map<string, number>()
  let title = file
  let body: string[] = []
  let fence: string | undefined
  const flush = (): void => {
    const content = body.join('\n').trim()
    if (content === '' && title === file) return
    const base = slug(title) || 'section'
    const seen = used.get(base) ?? 0
    used.set(base, seen + 1)
    const id = `${dir}/${file}#${seen === 0 ? base : `${base}-${seen}`}`
    out.push({ id, package: name, version, file, title, text: content })
  }
  for (const line of text.split(/\r?\n/)) {
    const fenceMatch = /^\s*(```|~~~)/.exec(line)
    if (fenceMatch !== null) {
      if (fence === undefined) fence = fenceMatch[1]
      else if (fence === fenceMatch[1]) fence = undefined
    }
    const heading = fence === undefined ? headingOf(line) : undefined
    if (heading !== undefined) {
      flush()
      title = heading.slice(0, 200)
      body = []
    } else body.push(line)
  }
  flush()
  return out
}

/**
 * The title of a Markdown heading line (`#` to `####`), or `undefined`. Plain string work, no
 * backtracking regex: a long line costs one pass.
 */
function headingOf(line: string): string | undefined {
  if (line.length > MAX_HEADING_LINE) return undefined
  const match = /^#{1,4}[ \t]/.exec(line)
  if (match === null) return undefined
  let title = line.slice(match[0].length).trim()
  while (title.endsWith('#')) title = title.slice(0, -1)
  title = title.trim()
  return title === '' ? undefined : title
}

/** A heading as a URL fragment: lowercase letters, digits and dashes. */
export function slug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[`*_[\]()]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

/** Lowercase search terms of 2+ characters (at most 16, from the start). */
export function terms(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).filter((t) => !STOP.has(t)).slice(0, 16)
}

const STOP = new Set([
  'the',
  'and',
  'for',
  'how',
  'do',
  'to',
  'of',
  'in',
  'is',
  'an',
  'it',
  'on',
  'or',
  'with',
  'what',
  'my',
  'can',
  'be',
])

function createIndex(
  packages: readonly { readonly name: string; readonly version: string | null }[],
  sections: readonly DocSection[],
  skipped: number,
): DocsIndex {
  const indexed: Indexed[] = sections.map((section) => {
    const counts = new Map<string, number>()
    for (const term of section.text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])
      counts.set(term, (counts.get(term) ?? 0) + 1)
    return {
      section,
      terms: counts,
      titleTerms: new Set(section.title.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []),
      lower: `${section.title}\n${section.text}`.toLowerCase(),
    }
  })
  const byId = new Map(sections.map((s) => [s.id, s]))
  const df = new Map<string, number>()
  for (const item of indexed) {
    for (const term of new Set([...item.terms.keys(), ...item.titleTerms]))
      df.set(term, (df.get(term) ?? 0) + 1)
  }
  const total = Math.max(indexed.length, 1)
  return {
    packages,
    sections,
    skipped,
    get: (id) => byId.get(id),
    search(query, limit) {
      const wanted = [...new Set(terms(query))]
      if (wanted.length === 0) return []
      const phrase = query.toLowerCase().trim()
      const hits: { item: Indexed; score: number }[] = []
      for (const item of indexed) {
        let score = 0
        let matched = 0
        for (const term of wanted) {
          const tf = Math.min(item.terms.get(term) ?? 0, 10)
          const inTitle = item.titleTerms.has(term)
          if (tf === 0 && !inTitle) continue
          matched++
          const idf = Math.log(1 + total / (df.get(term) ?? 1))
          score += (Math.log(1 + tf) + (inTitle ? 2 : 0)) * idf
        }
        if (matched === 0) continue
        score *= matched / wanted.length
        if (phrase.length >= 4 && item.lower.includes(phrase)) score *= 1.5
        hits.push({ item, score })
      }
      hits.sort((a, b) => b.score - a.score || a.item.section.id.localeCompare(b.item.section.id))
      return hits.slice(0, limit).map(({ item, score }) => ({
        id: item.section.id,
        package: item.section.package,
        title: item.section.title,
        score: Math.round(score * 100) / 100,
        snippet: snippet(item.section.text, wanted),
      }))
    },
  }
}

/** About 240 characters around the first matching term, whitespace collapsed. */
function snippet(text: string, wanted: readonly string[]): string {
  const lower = text.toLowerCase()
  let at = -1
  for (const term of wanted) {
    const i = lower.indexOf(term)
    if (i !== -1 && (at === -1 || i < at)) at = i
  }
  const start = Math.max(0, at - 80)
  const piece = text
    .slice(start, start + 240)
    .replace(/\s+/g, ' ')
    .trim()
  return `${start > 0 ? '…' : ''}${piece}${start + 240 < text.length ? '…' : ''}`
}
