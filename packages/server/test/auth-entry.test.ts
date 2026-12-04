import { readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * `@chrisjowen/docket-server/auth` is the scope and role vocabulary for code
 * that runs in a browser, such as Docket Cloud's members page. The root entry
 * also carries codecs, documents, the ontology check and the write path,
 * which import `@chrisjowen/docket` and Node's built-ins, so a browser bundle
 * of it fails. This walks what the `./auth` entry loads at runtime - each
 * module as TypeScript emits it, so type-only imports are gone - and holds it
 * to its own modules: no package, no `node:*` module, and nothing run on load.
 */

const SRC = fileURLToPath(new URL('../src', import.meta.url))
const AUTH_ENTRY = join(SRC, 'auth/index.ts')

/** The module specifiers a module still imports once TypeScript has emitted it. */
const runtimeImports = (file: string): { specifiers: string[]; effects: string[] } => {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    fileName: file
  })
  const emitted = ts.createSourceFile(file, outputText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS)
  const specifiers: string[] = []
  const effects: string[] = []
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      if (ts.isStringLiteral(node.moduleSpecifier)) specifiers.push(node.moduleSpecifier.text)
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      const [argument] = node.arguments
      specifiers.push(argument !== undefined && ts.isStringLiteral(argument) ? argument.text : '<computed>')
    }
    ts.forEachChild(node, visit)
  }
  visit(emitted)
  // What runs when the module loads, beyond declaring its imports, exports, functions and constants.
  for (const statement of emitted.statements) {
    if (
      ts.isImportDeclaration(statement) ||
      ts.isExportDeclaration(statement) ||
      ts.isFunctionDeclaration(statement) ||
      ts.isVariableStatement(statement)
    ) {
      continue
    }
    effects.push(statement.getText(emitted).split('\n')[0] as string)
  }
  return { specifiers, effects }
}

/** Every module the entry loads, with what each imports from outside the package and what it runs on load. */
const graph = (entry: string) => {
  const seen = new Set<string>()
  const outside: string[] = []
  const effects: string[] = []
  const pending = [entry]
  while (pending.length > 0) {
    const file = pending.pop() as string
    if (seen.has(file)) continue
    seen.add(file)
    const where = relative(SRC, file).split('\\').join('/')
    const found = runtimeImports(file)
    for (const specifier of found.specifiers) {
      if (specifier.startsWith('.')) pending.push(join(dirname(file), specifier.replace(/\.js$/, '.ts')))
      else outside.push(`${where}: ${specifier}`)
    }
    effects.push(...found.effects.map((effect) => `${where}: ${effect}`))
  }
  return { modules: [...seen].map((file) => relative(SRC, file).split('\\').join('/')).sort(), outside, effects }
}

describe('the ./auth entry', () => {
  it('is what package.json exports as ./auth', () => {
    const pkg = JSON.parse(readFileSync(join(SRC, '../package.json'), 'utf8'))
    expect(pkg.exports['./auth']).toEqual({ types: './dist/auth/index.d.ts', import: './dist/auth/index.js' })
  })

  it('loads only its own auth modules: no @chrisjowen/docket, no node:* module, no other package', () => {
    const { modules, outside } = graph(AUTH_ENTRY)
    expect(outside).toEqual([])
    expect(modules).toEqual(['auth/effective.ts', 'auth/index.ts', 'auth/roles.ts', 'auth/scopes.ts'])
  })

  it('runs nothing when it loads', () => {
    expect(graph(AUTH_ENTRY).effects).toEqual([])
  })

  it('would catch the imports it forbids: the root entry reaches both', () => {
    const { outside } = graph(join(SRC, 'index.ts'))
    expect(outside.some((line) => line.endsWith(': @chrisjowen/docket') || line.includes(': @chrisjowen/docket/'))).toBe(true)
    expect(outside.some((line) => /: node:/.test(line))).toBe(true)
  })

  it('exports the vocabulary the root entry does, unchanged', async () => {
    const auth = await import('../src/auth/index.js')
    const root = await import('../src/index.js')
    for (const name of Object.keys(auth) as Array<keyof typeof auth>) {
      expect(root[name as keyof typeof root]).toBe(auth[name])
    }
    expect(Object.keys(auth).sort()).toEqual([
      'ROLES',
      'SCOPES',
      'SCOPE_LABELS',
      'checkScope',
      'effectiveScopes',
      'impliedScopes',
      'isRole',
      'isScope',
      'parseScopeString',
      'roleScopes'
    ])
  })
})
