export interface DesktopInfo {
  version: string
  platform: string
  architecture: string
  dataLocation: string
  mediaError: string | null
}

export interface DesktopMedia {
  id: string
  scope: string
  userAlbumId: string
  name: string
  size: number
  mime: string
  sha256: string
  managed: boolean
  available: boolean
  trackId: string | null
}

export interface DesktopProgress {
  phase: string
  completedBytes: number
  totalBytes: number
  completedFiles: number
  totalFiles: number
  name: string
}

export interface DesktopRuntime {
  updates: DesktopUpdates
  backups: DesktopBackups
  listCovers(
    scope: string,
  ): Promise<import('../domain/covers').CoverAttachment[]>
  readCover(scope: string, albumId: string): Promise<Uint8Array>
  info: DesktopInfo
  listMedia(scope: string, albumId: string): Promise<DesktopMedia[]>
  pickMedia(
    scope: string,
    albumId: string,
    folder: boolean,
    progress: (value: DesktopProgress) => void,
    signal: AbortSignal,
  ): Promise<{ cancelled: boolean; media: DesktopMedia[] }>
  playMedia(
    scope: string,
    id: string,
    signal: AbortSignal,
  ): Promise<{ url: string; release: () => void }>
  removeMedia(scope: string, id: string): Promise<void>
  relocateMedia(
    scope: string,
    id: string,
    progress: (value: DesktopProgress) => void,
    signal: AbortSignal,
  ): Promise<{ cancelled: boolean; media: DesktopMedia[] }>
  revealMedia(scope: string, id: string): Promise<void>
  saveJson(text: string, name: string): Promise<boolean>
  openLibraryFolder(): Promise<void>
  openExternal(url: string): Promise<void>
  onCloseRequested(listener: () => void): Promise<() => void>
  close(): Promise<void>
  setTheme(theme: 'light' | 'dark'): Promise<void>
}
export interface DesktopUpdate {
  version: string
  notes: string | null
}
export interface DesktopUpdates {
  check(signal?: AbortSignal): Promise<DesktopUpdate | null>
  download(
    progress: (value: DesktopProgress) => void,
    signal: AbortSignal,
  ): Promise<void>
  install(library: string, design: string): Promise<void>
  discard(): Promise<void>
}

export interface BackupAsset {
  kind: 'audio' | 'cover'
  path: string
  metadata: Record<string, unknown>
}
export interface DesktopBackupInspection {
  id: string
  name: string
  library: string
  design: string | null
  assets: BackupAsset[]
  totalBytes: number
}
export interface DesktopRecovery {
  id: string
  repositoryName: string
  library: string
  design: string | null
  expected: import('../domain/identity').LocalIdentity
}
export interface DesktopBackups {
  start(
    library: string,
    design: string | null,
    assets: BackupAsset[],
    jobId: string,
  ): Promise<string | null>
  chunk(
    id: string,
    index: number,
    offset: number,
    bytes: Uint8Array,
  ): Promise<void>
  finish(
    id: string,
    progress: (value: DesktopProgress) => void,
    signal: AbortSignal,
  ): Promise<void>
  discard(id: string): Promise<void>
  inspect(): Promise<DesktopBackupInspection | null>
  extract(
    id: string,
    expected: import('../domain/identity').LocalIdentity,
    repositoryName: string,
    applyDesign: boolean,
    progress: (value: DesktopProgress) => void,
    signal: AbortSignal,
  ): Promise<DesktopRecovery | null>
  pending(): Promise<DesktopRecovery | null>
  commit(id: string, scope: string): Promise<void>
}
