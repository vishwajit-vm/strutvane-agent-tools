/**
 * `read_logs`: the last lines of the app's log files in `storage/logs/` (the framework's file
 * channels, ADR-0022).
 *
 * The framework already redacts what it writes; this tool redacts again (the server's redactor:
 * known secrets, free-text patterns, sensitive JSON keys), because a log file can also hold what
 * a library or an older version wrote. JSON lines are returned as objects (so sensitive keys are
 * caught by name), other lines as text.
 *
 * **Paths:** the agent names a file, never a path: the name must match
 * {@link LOG_FILE_NAME}, and its real path (after symlinks) must stay inside the real
 * `storage/logs`. **Size:** read from the end in 64 KiB steps, at most {@link MAX_TAIL_BYTES};
 * at most {@link MAX_LINES} lines of {@link MAX_LINE_CHARS} characters each.
 *
 * @module
 */
import type { Dirent } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolDefinition } from '../mcp/tool.ts'
import { ToolError } from '../mcp/tool.ts'
import { PathRefusedError, resolveInside } from '../paths.ts'
import { isCode } from '../project/resources.ts'
import type { ToolsContext } from './context.ts'

/** A log file name: no folders, no dot files, ends in `.log`. */
export const LOG_FILE_NAME: RegExp = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.log$/

/** The folder, relative to the app root. */
export const LOGS_DIR = 'storage/logs'

/** Most lines returned. */
export const MAX_LINES = 200
/** Longest line returned, in characters. */
export const MAX_LINE_CHARS = 2_000
/** Most bytes read from the end of a file. */
export const MAX_TAIL_BYTES: number = 1024 * 1024

const CHUNK = 64 * 1024

/**
 * The `read_logs` tool.
 *
 * @example
 * readLogsTool(context).run({ lines: 50 }, { signal })
 */
export function readLogsTool(context: ToolsContext): ToolDefinition {
  return {
    name: 'read_logs',
    title: 'Recent log lines',
    description:
      'The last lines of a log file in storage/logs (default: the most recently written one), redacted. JSON lines come back as objects. Optional: file (a name from the files list), lines (1–200, default 50), contains (only lines containing this text).',
    input: {
      properties: {
        file: {
          type: 'string',
          description: 'A log file name such as strutvane.log',
          maxLength: 132,
          pattern: LOG_FILE_NAME.source.slice(1, -1),
        },
        lines: { type: 'integer', description: 'How many lines', minimum: 1, maximum: MAX_LINES },
        contains: {
          type: 'string',
          description: 'Only lines containing this text (case-insensitive)',
          maxLength: 200,
        },
      },
    },
    async run(args) {
      const dir = join(context.root, LOGS_DIR)
      const files = await logFiles(dir)
      if (files.length === 0)
        return { files: [], file: null, entries: [], note: `No .log files in ${LOGS_DIR}.` }
      const wanted =
        typeof args['file'] === 'string'
          ? args['file']
          : [...files].sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name))[0]?.name
      if (wanted === undefined || !files.some((f) => f.name === wanted))
        throw new ToolError(
          'log_not_found',
          'No log file with that name. Call read_logs without file to see the files.',
        )
      let path: string
      try {
        path = await resolveInside(dir, wanted)
      } catch (error) {
        if (error instanceof PathRefusedError)
          throw new ToolError(
            'path_refused',
            'That log file leads outside storage/logs and is not read.',
          )
        throw error
      }
      const count = typeof args['lines'] === 'number' ? args['lines'] : 50
      const contains = typeof args['contains'] === 'string' ? args['contains'].toLowerCase() : ''
      const lines = (await tail(path, contains === '' ? count : MAX_LINES * 5))
        .filter((line) => contains === '' || line.toLowerCase().includes(contains))
        .slice(-count)
      return {
        files: files.map((f) => f.name).sort(),
        file: wanted,
        entries: lines.map(entry),
      }
    },
  }
}

/** Log files in `dir`: regular files (or links) with a valid name, newest first. */
async function logFiles(dir: string): Promise<{ readonly name: string; readonly mtime: number }[]> {
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (isCode(error, 'ENOENT') || isCode(error, 'ENOTDIR')) return []
    throw error
  }
  const out: { name: string; mtime: number }[] = []
  for (const e of entries) {
    if (!(e.isFile() || e.isSymbolicLink()) || !LOG_FILE_NAME.test(e.name)) continue
    try {
      out.push({ name: e.name, mtime: (await stat(join(dir, e.name))).mtimeMs })
    } catch {
      // A dangling link: not a file to offer.
    }
    if (out.length >= 100) break
  }
  return out
}

/**
 * The last `count` lines of a file, reading backwards in chunks up to {@link MAX_TAIL_BYTES}.
 * Lines are cut at {@link MAX_LINE_CHARS}; a partial first line (cut by the byte limit) is dropped.
 *
 * @example
 * await tail('/srv/shop/storage/logs/strutvane.log', 50)
 */
export async function tail(path: string, count: number): Promise<string[]> {
  const handle = await open(path, 'r')
  try {
    const size = (await handle.stat()).size
    let position = size
    const chunks: Buffer[] = []
    let read = 0
    let newlines = 0
    while (position > 0 && read < MAX_TAIL_BYTES) {
      const length = Math.min(CHUNK, position, MAX_TAIL_BYTES - read)
      position -= length
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, position)
      read += length
      chunks.unshift(buffer)
      for (const byte of buffer) if (byte === 0x0a) newlines++
      if (newlines > count + 1) break
    }
    // Decoded once, so a character split across two chunks stays whole.
    let lines = Buffer.concat(chunks).toString('utf8').split(/\r?\n/)
    if (position > 0) lines = lines.slice(1)
    return lines
      .filter((line) => line.trim() !== '')
      .slice(-count)
      .map((line) => (line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line))
  } finally {
    await handle.close()
  }
}

/** A JSON object line as an object, anything else as text. */
function entry(line: string): unknown {
  if (line.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed
    } catch {
      // Not JSON after all: returned as text.
    }
  }
  return line
}
