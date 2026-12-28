/**
 * Splitting Markdown into sections and scoring: headings in code fences, duplicate titles,
 * front matter before the first heading, slugs and terms.
 */
import { describe, expect, it } from 'vitest'
import { buildDocsIndex, slug, splitSections, terms } from '../src/docs/index-docs.ts'
import { makeApp, put } from './helpers/app.ts'

describe('splitSections', () => {
  it('splits at headings outside code and numbers duplicate slugs', () => {
    const sections = splitSections(
      'framework',
      '@strutvane/framework',
      null,
      'README.md',
      [
        'Intro before any heading.',
        '# Setup',
        'one',
        '```',
        '# not a heading',
        '~~~',
        '```',
        '## Setup ##',
        'two',
        '~~~',
        '## still code',
        '~~~',
        '#### Deep',
        '#####Not a heading',
      ].join('\n'),
    )
    expect(sections.map((s) => [s.id, s.title])).toEqual([
      ['framework/README.md#readme-md', 'README.md'],
      ['framework/README.md#setup', 'Setup'],
      ['framework/README.md#setup-1', 'Setup'],
      ['framework/README.md#deep', 'Deep'],
    ])
    expect(sections[1]?.text).toContain('# not a heading')
    expect(sections[2]?.text).toContain('## still code')
    expect(splitSections('x', '@strutvane/x', null, 'a.md', '# !!!\n')[0]?.id).toBe(
      'x/a.md#section',
    )
    expect(splitSections('x', '@strutvane/x', null, 'a.md', '')).toEqual([])
  })

  it('makes slugs and terms', () => {
    expect(slug('Policies & `Gates` (v2)')).toBe('policies-gates-v2')
    expect(terms('How do I write THE policy for a model?')).toEqual(['write', 'policy', 'model'])
  })

  it('ranks title matches and phrases first, ties by id', async () => {
    const root = makeApp()
    put(root, 'node_modules/@strutvane/ui/docs/a.md', '# Sidebar\n\nThe sidebar lists models.\n')
    put(root, 'node_modules/@strutvane/ui/docs/b.md', '# Other\n\nmodels models sidebar\n')
    const index = await buildDocsIndex(root)
    const hits = index.search('sidebar', 5)
    expect(hits[0]?.id).toBe('ui/docs/a.md#sidebar')
    expect(hits.every((h) => h.snippet.length <= 245)).toBe(true)
    expect(index.search('xyzzy', 5)).toEqual([])
    expect(index.get('nope')).toBeUndefined()
  })
})
