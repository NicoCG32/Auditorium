import {
  openSettings,
  openExperience,
  openAlbumArea,
} from './helpers/library-navigation'
import AxeBuilder from '@axe-core/playwright'
import { readFile } from 'node:fs/promises'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { makeBackup } from '../src/domain/backup.fixture'
import { serializeBackup } from '../src/domain/backup'
import { fixtureId } from '../src/domain/catalog/catalog.fixture'
import { remoteLibrarySchema, type RemoteLibrary } from '../src/domain/sync'
import {
  audioInventory,
  audioName,
  openBackups,
  restoreAudio,
} from './helpers/audio-fixture'

test('audio queda en su cuenta y dispositivo; la sincronización sólo transfiere la biblioteca musical', async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(90_000)
  const state = new Map<string, RemoteLibrary>(),
    uploads: string[] = []
  await mock(context, state)
  context.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/save_library_snapshot'))
      uploads.push(request.postData() ?? '')
  })
  await login(page)
  const source = await restoreAudio(page),
    database = `auditorium-account:auditorium-test.supabase.co:${userId}`
  const before = await audioInventory(page, database)
  expect(before.files).toHaveLength(1)
  await accountPage(page)
  await page
    .getByRole('button', { name: 'Sincronizar ahora', exact: true })
    .click()
  await expect
    .poll(() => state.get(userId)?.snapshot)
    .toEqual(source.fixture.data)
  expect(uploads.length).toBeGreaterThan(0)
  for (const body of uploads) {
    expect(body).not.toContain(audioName)
    expect(body).not.toContain(source.manifest.attachments[0]!.sha256)
    expect(body).not.toContain('audioAttachments')
    expect(body).not.toContain('audioFiles')
  }
  const otherDevice = await browser.newContext()
  try {
    await mock(otherDevice, state)
    const other = await otherDevice.newPage()
    await login(other)
    await other
      .getByRole('button', { name: 'Sincronizar ahora', exact: true })
      .click()
    await other
      .getByRole('button', { name: 'Mi colección', exact: true })
      .click()
    await other.getByRole('button', { name: 'Eclipse', exact: true }).click()
    await openAlbumArea(other, 'audio')
    await expect(
      other.getByText('Aún no hay archivos propios asociados a este álbum.', {
        exact: true,
      }),
    ).toBeVisible()
    expect((await audioInventory(other, database)).files).toEqual([])
  } finally {
    await otherDevice.close()
  }
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click()
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  expect((await audioInventory(page)).files).toEqual([])
  state.set(fixtureId(902), { revision: 1, snapshot: source.fixture.data })
  await login(page, 'other@example.invalid')
  await page
    .getByRole('button', { name: 'Sincronizar ahora', exact: true })
    .click()
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await page.getByRole('button', { name: 'Eclipse', exact: true }).click()
  await openAlbumArea(page, 'audio')
  await expect(
    page.getByText('Aún no hay archivos propios asociados a este álbum.', {
      exact: true,
    }),
  ).toBeVisible()
  expect(
    (
      await audioInventory(
        page,
        `auditorium-account:auditorium-test.supabase.co:${fixtureId(902)}`,
      )
    ).files,
  ).toEqual([])
  await accountPage(page)
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click()
  await login(page)
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await page.getByRole('button', { name: 'Eclipse', exact: true }).click()
  await expect(
    page.getByRole('button', {
      name: `Cargar audio: ${audioName}`,
      exact: true,
    }),
  ).toBeVisible()
  expect(await audioInventory(page, database)).toEqual(before)
})

const email = 'listener@example.invalid'
const userId = fixtureId(901)
const password = 'Fictitious-Password-Only'

