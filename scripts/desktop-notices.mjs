import { execFileSync } from 'node:child_process'
import {
  readFile,
  readdir,
  realpath,
  stat,
  mkdir,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const supplements = JSON.parse(
  await readFile(join(root, 'src-tauri', 'licenses', 'sources.json'), 'utf8'),
)
const manifest = join(root, 'src-tauri', 'Cargo.toml')
const cargo = (args) =>
  execFileSync('cargo', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
const selected = new Set(
  cargo([
    'tree',
    '--locked',
    '--manifest-path',
    manifest,
    '--target',
    'x86_64-pc-windows-msvc',
    '--edges',
    'normal',
    '--prefix',
    'none',
    '--format',
    '{p}',
  ])
    .split('\n')
    .map((line) => line.match(/^([\w-]+) v([^\s]+)/u))
    .filter(Boolean)
    .map((match) => `${match[1]}@${match[2]}`),
)
const metadata = JSON.parse(
  cargo([
    'metadata',
    '--locked',
    '--format-version',
    '1',
    '--manifest-path',
    manifest,
    '--filter-platform',
    'x86_64-pc-windows-msvc',
  ]),
)
const packages = metadata.packages
  .filter(
    (p) =>
      selected.has(`${p.name}@${p.version}`) && p.name !== 'auditorium-desktop',
  )
  .map((p) => ({
    name: p.name,
    version: p.version,
    license: p.license,
    root: dirname(p.manifest_path),
    licenseFile: p.license_file,
    kind: 'Rust',
  }))
const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
for (const [location, entry] of Object.entries(lock.packages)) {
  if (!location.startsWith('node_modules/') || entry.dev === true) continue
  const directory = resolve(root, location)
  if (!directory.startsWith(join(root, 'node_modules') + sep))
    throw new Error('Paquete fuera de node_modules.')
  try {
    const pkg = JSON.parse(
      await readFile(join(directory, 'package.json'), 'utf8'),
    )
    packages.push({
      name: pkg.name,
      version: pkg.version,
      license: pkg.license,
      root: directory,
      kind: 'JavaScript',
    })
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
packages.sort((a, b) =>
  `${a.kind}:${a.name}:${a.version}`.localeCompare(
    `${b.kind}:${b.name}:${b.version}`,
    'en',
  ),
)
const missing = []
let text =
  'Auditórium — third-party notices for Windows x64\n\nApplication licensing: LICENSE, NOTICE and LICENSING.md.\nWebView2 is installed and licensed separately by Microsoft.\nThe following notices reproduce licenses from the locked dependency sources.\n\n'
for (const pkg of packages) {
  const base = await realpath(pkg.root)
  const candidates = (await readdir(base, { withFileTypes: true }))
    .filter(
      (f) =>
        f.isFile() &&
        /^(licen[cs]e|copying|notice|copyright)([-._]|$)/iu.test(f.name),
    )
    .map((f) => join(base, f.name))
  if (pkg.licenseFile) candidates.push(resolve(base, pkg.licenseFile))
  for (const folder of ['LICENSES', 'licenses']) {
    try {
      for (const file of await readdir(join(base, folder), {
        withFileTypes: true,
      }))
        if (file.isFile()) candidates.push(join(base, folder, file.name))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  let unique = [...new Set(candidates)].sort()
  const supplement = supplements[`${pkg.name}@${pkg.version}`]
  let allowed = base
  if (!unique.length && supplement) {
    allowed = await realpath(join(root, 'src-tauri', 'licenses', 'sources'))
    unique = [join(allowed, supplement.file)]
  }
  if (!unique.length) {
    missing.push({ name: pkg.name, version: pkg.version, root: pkg.root })
    continue
  }
  text += `${'='.repeat(72)}\n${pkg.kind}: ${pkg.name}@${pkg.version}\nDeclared license: ${typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license)}\n`
  if (pkg.kind === 'Rust')
    text += `Source package: https://crates.io/api/v1/crates/${pkg.name}/${pkg.version}/download\n`
  if (supplement?.source) text += `Upstream source: ${supplement.source}\n`
  text += '\n'
  for (const candidate of unique) {
    const source = await realpath(candidate)
    if (
      !source.startsWith(allowed + sep) ||
      (await stat(source)).size > 1024 * 1024
    )
      throw new Error(`Archivo de licencia inesperado: ${pkg.name}.`)
    if (supplement) text += `Source: ${supplement.url}\n`
    text += `--- ${source.slice(allowed.length + 1).replaceAll('\\', '/')} ---\n${(await readFile(source, 'utf8')).replaceAll('\r\n', '\n').trim()}\n\n`
  }
}
const output = join(root, 'src-tauri', 'licenses', 'THIRD_PARTY_NOTICES.txt')
if (missing.length) {
  await writeFile(
    join(root, '.vitest', 'windows-license-missing.json'),
    JSON.stringify(missing, null, 2),
  )
  throw new Error(
    `Falta revisar licencias: ${missing.map((p) => p.name + '@' + p.version).join(', ')}.`,
  )
}
await mkdir(dirname(output), { recursive: true })
await writeFile(output, text.replace(/[\t ]+$/gm, '').trimEnd() + '\n')
console.log(
  `Avisos de Windows generados: ${packages.filter((p) => p.kind === 'Rust').length} paquetes Rust y ${packages.filter((p) => p.kind === 'JavaScript').length} JavaScript.`,
)
