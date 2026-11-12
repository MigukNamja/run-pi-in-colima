import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const APP = resolve(import.meta.dirname, '..')
const MANIFEST = resolve(APP, '..', '..', 'domains.json')
const vitePackage = createRequire(join(APP, 'package.json')).resolve('vite/package.json')
const VITE_BIN = join(dirname(vitePackage), 'bin', 'vite.js')
const DEP_TREE = dirname(dirname(vitePackage))
const BUILD_COMMAND = 'npm --prefix vito/front-end run build'

type ManifestDomain = { name: string; suite: { command: string; tap: boolean; bite: boolean }[] }

function frontEndDomain(): ManifestDomain {
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as { domains: ManifestDomain[] }
  const domain = manifest.domains.find((entry) => entry.name === 'vito/front-end')
  expect(domain, 'domains.json declares a vito/front-end domain').toBeDefined()
  return domain as ManifestDomain
}

function copyApp(dir: string): void {
  for (const name of ['index.html', 'vite.config.ts', 'vitest.config.ts', 'tsconfig.json', 'package.json']) {
    cpSync(join(APP, name), join(dir, name))
  }
  for (const name of ['public', 'src']) {
    cpSync(join(APP, name), join(dir, name), { recursive: true })
  }
  symlinkSync(DEP_TREE, join(dir, 'node_modules'), 'dir')
}

function stripAliases(dir: string): void {
  for (const name of ['vite.config.ts', 'vitest.config.ts']) {
    const path = join(dir, name)
    const lines = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => !line.includes('@open-mercato'))
    writeFileSync(path, lines.join('\n'))
  }
  const tsconfigPath = join(dir, 'tsconfig.json')
  const tsconfig = JSON.parse(readFileSync(tsconfigPath, 'utf8')) as {
    compilerOptions: { paths: Record<string, string[]> }
  }
  for (const key of Object.keys(tsconfig.compilerOptions.paths)) {
    if (key.startsWith('@open-mercato')) delete tsconfig.compilerOptions.paths[key]
  }
  writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2))
}

describe('the bundle build the cockpit README documents', () => {
  it('is a declared entry of the vito/front-end domain suite', () => {
    const build = frontEndDomain().suite.find((entry) => entry.command === BUILD_COMMAND)
    expect(
      build,
      `${BUILD_COMMAND} must be a suite entry — without the row the boundary never builds the bundle, and the README's missing-module failure mode stays reachable while every gate stays green`,
    ).toBeDefined()
    expect(build?.tap).toBe(false)
    expect(build?.bite).toBe(false)
  })

  it(
    'fails when an @open-mercato import escapes every alias home — vite.config.ts, tsconfig.json and vitest.config.ts',
    { timeout: 120_000 },
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'vito-front-end-buildpin-'))
      try {
        copyApp(dir)
        stripAliases(dir)
        const run = spawnSync(process.execPath, [VITE_BIN, 'build'], {
          cwd: dir,
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
          timeout: 90_000,
        })
        const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}\n${run.error ? String(run.error) : ''}`
        expect(run.status, `the build must fail on the escaped alias; output:\n${output}`).not.toBe(0)
        expect(output).toContain('@open-mercato/cezar-api-client')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