for (const error of [
  '#error=access_denied&error_code=otp_expired&error_description=fictitious-private-description',
  '?error=access_denied&error_code=otp_expired&code=fictitious-private-code',
]) {
  test(`un enlace caducado permite volver a solicitar acceso: ${error.startsWith('#') ? 'fragmento' : 'consulta'}`, async ({
    page,
    context,
  }) => {
    await mock(context, new Map())
    await page.goto(`/${error}`)
    await expect(
      page.getByRole('heading', { name: 'Iniciar sesión' }),
    ).toBeVisible()
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'El enlace de acceso ha caducado' }),
    ).toBeVisible()
    expect(new URL(page.url()).hash).toBe('#/opciones/cuenta')
    expect(new URL(page.url()).search).toBe('')
    await page
      .getByRole('button', { name: 'Olvidé mi contraseña', exact: true })
      .click()
    const address = page.getByRole('textbox', { name: 'Correo electrónico' })
    await address.fill(email)
    // Commit the email and leave native autocomplete before mouse submission.
    await address.press('Tab')
    const send = page.getByRole('button', {
      name: 'Enviar enlace',
      exact: true,
    })
    await expect(send).toBeFocused()
    await expect(address).toHaveValue(email)
    await expect
      .poll(() =>
        address.evaluate((input: HTMLInputElement) => input.validity.valid),
      )
      .toBe(true)
    const [response] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/auth/v1/recover' &&
          response.request().method() === 'POST',
        { timeout: 10_000 },
      ),
      send.click(),
    ])
    expect(response.status()).toBe(200)
    expect(response.request().postDataJSON()).toMatchObject({ email })
    expect(response.request().postData()).not.toContain('fictitious-private')
    await expect(
      page.getByText(
        'Si el correo corresponde a una cuenta, recibirás un enlace de recuperación.',
        { exact: true },
      ),
    ).toBeVisible()
    expect(page.url()).not.toContain('fictitious-private')
  })
}

