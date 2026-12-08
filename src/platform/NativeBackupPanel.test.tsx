import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, expect, test, vi } from 'vitest'
import { makeBackup } from '../domain/backup.fixture'
import { serializeBackup } from '../domain/backup'
import { AuditoriumDatabase } from '../infrastructure/db/database'
import { IndexedDbRepository } from '../infrastructure/repositories/indexeddb-repository'
import { desktopFixture } from '../test/desktop.fixture'
import { DraftContext } from '../ui/navigation/draft-context'
import { DraftRegistry } from '../ui/navigation/drafts'
import { DesktopContext } from './desktop-context'
import { NativeBackupPanel } from './NativeBackupPanel'
import type { DesktopBackups } from './desktop'

const databases: AuditoriumDatabase[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const db of databases) {
    db.close()
    await db.delete()
  }
  databases.length = 0
})
test.each([false, true])(
  'termina la restauración con las guardias liberadas; relectura fallida: %s',
  async (failRead) => {
    const database = new AuditoriumDatabase(crypto.randomUUID(), {
      indexedDB: new IDBFactory(),
      IDBKeyRange,
    })
    databases.push(database)
    const repository = new IndexedDbRepository({ database }),
      snapshot = await repository.readSnapshot()
    const library = serializeBackup(makeBackup()),
      id = crypto.randomUUID()
    const commit = vi.fn<DesktopBackups['commit']>().mockResolvedValue()
    const desktop = desktopFixture({
      inspect: () =>
        Promise.resolve({
          id,
          name: 'fixture.auditorium',
          library,
          design: null,
          assets: [],
          totalBytes: 0,
        }),
      extract: () =>
        Promise.resolve({
          id,
          expected: snapshot.identity,
          repositoryName: repository.storageName,
          library,
          design: null,
        }),
      commit,
    })
    const registry = new DraftRegistry(),
      restoredStates: boolean[] = [],
      busyStates: boolean[] = []
    const reread = vi.fn(() => repository.readSnapshot())
    if (failRead)
      reread.mockRejectedValueOnce(
        new Error('Relectura ficticia interrumpida.'),
      )
    render(
      <DraftContext value={registry}>
        <DesktopContext value={desktop}>
          <NativeBackupPanel
            repository={repository}
            snapshot={snapshot}
            blocked={false}
            onBusyChange={(busy) => busyStates.push(busy)}
            onCommitted={reread}
            onRestored={() => restoredStates.push(registry.blocked())}
          />
        </DesktopContext>
      </DraftContext>,
    )
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Abrir respaldo completo',
      }),
    )
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Elegir carpeta y restaurar',
      }),
    )
    if (failRead) {
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Relectura ficticia',
      )
      expect(registry.blocked()).toBe(true)
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Completar restauración',
        }),
      )
    }
    await waitFor(() => expect(restoredStates).toEqual([false]))
    expect(busyStates.at(-1)).toBe(false)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(await repository.readSnapshot()).toEqual(makeBackup().data)
  },
)
