import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { parseBackupText, serializeBackup } from '../src/domain/backup'
import { largeLibraryBackup } from '../src/test/large-library.fixture'
import { openSettings, waitForOfflineReady } from './helpers/library-navigation'

async function seed(page: Page, count: number, prepareOffline = true) {
  await page.goto('/')
  if (prepareOffline) await waitForOfflineReady(page)
  await openSettings(page)
  await page.getByRole('button', { name: 'Respaldos', exact: true }).click()
  await page.locator('#backup-file').setInputFiles({
    name: 'coleccion-grande-ficticia.json',
    mimeType: 'application/json',
    buffer: Buffer.from(serializeBackup(largeLibraryBackup(count))),
  })
  await page
    .getByRole('button', { name: 'Confirmar restauración', exact: true })
    .click()
  await expect(page.locator('.album-card')).toHaveCount(Math.min(60, count), {
    timeout: 30_000,
  })
  expect(
    await page.evaluate(() => document.getElementsByTagName('*').length),
  ).toBeLessThan(4000)
  await page
    .getByRole('combobox', { name: 'Ordenar por' })
    .selectOption('title')
}

async function exported(page: Page) {
  await openSettings(page)
  await page.getByRole('button', { name: 'Respaldos', exact: true }).click()
  await expect(
    page.getByRole('heading', {
      name: 'Respaldos de tu biblioteca',
      exact: true,
    }),
  ).toBeFocused()
  const download = page.waitForEvent('download')
  await page
    .getByRole('button', {
      name: 'Descargar respaldo JSON sin audio',
      exact: true,
    })
    .click()
  return parseBackupText(await readFile(await (await download).path(), 'utf8'))
}

test('una colección grande mantiene pocas tarjetas, búsqueda global, página de regreso y selección completa', async ({
  page,
}) => {
  // Windows WebKit writes this synthetic fixture much more slowly than the
  // other engines; Linux CI still exercises all 1,000 albums in WebKit.
  const count =
    process.platform === 'win32' && test.info().project.name === 'webkit'
      ? 125
      : 1000
  await seed(page, count)
  const before = await exported(page)
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  const pages = page.getByRole('navigation', {
    name: 'Páginas de la colección',
  })
  await pages.getByRole('button', { name: 'Siguiente', exact: true }).click()
  const album = page.getByRole('button', {
    name: 'Álbum de prueba 0061',
    exact: true,
  })
  await expect(album).toBeFocused()
  await album.click()
  await expect(
    page.getByRole('heading', { name: 'Álbum de prueba 0061', exact: true }),
  ).toBeVisible()
  await page
    .getByRole('button', { name: 'Volver a biblioteca', exact: true })
    .click()
  await expect(album).toBeFocused()
  await expect(pages).toContainText(`Página 2 de ${Math.ceil(count / 60)}`)
  await expect(page.locator('.album-card')).toHaveCount(60)
  const search = page.getByRole('searchbox', {
    name: 'Buscar en tu biblioteca',
  })
  const last = String(count).padStart(4, '0')
  await search.fill(last)
  await expect(page.locator('.album-card')).toHaveCount(1)
  await expect(
    page.getByRole('button', { name: `Álbum de prueba ${last}`, exact: true }),
  ).toBeVisible()
  await search.fill('')
  await page.getByRole('button', { name: /^Físico/ }).click()
  await page.getByRole('button', { name: 'Seleccionar', exact: true }).click()
  await page
    .getByRole('button', { name: 'Seleccionar resultados', exact: true })
    .click()
  await expect(
    page.getByText(`${Math.ceil(count / 2)} álbumes seleccionados`, {
      exact: true,
    }),
  ).toBeVisible()
  await pages.getByRole('button', { name: 'Siguiente', exact: true }).click()
  await expect(page.locator('.album-card')).toHaveCount(
    Math.min(60, Math.ceil(count / 2) - 60),
  )
  await expect(
    page.getByText(`${Math.ceil(count / 2)} álbumes seleccionados`, {
      exact: true,
    }),
  ).toBeVisible()
  expect((await exported(page)).data).toEqual(before.data)
})

