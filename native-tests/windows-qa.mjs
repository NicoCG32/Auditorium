// Acceptance runner for an installed, separately identified QA application.
// Real UI → native commands → disk, with queued file selections only in test-support builds.
import { chromium, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  stat,
  writeFile,
} from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { captureStorage } from './storage.mjs'
import { legacyFixture } from './fixture.mjs'

const directory = resolve(
  process.env.AUDITORIUM_QA_DIRECTORY ?? '.vitest/windows-qa/host',
)
const command = process.argv[2] ?? 'media'
const processInfo = JSON.parse(
  await readFile(join(directory, 'process.json'), 'utf8'),
)
const browser = await chromium.connectOverCDP(
  `http://127.0.0.1:${processInfo.port}`,
)
const page = browser
  .contexts()[0]
  .pages()
  .find((p) => p.url().startsWith('http://tauri.localhost/'))
if (!page) throw new Error('No se encontró el WebView2 de la instalación QA.')
await page.waitForFunction(
  () => typeof window.__TAURI_INTERNALS__?.invoke === 'function',
)
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
const info = await page.evaluate(() =>
  window.__TAURI_INTERNALS__.invoke('desktop_info'),
)
if (!info.dataLocation.includes('.qa.'))
  throw new Error('Sólo se permiten perfiles de QA.')
