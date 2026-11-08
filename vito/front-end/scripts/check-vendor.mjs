#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const VENDORED_ROOTS = ['src', 'public']
const VENDORED_ASSETS = ['LICENSE.cezar']
const HAND_EDITS = new Set(['src/api/client.ts', 'src/api-client/client.ts', 'src/test-setup.ts'])

function walk(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, acc)
    else if (entry.isFile()) acc.push(full)
    else throw new Error(`a symlink or special file is vendored: ${full} — vendored files are plain files`)
  }
  return acc
}

export function checkVendor(root = resolve(import.meta.dirname, '..')) {
  const problems = []
  const manifestPath = join(root, 'vendor-manifest.json')
  if (!existsSync(manifestPath)) return { ok: false, problems: ['vendor-manifest.json is missing'], checked: 0 }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const recorded = manifest.files ?? {}

  const onDisk = new Set()
  for (const dir of VENDORED_ROOTS) {
    const full = join(root, dir)
    if (!existsSync(full)) {
      problems.push(`vendored directory is missing: ${dir}/`)
      continue
    }
    for (const file of walk(full)) onDisk.add(relative(root, file))
  }
  for (const file of VENDORED_ASSETS) if (existsSync(join(root, file))) onDisk.add(file)

  for (const file of [...onDisk].sort()) {
    if (!recorded[file]) {
      problems.push(`${file}: in the tree but not in vendor-manifest.json — a vendored file must be traceable to an upstream blob`)
      continue
    }
    const bytes = readFileSync(join(root, file))
    const digest = createHash('sha256').update(bytes).digest('hex')
    if (digest !== recorded[file].sha256) {
      problems.push(
        `${file}: sha256 ${digest} does not match the manifest's ${recorded[file].sha256} — the file changed after it was vendored. Either revert it, or record the change as a hand edit in vendor-manifest.json and NOTICE`,
      )
    }
  }

  for (const file of Object.keys(recorded).sort()) {
    if (!onDisk.has(file)) problems.push(`${file}: in vendor-manifest.json but not in the tree — a deleted vendored file leaves its provenance behind`)
  }

  const declaredHandEdits = new Set(Object.entries(recorded).filter(([, e]) => e.handEdit).map(([f]) => f))
  for (const file of declaredHandEdits) {
    if (!HAND_EDITS.has(file)) problems.push(`${file}: declares a hand edit the checker does not know — add it here, in NOTICE and in ADR-0037`)
  }
  for (const file of HAND_EDITS) {
    if (!declaredHandEdits.has(file)) problems.push(`${file}: a known hand edit that no longer declares itself in vendor-manifest.json`)
  }

  for (const [file, entry] of Object.entries(recorded)) {
    if (entry.handEdit && !entry.handEdit.trim()) problems.push(`${file}: declares a hand edit with no reason`)
  }

  return { ok: problems.length === 0, problems, checked: onDisk.size, handEdits: declaredHandEdits.size }
}

if (import.meta.filename === process.argv[1]) {
  const result = checkVendor()
  for (const problem of result.problems) console.error(`check-vendor: ${problem}`)
  if (!result.ok) {
    console.error(`check-vendor: ${result.problems.length} problem(s) across ${result.checked} vendored files`)
    process.exit(1)
  }
  console.log(
    `check-vendor: ${result.checked} vendored files match their recorded digests, ${result.handEdits} hand edits are the three declared ones — the upstream-side comparison needs a clone (the importer recipe in vendor-manifest.json)`,
  )
}
