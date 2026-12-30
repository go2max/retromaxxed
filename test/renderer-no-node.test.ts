import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The window (src/renderer) runs without Node. A Node module used as a value at load time stops the whole window
// from drawing (this happened once: a Buffer and a Node import reached the window through src/core). So no file under
// src/renderer may import a Node module as a value, directly or through a file it imports. Type-only imports are fine.
// Paths are built with "/" in the test's messages and read with join, so this runs on Windows too.

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const RENDERER = join(ROOT, 'src', 'renderer')
const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)])
/** Packages that need Node at load time, found in the window's reach. */
const NODE_PACKAGES = new Set(['electron', 'yauzl', 'yazl', 'fs-extra', 'graceful-fs'])

interface Import {
  spec: string
  typeOnly: boolean
}

/** Reads the import statements of one file. A line-based reader is enough for this project's style. */
export function importsOf(source: string): Import[] {
  const out: Import[] = []
  // One statement per match: the clause is a bracketed list, a star, or a default name, never free text, so a later
  // "from" in the file can't be taken for this statement's.
  const re = /^\s*(import|export)\s+(type\s+)?(?:(\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?|[\w$]+(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+[\w$]+))?)\s+from\s+)?['"]([^'"]+)['"]/gm
  for (const m of source.matchAll(re)) {
    const clause = m[3] ?? ''
    const named = clause.startsWith('{') ? clause.replace(/[{}]/g, '').split(',').map((s) => s.trim()).filter(Boolean) : []
    const allTypes = named.length > 0 && named.every((s) => /^type\s/.test(s))
    out.push({ spec: m[4] ?? '', typeOnly: m[2] !== undefined || allTypes })
  }
  return out
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

function resolveRelative(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec)
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

/** Every Node-only import reached from the window, with the chain of files that leads to it. */
export function nodeImportsReachedFromWindow(rendererDir: string, srcDir: string): string[] {
  return windowReach(rendererDir, srcDir).problems
}

/** Files that run when the window loads: a top-level Buffer is not there in the window, so it stops the first screen. */
export function topLevelBufferIn(files: string[]): string[] {
  return files.filter((file) => /^(export\s+)?(const|let|var)\s+[^=\n]*=\s*Buffer\./m.test(readFileSync(file, 'utf8')))
}

export function windowReach(rendererDir: string, srcDir: string): { problems: string[]; files: string[] } {
  const problems: string[] = []
  const repoPart = (file: string) => file.slice(dirname(srcDir).length + 1).split('\\').join('/')
  const parent = new Map<string, string>()
  const seen = new Set<string>()
  const queue = sourceFiles(rendererDir)
  const chainOf = (file: string): string => {
    const chain = [file]
    for (let at = file; parent.has(at); at = parent.get(at)!) chain.unshift(parent.get(at)!)
    return chain.map(repoPart).join(' > ')
  }
  while (queue.length > 0) {
    const file = queue.shift()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const imp of importsOf(readFileSync(file, 'utf8'))) {
      if (imp.typeOnly) continue
      if (BUILTINS.has(imp.spec) || NODE_PACKAGES.has(imp.spec)) {
        problems.push(`${imp.spec} is imported as a value: ${chainOf(file)}`)
        continue
      }
      if (!imp.spec.startsWith('.')) continue
      const target = resolveRelative(file, imp.spec)
      if (target && target.startsWith(srcDir) && !parent.has(target)) {
        parent.set(target, file)
        queue.push(target)
      }
    }
  }
  return { problems, files: [...seen] }
}

describe('the window never imports a Node module as a value', () => {
  it('reads import statements, and leaves type-only imports out', () => {
    const found = importsOf(
      [
        "import type { A } from 'node:fs'",
        "import { type B, type C } from 'node:path'",
        "import { D } from 'node:crypto'",
        "import { join as j } from 'node:os'",
        "import './side-effect'",
        "export { E } from './e'",
        "import F, { type G } from './f'"
      ].join('\n')
    )
    expect(found).toEqual([
      { spec: 'node:fs', typeOnly: true },
      { spec: 'node:path', typeOnly: true },
      { spec: 'node:crypto', typeOnly: false },
      { spec: 'node:os', typeOnly: false },
      { spec: './side-effect', typeOnly: false },
      { spec: './e', typeOnly: false },
      { spec: './f', typeOnly: false }
    ])
  })

  it('finds no Node import in the files the window reaches through src/core', () => {
    expect(nodeImportsReachedFromWindow(RENDERER, join(ROOT, 'src'))).toEqual([])
  })

  it('has no file the window loads that builds a Buffer at load time (this stopped the first screen once)', () => {
    const { files } = windowReach(RENDERER, join(ROOT, 'src'))
    expect(files.length).toBeGreaterThan(50)
    expect(topLevelBufferIn(files).map((f) => f.slice(ROOT.length))).toEqual([])
  })

  it('reports a Node import reached through a core file, with the chain', () => {
    const dir = mkdtempSync(join(tmpdir(), 'window-reach-'))
    try {
      mkdirSync(join(dir, 'src', 'renderer'), { recursive: true })
      mkdirSync(join(dir, 'src', 'core'), { recursive: true })
      writeFileSync(join(dir, 'src', 'renderer', 'Page.tsx'), "import { load } from '../core/loader'\nexport const x = load\n")
      writeFileSync(join(dir, 'src', 'core', 'loader.ts'), "import type { T } from './types'\nexport { join } from 'node:path'\nexport const load = 1\n")
      writeFileSync(join(dir, 'src', 'core', 'types.ts'), "import { readFileSync } from 'node:fs'\nexport type T = typeof readFileSync\n")
      const problems = nodeImportsReachedFromWindow(join(dir, 'src', 'renderer'), join(dir, 'src', 'core').replace(/core$/, ''))
      expect(problems).toEqual(['node:path is imported as a value: src/renderer/Page.tsx > src/core/loader.ts'])
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  })
})