await page.route('https://coverartarchive.org/**', (route) => route.abort())
async function select(kind, paths) {
  await writeFile(processInfo.dialogs, JSON.stringify([{ kind, paths }]))
}
async function settings(name) {
  await page.getByRole('button', { name: 'Ajustes', exact: true }).click()
  await page.getByRole('button', { name, exact: true }).click()
}
async function album() {
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await page.getByRole('button', { name: 'Eclipse', exact: true }).click()
  const details = page.locator('details[data-album-area="audio"]')
  if (!(await details.evaluate((e) => e.open)))
    await details.locator('summary').click()
  await expect(
    page.getByRole('button', { name: 'Vincular archivos', exact: true }),
  ).toBeEnabled()
}
async function digest(path) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path)) hash.update(bytes)
  return hash.digest('hex')
}
async function writeLarge(path) {
  const bytes = 129 * 1024 * 1024 + 44,
    header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(bytes - 8, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(8000, 24)
  header.writeUInt32LE(16000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(bytes - 44, 40)
  const file = await open(path, 'w')
  try {
    await file.write(header)
    await file.truncate(bytes)
  } finally {
    await file.close()
  }
}
async function verifyRestored() {
  await expect(
    page.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toBeVisible({ timeout: 60000 })
  const expected = JSON.parse(
    await readFile(join(directory, 'metadata.json'), 'utf8'),
  )
  await settings('Respaldos')
  await select('save-json', [join(directory, 'restored-metadata.json')])
  await page
    .getByRole('button', {
      name: 'Descargar respaldo JSON sin audio',
      exact: true,
    })
    .click()
  await expect(
    page.getByText('Respaldo JSON guardado.', { exact: true }),
  ).toBeVisible()
  expect(
    JSON.parse(
      await readFile(join(directory, 'restored-metadata.json'), 'utf8'),
    ).data,
  ).toEqual(expected.data)
  const index = JSON.parse(
    await readFile(join(info.dataLocation, 'linked-files.json'), 'utf8'),
  )
  expect(index.media.length).toBeGreaterThanOrEqual(2)
  for (const row of index.media) expect(await digest(row.path)).toBe(row.sha256)
  for (const row of index.covers)
    expect(await digest(row.path)).toBe(row.metadata.sha256)
  expect(index.media.every((m) => m.path.endsWith('.wav'))).toBe(true)
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await expect(page.locator('.aud-app')).toHaveAttribute(
    'data-aud-theme',
    'light',
  )
  await expect(page.locator('.aud-app')).toHaveAttribute(
    'data-aud-wallpaper',
    'on',
  )
  if (index.covers.length)
    await expect(
      page.getByRole('img', { name: 'Portada de Eclipse' }).first(),
    ).toHaveAttribute('src', /^blob:/)
  await album()
  await expect(
    page.getByText('álbum-grande.wav', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', {
      name: 'Cargar audio: audio-ficticio.wav',
      exact: true,
    }),
  ).toBeVisible()
  await writeFile(
    join(directory, 'restore-result.json'),
    JSON.stringify(
      {
        metadataEqual: true,
        hashesEqual: true,
        designEqual: true,
        files: index.media.length,
        covers: index.covers.length,
        readableFiles: index.media.every((m) => m.path.endsWith('.wav')),
        errors,
      },
      null,
      2,
    ),
  )
}
try {
  if (command === 'seed') {
    await expect(
      page.getByRole('heading', { name: 'Aún no hay álbumes', exact: true }),
    ).toBeVisible({ timeout: 30000 })
    const source = await legacyFixture(page)
    const legacy = join(directory, 'legacy.zip'),
      destination = join(directory, 'seed-audio')
    await writeFile(legacy, source.archive)
    await mkdir(destination, { recursive: true })
    await settings('Respaldos')
    await select('open-backup', [legacy])
    await page
      .getByRole('button', { name: 'Abrir respaldo completo', exact: true })
      .click()
    await expect(
      page.getByRole('button', {
        name: 'Elegir carpeta y restaurar',
        exact: true,
      }),
    ).toBeVisible()
    await select('restore-folder', [destination])
    await page
      .getByRole('button', { name: 'Elegir carpeta y restaurar', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: 'Eclipse', exact: true }),
    ).toBeVisible({ timeout: 30000 })
    await expect(
      page.getByRole('img', { name: 'Portada de Eclipse' }).first(),
    ).toHaveAttribute('src', /^blob:/)
    await settings('Personalización')
    await page
      .getByLabel('Imagen de fondo', { exact: true })
      .setInputFiles(resolve('public/auditorium/icons/icon-512.png'))
    await expect(
      page.getByRole('button', { name: 'Quitar imagen', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: 'Mi colección', exact: true })
      .click()
    await writeFile(
      join(directory, 'seed-result.json'),
      JSON.stringify(
        { legacyZip3: true, coverOffline: true, personalDesign: true, errors },
        null,
        2,
      ),
    )
    console.log(
      'ZIP3 real restaurado con audio, portada JPEG sin conexión y diseño personal.',
    )
  } else if (command === 'media') {
    await mkdir(join(directory, 'originals'), { recursive: true })
    const original = join(directory, 'originals', 'álbum-grande.wav')
    await album()
    const previous = page
      .locator('[data-native-audio-drop] li')
      .filter({ has: page.getByText('álbum-grande.wav', { exact: true }) })
    if (await previous.count()) {
      const index = JSON.parse(
        await readFile(join(info.dataLocation, 'linked-files.json'), 'utf8'),
      )
      const originals = index.media
        .filter((r) => r.name === 'álbum-grande.wav')
        .map((r) => r.path)
      const count = await previous.count()
      for (let i = 0; i < count; i++) {
        await previous
          .first()
          .getByRole('button', { name: 'Quitar vínculo', exact: true })
          .click()
        await expect(previous).toHaveCount(count - i - 1)
      }
      for (const path of originals)
        expect((await stat(path)).size).toBeGreaterThan(129 * 1024 * 1024)
    }
    await writeLarge(original)
    await select('audio-files', [original])
    await page
      .getByRole('button', { name: 'Vincular archivos', exact: true })
      .click()
    await expect(
      page.getByText(
        'Archivos vinculados. Sus originales permanecen en su carpeta.',
        { exact: true },
      ),
    ).toBeVisible({ timeout: 30000 })
    await expect(
      page.getByText('álbum-grande.wav', { exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', {
        name: 'Cargar audio: álbum-grande.wav',
        exact: true,
      })
      .click()
    const audio = page.getByLabel('Audio personal: álbum-grande.wav', {
      exact: true,
    })
    await expect(
      page.getByRole('button', { name: 'Reproducir audio', exact: true }),
    ).toBeVisible({ timeout: 30000 })
    await audio.evaluate((e) => {
      e.muted = true
    })
    await page
      .getByRole('button', { name: 'Reproducir audio', exact: true })
      .click()
    await expect
      .poll(() => audio.evaluate((e) => e.currentTime), { timeout: 15000 })
      .toBeGreaterThan(0)
    await page
      .getByRole('button', { name: 'Pausar audio', exact: true })
      .click()
    const range = await audio.evaluate(async (e) => {
      const response = await fetch(e.src, { headers: { Range: 'bytes=0-' } })
      return {
        status: response.status,
        size: (await response.arrayBuffer()).byteLength,
        range: response.headers.get('Content-Range'),
      }
    })
    expect(range.status).toBe(206)
    expect(range.size).toBeLessThanOrEqual(1024 * 1024)
    await page
      .getByRole('button', { name: 'Cerrar audio', exact: true })
      .click()
    // A duplicate selection must not produce another link.
    await select('audio-files', [original])
    await page
      .getByRole('button', { name: 'Vincular archivos', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: 'Vincular archivos', exact: true }),
    ).toBeEnabled()
    expect(
      await page.getByText('álbum-grande.wav', { exact: true }).count(),
    ).toBe(1)
    // Moving a file is recoverable; the original bytes are never rewritten.
    const moved = join(directory, 'originals', 'reubicado.wav')
    await rename(original, moved)
    await album()
    await expect(
      page.getByRole('button', { name: 'Volver a ubicar', exact: true }),
    ).toBeVisible()
    await select('audio-relocate', [moved])
    await page
      .getByRole('button', { name: 'Volver a ubicar', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: 'Volver a ubicar', exact: true }),
    ).toHaveCount(0, { timeout: 30000 })
    await writeFile(
      join(directory, 'media-result.json'),
      JSON.stringify(
        {
          original: moved,
          size: (await stat(moved)).size,
          sha256: await digest(moved),
          range,
          errors,
        },
        null,
        2,
      ),
    )
    console.log(
      'Audio de 129 MiB vinculado, reproducido por rangos, sin duplicados y reubicado.',
    )
  } else if (command === 'backup') {
    const destination = join(directory, 'complete.auditorium')
    await settings('Respaldos')
    await select('save-backup', [destination])
    await page
      .getByRole('button', { name: 'Guardar respaldo completo', exact: true })
      .click()
    await expect(
      page.getByText('Respaldo completo guardado.', { exact: true }),
    ).toBeVisible({ timeout: 60000 })
    expect((await stat(destination)).size).toBeGreaterThan(129 * 1024 * 1024)
    await select('save-json', [join(directory, 'metadata.json')])
    await page
      .getByRole('button', {
        name: 'Descargar respaldo JSON sin audio',
        exact: true,
      })
      .click()
    await expect(
      page.getByText('Respaldo JSON guardado.', { exact: true }),
    ).toBeVisible()
    const metadata = JSON.parse(
      await readFile(join(directory, 'metadata.json'), 'utf8'),
    )
    expect(metadata.schemaVersion).toBe(9)
    await page
      .getByRole('button', { name: 'Mi colección', exact: true })
      .click()
    await writeFile(
      join(directory, 'before-update.json'),
      JSON.stringify(
        {
          info,
          storage: await captureStorage(page),
          index: JSON.parse(
            await readFile(
              join(info.dataLocation, 'linked-files.json'),
              'utf8',
            ),
          ),
        },
        null,
        2,
      ),
    )
    console.log(
      'Respaldo portátil y JSON guardados mediante las opciones nativas.',
    )
  } else if (
    command === 'restore' ||
    command === 'prepare-interrupted-restore'
  ) {
    await expect(
      page.getByRole('heading', { name: 'Aún no hay álbumes', exact: true }),
    ).toBeVisible()
    if (command === 'prepare-interrupted-restore')
      await writeFile(`${processInfo.dialogs}.pause-restore`, '')
    await mkdir(join(directory, 'restored-audio'), { recursive: true })
    await settings('Respaldos')
    await select('open-backup', [join(directory, 'complete.auditorium')])
    await page
      .getByRole('button', { name: 'Abrir respaldo completo', exact: true })
      .click()
    await expect(
      page.getByRole('button', {
        name: 'Elegir carpeta y restaurar',
        exact: true,
      }),
    ).toBeVisible()
    await select('restore-folder', [join(directory, 'restored-audio')])
    await page
      .getByRole('button', { name: 'Elegir carpeta y restaurar', exact: true })
      .click()
    if (command === 'prepare-interrupted-restore') {
      await expect(
        page.getByRole('button', {
          name: 'Completar restauración',
          exact: true,
        }),
      ).toBeVisible({ timeout: 60000 })
      await stat(join(info.dataLocation, 'restore-journal.json'))
      await writeFile(
        join(directory, 'interrupted-result.json'),
        JSON.stringify(
          { journalExists: true, metadataCommitted: true, errors },
          null,
          2,
        ),
      )
      console.log(
        'Restauración detenida entre el guardado de metadatos y el registro nativo.',
      )
    } else {
      await expect(
        page.getByRole('button', { name: 'Eclipse', exact: true }),
      ).toBeVisible({ timeout: 60000 })
      const expected = JSON.parse(
        await readFile(join(directory, 'metadata.json'), 'utf8'),
      )
      const current = await captureStorage(page)
      const database = current.databases.auditorium
      expect(database.userAlbums[0].albumId).toBe(
        expected.data.library.userAlbums[0].albumId,
      )
      const index = JSON.parse(
        await readFile(join(info.dataLocation, 'linked-files.json'), 'utf8'),
      )
      expect(index.media.length).toBeGreaterThanOrEqual(2)
      for (const row of index.media)
        expect(await digest(row.path)).toBe(row.sha256)
      await album()
      await expect(
        page.getByText('álbum-grande.wav', { exact: true }),
      ).toBeVisible()
      await expect(
        page.getByRole('button', {
          name: 'Cargar audio: audio-ficticio.wav',
          exact: true,
        }),
      ).toBeVisible()
      await writeFile(
        join(directory, 'restore-result.json'),
        JSON.stringify(
          {
            metadataEqual: true,
            hashesEqual: true,
            files: index.media.length,
            errors,
          },
          null,
          2,
        ),
      )
      console.log(
        'Respaldo restaurado en perfil vacío; metadatos y hashes de audio comprobados.',
      )
      await page
        .getByRole('button', { name: 'Mi colección', exact: true })
        .click()
      await verifyRestored()
    }
  } else if (command === 'verify-recovered') {
    await verifyRestored()
    await expect
      .poll(async () => {
        try {
          await stat(join(info.dataLocation, 'restore-journal.json'))
          return true
        } catch (error) {
          if (error.code === 'ENOENT') return false
          throw error
        }
      })
      .toBe(false)
    console.log(
      'Recuperación real al reabrir: colección, audio, portada y diseño completos; journal retirado.',
    )
  } else if (command === 'verify-reinstall') {
    const before = JSON.parse(
      await readFile(join(directory, 'before-update.json'), 'utf8'),
    )
    await page
      .getByRole('button', { name: 'Mi colección', exact: true })
      .click()
    expect(await captureStorage(page)).toEqual(before.storage)
    console.log(
      'La desinstalación y reinstalación conservaron la biblioteca y la personalización.',
    )
  } else if (command === 'close') {
    await page
      .evaluate(() => {
        void window.__TAURI_INTERNALS__.invoke('desktop_close')
      })
      .catch((error) => {
        if (!/closed|disconnected/i.test(error.message)) throw error
      })
    console.log('Instancia QA cerrada.')
  } else if (command === 'reject-update') {
    await writeFile(
      join(directory, 'update-mode.json'),
      JSON.stringify({ tampered: true }),
    )
    try {
      await settings('Aplicación')
      await page
        .getByRole('button', { name: 'Comprobar actualización', exact: true })
        .click()
      await expect(
        page.getByRole('button', { name: /Descargar versión/ }),
      ).toBeVisible({ timeout: 30000 })
      await page.getByRole('button', { name: /Descargar versión/ }).click()
      await expect(page.getByRole('alert')).toContainText(
        'no pasó la verificación de firma',
        { timeout: 30000 },
      )
      await expect(
        page.getByRole('button', { name: 'Instalar y reiniciar', exact: true }),
      ).toHaveCount(0)
      expect(
        (
          await page.evaluate(() =>
            window.__TAURI_INTERNALS__.invoke('desktop_info'),
          )
        ).version,
      ).toBe('1.2.0-beta.0')
      await page.getByRole('button', { name: 'Más tarde', exact: true }).click()
      await writeFile(
        join(directory, 'rejected-update.json'),
        JSON.stringify(
          { rejectedBeforeInstall: true, versionUnchanged: true, errors },
          null,
          2,
        ),
      )
      console.log(
        'Paquete alterado rechazado por firma; no se ofreció instalarlo.',
      )
    } finally {
      await writeFile(
        join(directory, 'update-mode.json'),
        JSON.stringify({ tampered: false }),
      )
    }
  } else if (command === 'update') {
    await settings('Aplicación')
    await page
      .getByRole('button', { name: 'Comprobar actualización', exact: true })
      .click()
    await expect(
      page.getByRole('button', { name: /Descargar versión/ }),
    ).toBeVisible({ timeout: 30000 })
    await page.getByRole('button', { name: /Descargar versión/ }).click()
    await expect(
      page.getByRole('button', { name: 'Instalar y reiniciar', exact: true }),
    ).toBeVisible({ timeout: 60000 })
    await page
      .getByRole('button', { name: 'Instalar y reiniciar', exact: true })
      .click()
    console.log(
      'Actualización verificada y entregada al instalador; pendiente comprobación tras reinicio.',
    )
  } else if (command === 'verify-update') {
    const before = JSON.parse(
      await readFile(join(directory, 'before-update.json'), 'utf8'),
    )
    expect(info.version).toBe('1.2.0-beta.1')
    await page
      .getByRole('button', { name: 'Mi colección', exact: true })
      .click()
    expect(await captureStorage(page)).toEqual(before.storage)
    const index = JSON.parse(
      await readFile(join(info.dataLocation, 'linked-files.json'), 'utf8'),
    )
    expect(index).toEqual(before.index)
    for (const row of index.media)
      expect(await digest(row.path)).toBe(row.sha256)
    await writeFile(
      join(directory, 'update-result.json'),
      JSON.stringify(
        {
          from: before.info.version,
          to: info.version,
          storageEqual: true,
          filesEqual: true,
          errors,
        },
        null,
        2,
      ),
    )
    console.log(
      'Actualización real A→B: biblioteca, audio, enlaces, fondo y diseño conservados.',
    )
  } else throw new Error('Recorrido QA desconocido.')
  expect(errors).toEqual([])
} finally {
  if (command === 'prepare-interrupted-restore')
    await unlink(`${processInfo.dialogs}.pause-restore`).catch(() => {})
  await browser.close()
}
