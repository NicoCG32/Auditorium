import type { CoverFile } from '../../domain/covers'

export interface CoverLease {
  source: Promise<string | undefined>
  release: () => void
}

interface CachedCover {
  users: number
  valid: boolean
  bytes: number
  url?: string
  source: Promise<string | undefined>
}

/** Keep visible images alive and bound the images retained between visits. */
export class CoverUrlCache {
  private entries = new Map<string, CachedCover>()
  private readonly read: (source: string) => Promise<CoverFile | undefined>
  private readonly limits: { entries: number; bytes: number }

  constructor(
    read: (source: string) => Promise<CoverFile | undefined>,
    limits = { entries: 16, bytes: 2 * 1024 * 1024 },
  ) {
    this.read = read
    this.limits = limits
  }

  acquire(source: string): CoverLease {
    let entry = this.entries.get(source)
    if (!entry) {
      const created: CachedCover = {
        users: 0,
        valid: true,
        bytes: 0,
        source: Promise.resolve(undefined),
      }
      created.source = Promise.resolve()
        .then(() => (created.valid ? this.read(source) : undefined))
        .then((file) => {
          if (!file || !created.valid) {
            if (this.entries.get(source) === created)
              this.entries.delete(source)
            return undefined
          }
          created.bytes = file.bytes.byteLength
          const url = URL.createObjectURL(
            new Blob([new Uint8Array(file.bytes)], {
              type: file.attachment.mime,
            }),
          )
          created.url = url
          if (!created.users) this.trim()
          return url
        })
        .catch(() => {
          if (this.entries.get(source) === created) this.entries.delete(source)
          return undefined
        })
      entry = created
      this.entries.set(source, entry)
    }
    const current = entry
    current.users++
    this.touch(source, current)
    let held = true
    return {
      source: current.source,
      release: () => {
        if (!held) return
        held = false
        current.users--
        if (!current.users) {
          this.touch(source, current)
          this.trim()
        }
      },
    }
  }

  clear() {
    for (const entry of this.entries.values()) this.revoke(entry)
    this.entries.clear()
  }

  private touch(source: string, entry: CachedCover) {
    if (this.entries.get(source) !== entry) return
    this.entries.delete(source)
    this.entries.set(source, entry)
  }

  private revoke(entry: CachedCover) {
    entry.valid = false
    if (entry.url) URL.revokeObjectURL(entry.url)
    delete entry.url
  }

  private trim() {
    let entries = 0
    let bytes = 0
    for (const entry of this.entries.values()) {
      if (entry.users) continue
      entries++
      bytes += entry.bytes
    }
    for (const [source, entry] of this.entries) {
      if (entries <= this.limits.entries && bytes <= this.limits.bytes) break
      if (entry.users) continue
      entries--
      bytes -= entry.bytes
      this.revoke(entry)
      this.entries.delete(source)
    }
  }
}
