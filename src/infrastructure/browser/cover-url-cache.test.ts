// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { CoverUrlCache } from './cover-url-cache'
import type { CoverFile } from '../../domain/covers'
import { fixtureId } from '../../domain/catalog/catalog.fixture'

afterEach(() => vi.restoreAllMocks())

test('el límite normal conserva como máximo dieciséis portadas inactivas de 128 KiB', async () => {
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const cache = new CoverUrlCache(() => Promise.resolve(file(128 * 1024)))
  for (let index = 0; index < 40; index++) {
    const lease = cache.acquire(String(index))
    await lease.source
    lease.release()
  }
  expect(revoke).toHaveBeenCalledTimes(24)
  cache.clear()
  expect(revoke).toHaveBeenCalledTimes(40)
})

function file(size = 4): CoverFile {
  return {
    bytes: new Uint8Array(size),
    attachment: {
      sourceUrl: `https://coverartarchive.org/release-group/${fixtureId(10)}/front-500`,
      albumId: fixtureId(10),
      scope: 'synthetic-library',
      mime: 'image/jpeg',
      width: 1,
      height: 1,
      size,
      sha256: '0'.repeat(64),
    },
  }
}

test('comparte la lectura y conserva una portada mientras siga visible en otro lugar', async () => {
  const read = vi.fn(() => Promise.resolve(file()))
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const cache = new CoverUrlCache(read, { entries: 0, bytes: 0 })
  const first = cache.acquire('same')
  const second = cache.acquire('same')
  const [one, two] = await Promise.all([first.source, second.source])
  expect(one).toBe(two)
  expect(read).toHaveBeenCalledTimes(1)
  first.release()
  first.release()
  expect(revoke).not.toHaveBeenCalled()
  expect((await fetch(two!)).status).toBe(200)
  second.release()
  expect(revoke).toHaveBeenCalledExactlyOnceWith(one)
  cache.clear()
  expect(revoke).toHaveBeenCalledTimes(1)
})

test('recorrer muchas portadas mantiene sólo el límite inactivo sin revocar la visible', async () => {
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const cache = new CoverUrlCache(() => Promise.resolve(file()), {
    entries: 2,
    bytes: 100,
  })
  const visible = cache.acquire('visible')
  const visibleUrl = await visible.source
  for (let index = 0; index < 20; index++) {
    const lease = cache.acquire(String(index))
    await lease.source
    lease.release()
  }
  expect(revoke).toHaveBeenCalledTimes(18)
  expect((await fetch(visibleUrl!)).status).toBe(200)
  visible.release()
  expect(revoke).toHaveBeenCalledTimes(19)
  cache.clear()
  expect(revoke).toHaveBeenCalledTimes(21)
})

test('el presupuesto de bytes también libera portadas grandes al dejar de usarlas', async () => {
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const cache = new CoverUrlCache(() => Promise.resolve(file(8)), {
    entries: 16,
    bytes: 4,
  })
  const lease = cache.acquire('large')
  const url = await lease.source
  expect(revoke).not.toHaveBeenCalled()
  expect((await (await fetch(url!)).arrayBuffer()).byteLength).toBe(8)
  lease.release()
  expect(revoke).toHaveBeenCalledExactlyOnceWith(url)
  cache.clear()
})

test('limpiar una biblioteca descarta la lectura tardía y no afecta al préstamo nuevo', async () => {
  let resolve!: (file: CoverFile) => void
  const read = vi
    .fn<() => Promise<CoverFile | undefined>>()
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    .mockResolvedValue(file())
  const create = vi.spyOn(URL, 'createObjectURL')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const cache = new CoverUrlCache(read, { entries: 0, bytes: 0 })
  const old = cache.acquire('same')
  await Promise.resolve()
  cache.clear()
  const current = cache.acquire('same')
  const currentUrl = await current.source
  old.release()
  resolve(file())
  expect(await old.source).toBeUndefined()
  expect(create).toHaveBeenCalledTimes(1)
  expect(revoke).not.toHaveBeenCalled()
  expect((await fetch(currentUrl!)).status).toBe(200)
  current.release()
  expect(revoke).toHaveBeenCalledExactlyOnceWith(currentUrl)
})

test('una lectura ausente o fallida se puede volver a intentar', async () => {
  const read = vi
    .fn<() => Promise<CoverFile | undefined>>()
    .mockRejectedValueOnce(new Error('read failed'))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValue(file())
  const cache = new CoverUrlCache(read)
  for (let attempt = 0; attempt < 2; attempt++) {
    const lease = cache.acquire('retry')
    expect(await lease.source).toBeUndefined()
    lease.release()
  }
  const final = cache.acquire('retry')
  expect(await final.source).toMatch(/^blob:/)
  expect(read).toHaveBeenCalledTimes(3)
  final.release()
  cache.clear()
})
