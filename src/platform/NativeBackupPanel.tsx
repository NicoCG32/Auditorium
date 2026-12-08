import { useContext, useMemo, useRef, useState, useEffect } from 'react'
import { flushSync } from 'react-dom'
import { isEmptySnapshot } from '../domain/backup'
import type { AudioLocalRepository } from '../domain/audio'
import type { LocalSnapshot } from '../domain/repositories/local-repository'
import { PersonalDesignContext } from '../ui/appearance/personal-design-context'
import { useDraftGuard } from '../ui/navigation/draft-context'
import { useDesktop } from './desktop-context'
import { NativeBackups, finishNativeRestore } from './native-backups'
import type { DesktopProgress, DesktopRecovery } from './desktop'

function size(bytes: number) {
  return `${(bytes / 1024 / 1024).toLocaleString('es', { maximumFractionDigits: 1 })} MiB`
}
export function NativeBackupPanel({
  repository,
  snapshot,
  blocked,
  onBusyChange,
  onCommitted,
  onRestored,
}: {
  repository: AudioLocalRepository
  snapshot: LocalSnapshot
  blocked: boolean
  onBusyChange: (busy: boolean) => void
  onCommitted: () => Promise<LocalSnapshot>
  onRestored: () => void
}) {
  const desktop = useDesktop()!
  const personal = useContext(PersonalDesignContext)
  const service = useMemo(
    () => new NativeBackups(desktop, repository),
    [desktop, repository],
  )
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState('')
  const [prepared, setPrepared] =
    useState<Awaited<ReturnType<NativeBackups['inspect']>>>(null)
  const [applyDesign, setApplyDesign] = useState(true)
  const [progress, setProgress] = useState<DesktopProgress>()
  const [cancelling, setCancelling] = useState(false),
    [canCancel, setCanCancel] = useState(true)
  const [pending, setPending] = useState<DesktopRecovery | null>(null)
  const active = useRef<AbortController | null>(null),
    lock = useRef(false),
    form = useRef<HTMLFormElement>(null)
  const completed = useRef(false),
    committed = useRef<string | null>(null)
  const confirm = useRef<HTMLButtonElement>(null)
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    if (prepared) confirm.current?.focus()
  }, [prepared])
  useDraftGuard({
    id: 'windows-backup',
    label: 'Respaldo completo',
    dirty: false,
    busy,
    pendingRead: Boolean(pending),
    form,
  })
  async function run(
    action: (signal: AbortSignal) => Promise<void>,
    allowCancel = true,
  ) {
    if (lock.current || blocked) return
    lock.current = true
    completed.current = false
    setBusy(true)
    setCancelling(false)
    setCanCancel(allowCancel)
    onBusyChange(true)
    setError('')
    setMessage('')
    setProgress(undefined)
    const controller = new AbortController()
    active.current = controller
    try {
      await action(controller.signal)
    } catch (cause) {
      if (controller.signal.aborted) setMessage('Operación cancelada.')
      else
        setError(
          cause instanceof Error
            ? cause.message
            : 'No pudimos completar la operación. Vuelve a intentarlo.',
        )
    } finally {
      active.current = null
      lock.current = false
      flushSync(() => {
        setBusy(false)
        onBusyChange(false)
      })
      if (completed.current) {
        completed.current = false
        onRestored()
      }
    }
  }
  async function complete(recovery: DesktopRecovery) {
    setPending(recovery)
    if (committed.current !== recovery.id) {
      await finishNativeRestore(desktop, repository, recovery)
      committed.current = recovery.id
    }
    if (recovery.design)
      personal?.update(
        () => JSON.parse(recovery.design!) as typeof personal.design,
      )
    await onCommitted()
    setPending(null)
    setPrepared(null)
    completed.current = true
  }
  return (
    <form
      className="owned-panel"
      aria-labelledby="native-backup-title"
      ref={form}
      onSubmit={(event) => event.preventDefault()}
    >
      <h3 id="native-backup-title" className="text-xl font-semibold">
        Respaldo completo
      </h3>
      <p className="mt-3 text-sm text-muted">
        Guarda la colección, el audio vinculado, las portadas y tu diseño en un
        solo archivo. Los originales se conservan en su ubicación.
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button"
          className="primary-button"
          disabled={blocked || busy || Boolean(pending) || Boolean(prepared)}
          onClick={() =>
            void run(async (signal) => {
              const saved = await service.export(
                personal?.design,
                setProgress,
                signal,
              )
              setMessage(
                saved ? 'Respaldo completo guardado.' : 'Guardado cancelado.',
              )
            })
          }
        >
          Guardar respaldo completo
        </button>
        <button
          type="button"
          className="action-button"
          disabled={
            blocked || busy || Boolean(pending) || !isEmptySnapshot(snapshot)
          }
          onClick={() =>
            void run(async () => {
              const view = await service.inspect()
              setPrepared(view)
              setApplyDesign(true)
              if (!view) setMessage('Selección cancelada.')
            }, false)
          }
        >
          Abrir respaldo completo
        </button>
      </div>
      {!isEmptySnapshot(snapshot) && (
        <p className="mt-3 text-sm text-muted">
          La restauración completa se hace en una biblioteca vacía. Para
          incorporar datos a esta colección, usa la importación JSON.
        </p>
      )}
      {prepared && !pending && (
        <div className="mt-4">
          <p>
            <strong>{prepared.name}</strong>: {prepared.albumCount} álbumes,{' '}
            {prepared.audioCount} archivos de audio y {prepared.coverCount}{' '}
            portadas ({size(prepared.totalBytes)}).
          </p>
          <p className="mt-2 text-sm text-muted">
            Elegirás una carpeta para los archivos restaurados. Se creará una
            carpeta nueva; tus archivos existentes se conservan. También puedes
            abrir respaldos ZIP anteriores.
          </p>
          {prepared.design && (
            <label className="mt-3 block">
              <input
                type="checkbox"
                checked={applyDesign}
                disabled={busy}
                onChange={(e) => setApplyDesign(e.target.checked)}
              />{' '}
              Restaurar también el diseño
            </label>
          )}
          <div className="mt-4 flex gap-3">
            <button
              ref={confirm}
              type="button"
              className="primary-button"
              disabled={busy || blocked}
              onClick={() =>
                void run(async (signal) => {
                  const recovery = await desktop.backups.extract(
                    prepared.id,
                    snapshot.identity,
                    'storageName' in repository &&
                      typeof repository.storageName === 'string'
                      ? repository.storageName
                      : 'auditorium',
                    applyDesign,
                    setProgress,
                    signal,
                  )
                  if (recovery) await complete(recovery)
                  else {
                    setPrepared(null)
                    setMessage('Restauración cancelada.')
                  }
                })
              }
            >
              Elegir carpeta y restaurar
            </button>
            <button
              type="button"
              className="action-button"
              disabled={busy}
              onClick={() => setPrepared(null)}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
      {busy && (
        <div className="mt-4" role="status">
          <p>
            {cancelling ? 'Cancelando…' : (progress?.phase ?? 'Preparando…')}{' '}
            {progress?.name}
          </p>
          {progress && progress.totalBytes > 0 ? (
            <>
              <progress
                className="native-progress"
                max={progress.totalBytes}
                value={progress.completedBytes}
              />
              <p className="text-sm">
                {size(progress.completedBytes)} de {size(progress.totalBytes)}
              </p>
            </>
          ) : (
            <progress className="native-progress" />
          )}
          {!pending && canCancel && (
            <button
              type="button"
              className="action-button mt-3"
              disabled={cancelling}
              onClick={() => {
                setCancelling(true)
                active.current?.abort()
              }}
            >
              Cancelar operación
            </button>
          )}
        </div>
      )}
      {pending && !busy && (
        <p className="mt-3">
          Los archivos preparados se conservan.{' '}
          <button
            type="button"
            className="action-button"
            onClick={() => void run(() => complete(pending))}
          >
            Completar restauración
          </button>
        </p>
      )}
      {message && (
        <p className="mt-3" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="field-error mt-3" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
