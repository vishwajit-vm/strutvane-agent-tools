/**
 * `search_docs` and `read_doc`: offline search over the docs the installed `@strutvane/*`
 * packages ship (see `src/docs/index-docs.ts`). Version-matched, no network.
 *
 * `read_doc` takes only ids that `search_docs` returned: an id is looked up in the index, never
 * turned into a path.
 *
 * @module
 */
import type { ToolDefinition } from '../mcp/tool.ts'
import { ToolError } from '../mcp/tool.ts'
import type { ToolsContext } from './context.ts'

/** Characters of one `read_doc` page. */
export const PAGE_CHARS = 12_000

/**
 * The `search_docs` tool.
 *
 * @example
 * searchDocsTool(context).run({ query: 'policy deny by default' }, { signal })
 */
export function searchDocsTool(context: ToolsContext): ToolDefinition {
  return {
    name: 'search_docs',
    title: 'Search the Strutvane docs',
    description:
      'Search the documentation shipped by the @strutvane/* packages installed in this app (their README, docs/ and ai/ folders): the docs for the exact versions in use, offline. Returns section ids with a snippet; read one with read_doc.',
    input: {
      properties: {
        query: {
          type: 'string',
          description: 'What to look for, in words (for example "policy for a new model")',
          minLength: 2,
          maxLength: 200,
        },
        limit: {
          type: 'integer',
          description: 'How many hits (default 8)',
          minimum: 1,
          maximum: 25,
        },
      },
      required: ['query'],
    },
    async run(args) {
      const index = await context.docs()
      const limit = typeof args['limit'] === 'number' ? args['limit'] : 8
      const hits = index.search(String(args['query']), limit)
      return {
        packages: index.packages,
        hits,
        ...(hits.length === 0
          ? {
              note:
                index.sections.length === 0
                  ? 'No package docs found in node_modules/@strutvane. Run npm install.'
                  : 'No section matches. Try other words.',
            }
          : {}),
      }
    },
  }
}

/**
 * The `read_doc` tool.
 *
 * @example
 * readDocTool(context).run({ id: 'framework/README.md#policies' }, { signal })
 */
export function readDocTool(context: ToolsContext): ToolDefinition {
  return {
    name: 'read_doc',
    title: 'Read a docs section',
    description: `One section of the installed packages' docs, by an id from search_docs. Long sections come in pages of ${PAGE_CHARS} characters: pass page (1 = first).`,
    input: {
      properties: {
        id: {
          type: 'string',
          description: 'A section id from search_docs',
          minLength: 1,
          maxLength: 512,
        },
        page: {
          type: 'integer',
          description: 'Page number (default 1)',
          minimum: 1,
          maximum: 1000,
        },
      },
      required: ['id'],
    },
    async run(args) {
      const index = await context.docs()
      const section = index.get(String(args['id']))
      if (section === undefined)
        throw new ToolError('doc_not_found', 'No section with that id. Use an id from search_docs.')
      const pages = Math.max(1, Math.ceil(section.text.length / PAGE_CHARS))
      const page = typeof args['page'] === 'number' ? args['page'] : 1
      if (page > pages)
        throw new ToolError(
          'page_out_of_range',
          `This section has ${pages} page${pages === 1 ? '' : 's'}.`,
        )
      return {
        id: section.id,
        package: section.package,
        version: section.version,
        file: section.file,
        title: section.title,
        page,
        pages,
        text: section.text.slice((page - 1) * PAGE_CHARS, page * PAGE_CHARS),
      }
    },
  }
}
