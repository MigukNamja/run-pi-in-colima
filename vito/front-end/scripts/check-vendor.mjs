#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const VENDORED_ROOTS = ['src', 'public']
const VENDORED_ASSETS = ['LICENSE.cezar']

function walk(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, acc)
    else if (entry.isFile()) acc.push(full)
    else throw new Error(`a symlink or special file is vendored: ${full} — vendored files are plain files`)
  }
  return acc
}

function collectOnDisk(root) {
  const files = new Set()
  const problems = []
  for (const dir of VENDORED_ROOTS) {
    const full = join(root, dir)
    if (!existsSync(full)) {
      problems.push(`vendored directory is missing: ${dir}/`)
      continue
    }
    for (const file of walk(full)) files.add(relative(root, file))
  }
  for (const file of VENDORED_ASSETS) if (existsSync(join(root, file))) files.add(file)
  return { files, problems }
}

function digestOf(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function digestMap(root, files) {
  const digests = new Map()
  for (const file of files) digests.set(file, digestOf(readFileSync(join(root, file))))
  return digests
}

function declaredHandEditsOf(recorded) {
  return new Set(Object.entries(recorded).filter(([, entry]) => entry.handEdit).map(([file]) => file))
}

function untraceableViolation(file, recorded) {
  if (recorded[file]) return null
  return `${file}: in the tree but not in vendor-manifest.json — a vendored file must be traceable to an upstream blob`
}

function digestViolation(file, recorded, digests) {
  const entry = recorded[file]
  if (!entry) return null
  const digest = digests.get(file)
  if (digest === entry.sha256) return null
  return `${file}: sha256 ${digest} does not match the manifest's ${entry.sha256} — the file changed after it was vendored. Either revert it, or record the change as one hand-edit entry in vendor-manifest.json (the new digest, the reason, the handEdits list, the count)`
}

function orphanedProvenanceViolation(file, onDisk) {
  if (onDisk.has(file)) return null
  return `${file}: in vendor-manifest.json but not in the tree — a deleted vendored file leaves its provenance behind`
}

function unlistedHandEditViolation(file, listedHandEdits) {
  if (listedHandEdits.has(file)) return null
  return `${file}: declares a hand edit transformPolicy.handEdits does not list — the manifest is the one ledger, keep its two halves in lockstep`
}

function listedButUndeclaredViolation(path, declaredHandEdits, recorded) {
  if (declaredHandEdits.has(path)) return null
  if (!recorded[path]) return `${path}: transformPolicy.handEdits lists a hand edit with no manifest file entry`
  return `${path}: transformPolicy.handEdits lists a hand edit the file entry does not declare`
}

function handEditCountViolation(count, derived) {
  if (count === derived) return null
  return `transformPolicy.handEditCount is ${JSON.stringify(count)} but the file entries derive ${derived} — the count is derived, keep it equal`
}

function blankHandEditReasonViolation(file, entry) {
  if (!entry.handEdit || entry.handEdit.trim()) return null
  return `${file}: declares a hand edit with no reason`
}

function collectProblems(violations) {
  return violations.filter((violation) => violation !== null)
}

export function checkVendor(root = resolve(import.meta.dirname, '..')) {
  const manifestPath = join(root, 'vendor-manifest.json')
  if (!existsSync(manifestPath)) return { ok: false, problems: ['vendor-manifest.json is missing'], checked: 0 }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const recorded = manifest.files ?? {}
  const listedHandEdits = new Set(manifest.transformPolicy?.handEdits ?? [])
  const onDisk = collectOnDisk(root)
  const traceable = [...onDisk.files].filter((file) => recorded[file]).sort()
  const digests = digestMap(root, traceable)
  const handEdits = declaredHandEditsOf(recorded)
  const problems = collectProblems([
    ...onDisk.problems,
    ...[...onDisk.files].sort().flatMap((file) => [untraceableViolation(file, recorded), digestViolation(file, recorded, digests)]),
    ...Object.keys(recorded).sort().map((file) => orphanedProvenanceViolation(file, onDisk.files)),
    ...[...handEdits].map((file) => unlistedHandEditViolation(file, listedHandEdits)),
    ...[...listedHandEdits].map((path) => listedButUndeclaredViolation(path, handEdits, recorded)),
    ...Object.entries(recorded).map(([file, entry]) => blankHandEditReasonViolation(file, entry)),
    handEditCountViolation(manifest.transformPolicy?.handEditCount, handEdits.size),
  ])
  return { ok: problems.length === 0, problems, checked: onDisk.files.size, handEdits: handEdits.size }
}

if (import.meta.filename === process.argv[1]) {
  const rootArg = process.argv[2]
  const result = checkVendor(rootArg ? resolve(rootArg) : undefined)
  for (const problem of result.problems) console.error(`check-vendor: ${problem}`)
  if (!result.ok) {
    console.error(`check-vendor: ${result.problems.length} problem(s) across ${result.checked} vendored files`)
    process.exit(1)
  }
  console.log(
    `check-vendor: ${result.checked} vendored files match their recorded digests, ${result.handEdits} declared hand edits live in vendor-manifest.json — the upstream-side comparison needs a clone (the importer recipe in vendor-manifest.json)`,
  )
}
