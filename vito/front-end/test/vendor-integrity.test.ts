import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkVendor } from '../scripts/check-vendor.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const FOURTH = 'src/app.tsx'
const FOURTH_REASON = 'the surface reads its run id from the URL, upstream read it from the route props'

function scratchCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'vito-vendor-'))
  cpSync(join(ROOT, 'vendor-manifest.json'), join(dir, 'vendor-manifest.json'))
  for (const entry of ['src', 'public']) cpSync(join(ROOT, entry), join(dir, entry), { recursive: true })
  cpSync(join(ROOT, 'LICENSE.cezar'), join(dir, 'LICENSE.cezar'))
  return dir
}

function editManifest(dir: string, change: (manifest: any) => void) {
  const manifestPath = join(dir, 'vendor-manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  change(manifest)
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
}

function sha256Of(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function declareFourthHandEdit(dir: string) {
  const target = join(dir, FOURTH)
  writeFileSync(target, readFileSync(target, 'utf8') + '\n')
  editManifest(dir, (manifest) => {
    manifest.files[FOURTH].sha256 = sha256Of(target)
    manifest.files[FOURTH].handEdit = FOURTH_REASON
    manifest.transformPolicy.handEdits.push(FOURTH)
    manifest.transformPolicy.handEditCount += 1
  })
}

function runCli(root: string) {
  return spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-vendor.mjs'), root], {
    encoding: 'utf8',
    timeout: 120_000,
  })
}

describe('vendor integrity — the manifest has a consumer', () => {
  const committedHandEdits = () => JSON.parse(readFileSync(join(ROOT, 'vendor-manifest.json'), 'utf8')).transformPolicy.handEditCount as number

  it('passes on the tree as committed', () => {
    const result = checkVendor(ROOT)
    expect(result.problems, result.problems.join('\n')).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.checked).toBeGreaterThan(800)
    expect(result.handEdits).toBe(committedHandEdits())
  })

  it('passes with a fourth declared hand edit that touched only the manifest and the file', () => {
    const dir = scratchCopy()
    try {
      declareFourthHandEdit(dir)
      const result = checkVendor(dir)
      expect(result.problems, result.problems.join('\n')).toEqual([])
      expect(result.ok).toBe(true)
      expect(result.handEdits).toBe(committedHandEdits() + 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('derives the success message count instead of hard-coding it', () => {
    const base = committedHandEdits()
    const committed = runCli(ROOT)
    expect(committed.status).toBe(0)
    expect(committed.stdout).toContain(`${base} declared hand edits live in vendor-manifest.json`)
    const dir = scratchCopy()
    try {
      declareFourthHandEdit(dir)
      const fourth = runCli(dir)
      expect(fourth.status).toBe(0)
      expect(fourth.stdout).toContain(`${base + 1} declared hand edits live in vendor-manifest.json`)
      expect(fourth.stdout).not.toContain('three declared ones')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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
      expect(result.problems.join('\n')).toContain('one hand-edit entry in vendor-manifest.json')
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

  it('catches a hand edit deleted from the tree', () => {
    const dir = scratchCopy()
    try {
      unlinkSync(join(dir, 'src', 'api', 'client.ts'))
      const result = checkVendor(dir)
      expect(result.ok).toBe(false)
      expect(result.problems.join('\n')).toContain('src/api/client.ts')
      expect(result.problems.join('\n')).toContain('in vendor-manifest.json but not in the tree')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('catches a hand edit the transformPolicy.handEdits list does not name', () => {
    const dir = scratchCopy()
    try {
      const target = join(dir, FOURTH)
      writeFileSync(target, readFileSync(target, 'utf8') + '\n')
      editManifest(dir, (manifest) => {
        manifest.files[FOURTH].sha256 = sha256Of(target)
        manifest.files[FOURTH].handEdit = FOURTH_REASON
        manifest.transformPolicy.handEditCount += 1
      })
      const result = checkVendor(dir)
      expect(result.ok).toBe(false)
      expect(result.problems.join('\n')).toContain(`${FOURTH}: declares a hand edit transformPolicy.handEdits does not list`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('catches a listed hand edit no file entry declares', () => {
    const dir = scratchCopy()
    try {
      editManifest(dir, (manifest) => {
        manifest.transformPolicy.handEdits.push('src/ghost.ts')
        manifest.transformPolicy.handEditCount += 1
      })
      const result = checkVendor(dir)
      expect(result.ok).toBe(false)
      expect(result.problems.join('\n')).toContain('src/ghost.ts: transformPolicy.handEdits lists a hand edit with no manifest file entry')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('catches a handEditCount that disagrees with the file entries', () => {
    const dir = scratchCopy()
    try {
      const before = JSON.parse(readFileSync(join(dir, 'vendor-manifest.json'), 'utf8')).transformPolicy.handEditCount
      editManifest(dir, (manifest) => {
        manifest.transformPolicy.handEditCount += 1
      })
      const result = checkVendor(dir)
      expect(result.ok).toBe(false)
      expect(result.problems.join('\n')).toContain(
        `transformPolicy.handEditCount is ${before + 1} but the file entries derive ${before}`,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('catches a declared hand edit whose reason is blank', () => {
    const dir = scratchCopy()
    try {
      editManifest(dir, (manifest) => {
        manifest.files['src/api/client.ts'].handEdit = '   '
      })
      const result = checkVendor(dir)
      expect(result.ok).toBe(false)
      expect(result.problems.join('\n')).toContain('src/api/client.ts: declares a hand edit with no reason')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
