import { describe, expect, it } from 'vitest'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkVendor } from '../scripts/check-vendor.mjs'

const ROOT = resolve(import.meta.dirname, '..')

function scratchCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'vito-vendor-'))
  cpSync(join(ROOT, 'vendor-manifest.json'), join(dir, 'vendor-manifest.json'))
  for (const entry of ['src', 'public']) cpSync(join(ROOT, entry), join(dir, entry), { recursive: true })
  cpSync(join(ROOT, 'LICENSE.cezar'), join(dir, 'LICENSE.cezar'))
  return dir
}

describe('vendor integrity — the manifest has a consumer', () => {
  it('passes on the tree as committed', () => {
    const result = checkVendor(ROOT)
    expect(result.problems, result.problems.join('\n')).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.checked).toBeGreaterThan(800)
    expect(result.handEdits).toBe(3)
  })

  it('catches an in-place edit of a vendored file', () => {
    const dir = scratchCopy()
    try {
      const target = join(dir, 'src', 'app.tsx')
      writeFileSync(target, readFileSync(target, 'utf8') + '\n')
      const result = checkVendor(dir)
      expect(result.ok).toBe(false)
      expect(result.problems.join('\n')).toContain('src/app.tsx')
      expect(result.problems.join('\n')).toContain('does not match the manifest')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('catches a vendored addition the manifest does not know', () => {
    const dir = scratchCopy()
    try {
      writeFileSync(join(dir, 'src', 'smuggled.ts'), 'export const x = 1\n')
      const result = checkVendor(dir)
      expect(result.ok).toBe(false)
      expect(result.problems.join('\n')).toContain('src/smuggled.ts')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('catches a vendored deletion that leaves its provenance behind', () => {
    const dir = scratchCopy()
    try {
      unlinkSync(join(dir, 'src', 'app.tsx'))
      const result = checkVendor(dir)
      expect(result.ok).toBe(false)
      expect(result.problems.join('\n')).toContain('in vendor-manifest.json but not in the tree')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('catches a fourth hand edit nobody declared', () => {
    const dir = scratchCopy()
    try {
      const manifestPath = join(dir, 'vendor-manifest.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      manifest.files['src/app.tsx'].handEdit = 'an undeclared reason'
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
      const result = checkVendor(dir)
      expect(result.ok).toBe(false)
      expect(result.problems.join('\n')).toContain('a hand edit the checker does not know')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
