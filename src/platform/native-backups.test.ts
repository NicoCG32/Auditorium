// @vitest-environment node
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AuditoriumDatabase } from '../infrastructure/db/database'
import { IndexedDbRepository } from '../infrastructure/repositories/indexeddb-repository'
import { makeBackup } from '../domain/backup.fixture'
import { serializeBackup } from '../domain/backup'
import { LocalAudio } from '../application/local-audio'
import { audioScope, audioDigest } from '../domain/audio'
import { syntheticAudio, syntheticWav } from '../test/audio.fixture'
import { libraryIds } from '../domain/library/library.fixture'
import { syntheticCover } from '../test/cover.fixture'
import { coverTarget } from '../domain/covers'
import {
  defaultPersonalDesign,
  serializePersonalDesign,
} from '../domain/personal-design'
import { readPersonalDesign } from '../infrastructure/browser/personal-design-storage'
import { NativeBackups, finishNativeRestore } from './native-backups'
import type { DesktopBackups } from './desktop'

const databases: AuditoriumDatabase[] = []
beforeEach(() => {
  const items = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value)
    },
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const db of databases) {
    db.close()
    await db.delete()
  }
  databases.length = 0
})
function connect() {
  const database = new AuditoriumDatabase(crypto.randomUUID(), {
    indexedDB: new IDBFactory(),
    IDBKeyRange,
  })
  databases.push(database)
  return new IndexedDbRepository({ database })
}
function transport() {
  return {
    start: vi.fn<DesktopBackups['start']>().mockResolvedValue('test-export'),
    chunk: vi.fn<DesktopBackups['chunk']>().mockResolvedValue(),
    finish: vi.fn<DesktopBackups['finish']>().mockResolvedValue(),
    discard: vi.fn<DesktopBackups['discard']>().mockResolvedValue(),
    inspect: vi.fn<DesktopBackups['inspect']>().mockResolvedValue(null),
    extract: vi.fn<DesktopBackups['extract']>().mockResolvedValue(null),
    pending: vi.fn<DesktopBackups['pending']>().mockResolvedValue(null),
    commit: vi.fn<DesktopBackups['commit']>().mockResolvedValue(),
  }
}
test('respalda los bytes de cada álbum aunque dos portadas compartan dirección de origen', async () => {
  const repository = connect(),
    backups = transport(),
    backup = makeBackup(),
    expected = await repository.open()
  const first = await syntheticCover(backup.data.catalog.albums[0]!.id)
  const bytes = new Uint8Array([...first.bytes, 0])
  const second = {
    bytes,
    attachment: {
      ...first.attachment,
      albumId: backup.data.catalog.albums[1]!.id,
      size: bytes.length,
      sha256: await audioDigest(bytes),
    },
  }
  for (const album of backup.data.catalog.albums) {
    delete album.coverImage
    album.coverUrl = first.attachment.sourceUrl
  }
  await repository.restoreEmpty(backup.data, expected)
  for (const file of [first, second])
    expect(
      await repository.saveCover(
        file,
        coverTarget(backup.data, file.attachment.albumId),
      ),
    ).toBe(true)
  await new NativeBackups({ backups }, repository).export(
    undefined,
    () => {},
    new AbortController().signal,
  )
  const assets = backups.start.mock.calls[0]![2]
  expect(assets).toHaveLength(2)
  for (let i = 0; i < assets.length; i++) {
    const chunk = backups.chunk.mock.calls.find((call) => call[1] === i)![3]
    expect(await audioDigest(chunk)).toBe(assets[i]!.metadata.sha256)
  }
})
test('recupera una interrupción tras guardar metadatos sin repetir ni borrar la colección', async () => {
  const repository = connect(),
    expected = await repository.open(),
    backups = transport(),
    backup = makeBackup()
  const design = {
    ...defaultPersonalDesign(),
    theme: 'light' as const,
    palette: 'ocean' as const,
  }
  const recovery = {
    id: crypto.randomUUID(),
    repositoryName: repository.storageName,
    expected,
    library: serializeBackup(backup),
    design: serializePersonalDesign(design),
  }
  backups.commit.mockRejectedValueOnce(new Error('Interrupción ficticia'))
  await expect(
    finishNativeRestore({ backups }, repository, recovery),
  ).rejects.toThrow('Interrupción ficticia')
  expect(await repository.readSnapshot()).toEqual(backup.data)
  const restore = vi.spyOn(repository, 'restoreEmpty')
  await finishNativeRestore({ backups }, repository, recovery)
  expect(restore).not.toHaveBeenCalled()
  expect(await repository.readSnapshot()).toEqual(backup.data)
  expect(readPersonalDesign()).toEqual(design)
  expect(backups.commit).toHaveBeenLastCalledWith(
    recovery.id,
    audioScope(backup.data.identity),
  )
})
test('una restauración pendiente nunca sobrescribe una biblioteca distinta', async () => {
  const repository = connect(),
    expected = await repository.open(),
    backups = transport(),
    backup = makeBackup()
  await repository.restoreEmpty(backup.data, expected)
  await repository.mutate((snapshot) => {
    snapshot.library.userAlbums[0]!.personalNotes = 'Cambio posterior'
    return { snapshot, result: undefined }
  })
  const before = await repository.readSnapshot()
  await expect(
    finishNativeRestore({ backups }, repository, {
      id: crypto.randomUUID(),
      repositoryName: repository.storageName,
      expected,
      library: serializeBackup(backup),
      design: null,
    }),
  ).rejects.toThrow('otra biblioteca')
  expect(await repository.readSnapshot()).toEqual(before)
  expect(backups.commit).not.toHaveBeenCalled()
})

