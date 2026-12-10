// @vitest-environment node
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AuditoriumDatabase } from '../infrastructure/db/database'
import { IndexedDbRepository } from '../infrastructure/repositories/indexeddb-repository'
import { makeBackup } from '../domain/backup.fixture'
import { localSnapshotSchema } from '../domain/backup'
import { fixtureId, ids } from '../domain/catalog/catalog.fixture'
import { reviewImport } from './library-imports'
import {
  GuestLibraryTransfer,
  guestTransferChoices,
} from './guest-library-transfer'

const databases: AuditoriumDatabase[] = []
beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value)
    },
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const database of databases) {
    database.close()
    await database.delete()
  }
  databases.length = 0
})
function snapshot(extra: number, user = 500) {
  const data = makeBackup().data
  data.identity.userId = fixtureId(user)
  for (const entry of data.library.userAlbums)
    entry.userId = data.identity.userId
  data.catalog.albums.push({
    ...data.catalog.albums[0]!,
    id: fixtureId(extra),
    title: `Álbum ${extra}`,
  })
  data.catalog.albumArtists.push({
    albumId: fixtureId(extra),
    artistId: ids.artist,
    role: 'primary',
    position: 1,
  })
  data.library.userAlbums.push({
    id: fixtureId(extra + 1),
    userId: data.identity.userId,
    albumId: fixtureId(extra),
    listeningStatus: 'queued',
    links: [],
    addedAt: data.identity.createdAt,
    updatedAt: data.identity.createdAt,
  })
  return localSnapshotSchema.parse(data)
}
async function repo(data = snapshot(7000)) {
  const database = new AuditoriumDatabase(crypto.randomUUID(), {
    indexedDB: new IDBFactory(),
    IDBKeyRange,
  })
  databases.push(database)
  const repository = new IndexedDbRepository({ database })
  await repository.restoreEmpty(data, await repository.open())
  return repository
}
async function setup() {
  const guest = await repo(snapshot(7000)),
    destination = await repo(snapshot(8000, 600))
  let current = true
  const transfer = new GuestLibraryTransfer(
    guest,
    destination,
    'project:account-a',
    () => {
      if (!current) throw new Error('La sesión cambió')
    },
  )
  return {
    guest,
    destination,
    transfer,
    logout: () => {
      current = false
    },
  }
}

test('añade a una cuenta con datos conservando su identidad, relaciones, álbumes y el original', async () => {
  const { guest, destination, transfer } = await setup()
  const original = await guest.readSnapshot(),
    before = await destination.readSnapshot()
  const prepared = await transfer.prepare(),
    choices = guestTransferChoices(prepared.prepared)
  expect(reviewImport(prepared.prepared, choices).unresolved).toBe(0)
  await transfer.confirm(prepared, choices)
  const after = await destination.readSnapshot()
  expect(after.identity).toEqual(before.identity)
  expect(after.catalog.albums.map((row) => row.id)).toEqual(
    expect.arrayContaining([fixtureId(7000), fixtureId(8000)]),
  )
  expect(
    after.library.userAlbums.every(
      (row) => row.userId === before.identity.userId,
    ),
  ).toBe(true)
  expect(after.library.ownedItems).toEqual(before.library.ownedItems)
  expect(after.library.purchaseWishes).toEqual(before.library.purchaseWishes)
  expect(await guest.readSnapshot()).toEqual(original)
  expect((await transfer.inspect()).pending).toBe(false)
  const second = await transfer.prepare()
  expect(
    reviewImport(second.prepared, guestTransferChoices(second.prepared))
      .snapshot,
  ).toEqual(after)
})

test('las notas distintas requieren una elección; la cuenta nunca se reemplaza completa', async () => {
  const { guest, destination, transfer } = await setup()
  await guest.mutate((data) => {
    data.library.userAlbums[0]!.personalNotes = 'Nota del navegador'
    return { snapshot: data, result: undefined }
  })
  const prepared = await transfer.prepare(),
    choices = guestTransferChoices(prepared.prepared)
  const review = reviewImport(prepared.prepared, choices)
  expect(review.unresolved).toBeGreaterThan(0)
  const before = await destination.readSnapshot()
  await expect(transfer.confirm(prepared, choices)).rejects.toThrow(
    'conflictos',
  )
  expect(await destination.readSnapshot()).toEqual(before)
  for (const conflict of review.conflicts) choices[conflict.key] = 'incoming'
  await transfer.confirm(prepared, choices)
  expect(
    (await destination.readSnapshot()).library.userAlbums[0]!.personalNotes,
  ).toBe('Nota del navegador')
  expect(
    (await destination.readSnapshot()).catalog.albums.some(
      (row) => row.id === fixtureId(8000),
    ),
  ).toBe(true)
})

