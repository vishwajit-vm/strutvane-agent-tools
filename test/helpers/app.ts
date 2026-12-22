/**
 * Shared test setup: temp folders (removed after each test), a fixture app shaped like the
 * skeleton (with secrets in `.env` and in a log file, a fake `strut.js`, installed package docs),
 * a memory logger and an in-memory MCP client.
 *
 * Fake secrets are assembled from pieces at run time, so no credential-shaped literal sits in the
 * source for a secrets scanner to report.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { LogFields, Logger, LogLevel } from '@strutvane/framework/contracts'
import { afterEach } from 'vitest'

const temps: string[] = []

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A new temp folder, removed after the test. */
export function tempDir(prefix = 'agent-tools-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

/** Write `content` at `root/path`, creating folders. */
export function put(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

/** The fake secrets planted in the fixture app (built from pieces; see the module docs). */
export const SECRETS: Readonly<
  Record<
    'dbPassword' | 'appKey' | 'mailPassword' | 'stripeKey' | 'urlPassword' | 'apiToken',
    string
  >
> = {
  dbPassword: ['Tr0ub4dor', 'x9', 'Zq'].join('&'),
  appKey: ['base64:', 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo', 'xMjM0NTY='].join(''),
  mailPassword: ['mail', 'P4ss', 'w0rd', '77'].join('-'),
  stripeKey: ['sk', 'live', 'a1B2c3D4e5F6g7H8i9J0k1L2m3'].join('_'),
  urlPassword: ['url', 'only', 'S3cret', '42'].join('-'),
  apiToken: ['tok', 'Zz9', 'Yy8', 'Xx7', 'Ww6'].join('.'),
}

/** Every planted secret value. */
export const SECRET_VALUES: readonly string[] = Object.values(SECRETS)

/** `DB_URL` with credentials (assembled). */
export const DB_URL: string = `${['postgres', '://'].join('')}app:${SECRETS.urlPassword}@db.invalid:5432/shop`

/** The fake `strut.js`: answers `route:list` and `migrate:status` from `.fake-strut-mode`. */
export const FAKE_STRUT: string = `
import { existsSync, readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
const mode = existsSync('.fake-strut-mode') ? readFileSync('.fake-strut-mode', 'utf8').trim() : 'ok'
const command = process.argv[2]
const env = (key) => {
  const line = readFileSync('.env', 'utf8').split('\\n').find((l) => l.startsWith(key + '='))
  return line === undefined ? '' : line.slice(key.length + 1)
}
const envelope = (data, extra = {}) =>
  process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: true, command, exitCode: 0, data, warnings: [], ...extra }, null, 2) + '\\n')
process.stderr.write('booting with password ' + env('DB_PASSWORD') + '\\n')
if (mode === 'hang') setInterval(() => {}, 1000)
else if (mode === 'grandchild') {
  // Like the real strut.js: the work runs in a grandchild that shares stdout, and ignores SIGTERM.
  spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync('grandchild.pid', String(process.pid)); setInterval(() => {}, 1000)"], { stdio: 'inherit' })
  process.on('SIGTERM', () => {})
  setInterval(() => {}, 1000)
}
else if (mode === 'huge') { const line = 'x'.repeat(65536); for (let i = 0; i < 80; i++) process.stdout.write(line) }
else if (mode === 'garbage') { process.stdout.write('Segmentation fault\\n'); process.exitCode = 139 }
else if (mode === 'error') {
  process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: false, command, exitCode: 5, data: null, warnings: [],
    error: { code: 'database_unreachable', message: 'could not connect to ' + env('DB_URL') + ' (password ' + env('DB_PASSWORD') + ')', hint: 'Check DB_HOST.' } }) + '\\n')
  process.exitCode = 5
}
else if (command === 'route:list') {
  if (mode === 'noisy') process.stdout.write('{"level":"info","msg":"booted"}\\nplain log line\\n')
  envelope({ total: 3, requestHooks: ['auth.serve'], routes: [
    { method: 'GET|HEAD', uri: '/api/customers', name: 'customers.index', action: 'CustomerController@index', middleware: ['auth', 'can:customers.viewAny'], fallback: false },
    { method: 'POST', uri: '/api/customers', name: 'customers.store', action: 'CustomerController@store', middleware: ['auth'], fallback: false },
    { method: 'GET|HEAD', uri: '/debug', name: null, action: 'Closure (key ' + env('APP_KEY') + ')', middleware: [], fallback: false },
    'not a row',
  ] })
}
else if (command === 'migrate:status') {
  envelope({ ran: [{ migration: '0001_01_01_000000_create_users_table', batch: 1 }, 'junk'], pending: ['2026_12_01_000000_create_customers_table', 7], drift: [{ migration: '2026_11_01_000000_old', kind: 'modified' }] }, { ok: false, exitCode: 1 })
  process.exitCode = 1
}
else envelope(null)
`

/** `resources.json` with two models, one with a tenant and a relation. */
export const RESOURCES: Readonly<Record<string, unknown>> = {
  version: 1,
  internal: ['users', 'sessions'],
  resources: [
    {
      model: 'Order',
      table: 'orders',
      route: 'orders',
      primaryKey: 'id',
      timestamps: true,
      softDeletes: true,
      tenant: 'tenant_id',
      fields: [
        {
          name: 'id',
          kind: 'uuid',
          nullable: false,
          required: false,
          fillable: false,
          unique: true,
          hidden: false,
        },
        {
          name: 'customer_id',
          kind: 'uuid',
          nullable: false,
          required: true,
          fillable: true,
          unique: false,
          hidden: false,
          references: 'customers',
        },
        {
          name: 'status',
          kind: 'enum',
          nullable: false,
          required: true,
          fillable: true,
          unique: false,
          hidden: false,
          options: ['open', 'paid'],
        },
      ],
      relations: [
        {
          name: 'customer',
          kind: 'belongsTo',
          resource: 'customers',
          foreignKey: 'customer_id',
          ownerKey: 'id',
        },
      ],
    },
    {
      model: 'Customer',
      table: 'customers',
      route: 'customers',
      primaryKey: 'id',
      timestamps: true,
      softDeletes: false,
      fields: [
        {
          name: 'id',
          kind: 'uuid',
          nullable: false,
          required: false,
          fillable: false,
          unique: true,
          hidden: false,
        },
        {
          name: 'email',
          kind: 'string',
          nullable: false,
          required: true,
          fillable: true,
          unique: true,
          hidden: false,
          maxLength: 255,
        },
        {
          name: 'password',
          kind: 'string',
          nullable: false,
          required: true,
          fillable: true,
          unique: false,
          hidden: true,
        },
      ],
      relations: [
        {
          name: 'orders',
          kind: 'hasMany',
          resource: 'orders',
          foreignKey: 'customer_id',
          ownerKey: 'id',
        },
      ],
    },
  ],
}

/** The framework package's README in the fixture: sections to search. */
export const FRAMEWORK_README: string = `# Strutvane framework

The framework for enterprise apps.

## Policies

Authorization is deny by default. Write a policy in app/policies for every model.

\`\`\`ts
# not a heading inside code
\`\`\`

## Migrations

Columns live in migrations. Run node strut migrate.

## Database

Connect with DB_URL=${'postgres'}://user:${'example-password-123'}@localhost/app in .env.
`

/** Options for {@link makeApp}. */
export interface AppOptions {
  /** Write `.strutvane/resources.json` (default true). */
  readonly resources?: boolean
  /** Write `strut.js` (default true). */
  readonly strut?: boolean
  /** The fake CLI's mode (`ok`, `noisy`, `error`, `hang`, `huge`, `garbage`). */
  readonly mode?: string
}

/**
 * A skeleton-shaped app in a temp folder (see the module docs).
 *
 * @example
 * const root = makeApp()
 */
export function makeApp(options: AppOptions = {}): string {
  const root = tempDir('agent-tools-app-')
  put(
    root,
    'package.json',
    `${JSON.stringify(
      {
        name: 'shop',
        private: true,
        type: 'module',
        scripts: {
          dev: 'node strut dev',
          test: 'vitest run',
          typecheck: 'tsc --noEmit',
          strut: 'node strut',
        },
        dependencies: {
          '@strutvane/framework': '^0.4.0',
          '@strutvane/ui': '^0.4.0',
          'not-ours': '1.0.0',
          '@strutvane/../evil': '1.0.0',
        },
        devDependencies: { '@strutvane/agent-tools': '^0.1.0' },
      },
      null,
      2,
    )}\n`,
  )
  put(
    root,
    '.env',
    [
      'APP_NAME=Shop',
      'APP_ENV=local',
      `APP_KEY=${SECRETS.appKey}`,
      'DB_CONNECTION=postgres',
      'DB_HOST=127.0.0.1',
      `DB_PASSWORD="${SECRETS.dbPassword}"`,
      `DB_URL=${DB_URL}`,
      `MAIL_PASSWORD=${SECRETS.mailPassword}`,
      `STRIPE_SECRET=${SECRETS.stripeKey}`,
      `LOCAL_ONLY_TOKEN=${SECRETS.apiToken}`,
      '',
    ].join('\n'),
  )
  put(
    root,
    '.env.example',
    [
      '# Application',
      'APP_NAME=',
      'APP_ENV=production',
      'APP_KEY=',
      'DB_CONNECTION=postgres',
      'DB_HOST=127.0.0.1',
      'DB_PASSWORD=',
      'DB_URL=',
      'MAIL_PASSWORD=',
      'STRIPE_SECRET=',
      '',
    ].join('\n'),
  )
  put(root, 'bootstrap/app.ts', 'export default {}\n')
  put(root, 'bootstrap/providers.ts', 'export default []\n')
  put(root, 'config/app.ts', 'export default {}\n')
  put(root, 'config/database.ts', 'export default {}\n')
  put(root, 'config/index.ts', 'export default {}\n')
  put(root, 'app/models/customer.ts', 'export class Customer {}\n')
  put(root, 'app/policies/customer.policy.ts', 'export default {}\n')
  put(root, 'app/http/controllers/customer.controller.ts', 'export class CustomerController {}\n')
  put(root, 'database/migrations/0001_01_01_000000_create_users_table.ts', 'export default {}\n')
  put(
    root,
    'database/migrations/2026_12_01_000000_create_customers_table.ts',
    'export default {}\n',
  )
  put(root, 'routes/api.ts', 'export default {}\n')
  put(root, 'routes/web.ts', 'export default {}\n')
  if (options.resources !== false)
    put(root, '.strutvane/resources.json', `${JSON.stringify(RESOURCES, null, 2)}\n`)
  if (options.strut !== false) put(root, 'strut.js', FAKE_STRUT)
  if (options.mode !== undefined) put(root, '.fake-strut-mode', options.mode)
  put(
    root,
    'node_modules/@strutvane/framework/package.json',
    '{"name":"@strutvane/framework","version":"0.4.2"}\n',
  )
  put(root, 'node_modules/@strutvane/framework/README.md', FRAMEWORK_README)
  put(
    root,
    'node_modules/@strutvane/framework/docs/queues.md',
    '# Queues\n\nDispatch jobs with dispatch(job).\n',
  )
  put(
    root,
    'node_modules/@strutvane/framework/ai/guidelines.md',
    '# Guidelines\n\nNever use console in packages.\n',
  )
  put(
    root,
    'node_modules/@strutvane/ui/package.json',
    '{"name":"@strutvane/ui","version":"0.4.1"}\n',
  )
  put(
    root,
    'node_modules/@strutvane/ui/README.md',
    '# UI\n\nThe admin screens. Policies hide sidebar entries.\n',
  )
  // A folder whose package.json names another package: not indexed.
  put(
    root,
    'node_modules/@strutvane/impostor/package.json',
    '{"name":"@strutvane/other","version":"1.0.0"}\n',
  )
  put(
    root,
    'node_modules/@strutvane/impostor/README.md',
    '# Impostor\n\nShould never be indexed.\n',
  )
  put(
    root,
    'storage/logs/strutvane.log',
    [
      JSON.stringify({ level: 'info', msg: 'request served', path: '/api/customers' }),
      JSON.stringify({
        level: 'error',
        msg: 'login failed',
        password: SECRETS.dbPassword,
        session: 'abc',
      }),
      `plain error: connect ${DB_URL} failed`,
      `Authorization: Bearer ${SECRETS.apiToken}`,
      `mail transport rejected key ${SECRETS.mailPassword}`,
      `stripe said no to ${SECRETS.stripeKey}`,
      'last line',
      '',
    ].join('\n'),
  )
  return root
}

/** A recorded log call. */
export interface LogEntry {
  readonly level: LogLevel
  readonly msg: string
  readonly fields: LogFields | undefined
}

/** A logger that keeps what it is given. */
export function memoryLogger(): Logger & { readonly entries: LogEntry[] } {
  const entries: LogEntry[] = []
  const make = (): Logger & { readonly entries: LogEntry[] } => {
    const at =
      (level: LogLevel) =>
      (msg: string, fields?: LogFields): void => {
        entries.push({ level, msg, fields })
      }
    return {
      entries,
      trace: at('trace'),
      debug: at('debug'),
      info: at('info'),
      warn: at('warn'),
      error: at('error'),
      fatal: at('fatal'),
      child: () => make(),
      isLevelEnabled: () => true,
      flush: async () => undefined,
    }
  }
  return make()
}

/**
 * An async iterable that yields the chunks given to `push` and ends on `end`: stdin for tests.
 *
 * @example
 * const input = pushable(); input.push('{"jsonrpc":"2.0","id":1,"method":"ping"}\n'); input.end()
 */
export function pushable(): AsyncIterable<string> & {
  push(chunk: string): void
  end(): void
} {
  const queue: string[] = []
  let ended = false
  let wake: (() => void) | undefined
  return {
    push(chunk) {
      queue.push(chunk)
      wake?.()
    },
    end() {
      ended = true
      wake?.()
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        const next = queue.shift()
        if (next !== undefined) {
          yield next
          continue
        }
        if (ended) return
        await new Promise<void>((resolve) => {
          wake = resolve
        })
        wake = undefined
      }
    },
  }
}

/** Parse every line written by a server; each must be one JSON-RPC 2.0 message. */
export function messages(written: readonly string[]): Record<string, unknown>[] {
  return written
    .join('')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const parsed = JSON.parse(line) as Record<string, unknown>
      if (parsed['jsonrpc'] !== '2.0') throw new Error(`not JSON-RPC: ${line}`)
      return parsed
    })
}
