import { Channel } from '@tauri-apps/api/core'
import type { DesktopProgress, DesktopUpdate, DesktopUpdates } from './desktop'
type Call = <T>(command: string, args?: Record<string, unknown>) => Promise<T>
export function windowsUpdates(call: Call): DesktopUpdates {
  return {
    async check(signal) {
      signal?.throwIfAborted()
      const jobId = crypto.randomUUID()
      const cancel = () => {
        void call('desktop_cancel_job', { id: jobId }).catch(() => {})
      }
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        return await call<DesktopUpdate | null>('desktop_update_check', {
          jobId,
        })
      } finally {
        signal?.removeEventListener('abort', cancel)
      }
    },
    async download(progress, signal) {
      signal.throwIfAborted()
      const jobId = crypto.randomUUID(),
        channel = new Channel<DesktopProgress>()
      channel.onmessage = (value) => {
        if (!signal.aborted) progress(value)
      }
      const cancel = () => {
        void call('desktop_cancel_job', { id: jobId }).catch(() => {})
      }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        await call('desktop_update_download', { jobId, progress: channel })
      } finally {
        signal.removeEventListener('abort', cancel)
        if (signal.aborted) await call('desktop_update_discard')
      }
    },
    install: (library, design) =>
      call<void>('desktop_update_install', {
        library,
        design,
        jobId: crypto.randomUUID(),
      }),
    discard: () => call<void>('desktop_update_discard'),
  }
}