test('páginas parciales, teclado y móvil conservan resultados accesibles sin desbordar', async ({
  page,
}, info) => {
  await seed(page, 125)
  await page.setViewportSize({ width: 320, height: 850 })
  const pages = page.getByRole('navigation', {
    name: 'Páginas de la colección',
  })
  await expect(
    pages.getByRole('button', { name: 'Anterior', exact: true }),
  ).toBeDisabled()
  for (let i = 0; i < 2; i++) {
    const next = pages.getByRole('button', { name: 'Siguiente', exact: true })
    await next.focus()
    await next.press('Enter')
  }
  await expect(page.locator('.album-card')).toHaveCount(5)
  await expect(
    page.getByRole('button', { name: 'Álbum de prueba 0121', exact: true }),
  ).toBeFocused()
  await expect(pages).toContainText('121–125 de 125')
  await expect(
    pages.getByRole('button', { name: 'Siguiente', exact: true }),
  ).toBeDisabled()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze()
    ).violations,
  ).toEqual([])
  await pages.scrollIntoViewIfNeeded()
  await page.screenshot({
    path: info.outputPath('collection-pages-mobile.png'),
  })
})

test.describe('Espera de pantallas', () => {
  test.use({ serviceWorkers: 'block' })

  test('una pantalla lenta permite seguir navegando y su respuesta tardía no cambia la vista', async ({
    page,
  }) => {
    let release!: () => void
    const gate = new Promise<void>((done) => {
      release = done
    })
    await page.route('**/assets/ArtistsDirectory-*.js', async (route) => {
      await gate
      await route.continue()
    })
    try {
      await page.goto('/')
      await page.getByRole('button', { name: 'Artistas', exact: true }).click()
      await expect(
        page
          .getByRole('status', { name: '' })
          .filter({ hasText: 'Abriendo esta sección' }),
      ).toBeVisible()
      await page
        .getByRole('button', { name: 'Mi colección', exact: true })
        .click()
      const loaded = page.waitForResponse((response) =>
        /\/ArtistsDirectory-[^/]+\.js$/u.test(response.url()),
      )
      release()
      await (await loaded).finished()
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      )
      await expect(
        page.getByRole('heading', { name: 'Mi colección', exact: true }),
      ).toBeVisible()
      await page.getByRole('button', { name: 'Artistas', exact: true }).click()
      await expect(
        page.getByRole('searchbox', { name: 'Buscar en tus artistas' }),
      ).toBeVisible()
      await expect(
        page.getByText('Abriendo esta sección…', { exact: true }),
      ).toHaveCount(0)
    } finally {
      release()
    }
  })

  test('un fallo al cargar una sección permite reintentar conservando ruta y colección', async ({
    page,
    context,
  }) => {
    await seed(page, 3, false)
    // The import form has already loaded BackupPanel. Fail a first visit instead
    // of relying on reload to discard WebKit's successfully loaded module.
    const chunk = '**/assets/ArtistsDirectory-*.js'
    await page.route(chunk, (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/javascript',
        headers: { 'cache-control': 'no-store' },
        body: '',
      }),
    )
    const rejected = page.waitForResponse((response) =>
      /\/ArtistsDirectory-[^/]+\.js$/u.test(response.url()),
    )
    await page.getByRole('button', { name: 'Artistas', exact: true }).click()
    expect((await rejected).status()).toBe(503)
    await expect(
      page.getByRole('heading', { name: 'No pudimos abrir esta pantalla' }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Mi colección', exact: true }),
    ).toBeEnabled()
    await page.unroute(chunk)
    if (test.info().project.name === 'webkit') {
      // This engine retains failed imports across reloads in the same tab.
      // Verify both continuing to another section and reopening the app.
      const failedUrl = page.url()
      await expect(page.getByRole('alert')).toContainText(
        'vuelve a abrir la aplicación',
      )
      await page
        .getByRole('button', { name: 'Mi colección', exact: true })
        .click()
      await expect(page.locator('.album-card')).toHaveCount(3)
      const reopened = await context.newPage()
      await reopened.goto(failedUrl)
      await expect(reopened).toHaveURL(/\/artistas$/)
      await expect(
        reopened.getByRole('searchbox', { name: 'Buscar en tus artistas' }),
      ).toBeVisible()
      await reopened
        .getByRole('button', { name: 'Mi colección', exact: true })
        .click()
      await expect(reopened.locator('.album-card')).toHaveCount(3)
      await reopened.close()
      return
    }
    await page
      .getByRole('button', { name: 'Volver a intentar', exact: true })
      .click()
    await expect(page).toHaveURL(/\/artistas$/)
    await expect(
      page.getByRole('searchbox', { name: 'Buscar en tus artistas' }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: 'Mi colección', exact: true })
      .click()
    await expect(page.locator('.album-card')).toHaveCount(3)
    await expect(
      page.getByRole('button', { name: 'Álbum de prueba 0001', exact: true }),
    ).toBeVisible()
  })
})
