import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import '../styles/desktop.css'
import { windowsBackups, windowsCovers } from './windows-backups'
import { windowsUpdates } from './windows-updates'
import type {
  DesktopInfo,
  DesktopMedia,
  DesktopProgress,
  DesktopRuntime,
} from './desktop'

export class DesktopError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'DesktopError'
    this.code = code
  }
}

async function call<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  try {
    return await invoke<T>(command, args)
  } catch (cause) {
    if (
      cause &&
      typeof cause === 'object' &&
      'message' in cause &&
      typeof cause.message === 'string'
    ) {
      throw new DesktopError(
        'code' in cause && typeof cause.code === 'string'
          ? cause.code
          : 'native',
        cause.message,
      )
    }
    throw new DesktopError(
      'native',
      'No pudimos completar la operación en Windows. Vuelve a intentarlo.',
    )
  }
}

export async function createWindowsRuntime(): Promise<DesktopRuntime> {
  return new WindowsRuntime(await call<DesktopInfo>('desktop_info'))
}

class WindowsRuntime implements DesktopRuntime {
  updates = windowsUpdates(call)
  backups = windowsBackups(call)
  listCovers(scope: string) {
    return windowsCovers(call, scope)
  }
  async readCover(scope: string, albumId: string) {
    return new Uint8Array(
      await call<ArrayBuffer>('desktop_cover_read', { scope, albumId }),
    )
  }
  readonly info: DesktopInfo
  private playback: Promise<unknown> = Promise.resolve()
  constructor(info: DesktopInfo) {
    this.info = info
  }
  listMedia(scope: string, albumId: string) {
    return call<DesktopMedia[]>('desktop_list_media', { scope, albumId })
  }
  async pickMedia(
    scope: string,
    albumId: string,
    folder: boolean,
    progress: (value: DesktopProgress) => void,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted()
    const jobId = crypto.randomUUID()
    const channel = new Channel<DesktopProgress>()
    channel.onmessage = (value) => {
      if (!signal.aborted) progress(value)
    }
    const cancel = () => {
      void call('desktop_cancel_job', { id: jobId }).catch(() => {})
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await call<{ cancelled: boolean; media: DesktopMedia[] }>(
        'desktop_pick_media',
        { scope, albumId, folder, jobId, progress: channel },
      )
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  async playMedia(scope: string, id: string, signal: AbortSignal) {
    const task = this.playback
      .catch(() => {})
      .then(async () => {
        signal.throwIfAborted()
        const { token } = await call<{ token: string }>('desktop_play_media', {
          scope,
          id,
        })
        const release = () => {
          void call('desktop_release_media', { token }).catch(() => {})
        }
        if (signal.aborted) {
          release()
          signal.throwIfAborted()
        }
        return { url: convertFileSrc(token, 'auditorium-media'), release }
      })
    this.playback = task
    return task
  }
  removeMedia(scope: string, id: string) {
    return call<void>('desktop_remove_media', { scope, id })
  }
  async relocateMedia(
    scope: string,
    id: string,
    progress: (value: DesktopProgress) => void,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted()
    const jobId = crypto.randomUUID()
    const channel = new Channel<DesktopProgress>()
    channel.onmessage = (value) => {
      if (!signal.aborted) progress(value)
    }
    const cancel = () => {
      void call('desktop_cancel_job', { id: jobId }).catch(() => {})
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await call<{ cancelled: boolean; media: DesktopMedia[] }>(
        'desktop_relocate_media',
        { scope, id, jobId, progress: channel },
      )
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  revealMedia(scope: string, id: string) {
    return call<void>('desktop_reveal_media', { scope, id })
  }
  saveJson(text: string, name: string) {
    return call<boolean>('desktop_save_json', { text, name })
  }
  openLibraryFolder() {
    return call<void>('desktop_open_library_folder')
  }
  openExternal(url: string) {
    return call<void>('desktop_open_external', { url })
  }
  onCloseRequested(listener: () => void) {
    return getCurrentWindow().onCloseRequested((event) => {
      event.preventDefault()
      listener()
    })
  }
  close() {
    return call<void>('desktop_close')
  }
  setTheme(theme: 'light' | 'dark') {
    return getCurrentWindow().setTheme(theme)
  }
}
