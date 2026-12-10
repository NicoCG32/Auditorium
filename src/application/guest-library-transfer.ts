import { isEmptySnapshot, checkBackupSize } from '../domain/backup'
import { canonical, sameSnapshot } from '../domain/sync'
import { audioDigest } from '../domain/audio'
import type {
  BackupLocalRepository,
  LocalSnapshot,
} from '../domain/repositories/local-repository'
import {
  LibraryImports,
  reviewImport,
  type ImportChoices,
  type PreparedImport,
} from './library-imports'

export interface GuestTransferReview {
  original: LocalSnapshot
  fingerprint: string
  prepared: PreparedImport
}

export function guestTransferChoices(prepared: PreparedImport): ImportChoices {
  const choices: ImportChoices = {}
  const used = new Set(prepared.incoming.catalog.artists.map((row) => row.id))
  for (const conflict of reviewImport(prepared).conflicts) {
    if (
      conflict.kind !== 'artist' ||
      !Array.isArray(conflict.current) ||
      conflict.current.length !== 1
    )
      continue
    const current = conflict.current[0] as { id: string; country?: string }
    const incoming = conflict.incoming as { country?: string }
    if (used.has(current.id)) continue
    if (
      current.country &&
      incoming.country &&
      current.country !== incoming.country
    )
      continue
    choices[conflict.key] = current.id
    used.add(current.id)
  }
  const content = (value: unknown) => {
    const row = value as Record<string, unknown>
    return Object.fromEntries(
      Object.entries(row).filter(
        ([key]) =>
          !['createdAt', 'updatedAt', 'addedAt', 'createdBy'].includes(key),
      ),
    )
  }
  // Internal creation/edit times are not a decision about the collection.
  for (const conflict of reviewImport(prepared, choices).conflicts)
    if (
      conflict.kind === 'record' &&
      canonical(content(conflict.current)) ===
        canonical(content(conflict.incoming))
    )
      choices[conflict.key] = 'current'
  return choices
}

/** Adds local metadata to one verified account; the source is never changed. */
export class GuestLibraryTransfer {
  private readonly imports: LibraryImports
  private readonly receiptKey: string
  private receipt = ''
  private readonly guest: BackupLocalRepository
  private readonly destination: BackupLocalRepository
  private readonly assertCurrent: () => void
  constructor(
    guest: BackupLocalRepository,
    destination: BackupLocalRepository,
    owner: string,
    assertCurrent: () => void,
  ) {
    this.guest = guest
    this.destination = destination
    this.assertCurrent = assertCurrent
    this.imports = new LibraryImports(destination)
    this.receiptKey = `auditorium-guest-transfer:${owner}`
    try {
      this.receipt = localStorage.getItem(this.receiptKey) ?? ''
    } catch {
      /* A receipt is optional; the libraries remain available. */
    }
  }
  private async fingerprint(snapshot: LocalSnapshot) {
    return audioDigest(new TextEncoder().encode(canonical(snapshot)))
  }
  private remember(fingerprint: string) {
    this.receipt = fingerprint
    try {
      localStorage.setItem(this.receiptKey, fingerprint)
    } catch {
      /* Retry detection still works in this session. */
    }
  }
  async inspect(current?: LocalSnapshot) {
    this.assertCurrent()
    const source = await this.guest.readSnapshot()
    this.assertCurrent()
    if (isEmptySnapshot(source)) return { pending: false, albums: 0 }
    const fingerprint = await this.fingerprint(source)
    try {
      this.receipt = localStorage.getItem(this.receiptKey) ?? this.receipt
    } catch {
      /* The in-memory receipt remains usable. */
    }
    const destination = current ?? (await this.destination.readSnapshot())
    this.assertCurrent()
    const albums = source.library.userAlbums.filter(
      (row) => !row.deletedAt,
    ).length
    if (this.receipt === fingerprint && !isEmptySnapshot(destination))
      return { pending: false, albums }
    const prepared = await this.imports.prepareSnapshot(source, destination)
    const review = reviewImport(prepared, guestTransferChoices(prepared))
    const pending =
      !review.snapshot || !sameSnapshot(review.snapshot, destination)
    if (!pending) this.remember(fingerprint)
    return { pending, albums }
  }
  async prepare(): Promise<GuestTransferReview> {
    this.assertCurrent()
    const original = await this.guest.readSnapshot()
    if (isEmptySnapshot(original))
      throw new Error('No hay datos de esta colección local para incorporar.')
    const prepared = await this.imports.prepareSnapshot(original)
    this.assertCurrent()
    return { original, prepared, fingerprint: await this.fingerprint(original) }
  }
  async confirm(review: GuestTransferReview, choices: ImportChoices) {
    this.assertCurrent()
    if (!sameSnapshot(await this.guest.readSnapshot(), review.original))
      throw new Error(
        'La colección de este equipo cambió. Vuelve a revisar los datos antes de incorporarlos.',
      )
    this.assertCurrent()
    const next = reviewImport(review.prepared, choices).snapshot
    if (next)
      checkBackupSize(new TextEncoder().encode(JSON.stringify(next)).byteLength)
    const result = await this.imports.confirm(review.prepared, choices)
    this.remember(review.fingerprint)
    return result
  }
}