test('la recuperación distingue la biblioteca local de la cuenta aunque ambas estén vacías', async () => {
  const repository = connect(),
    expected = await repository.open(),
    backups = transport()
  const before = await repository.readSnapshot()
  await expect(
    finishNativeRestore({ backups }, repository, {
      id: crypto.randomUUID(),
      repositoryName: 'auditorium-account:example.test:otra-cuenta',
      expected,
      library: serializeBackup(makeBackup()),
      design: null,
    }),
  ).rejects.toThrow('otra biblioteca')
  expect(await repository.readSnapshot()).toEqual(before)
  expect(backups.commit).not.toHaveBeenCalled()
})
test('exporta adjuntos existentes de uno en uno con IPC binario limitado y libera la operación al cancelar', async () => {
  const repository = connect(),
    backups = transport(),
    backup = makeBackup(),
    expected = await repository.open()
  await repository.restoreEmpty(backup.data, expected)
  const bytes = syntheticWav(3 * 1024 * 1024 + 44)
  const item = {
    ...(await syntheticAudio()),
    bytes,
    size: bytes.length,
    sha256: await audioDigest(bytes),
  }
  await new LocalAudio(repository).save(libraryIds.entry, {
    scope: audioScope(backup.data.identity),
    base: [],
    items: [item],
  })
  const all = vi.spyOn(repository, 'readCompleteAudio')
  await new NativeBackups({ backups }, repository).export(
    undefined,
    () => {},
    new AbortController().signal,
  )
  expect(all).not.toHaveBeenCalled()
  expect(backups.chunk.mock.calls.map((c) => c[3].byteLength)).toEqual([
    1024 * 1024,
    1024 * 1024,
    1024 * 1024,
    44,
  ])
  expect(backups.chunk.mock.calls.map((c) => c[2])).toEqual([
    0,
    1024 * 1024,
    2 * 1024 * 1024,
    3 * 1024 * 1024,
  ])
  expect(backups.discard).toHaveBeenCalledWith('test-export')
  const controller = new AbortController()
  backups.chunk.mockImplementationOnce(() => {
    controller.abort()
    return Promise.resolve()
  })
  await expect(
    new NativeBackups({ backups }, repository).export(
      undefined,
      () => {},
      controller.signal,
    ),
  ).rejects.toThrow()
  expect(backups.finish).toHaveBeenCalledTimes(1)
  expect(backups.discard).toHaveBeenCalledTimes(2)
  expect(
    await audioDigest((await repository.readAudioFile(item.id)).bytes),
  ).toBe(item.sha256)
})