function fakeSession(id = userId, address = email) {
  const claims = Buffer.from(
    JSON.stringify({
      sub: id,
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString('base64url')
  return {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${claims}.fictitious`,
    token_type: 'bearer',
    refresh_token: 'fictitious-refresh-token',
    expires_in: 3600,
    user: {
      id,
      email: address,
      role: 'authenticated',
      aud: 'authenticated',
      created_at: '2026-01-01T00:00:00.000Z',
      email_confirmed_at: '2026-01-01T00:00:00.000Z',
      app_metadata: {},
      user_metadata: {},
    },
  }
}
async function mock(
  context: BrowserContext,
  state: Map<string, RemoteLibrary>,
) {
  await context.route(
    'https://auditorium-test.supabase.co/**',
    async (route) => {
      const request = route.request(),
        url = new URL(request.url())
      const reply = (body: unknown, status = 200) =>
        route.fulfill({
          status,
          contentType: 'application/json',
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': '*',
            'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
          },
          body: JSON.stringify(body),
        })
      if (request.method() === 'OPTIONS')
        return route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': '*',
            'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
          },
        })
      if (url.pathname.endsWith('/token')) {
        if (url.searchParams.get('grant_type') === 'pkce') {
          const input = request.postDataJSON() as { auth_code: string }
          if (input.auth_code === 'fictitious-expired-code')
            return reply(
              {
                code: 'flow_state_expired',
                msg: 'Fictitious private error: expired flow state',
              },
              422,
            )
          return reply(fakeSession())
        }
        const input = request.postDataJSON() as {
          email: string
          password: string
        }
        expect(input.password).toBe(password)
        return reply(
          fakeSession(
            input.email === email ? userId : fixtureId(902),
            input.email,
          ),
        )
      }
      if (url.pathname.endsWith('/user')) return reply(fakeSession().user)
      if (url.pathname.endsWith('/logout'))
        return route.fulfill({ status: 204 })
      if (url.pathname.endsWith('/signup'))
        return reply({ user: null, session: null })
      if (url.pathname.endsWith('/recover')) return reply({})
      if (url.pathname.endsWith('/library_snapshots')) {
        const id = url.searchParams.get('owner_id')?.slice(3) ?? ''
        const value = state.get(id) ?? null
        return reply(
          value
            ? url.searchParams.get('select') === 'revision'
              ? { revision: value.revision }
              : { ...value, schema_version: 9 }
            : null,
        )
      }
      if (url.pathname.endsWith('/save_library_snapshot')) {
        const input = request.postDataJSON() as {
          account_id: string
          expected_revision: number
          document: unknown
          schema_version: number
        }
        expect(input.schema_version).toBe(9)
        const current = state.get(input.account_id)
        if (input.expected_revision !== (current?.revision ?? 0))
          return reply({ code: '40001', message: 'Revision conflict' }, 409)
        const next = remoteLibrarySchema.parse({
          revision: (current?.revision ?? 0) + 1,
          snapshot: input.document,
        })
        state.set(input.account_id, next)
        return reply(next)
      }
      throw new Error(`Unexpected mocked endpoint ${url.pathname}`)
    },
  )
}
async function accountPage(page: Page) {
  await openSettings(page)
  await page.getByRole('button', { name: 'Cuenta', exact: true }).click()
}
async function login(page: Page, address = email) {
  await page.goto('/#/opciones/cuenta')
  await page.getByRole('textbox', { name: 'Correo electrónico' }).fill(address)
  await page.getByLabel('Contraseña', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Entrar', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Tu biblioteca conectada' }),
  ).toBeVisible()
}

async function requestRecovery(page: Page) {
  await page.goto('/#/opciones/cuenta')
  await page
    .getByRole('button', { name: 'Olvidé mi contraseña', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Recuperar contraseña', exact: true }),
  ).toBeVisible()
  const address = page.getByRole('textbox', { name: 'Correo electrónico' })
  await address.fill(email)
  await address.blur()
  const send = page.getByRole('button', { name: 'Enviar enlace', exact: true })
  await send.focus()
  await expect(send).toBeFocused()
  await expect
    .poll(() =>
      address.evaluate((input: HTMLInputElement) => input.validity.valid),
    )
    .toBe(true)
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/auth/v1/recover' &&
        response.request().method() === 'POST',
      { timeout: 10_000 },
    ),
    send.click(),
  ])
  expect(response.status()).toBe(200)
  await expect(
    page.getByText(
      'Si el correo corresponde a una cuenta, recibirás un enlace de recuperación.',
      { exact: true },
    ),
  ).toBeVisible()
}

test('un intercambio PKCE caducado permite solicitar otro enlace y recuperar acceso', async ({
  page,
  context,
}) => {
  await mock(context, new Map())
  await requestRecovery(page)
  const failedExchange = page.waitForResponse(
    (response) =>
      response.url().includes('/token?grant_type=pkce') &&
      response.status() === 422,
  )
  await page.goto('/?entrada=prueba&code=fictitious-expired-code')
  await failedExchange
  await expect(
    page.getByRole('heading', { name: 'Iniciar sesión' }),
  ).toBeVisible()
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'El enlace de acceso ha caducado' }),
  ).toBeVisible()
  expect(new URL(page.url()).search).toBe('?entrada=prueba')
  expect(new URL(page.url()).hash).toBe('#/opciones/cuenta')
  await expect(
    page.getByText('Fictitious private error', { exact: false }),
  ).toHaveCount(0)
  await requestRecovery(page)
  const recovered = await context.newPage()
  await recovered.goto('/?code=fictitious-recovery-code')
  await expect(
    recovered.getByRole('heading', { name: 'Elige una contraseña nueva' }),
  ).toBeVisible()
  expect(new URL(recovered.url()).search).toBe('')
  await recovered.close()
})

test('un intercambio caducado conserva la sesión y su biblioteca', async ({
  page,
  context,
}) => {
  await mock(
    context,
    new Map([[userId, { revision: 1, snapshot: makeBackup().data }]]),
  )
  const requestPage = await context.newPage()
  await requestRecovery(requestPage)
  await requestPage.close()
  await login(page)
  await page
    .getByRole('button', { name: 'Sincronizar ahora', exact: true })
    .click()
  const failedExchange = page.waitForResponse(
    (response) =>
      response.url().includes('/token?grant_type=pkce') &&
      response.status() === 422,
  )
  await page.goto('/?code=fictitious-expired-code')
  await failedExchange
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'El enlace de acceso ha caducado' }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Tu biblioteca conectada' }),
  ).toBeVisible()
  expect(new URL(page.url()).search).toBe('')
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toBeVisible()
})

test('login, dos dispositivos, sincronización y aislamiento al cerrar/cambiar cuenta', async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(90_000)
  const snapshot = makeBackup().data
  const entry = snapshot.library.userAlbums[0]!
  snapshot.catalog.albums.find((row) => row.id === entry.albumId)!.genres = [
    'Death Metal',
    'Power Metal',
  ]
  const linkId = '00000000-0000-4000-8000-000000056000'
  entry.links = [
    {
      id: linkId,
      purpose: 'playback',
      url: 'https://servicio.example/album/ficticio',
      label: 'Escucha elegida',
      createdAt: entry.addedAt,
      updatedAt: entry.updatedAt,
    },
  ]
  entry.preferredPlaybackLinkId = linkId
  const state = new Map<string, RemoteLibrary>([
    [userId, { revision: 1, snapshot }],
  ])
  await mock(context, state)
  await login(page)
  await page
    .getByRole('button', { name: 'Sincronizar ahora', exact: true })
    .click()
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toBeVisible()
  const second = await browser.newContext()
  await page.getByRole('button', { name: 'Eclipse', exact: true }).click()
  await openExperience(page)
  await page.getByText('Valorar por género', { exact: false }).click()
  await page
    .getByRole('textbox', { name: 'Nota en Death Metal', exact: true })
    .fill('9,5')
  await page
    .getByRole('button', { name: 'Guardar experiencia', exact: true })
    .click()
  await expect(
    page.getByText('Experiencia guardada.', { exact: true }),
  ).toBeVisible()
  await accountPage(page)
  await page
    .getByRole('button', { name: 'Sincronizar ahora', exact: true })
    .click()
  await expect
    .poll(
      () =>
        state
          .get(userId)
          ?.snapshot.library.albumGenreRatings.find(
            (row) => row.genreKey === 'death metal',
          )?.scoreUnits,
    )
    .toBe(19)
  await mock(second, state)
  const other = await second.newPage()
  await login(other)
  await other
    .getByRole('button', { name: 'Sincronizar ahora', exact: true })
    .click()
  await other.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await expect(
    other.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toBeVisible()
  await other.getByRole('button', { name: 'Eclipse', exact: true }).click()
  await expect(
    other
      .getByRole('region', { name: 'Escuchar', exact: true })
      .getByRole('link', { name: /Escucha elegida/ }),
  ).toHaveAttribute('href', 'https://servicio.example/album/ficticio')
  await expect(
    other.getByRole('region', { name: 'Escuchar', exact: true }),
  ).toContainText('Favorito de reproducción')
  await openExperience(other)
  await other.getByText('Valorar por género', { exact: false }).click()
  await expect(
    other.getByRole('textbox', { name: 'Nota en Death Metal', exact: true }),
  ).toHaveValue('9,5')
  await other
    .getByRole('textbox', { name: 'Nota en Power Metal', exact: true })
    .fill('3')
  await other
    .getByRole('button', { name: 'Guardar experiencia', exact: true })
    .click()
  await expect(
    other.getByText('Experiencia guardada.', { exact: true }),
  ).toBeVisible()
  await accountPage(other)
  await other
    .getByRole('button', { name: 'Sincronizar ahora', exact: true })
    .click()
  await expect
    .poll(
      () =>
        state
          .get(userId)
          ?.snapshot.library.albumGenreRatings.find(
            (row) => row.genreKey === 'power metal',
          )?.scoreUnits,
    )
    .toBe(6)
  await page
    .getByRole('button', { name: 'Sincronizar ahora', exact: true })
    .click()
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await page.getByRole('button', { name: 'Eclipse', exact: true }).click()
  await openExperience(page)
  await page.getByText('Valorar por género', { exact: false }).click()
  await expect(
    page.getByRole('textbox', { name: 'Nota en Power Metal', exact: true }),
  ).toHaveValue('3')
  await expect(
    page.getByRole('textbox', { name: 'Nota del álbum', exact: true }),
  ).toHaveValue('9,5')
  await page
    .getByRole('button', { name: 'Cancelar experiencia', exact: true })
    .click()
  await accountPage(page)
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze()
  expect(result.violations).toEqual([])
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click()
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toHaveCount(0)
  await login(page, 'other@example.invalid')
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toHaveCount(0)
  await second.close()
})

test('registro y recuperación limpian contraseñas y no guardan credenciales en historial o backups', async ({
  page,
  context,
}) => {
  await mock(context, new Map())
  await page.goto('/#/opciones/cuenta')
  await page
    .getByRole('button', { name: 'Crear una cuenta', exact: true })
    .click()
  await page.getByRole('textbox', { name: 'Correo electrónico' }).fill(email)
  await page.getByLabel('Contraseña', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).click()
  await expect(
    page.getByText(
      'Revisa tu correo para confirmar la cuenta antes de iniciar sesión.',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(page.getByLabel('Contraseña', { exact: true })).toHaveValue('')
  expect(page.url()).not.toContain(email)
  expect(page.url()).not.toContain(password)
  await page
    .getByRole('button', { name: 'Olvidé mi contraseña', exact: true })
    .click()
  await page.getByRole('textbox', { name: 'Correo electrónico' }).fill(email)
  await page.getByRole('button', { name: 'Enviar enlace', exact: true }).click()
  await expect(
    page.getByText(
      'Si el correo corresponde a una cuenta, recibirás un enlace de recuperación.',
      { exact: true },
    ),
  ).toBeVisible()
  const recovered = await context.newPage()
  await recovered.goto('/?code=fictitious-recovery-code')
  await expect(
    recovered.getByRole('heading', { name: 'Elige una contraseña nueva' }),
  ).toBeVisible()
  await recovered
    .getByLabel('Contraseña', { exact: true })
    .fill('New-Fictitious-Password')
  await recovered
    .getByRole('button', { name: 'Guardar contraseña', exact: true })
    .click()
  await expect(
    recovered.getByRole('button', { name: 'Mi colección', exact: true }),
  ).toBeEnabled()
  await recovered.close()
  const storage = await page.evaluate(() =>
    JSON.stringify({
      local: { ...localStorage },
      session: { ...sessionStorage },
    }),
  )
  expect(storage).not.toContain(password)
  await openSettings(page)
  await page.getByRole('button', { name: 'Respaldos', exact: true }).click()
  const downloadEvent = page.waitForEvent('download')
  await page
    .getByRole('button', {
      name: 'Descargar respaldo JSON sin audio',
      exact: true,
    })
    .click()
  const path = await (await downloadEvent).path()
  if (!path) throw new Error('Missing fictional backup')
  const text = await readFile(path, 'utf8')
  expect(text).not.toContain(password)
  expect(text).not.toContain(email)
  expect(text).not.toContain('access_token')
})

test('la sesión continúa al reabrir y el cierre se refleja en las otras pestañas', async ({
  page,
  context,
}) => {
  const state = new Map<string, RemoteLibrary>([
    [userId, { revision: 1, snapshot: makeBackup().data }],
  ])
  await mock(context, state)
  await page.goto('/')
  await expect(
    page.getByRole('button', { name: 'Entrar en mi cuenta', exact: true }),
  ).toBeVisible()
  await page
    .getByRole('button', { name: 'Entrar en mi cuenta', exact: true })
    .click()
  await page.getByLabel('Correo electrónico', { exact: true }).fill(email)
  await page.getByLabel('Contraseña', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Entrar', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Tu biblioteca conectada', exact: true }),
  ).toBeVisible()
  await page.close()
  const reopened = await context.newPage()
  await reopened.goto('/#/biblioteca')
  await expect(
    reopened.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toBeVisible()
  await expect(
    reopened.getByRole('button', { name: 'Abrir mi cuenta', exact: true }),
  ).toBeVisible()
  const other = await context.newPage()
  await other.goto('/#/biblioteca')
  await expect(
    other.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toBeVisible()
  await accountPage(reopened)
  await reopened
    .getByRole('button', { name: 'Cerrar sesión', exact: true })
    .click()
  await expect(
    other.getByRole('button', { name: 'Iniciar sesión', exact: true }),
  ).toBeVisible()
  await expect(
    other.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toHaveCount(0)
  expect(
    await other.evaluate(() =>
      localStorage.getItem(
        'auditorium-auth:auditorium-test.supabase.co:browser',
      ),
    ),
  ).toBeNull()
})

async function addLocalAlbum(page: Page, title: string) {
  await page.getByRole('button', { name: 'Añadir álbum', exact: true }).click()
  await page
    .getByRole('combobox', { name: 'Artista', exact: true })
    .fill('Artista local ficticio')
  await page.getByRole('textbox', { name: 'Título', exact: true }).fill(title)
  const reuse = page.getByRole('radio', {
    name: /^Usar Artista Local Ficticio/i,
  })
  if (await reuse.count()) await reuse.first().check()
  await page.getByRole('button', { name: 'Guardar álbum', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: title, exact: true }),
  ).toBeVisible()
}

test('añade la colección local a una cuenta con álbumes y sólo incorpora los cambios nuevos al repetir', async ({
  page,
  context,
}) => {
  test.setTimeout(90000)
  const original = makeBackup().data
  const state = new Map<string, RemoteLibrary>([
    [userId, { revision: 1, snapshot: original }],
  ])
  await mock(context, state)
  await page.goto('/')
  await page
    .getByRole('button', { name: 'Continuar sin cuenta', exact: true })
    .click()
  await addLocalAlbum(page, 'Guardado En Este Navegador')
  await login(page)
  const otherTab = await context.newPage()
  await otherTab.goto('/#/biblioteca')
  await otherTab.bringToFront()
  await expect(
    otherTab.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toBeVisible()
  await page.bringToFront()
  await page
    .getByRole('button', {
      name: 'Revisar colección de este equipo',
      exact: true,
    })
    .click()
  await page
    .getByRole('button', { name: 'Añadir a mi cuenta', exact: true })
    .click()
  await expect(
    page.getByText('Datos añadidos y sincronizados con tu cuenta.', {
      exact: true,
    }),
  ).toBeVisible()
  await expect
    .poll(() => state.get(userId)?.snapshot.catalog.albums.length)
    .toBe(3)
  expect(state.get(userId)!.snapshot.identity).toEqual(original.identity)
  expect(state.get(userId)!.snapshot.library.ownedItems).toEqual(
    original.library.ownedItems,
  )
  await otherTab.bringToFront()
  await otherTab.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(
    otherTab.getByRole('button', {
      name: 'Guardado En Este Navegador',
      exact: true,
    }),
  ).toBeVisible()
  await otherTab.close()
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click()
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await expect(
    page.getByRole('button', {
      name: 'Guardado En Este Navegador',
      exact: true,
    }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toHaveCount(0)
  await addLocalAlbum(page, 'Nuevo Después Del Traslado')
  await login(page)
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await page
    .getByRole('button', { name: 'Revisar y añadir a mi cuenta', exact: true })
    .click()
  await page
    .getByRole('button', {
      name: 'Revisar colección de este equipo',
      exact: true,
    })
    .click()
  await page
    .getByRole('button', { name: 'Añadir a mi cuenta', exact: true })
    .click()
  await expect(
    page.getByText('Datos añadidos y sincronizados con tu cuenta.', {
      exact: true,
    }),
  ).toBeVisible()
  await expect
    .poll(() => state.get(userId)?.snapshot.catalog.albums.length)
    .toBe(4)
  const titles = state
    .get(userId)!
    .snapshot.catalog.albums.map((row) => row.title)
  expect(
    titles.filter((title) => title === 'Guardado En Este Navegador'),
  ).toHaveLength(1)
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await expect(
    page.getByRole('button', {
      name: 'Revisar y añadir a mi cuenta',
      exact: true,
    }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Eclipse', exact: true }),
  ).toBeVisible()
})

test('revisa las diferencias antes de añadir y conserva la elección en la cuenta', async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(90000)
  const original = makeBackup(),
    local = makeBackup()
  original.data.library.userAlbums[0]!.personalNotes = 'Comentario de mi cuenta'
  local.data.library.userAlbums[0]!.personalNotes = 'Comentario del navegador'
  const state = new Map<string, RemoteLibrary>([
    [userId, { revision: 1, snapshot: original.data }],
  ])
  await mock(context, state)
  await page.goto('/')
  await openBackups(page)
  await page.locator('#backup-file').setInputFiles({
    name: 'coleccion-local-ficticia.json',
    mimeType: 'application/json',
    buffer: Buffer.from(serializeBackup(local)),
  })
  await page
    .getByRole('button', { name: 'Confirmar restauración', exact: true })
    .click()
  await addLocalAlbum(page, 'Álbum Pendiente De Incorporar')
  await login(page)
  await page
    .getByRole('button', {
      name: 'Revisar colección de este equipo',
      exact: true,
    })
    .click()
  const confirm = page.getByRole('button', {
    name: 'Añadir a mi cuenta',
    exact: true,
  })
  await expect(confirm).toBeDisabled()
  await expect(
    page.getByText('Comentario de mi cuenta', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('Comentario del navegador', { exact: true }),
  ).toBeVisible()
  expect(state.get(userId)!.snapshot).toEqual(original.data)
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze()
    ).violations,
  ).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath('traslado-escritorio.png'),
    fullPage: true,
  })
  await page.setViewportSize({ width: 320, height: 740 })
  await expect(page.locator('.account-entry')).toBeHidden()
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: testInfo.outputPath('traslado-movil.png'),
    fullPage: true,
  })
  await page
    .getByRole('combobox', {
      name: 'Qué conservar: Experiencia: Eclipse',
      exact: true,
    })
    .selectOption('incoming')
  await expect(confirm).toBeEnabled()
  await confirm.click()
  await expect(
    page.getByText('Datos añadidos y sincronizados con tu cuenta.', {
      exact: true,
    }),
  ).toBeVisible()
  await expect
    .poll(
      () => state.get(userId)?.snapshot.library.userAlbums[0]?.personalNotes,
    )
    .toBe('Comentario del navegador')
  expect(state.get(userId)!.snapshot.catalog.albums).toHaveLength(3)
})

test('incorporar la biblioteca sin cuenta conserva el original y comparte cambios offline', async ({
  page,
  context,
}) => {
  const state = new Map<string, RemoteLibrary>()
  await mock(context, state)
  await page.goto('/')
  await page.getByRole('button', { name: 'Añadir álbum', exact: true }).click()
  await page
    .getByText('Detalles del álbum (opcionales)', { exact: true })
    .click()
  await page
    .getByRole('combobox', { name: 'Artista', exact: true })
    .fill('Artista Ficticio')
  await page
    .getByRole('textbox', { name: 'Título', exact: true })
    .fill('Biblioteca Original')
  if (
    (await page
      .getByRole('radio', {
        name: 'Es otro artista con este nombre (crear uno nuevo)',
        exact: true,
      })
      .count()) === 1
  )
    await page
      .getByRole('radio', {
        name: 'Es otro artista con este nombre (crear uno nuevo)',
        exact: true,
      })
      .check()
  await page.getByRole('button', { name: 'Guardar álbum', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Biblioteca Original', exact: true }),
  ).toBeVisible()
  await login(page)
  await page
    .getByRole('button', {
      name: 'Revisar colección de este equipo',
      exact: true,
    })
    .click()
  await page
    .getByRole('button', { name: 'Añadir a mi cuenta', exact: true })
    .click()
  await expect(
    page.getByText('Datos añadidos y sincronizados con tu cuenta.', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(
    page.getByText('Biblioteca sincronizada.', { exact: true }),
  ).toBeVisible()
  await expect
    .poll(() => state.get(userId)?.snapshot.catalog.albums[0]?.title)
    .toBe('Biblioteca Original')
  await context.setOffline(true)
  await page.getByRole('button', { name: 'Añadir álbum', exact: true }).click()
  await page
    .getByText('Detalles del álbum (opcionales)', { exact: true })
    .click()
  await page
    .getByRole('combobox', { name: 'Artista', exact: true })
    .fill('Otro Artista')
  await page
    .getByRole('textbox', { name: 'Título', exact: true })
    .fill('Añadido Sin Conexión')
  if (
    (await page
      .getByRole('radio', {
        name: 'Es otro artista con este nombre (crear uno nuevo)',
        exact: true,
      })
      .count()) === 1
  )
    await page
      .getByRole('radio', {
        name: 'Es otro artista con este nombre (crear uno nuevo)',
        exact: true,
      })
      .check()
  await page.getByRole('button', { name: 'Guardar álbum', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Añadido Sin Conexión', exact: true }),
  ).toBeVisible()
  await context.setOffline(false)
  await accountPage(page)
  await page
    .getByRole('button', { name: 'Sincronizar ahora', exact: true })
    .click()
  await expect
    .poll(() => state.get(userId)?.snapshot.catalog.albums.length)
    .toBe(2)
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click()
  await page.getByRole('button', { name: 'Mi colección', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Biblioteca Original', exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Añadido Sin Conexión', exact: true }),
  ).toHaveCount(0)
})
