import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// Minisign's prehashed Ed25519 format, including its signed trusted comment.
// Node supplies the cryptography; no private key is needed to verify a release.
export async function verifyInstaller(
  path,
  encodedSignature,
  encodedKey,
  version,
) {
  const lines = Buffer.from(encodedSignature.trim(), 'base64')
    .toString('utf8')
    .trimEnd()
    .split(/\r?\n/)
  const keyLines = Buffer.from(encodedKey, 'base64')
    .toString('utf8')
    .trimEnd()
    .split(/\r?\n/)
  const key = Buffer.from(keyLines[1] ?? '', 'base64')
  const signature = Buffer.from(lines[1] ?? '', 'base64')
  const globalSignature = Buffer.from(lines[3] ?? '', 'base64')
  if (
    key.length !== 42 ||
    signature.length !== 74 ||
    signature.subarray(0, 2).toString() !== 'ED' ||
    !key.subarray(2, 10).equals(signature.subarray(2, 10)) ||
    globalSignature.length !== 64 ||
    !lines[2]?.startsWith('trusted comment: ')
  )
    throw new Error(
      'La firma del instalador no corresponde a la clave pública.',
    )
  const publicKey = createPublicKey({
    key: Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      key.subarray(10),
    ]),
    format: 'der',
    type: 'spki',
  })
  const info = await stat(path)
  if (!info.isFile() || info.size < 1 || info.size > 64 * 1024 * 1024)
    throw new Error('El tamaño del instalador está fuera de los límites.')
  const blake = createHash('blake2b512'),
    sha = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    blake.update(chunk)
    sha.update(chunk)
  }
  const trusted = lines[2].slice('trusted comment: '.length)
  if (
    !verify(null, blake.digest(), publicKey, signature.subarray(10)) ||
    !verify(
      null,
      Buffer.concat([signature.subarray(10), Buffer.from(trusted)]),
      publicKey,
      globalSignature,
    )
  )
    throw new Error('La firma o el contenido del instalador no son válidos.')
  if (!trusted.split('\t').includes(`version:${version}`))
    throw new Error('La versión firmada no coincide con la versión anunciada.')
  return { sha256: sha.digest('hex'), bytes: info.size }
}

async function main() {
  const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'))
  const version = config.version,
    tag = `desktop-v${version}`,
    name = `Auditorium-Windows-${version}-x64-setup.exe`,
    mode = process.argv[2],
    directory = resolve(process.argv[3] ?? 'release/windows')
  if (!/^\d+\.\d+\.\d+-beta\.\d+$/.test(version))
    throw new Error('Este canal sólo publica versiones beta explícitas.')
  if (mode === 'prepare') {
    const source = resolve(
      process.argv[4] ??
        `src-tauri/target/release/bundle/nsis/${config.productName}_${version}_x64-setup.exe`,
    )
    const signature = (await readFile(`${source}.sig`, 'utf8')).trim()
    const result = await verifyInstaller(
      source,
      signature,
      config.plugins.updater.pubkey,
      version,
    )
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim()
    if (
      execFileSync('git', ['status', '--porcelain'], {
        encoding: 'utf8',
      }).trim()
    )
      throw new Error(
        'La publicación requiere un checkout limpio y confirmado.',
      )
    await mkdir(directory, { recursive: true })
    await copyFile(source, join(directory, name))
    await writeFile(join(directory, `${name}.sig`), `${signature}\n`)
    const notes =
      'Beta de Windows x64 con archivos y respaldos nativos. ' +
      'Actualización que conserva la biblioteca y el diseño. ' +
      'Requiere WebView2; el instalador puede descargarlo si falta. ' +
      'Sin certificado Authenticode de editor de Windows.'
    await writeFile(
      join(directory, 'latest.json'),
      JSON.stringify(
        {
          version,
          notes,
          pub_date: new Date().toISOString(),
          platforms: {
            'windows-x86_64': {
              signature,
              url: `https://github.com/NicoCG32/Auditorium/releases/download/${tag}/${name}`,
            },
          },
        },
        null,
        2,
      ) + '\n',
    )
    await writeFile(
      join(directory, 'build-info.json'),
      JSON.stringify(
        {
          version,
          tag,
          commit,
          platform: 'windows-x86_64',
          installer: name,
          ...result,
          authenticode: false,
        },
        null,
        2,
      ) + '\n',
    )
    await writeFile(
      join(directory, 'SHA256SUMS'),
      `${result.sha256}  ${name}\n`,
    )
    await writeFile(
      join(directory, 'release-notes.md'),
      `${notes}\n\n` +
        `Descarga **${name}** para instalar. Los ZIP de código fuente no son el instalador.\n\n` +
        'Para traer la colección web: guarda un respaldo completo y ábrelo en **Ajustes → Respaldos**. ' +
        'La cuenta sincroniza metadatos; el audio y el diseño se trasladan mediante respaldo. ' +
        'Los originales vinculados permanecen en su ubicación.\n\n' +
        'Si Windows impide la ejecución, puedes seguir usando la web sin desactivar sus protecciones. ' +
        'Esta entrega no incluye Android.\n\n' +
        `[Guía de instalación, respaldo y actualización](https://github.com/NicoCG32/Auditorium/blob/${tag}/docs/WINDOWS.md).\n\n` +
        `Fuente: ${commit}. SHA-256: \`${result.sha256}\`.\n`,
    )
  } else if (mode === 'verify') {
    const manifest = JSON.parse(
      await readFile(join(directory, 'latest.json'), 'utf8'),
    )
    const build = JSON.parse(
      await readFile(join(directory, 'build-info.json'), 'utf8'),
    )
    const platform = manifest.platforms?.['windows-x86_64']
    if (
      manifest.version !== version ||
      build.version !== version ||
      build.tag !== tag ||
      build.installer !== name ||
      basename(new URL(platform.url).pathname) !== name ||
      platform.url !==
        `https://github.com/NicoCG32/Auditorium/releases/download/${tag}/${name}` ||
      build.commit !==
        execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    )
      throw new Error('El manifiesto no corresponde a esta fuente y versión.')
    const signature = (
      await readFile(join(directory, `${name}.sig`), 'utf8')
    ).trim()
    if (signature !== platform.signature)
      throw new Error('La firma publicada y la del manifiesto no coinciden.')
    const result = await verifyInstaller(
      join(directory, name),
      signature,
      config.plugins.updater.pubkey,
      version,
    )
    if (
      result.sha256 !== build.sha256 ||
      result.bytes !== build.bytes ||
      (await readFile(join(directory, 'SHA256SUMS'), 'utf8')) !==
        `${result.sha256}  ${name}\n`
    )
      throw new Error('La huella del instalador publicado no coincide.')
  } else throw new Error('Usa prepare o verify y el directorio de entrega.')
  console.log(`Windows ${version}: ${mode} correcto.`)
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await main()
