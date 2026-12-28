/**
 * `list_models` and `describe_model`: the app's models from `.strutvane/resources.json` (fields,
 * relations, tenancy, soft deletes), plus whether the model and policy files exist. No boot, no
 * database.
 *
 * @module
 */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolDefinition } from '../mcp/tool.ts'
import { ToolError } from '../mcp/tool.ts'
import { kebabCase, type ModelInfo, RESOURCES_FILE, readResources } from '../project/resources.ts'
import type { ToolsContext } from './context.ts'

/** Most models in one `list_models` answer. */
export const MAX_MODELS_LISTED = 500

async function loadModels(root: string): Promise<readonly ModelInfo[]> {
  const result = await readResources(root)
  if (result.status === 'missing')
    throw new ToolError(
      'resources_missing',
      `${RESOURCES_FILE} does not exist yet. Run node strut migrate (it writes the file from the migrations), then ask again.`,
    )
  if (result.status === 'invalid')
    throw new ToolError(
      'resources_invalid',
      `${result.reason}. Run node strut migrate to write it again.`,
    )
  return result.models
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function files(
  root: string,
  model: string,
): Promise<{ model: string | null; policy: string | null }> {
  // The name comes from a file: only a plain identifier is turned into a path.
  if (!/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(model)) return { model: null, policy: null }
  const base = kebabCase(model)
  const modelFile = `app/models/${base}.ts`
  const policyFile = `app/policies/${base}.policy.ts`
  return {
    model: (await exists(join(root, modelFile))) ? modelFile : null,
    policy: (await exists(join(root, policyFile))) ? policyFile : null,
  }
}

/**
 * The `list_models` tool.
 *
 * @example
 * listModelsTool(context).run({}, { signal })
 */
export function listModelsTool(context: ToolsContext): ToolDefinition {
  return {
    name: 'list_models',
    title: 'Models',
    description:
      'The app’s models (from .strutvane/resources.json, written by node strut migrate): name, table, field and relation names, tenant and soft-delete flags, and the model and policy files when they exist. Use describe_model for the fields’ types and rules.',
    input: { properties: {} },
    async run() {
      const models = await loadModels(context.root)
      const rows = []
      for (const model of models.slice(0, MAX_MODELS_LISTED)) {
        rows.push({
          name: model.name,
          table: model.table,
          tenant: model.tenant !== null,
          softDeletes: model.softDeletes,
          fields: model.fields.map((f) => f.name),
          relations: model.relations.map((r) => `${r.name} (${r.kind} ${r.model})`),
          files: await files(context.root, model.name),
        })
      }
      return {
        count: models.length,
        models: rows,
        ...(models.length > MAX_MODELS_LISTED ? { truncated: true } : {}),
      }
    },
  }
}

/**
 * The `describe_model` tool.
 *
 * @example
 * describeModelTool(context).run({ model: 'Customer' }, { signal })
 */
export function describeModelTool(context: ToolsContext): ToolDefinition {
  return {
    name: 'describe_model',
    title: 'Model details',
    description:
      'One model in full: every field (kind, nullable, required, unique, fillable, hidden from the API, foreign key target, max length, enum options), every relation (kind, related model, foreign key), its table, route, primary key, tenant column and soft deletes, and its model and policy files. Takes the model name or its table name (case-insensitive).',
    input: {
      properties: {
        model: {
          type: 'string',
          description: 'Model name (Customer) or table name (customers)',
          minLength: 1,
          maxLength: 128,
          pattern: '[A-Za-z_][A-Za-z0-9_-]*',
        },
      },
      required: ['model'],
    },
    async run(args) {
      const wanted = String(args['model']).toLowerCase()
      const models = await loadModels(context.root)
      const model = models.find(
        (m) => m.name.toLowerCase() === wanted || m.table.toLowerCase() === wanted,
      )
      if (model === undefined)
        throw new ToolError(
          'model_not_found',
          'No model with that name or table. Call list_models for the names.',
        )
      return { ...model, files: await files(context.root, model.name) }
    },
  }
}
