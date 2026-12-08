import { LibraryBackups } from '../application/library-backups'
import {
  audioScope,
  validateAudioAttachments,
  verifyAudioFile,
  type AudioLocalRepository,
} from '../domain/audio'
import { isEmptySnapshot, parseBackupText } from '../domain/backup'
import {
  coverAttachmentSchema,
  validateCoverAttachments,
  verifyCoverFile,
  hasCoverRepository,
} from '../domain/covers'
import {
  parsePersonalDesign,
  serializePersonalDesign,
  type PersonalDesign,
} from '../domain/personal-design'
import { localIdentitySchema } from '../domain/identity'
import { sameSnapshot } from '../domain/sync'
import type { BackupLocalRepository } from '../domain/repositories/local-repository'
import { writePersonalDesign } from '../infrastructure/browser/personal-design-storage'
import { verifyWallpaper } from '../infrastructure/browser/wallpaper'
import type {
  BackupAsset,
  DesktopBackupInspection,
  DesktopProgress,
  DesktopRecovery,
  DesktopRuntime,
} from './desktop'

/** Metadata stays in IndexedDB. Large audio never crosses the JS bridge. */
export class NativeBackups {
  private desktop: Pick<DesktopRuntime, 'backups'>
  private repository: AudioLocalRepository
  constructor(
    desktop: Pick<DesktopRuntime, 'backups'>,
    repository: AudioLocalRepository,
  ) {
    this.desktop = desktop
    this.repository = repository
  }
  async export(
    design: PersonalDesign | undefined,
    progress: (value: DesktopProgress) => void,
    signal: AbortSignal,
  ) {
    const { text, document } = await new LibraryBackups(
      this.repository,
    ).export()
    const audio = await this.repository.readAudioAttachments()
    validateAudioAttachments(document.data, audio)
    const covers = hasCoverRepository(this.repository)
      ? await this.repository.readCoverAttachments()
      : []
    validateCoverAttachments(document.data, covers)
    const assets: BackupAsset[] = [
      ...audio.map((metadata) => ({
        kind: 'audio' as const,
        path: `audio/${metadata.id}.bin`,
        metadata: { ...metadata },
      })),
      ...covers.map((metadata) => ({
        kind: 'cover' as const,
        path: `cover/${metadata.albumId}.jpg`,
        metadata: { ...metadata },
      })),
    ]
    signal.throwIfAborted()
    const id = await this.desktop.backups.start(
      text,
      design ? serializePersonalDesign(design) : null,
      assets,
      crypto.randomUUID(),
    )
    if (!id) return false
    try {
      let completedBytes = 0
      const totalBytes = assets.reduce(
        (sum, a) => sum + Number(a.metadata.size),
        0,
      )
      for (let i = 0; i < assets.length; i++) {
        signal.throwIfAborted()
        const asset = assets[i]!
        const file =
          asset.kind === 'audio'
            ? await this.repository.readAudioFile(String(asset.metadata.id))
            : hasCoverRepository(this.repository)
              ? await this.repository.readCoverFile(
                  String(asset.metadata.sourceUrl),
                  document.data.identity,
                  String(asset.metadata.albumId),
                )
              : undefined
        if (!file)
          throw new Error(
            'No encontramos un archivo que debía incluirse en el respaldo.',
          )
        if (asset.kind === 'audio')
          await verifyAudioFile(
            file as Awaited<ReturnType<AudioLocalRepository['readAudioFile']>>,
            signal,
          )
        else
          await verifyCoverFile(
            {
              bytes: file.bytes,
              attachment: coverAttachmentSchema.parse(file.attachment),
            },
            signal,
          )
        // One legacy file (at most 16 MiB) resident, binary IPC chunks at most 1 MiB.
        for (
          let offset = 0;
          offset < file.bytes.length;
          offset += 1024 * 1024
        ) {
          signal.throwIfAborted()
          const bytes = file.bytes.subarray(offset, offset + 1024 * 1024)
          await this.desktop.backups.chunk(id, i, offset, bytes)
          completedBytes += bytes.length
          progress({
            phase: 'Preparando archivos',
            completedBytes,
            totalBytes,
            completedFiles: i,
            totalFiles: assets.length,
            name:
              typeof asset.metadata.name === 'string'
                ? asset.metadata.name
                : 'Portada',
          })
        }
      }
      await this.desktop.backups.finish(id, progress, signal)
      return true
    } finally {
      await this.desktop.backups.discard(id)
    }
  }
  async inspect() {
    const view = await this.desktop.backups.inspect()
    if (!view) return null
    const document = validateInspection(view)
    if (view.design) {
      const design = parsePersonalDesign(view.design)
      if (design.wallpaper) await verifyWallpaper(design.wallpaper)
    }
    return {
      ...view,
      albumCount: document.data.library.userAlbums.length,
      audioCount: view.assets.filter((a) => a.kind === 'audio').length,
      coverCount: view.assets.filter((a) => a.kind === 'cover').length,
    }
  }
}
export function validateInspection(view: DesktopBackupInspection) {
  const backup = parseBackupText(view.library)
  const covers = view.assets
    .filter((a) => a.kind === 'cover')
    .map((a) => coverAttachmentSchema.parse(a.metadata))
  validateCoverAttachments(backup.data, covers)
  if (view.design) parsePersonalDesign(view.design)
  return backup
}
/** Journal survives process termination between the two storage commits. */
export async function finishNativeRestore(
  desktop: Pick<DesktopRuntime, 'backups'>,
  repository: BackupLocalRepository,
  recovery: DesktopRecovery,
) {
  const backup = parseBackupText(recovery.library)
  const expected = localIdentitySchema.parse(recovery.expected)
  if (
    'storageName' in repository &&
    repository.storageName !== recovery.repositoryName
  )
    throw new Error(
      'La restauración pendiente pertenece a otra biblioteca. Sus datos se conservan.',
    )
  const current = await repository.readSnapshot()
  if (!sameSnapshot(current, backup.data)) {
    if (
      !isEmptySnapshot(current) ||
      JSON.stringify(current.identity) !== JSON.stringify(expected)
    )
      throw new Error(
        'Hay una restauración pendiente para otra biblioteca. Los datos y los archivos se conservan; vuelve a la biblioteca original para completarla.',
      )
    await repository.restoreEmpty(backup.data, expected)
  }
  if (recovery.design) {
    const design = parsePersonalDesign(recovery.design)
    if (design.wallpaper) await verifyWallpaper(design.wallpaper)
    writePersonalDesign(design)
  }
  await desktop.backups.commit(recovery.id, audioScope(backup.data.identity))
}