test('reutiliza el mismo artista y no pregunta por fechas internas de una experiencia idéntica', async () => {
  const { guest, destination, transfer } = await setup()
  await guest.mutate((data) => {
    data.catalog.artists[0]!.id = fixtureId(6900)
    data.library.userAlbums[0]!.addedAt = '2026-01-01T11:00:00.000Z'
    data.library.userAlbums[0]!.updatedAt = '2026-12-01T00:00:00.000Z'
    for (const row of data.catalog.albumArtists)
      if (row.artistId === ids.artist) row.artistId = fixtureId(6900)
    return { snapshot: data, result: undefined }
  })
  const before = await destination.readSnapshot(),
    prepared = await transfer.prepare(),
    choices = guestTransferChoices(prepared.prepared)
  expect(reviewImport(prepared.prepared, choices).unresolved).toBe(0)
  await transfer.confirm(prepared, choices)
  expect((await destination.readSnapshot()).catalog.artists).toEqual(
    before.catalog.artists,
  )
  expect((await destination.readSnapshot()).library.userAlbums[0]).toEqual(
    before.library.userAlbums[0],
  )
})

test.each(['guest', 'destination'] as const)(
  'una edición en %s durante la revisión se conserva y exige volver a revisar',
  async (target) => {
    const { guest, destination, transfer } = await setup(),
      prepared = await transfer.prepare()
    const changed = target === 'guest' ? guest : destination
    await changed.mutate((data) => {
      data.catalog.albums[0]!.title = 'Cambio durante la revisión'
      return { snapshot: data, result: undefined }
    })
    const before = await destination.readSnapshot()
    await expect(
      transfer.confirm(prepared, guestTransferChoices(prepared.prepared)),
    ).rejects.toThrow('cambió')
    expect(await destination.readSnapshot()).toEqual(before)
    expect((await changed.readSnapshot()).catalog.albums[0]!.title).toBe(
      'Cambio durante la revisión',
    )
  },
)

test('cambiar de cuenta impide confirmar una revisión de la anterior', async () => {
  const { destination, transfer, logout } = await setup(),
    prepared = await transfer.prepare()
  const before = await destination.readSnapshot()
  logout()
  await expect(transfer.confirm(prepared, {})).rejects.toThrow('sesión cambió')
  expect(await destination.readSnapshot()).toEqual(before)
})

test('otra pestaña reconoce el traslado sin volver a ofrecer datos antiguos sobre ediciones de la cuenta', async () => {
  const { guest, destination, transfer } = await setup()
  const otherTab = new GuestLibraryTransfer(
    guest,
    destination,
    'project:account-a',
    () => {},
  )
  expect((await otherTab.inspect()).pending).toBe(true)
  const prepared = await transfer.prepare()
  await transfer.confirm(prepared, guestTransferChoices(prepared.prepared))
  await destination.mutate((data) => {
    data.library.userAlbums[0]!.personalNotes = 'Edición posterior en la cuenta'
    return { snapshot: data, result: undefined }
  })
  expect((await otherTab.inspect()).pending).toBe(false)
  expect(
    (await destination.readSnapshot()).library.userAlbums[0]!.personalNotes,
  ).toBe('Edición posterior en la cuenta')
})

test('un fallo de guardado permite reintentar y nuevos datos locales vuelven a detectarse', async () => {
  const { guest, destination, transfer } = await setup(),
    prepared = await transfer.prepare()
  const choices = guestTransferChoices(prepared.prepared)
  vi.spyOn(destination, 'mutate').mockRejectedValueOnce(
    new Error('Espacio insuficiente'),
  )
  await expect(transfer.confirm(prepared, choices)).rejects.toThrow(
    'Espacio insuficiente',
  )
  expect((await transfer.inspect()).pending).toBe(true)
  await transfer.confirm(prepared, choices)
  expect((await transfer.inspect()).pending).toBe(false)
  await guest.mutate((data) => {
    data.library.userAlbums[0]!.personalNotes = 'Trabajo nuevo local'
    return { snapshot: data, result: undefined }
  })
  expect((await transfer.inspect()).pending).toBe(true)
  const otherAccount = new GuestLibraryTransfer(
    guest,
    await repo(snapshot(9000, 650)),
    'project:account-b',
    () => {},
  )
  expect((await otherAccount.inspect()).pending).toBe(true)
})
