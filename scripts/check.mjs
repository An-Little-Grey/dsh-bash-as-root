#!/usr/bin/env node
// Repository checks: JavaScript syntax, manifest fields, metadata and packaging.
// No dependencies; run with `npm run check`.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const problems = []
const fail = message => problems.push(message)

function readJson(relative) {
  try {
    return JSON.parse(readFileSync(join(root, relative), 'utf8'))
  } catch (error) {
    fail(`${relative}: ${error.message}`)
    return undefined
  }
}

for (const file of ['index.js', 'client.js']) {
  const result = spawnSync(process.execPath, ['--check', join(root, file)], { encoding: 'utf8' })
  if (result.status !== 0) fail(`${file}: ${(result.stderr || '').trim() || 'syntax check failed'}`)
}

const pkg = readJson('package.json')
const en = readJson('locale/en.json')
const zh = readJson('locale/zh.json')

if (pkg) {
  for (const field of ['name', 'version', 'description', 'license', 'type', 'exports', 'files', 'dsh', 'engines']) {
    if (pkg[field] === undefined) fail(`package.json: missing "${field}"`)
  }
  if (pkg.private === true) fail('package.json: "private": true blocks a public release')
  if (!pkg.engines?.dsh) fail('package.json: missing engines.dsh')

  const patchFile = pkg.dsh?.bundle?.patch
  if (!patchFile || !existsSync(join(root, patchFile))) {
    fail(`package.json: dsh.bundle.patch points to a missing file (${patchFile})`)
  } else {
    const patch = readFileSync(join(root, patchFile), 'utf8')
    if (!patch.includes(`name: '${pkg.name}'`)) fail(`${patchFile}: no row named '${pkg.name}'`)
    if (!patch.includes('id: bash-as-root')) fail(`${patchFile}: no bash-as-root row id`)
  }
  for (const [name, target] of Object.entries(pkg.exports ?? {})) {
    if (typeof target !== 'string' || target.includes('*')) continue
    if (!existsSync(join(root, target))) fail(`package.json: exports["${name}"] -> ${target} is missing`)
  }
  for (const item of pkg.files ?? []) {
    if (item.includes('*')) continue
    if (!existsSync(join(root, item))) fail(`package.json: files lists missing ${item}`)
  }
  if (pkg.dsh?.client) {
    const clientSource = readFileSync(join(root, 'client.js'), 'utf8')
    if (!clientSource.includes(`id: '${pkg.name}'`)) fail('client.js: module id must equal the package name')
  }
  if (pkg.dsh?.bundle) {
    const size = statSync(join(root, 'icon.svg')).size
    if (size > 256 * 1024) fail(`icon.svg: ${size} bytes is over the 256 KiB limit`)
  }
}

for (const [file, data] of [['locale/en.json', en], ['locale/zh.json', zh]]) {
  if (!data?.meta?.title) fail(`${file}: missing meta.title`)
  if (!data?.meta?.description) fail(`${file}: missing meta.description`)
  const detail = data?.meta?.detail
  if (!detail || !existsSync(join(root, detail))) fail(`${file}: meta.detail points to a missing file`)
}

for (const required of ['README.md', 'README.zh.md', 'LICENSE', 'CHANGELOG.md', 'SECURITY.md', 'CONTRIBUTING.md', 'docs/DETAIL.md', 'icon.svg']) {
  if (!existsSync(join(root, required))) fail(`missing ${required}`)
}

if (existsSync(join(root, 'README.md')) && !readFileSync(join(root, 'README.md'), 'utf8').includes('README.zh.md')) {
  fail('README.md: missing a link to README.zh.md')
}
if (existsSync(join(root, 'README.zh.md')) && !readFileSync(join(root, 'README.zh.md'), 'utf8').includes('README.md')) {
  fail('README.zh.md: missing a link back to README.md')
}

const localeFiles = readdirSync(join(root, 'locale')).filter(name => name.endsWith('.json')).sort()
if (localeFiles.join(',') !== 'en.json,zh.json') fail(`locale/: expected en.json and zh.json, got ${localeFiles.join(', ')}`)

if (problems.length > 0) {
  for (const problem of problems) console.error(`check: ${problem}`)
  process.exitCode = 1
} else {
  console.log('check: ok')
}
