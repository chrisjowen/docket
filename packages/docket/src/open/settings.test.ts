import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { init } from '../commands/init.js'
import { startUiServer, type UiServer } from './server.js'
import type { UiSettings } from './types.js'

const CONFIG = `version: 2
adapters:
  - id: local
    module: '@docket/adapter-jsonl'
    config: { output: .docket/.index }
  - id: graph
    module: '@docket/adapter-neo4j'
    roles: [query]
    config: { url: 'bolt://localhost:7687', password: hunter2-secret }
query:
  defaultAdapters: [graph]
  timeoutMs: 5000
summarize:
  url: 'http://ada:s3cret@models.internal:11434/?key=abc'
  model: 'qwen2.5:7b'
`

let root: string
let server: UiServer | undefined

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'docket-open-settings-'))
  await init({ cwd: root })
  await writeFile(join(root, '.docket.yaml'), CONFIG, 'utf8')
  await mkdir(join(root, 'ui'), { recursive: true })
  await writeFile(join(root, 'ui/index.html'), '<!doctype html><title>docket</title>', 'utf8')
})

afterEach(async () => {
  await server?.close()
  server = undefined
  await rm(root, { recursive: true, force: true })
})

describe('GET /api/settings', () => {
  it(".docket.yaml as the Settings page shows it: never an adapter's configuration, nor a model's credentials", async () => {
    server = await startUiServer({ cwd: root, uiDir: join(root, 'ui'), port: 0 })
    const response = await fetch(`http://127.0.0.1:${server.port}/api/settings`)
    expect(response.status).toBe(200)
    const settings = (await response.json()) as UiSettings
    expect(settings).toEqual({
      configFile: '.docket.yaml',
      source: { root: '.docket', include: ['**/*.md'], exclude: ['.index/**', '.cache/**'] },
      ontology: '.docket/entities.yaml',
      stateDir: '.docket/.index',
      adapters: [
        { id: 'local', module: '@docket/adapter-jsonl', roles: ['projection', 'query'], runtime: null },
        { id: 'graph', module: '@docket/adapter-neo4j', roles: ['query'], runtime: null }
      ],
      query: { defaultAdapters: ['graph'], timeoutMs: 5000, maxConcurrentAdapters: 4, synthesis: true },
      summarize: { provider: 'ollama', model: 'qwen2.5:7b', url: 'http://models.internal:11434', timeoutMs: 60_000, from: 'project' },
      sync: 'page'
    } satisfies UiSettings)
    const text = JSON.stringify(settings)
    for (const secret of ['hunter2-secret', 's3cret', 'key=abc', 'bolt://']) expect(text).not.toContain(secret)
  })

  it('answers reads only', async () => {
    server = await startUiServer({ cwd: root, uiDir: join(root, 'ui'), port: 0 })
    expect((await fetch(`http://127.0.0.1:${server.port}/api/settings`, { method: 'POST' })).status).toBe(405)
  })
})
