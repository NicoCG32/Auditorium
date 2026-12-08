import { Channel, invoke } from '@tauri-apps/api/core'
import type {
  DesktopBackups,
  DesktopBackupInspection,
  DesktopProgress,
  DesktopRecovery,
} from './desktop'
import { coverAttachmentSchema } from '../domain/covers'

type Call = <T>(command: string, args?: Record<string, unknown>) => Promise<T>
export function windowsBackups(call: Call): DesktopBackups {
  async function job<T>(
    command: string,
    args: Record<string, unknown>,
    progress: (value: DesktopProgress) => void,
    signal: AbortSignal,
    jobId: string = crypto.randomUUID(),
  ) {
    signal.throwIfAborted()
    const channel = new Channel<DesktopProgress>()
    channel.onmessage = (value) => {
      if (!signal.aborted) progress(value)
    }
    const cancel = () => {
      void call('desktop_cancel_job', { id: jobId }).catch(() => {})
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await call<T>(command, { ...args, jobId, progress: channel })
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  return {
    start: (library, design, assets, jobId) =>
      call<string | null>('desktop_backup_start', {
        library,
        design,
        assets,
        jobId,
      }),
    chunk: async (id, index, offset, bytes) => {
      await invoke('desktop_backup_chunk', bytes, {
        headers: {
          'x-backup-id': id,
          'x-asset-index': String(index),
          'x-asset-offset': String(offset),
        },
      })
    },
    finish: (id, progress, signal) =>
      job<void>('desktop_backup_finish', { id }, progress, signal, id),
    discard: (id) => call<void>('desktop_backup_discard', { id }),
    inspect: () =>
      call<DesktopBackupInspection | null>('desktop_backup_inspect'),
    extract: (id, expected, repositoryName, applyDesign, progress, signal) =>
      job<DesktopRecovery | null>(
        'desktop_backup_extract',
        { id, expected, repositoryName, applyDesign },
        progress,
        signal,
      ),
    pending: () => call<DesktopRecovery | null>('desktop_restore_pending'),
    commit: (id, scope) => call<void>('desktop_restore_commit', { id, scope }),
  }
}
export async function windowsCovers(call: Call, scope: string) {
  const rows = await call<unknown[]>('desktop_cover_list', { scope })
  return rows.map((row) => coverAttachmentSchema.parse(row))
}
