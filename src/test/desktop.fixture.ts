import type { DesktopBackups, DesktopRuntime } from '../platform/desktop'

export function desktopFixture(
  backups: Partial<DesktopBackups> = {},
): DesktopRuntime {
  const unexpected = () =>
    Promise.reject(new Error('Operación nativa no simulada.'))
  return {
    info: {
      version: '1.2.0-beta.1',
      platform: 'windows',
      architecture: 'x86_64',
      dataLocation: 'fictitious',
      mediaError: null,
    },
    backups: {
      start: unexpected,
      chunk: unexpected,
      finish: unexpected,
      discard: () => Promise.resolve(),
      inspect: unexpected,
      extract: unexpected,
      pending: () => Promise.resolve(null),
      commit: unexpected,
      ...backups,
    },
    updates: {
      check: unexpected,
      download: unexpected,
      install: unexpected,
      discard: () => Promise.resolve(),
    },
    listCovers: () => Promise.resolve([]),
    readCover: unexpected,
    listMedia: () => Promise.resolve([]),
    pickMedia: unexpected,
    playMedia: unexpected,
    removeMedia: unexpected,
    relocateMedia: unexpected,
    revealMedia: unexpected,
    saveJson: unexpected,
    openLibraryFolder: unexpected,
    openExternal: unexpected,
    onCloseRequested: () => Promise.resolve(() => {}),
    close: unexpected,
    setTheme: () => Promise.resolve(),
  }
}
