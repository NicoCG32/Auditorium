import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

test('abrir la colección respeta el presupuesto de código y pospone las otras pantallas', async ({
  page,
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('button', { name: 'Añadir álbum', exact: true }),
  ).toBeEnabled()
  await page.waitForLoadState('networkidle')
  const scripts = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter(
        (entry) =>
          entry.name.includes('/assets/') && entry.name.endsWith('.js'),
      )
      .map((entry) => ({
        name: entry.name,
        bytes: (entry as PerformanceResourceTiming).decodedBodySize,
      })),
  )
  const bytes = scripts.reduce((sum, script) => sum + script.bytes, 0)
  expect(bytes).toBeGreaterThan(0)
  expect(bytes).toBeLessThan(900_000)
  expect(
    scripts.some((script) =>
      /\/(AddMusicPage|AlbumSummary|BackupPanel|SettingsPage|DiscographyImportPanel|RecommendationsPanel)-/u.test(
        script.name,
      ),
    ),
  ).toBe(false)
})
