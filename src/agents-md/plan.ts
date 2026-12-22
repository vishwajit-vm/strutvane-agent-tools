/**
 * What `install` and `agents:sync` do to `AGENTS.md` (RFC §3), as a pure decision from the file's
 * current text, so both run the same rules and tests can cover every case without a disk.
 *
 * | Current file | `install` | `sync` |
 * |---|---|---|
 * | missing | create (owned header + block) | create |
 * | no markers | append the block | append the block |
 * | one well-formed block | keep (re-install is a no-op) | replace the block (or unchanged) |
 * | broken markers | broken (nothing written) | broken (nothing written) |
 *
 * @module
 */
import { applyBlock, findBlock, wrapBlock } from './block.ts'

/** The file this package writes its block into. */
export const AGENTS_FILE = 'AGENTS.md'

/** Claude Code reads `CLAUDE.md`; a new one just imports `AGENTS.md`. */
export const CLAUDE_FILE = 'CLAUDE.md'

/** The whole of a new `CLAUDE.md`. */
export const CLAUDE_SOURCE = '@AGENTS.md\n'

/** The owned part of a new `AGENTS.md`, above the block. */
export const NEW_FILE_HEADER = `# AGENTS.md

Instructions for AI coding assistants working on this app. This file is yours: edit it freely.
\`node strut agents:sync\` only rewrites the block between the \`strutvane:agent-tools\` markers.
`

/** The decision. */
export type AgentsMdPlan =
  | { readonly action: 'create' | 'append' | 'replace'; readonly text: string }
  | { readonly action: 'unchanged' | 'keep' }
  | { readonly action: 'broken'; readonly reason: string }

/**
 * Decide what to do with `AGENTS.md` (see the module docs). `existing` is the file's text, or
 * `undefined` when there is no file; `body` is the rendered block.
 *
 * @example
 * planAgentsMd(undefined, '## This app\n', 'install').action // 'create'
 */
export function planAgentsMd(
  existing: string | undefined,
  body: string,
  mode: 'install' | 'sync',
): AgentsMdPlan {
  if (existing === undefined)
    return { action: 'create', text: `${NEW_FILE_HEADER}\n${wrapBlock(body, '\n')}` }
  const found = findBlock(existing)
  if (found.status === 'broken') return { action: 'broken', reason: found.reason }
  if (found.status === 'ok' && mode === 'install') return { action: 'keep' }
  const applied = applyBlock(existing, body)
  switch (applied.status) {
    case 'broken':
      return { action: 'broken', reason: applied.reason }
    case 'unchanged':
      return { action: 'unchanged' }
    case 'appended':
      return { action: 'append', text: applied.text }
    case 'replaced':
      return { action: 'replace', text: applied.text }
  }
}