export function withNativeCovers<T extends BackupLocalRepository>(
  repository: T,
  desktop: Pick<DesktopRuntime, 'listCovers' | 'readCover'>,
): T {
  if (!hasCoverRepository(repository)) return repository
  const original = repository
  return new Proxy(repository, {
    get(target, property) {
      if (property === 'readCoverAttachments')
        return async () => {
          const snapshot = await original.readSnapshot()
          const stored = await original.readCoverAttachments()
          const native = await desktop.listCovers(audioScope(snapshot.identity))
          const valid = native.filter(
            (n) =>
              !stored.some((s) => s.albumId === n.albumId) &&
              snapshot.catalog.albums.some(
                (a) =>
                  a.id === n.albumId &&
                  a.coverUrl === n.sourceUrl &&
                  !a.coverImage,
              ),
          )
          return [...stored, ...valid]
        }
      if (property === 'readCoverFile')
        return async (
          source: string,
          identity: Parameters<typeof original.readCoverFile>[1],
          albumId?: string,
        ) => {
          const stored = await original.readCoverFile(source, identity, albumId)
          if (stored) return stored
          if (audioScope(await original.open()) !== audioScope(identity))
            return undefined
          const row = (await desktop.listCovers(audioScope(identity))).find(
            (r) =>
              r.sourceUrl === source && (!albumId || r.albumId === albumId),
          )
          if (!row) return undefined
          return {
            attachment: row,
            bytes: await desktop.readCover(row.scope, row.albumId),
          }
        }
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function'
        ? (value.bind(target) as unknown)
        : value
    },
  })
}
