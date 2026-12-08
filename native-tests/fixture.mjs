import { createServer } from 'vite'
import { createHash } from 'node:crypto'

/** Real browser JPEG, existing JSON9/audio fixture, and the published ZIP3 contract. */
export async function legacyFixture(page) {
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 2
    canvas.height = 2
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#843c52'
    ctx.fillRect(0, 0, 2, 2)
    return canvas.toDataURL('image/jpeg').split(',')[1]
  })
  const server = await createServer({ server: { middlewareMode: true } })
  try {
    const { audioBackup } = await server.ssrLoadModule(
      '/e2e/helpers/audio-fixture.ts',
    )
    const { serializeBackup } = await server.ssrLoadModule(
      '/src/domain/backup.ts',
    )
    const { defaultPersonalDesign, serializePersonalDesign } =
      await server.ssrLoadModule('/src/domain/personal-design.ts')
    const { createStoredZip } = await server.ssrLoadModule(
      '/src/infrastructure/browser/stored-zip.ts',
    )
    const source = await audioBackup(),
      bytes = Buffer.from(image, 'base64')
    const album = source.fixture.data.catalog.albums[0]
    album.coverUrl =
      'https://coverartarchive.org/release-group/00000000-0000-4000-8000-000000009000/front-500'
    delete album.coverImage
    const library = Buffer.from(serializeBackup(source.fixture)),
      design = Buffer.from(
        serializePersonalDesign({
          ...defaultPersonalDesign(),
          theme: 'light',
          palette: 'ocean',
        }),
      )
    const sha = (buffer) => createHash('sha256').update(buffer).digest('hex')
    const manifest = {
      ...source.manifest,
      version: 3,
      librarySha256: sha(library),
      covers: [
        {
          albumId: album.id,
          sourceUrl: album.coverUrl,
          mime: 'image/jpeg',
          size: bytes.length,
          width: 2,
          height: 2,
          sha256: sha(bytes),
          path: `covers/${album.id}.jpg`,
        },
      ],
      design: { path: 'design.json', sha256: sha(design) },
    }
    const archive = await createStoredZip([
      {
        name: 'audio-manifest.json',
        data: Buffer.from(JSON.stringify(manifest)),
      },
      { name: 'library.json', data: library },
      { name: 'design.json', data: design },
      { name: manifest.attachments[0].path, data: source.payload.buffer },
      { name: manifest.covers[0].path, data: bytes },
    ])
    return {
      archive: Buffer.from(archive),
      fixture: source.fixture,
      cover: manifest.covers[0],
    }
  } finally {
    await server.close()
  }
}
