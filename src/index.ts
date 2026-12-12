/**
 * `@strutvane/agent-tools`: help AI coding assistants work on a Strutvane app.
 *
 * Most apps never import this: `node strut add agent-tools` adds the generated block to
 * `AGENTS.md` and the server to `.mcp.json`, `node strut agents:sync` refreshes the block, and
 * `node strut agents:mcp` runs the read-only MCP server. This entry exposes the building blocks for
 * custom setups and tests: the block renderer and planner, the MCP server and its strict JSON-RPC
 * reader, the tools, the redactor and the path rules.
 *
 * ```ts
 * import { readAgentsMdInput, renderBlock } from '@strutvane/agent-tools'
 * const markdown = renderBlock(await readAgentsMdInput(process.cwd()))
 * ```
 *
 * @module
 */
export {
  decideServerActivation,
  LOCAL_ENVIRONMENTS,
  type ServerActivation,
} from './activation.ts'
export {
  type ApplyResult,
  applyBlock,
  type BlockLocation,
  END_MARKER,
  findBlock,
  removeBlock,
  START_MARKER,
} from './agents-md/block.ts'
export {
  type AgentsMdInput,
  MAX_ENV_KEYS,
  MAX_FIELDS,
  MAX_MODELS,
  readAgentsMdInput,
  renderBlock,
  safe,
} from './agents-md/generate.ts'
export {
  AGENTS_FILE,
  type AgentsMdPlan,
  CLAUDE_FILE,
  CLAUDE_SOURCE,
  NEW_FILE_HEADER,
  planAgentsMd,
} from './agents-md/plan.ts'
export {
  type AgentCommandDeps,
  agentCommands,
  parseTimeout,
} from './commands.ts'
export {
  buildDocsIndex,
  type DocHit,
  type DocSection,
  type DocsIndex,
  splitSections,
} from './docs/index-docs.ts'
export {
  type AddServerResult,
  addServer,
  MCP_JSON_FILE,
  MCP_SERVER_ENTRY,
  MCP_SERVER_NAME,
  type RemoveServerResult,
  removeServer,
} from './install/mcp-json.ts'
export {
  errorLine,
  type Incoming,
  type Line,
  LineSplitter,
  MAX_LINE_CHARS,
  parseMessage,
  type RequestId,
  RPC_ERROR,
  resultLine,
} from './mcp/jsonrpc.ts'
export {
  checkArgs,
  type InputSpec,
  type PropertySpec,
  type ToolArgs,
  toJsonSchema,
} from './mcp/schema.ts'
export {
  LATEST_PROTOCOL_VERSION,
  McpServer,
  type McpServerOptions,
  SUPPORTED_PROTOCOL_VERSIONS,
} from './mcp/server.ts'
export { INSTRUCTIONS, SERVER_NAME, type StartOptions, startAgentServer } from './mcp/start.ts'
export { type ToolCallContext, type ToolDefinition, ToolError } from './mcp/tool.ts'
export { isInside, isSecretPath, PathRefusedError, plainRelative, resolveInside } from './paths.ts'
export {
  type EnvKeyInfo,
  EXTRA_SECRET_KEY_FRAGMENTS,
  envKeyInfo,
  isSecretKey,
  knownSecrets,
  parseEnv,
  secretValues,
} from './project/env.ts'
export { type PackageFact, type ProjectFacts, readFacts } from './project/facts.ts'
export {
  type FieldInfo,
  type ModelInfo,
  parseResources,
  type RelationInfo,
  type ResourcesResult,
  readResources,
} from './project/resources.ts'
export { type RunStrutOptions, readEnvelope, runStrut, type StrutResult } from './project/strut.ts'
export { createRedactor, ELIDED, type RedactOptions, type Redactor } from './redact.ts'
export type { ToolsContext } from './tools/context.ts'
export { createTools } from './tools/index.ts'
export {
  type CredentialSpan,
  credentialSpans,
  hideUrlCredentials,
  urlPasswords,
} from './url-credentials.ts'
