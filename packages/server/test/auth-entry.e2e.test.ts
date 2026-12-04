import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build, type BuildFailure, type BuildResult } from 'esbuild'
import { describe, expect, it } from 'vitest'

/**
 * `@chrisjowen/docket-server/auth` is the scope and role vocabulary for code
 * that runs in a browser, such as Docket Cloud's members page. This bundles
 * the built entry the way a web app's build does - for the browser, so a
 * `node:*` import fails the build - and holds the bundle to the entry's own
 * modules. It reads dist, so run `pnpm build` first.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const bundleForBrowser = (entry: string): Promise<BuildResult<{ write: false; metafile: true }>> =>
  build({
    entryPoints: [join(ROOT, entry)],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    metafile: true,
    logLevel: 'silent'
  })

describe('the built ./auth entry, bundled for the browser', () => {
  it('builds from its own auth modules alone, importing no package and no node:* module', async () => {
    const result = await bundleForBrowser('dist/auth/index.js')
    expect(result.errors).toEqual([])
    const inputs = Object.keys(result.metafile.inputs).map((input) => relative(ROOT, join(process.cwd(), input)).split('\\').join('/'))
    expect(inputs.sort()).toEqual(['dist/auth/effective.js', 'dist/auth/index.js', 'dist/auth/roles.js', 'dist/auth/scopes.js'])
    for (const output of Object.values(result.metafile.outputs)) expect(output.imports).toEqual([])
  })

  it('would catch a node:* import: the root entry does not bundle for the browser', async () => {
    const failure: BuildFailure = await bundleForBrowser('dist/index.js').then(
      () => expect.fail('the root entry bundled for the browser'),
      (error: BuildFailure) => error
    )
    expect(failure.errors.some((error) => error.text.includes('"node:'))).toBe(true)
  })

  it('gives the same vocabulary the root entry does', async () => {
    const result = await bundleForBrowser('dist/auth/index.js')
    const dir = await mkdtemp(join(tmpdir(), 'docket-auth-bundle-'))
    try {
      const file = join(dir, 'auth.mjs')
      await writeFile(file, result.outputFiles[0]?.text ?? '')
      const bundled = await import(/* @vite-ignore */ pathToFileURL(file).href)
      const root = await import('../src/index.js')
      expect(bundled.ROLES).toEqual(root.ROLES)
      expect(bundled.SCOPES).toEqual(root.SCOPES)
      expect(bundled.SCOPE_LABELS).toEqual(root.SCOPE_LABELS)
      for (const role of root.ROLES) {
        expect(bundled.isRole(role)).toBe(true)
        expect(bundled.roleScopes(role)).toEqual(root.roleScopes(role))
      }
      for (const scope of root.SCOPES) {
        expect(bundled.isScope(scope)).toBe(true)
        expect(bundled.impliedScopes([scope])).toEqual(root.impliedScopes([scope]))
      }
      expect(bundled.isRole('nobody')).toBe(false)
      expect(bundled.parseScopeString(root.SCOPES.join(' '))).toEqual(root.parseScopeString(root.SCOPES.join(' ')))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
