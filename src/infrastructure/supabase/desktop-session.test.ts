import { afterEach, expect, test, vi } from 'vitest'
import { createCloudClient } from './client'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})
test.each([
  { desktop: true, key: 'windows' },
  { desktop: false, key: 'browser' },
])(
  'recupera la sesión tras reabrir y la elimina al cerrar sesión: $key',
  async ({ desktop, key }) => {
    const now = Math.floor(Date.now() / 1000),
      user = {
        id: '00000000-0000-4000-8000-000000000001',
        email: 'fixture@example.test',
      }
    const encode = (value: unknown) =>
      btoa(JSON.stringify(value))
        .replaceAll('=', '')
        .replaceAll('+', '-')
        .replaceAll('/', '_')
    const access_token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user.id, aud: 'authenticated', exp: now + 3600, iat: now })}.fictitious-signature`
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        Response.json({
          access_token,
          refresh_token: 'fictitious-refresh-token',
          expires_in: 3600,
          token_type: 'bearer',
          user,
        }),
      ),
    )
    const config = {
      url: 'https://windows-session.example.test',
      publishableKey: 'sb_publishable_fictitious',
    }
    const first = createCloudClient(config, { desktop })
    const signed = await first.auth.signInWithPassword({
      email: user.email,
      password: 'fictitious-password',
    })
    expect(signed.error).toBeNull()
    await first.auth.stopAutoRefresh()
    sessionStorage.clear()
    const reopened = createCloudClient(config, { desktop })
    try {
      expect((await reopened.auth.getSession()).data.session?.user.id).toBe(
        user.id,
      )
      expect(
        JSON.stringify(Object.fromEntries(Object.entries(localStorage))),
      ).not.toContain('fictitious-password')
      await reopened.auth.signOut({ scope: 'local' })
      expect((await reopened.auth.getSession()).data.session).toBeNull()
      expect(
        localStorage.getItem(
          `auditorium-auth:windows-session.example.test:${key}`,
        ),
      ).toBeNull()
    } finally {
      await reopened.auth.stopAutoRefresh()
      await first.auth.stopAutoRefresh()
    }
  },
)
