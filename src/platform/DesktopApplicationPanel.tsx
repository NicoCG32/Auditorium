import { useRef, useState, useEffect } from 'react'
import type { LocalRepository } from '../domain/repositories/local-repository'
import {
  BACKUP_SCHEMA_VERSION,
  parseBackupDocument,
  serializeBackup,
} from '../domain/backup'
import { serializePersonalDesign } from '../domain/personal-design'
import { usePersonalDesign } from '../ui/appearance/personal-design-context'
import { useDraftGuard } from '../ui/navigation/draft-context'
import { useNavigation } from '../ui/navigation/navigation-context'
import type { DesktopRuntime, DesktopUpdate, DesktopProgress } from './desktop'

export function DesktopApplicationPanel({
  desktop,
  repository,
  disabled,
}: {
  desktop: DesktopRuntime
  repository: LocalRepository
  disabled: boolean
}) {
  const { design } = usePersonalDesign(),
    navigation = useNavigation()
  const [busy, setBusy] = useState(false),
    [ready, setReady] = useState(false)
  const [update, setUpdate] = useState<DesktopUpdate | null>(null),
    [message, setMessage] = useState(''),
    [error, setError] = useState('')
  const [progress, setProgress] = useState<DesktopProgress>()
  const [cancelling, setCancelling] = useState(false)
  const [canCancel, setCanCancel] = useState(true)
  const active = useRef<AbortController | null>(null),
    lock = useRef(false),
    form = useRef<HTMLFormElement>(null)
  useDraftGuard({
    id: 'windows-update',
    label: 'Actualización de Windows',
    dirty: false,
    busy,
    pendingRead: false,
    form,
  })
  useEffect(
    () => () => {
      active.current?.abort()
      void desktop.updates.discard().catch(() => {})
    },
    [desktop],
  )
  async function run(
    action: (signal: AbortSignal) => Promise<void>,
    allowCancel = true,
  ) {
    if (lock.current || disabled) return
    lock.current = true
    setBusy(true)
    setCancelling(false)
    setCanCancel(allowCancel)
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
      setBusy(false)
    }
  }
  function install() {
    const action = () => {
      void run(async () => {
        setMessage('Guardando el punto de recuperación…')
        const data = await repository.readSnapshot()
        const text = serializeBackup(
          parseBackupDocument({
            format: 'auditorium-backup',
            schemaVersion: BACKUP_SCHEMA_VERSION,
            exportedAt: new Date().toISOString(),
            data,
          }),
        )
        await desktop.updates.install(text, serializePersonalDesign(design))
      }, false)
    }
    if (navigation) navigation.requestAction(action)
    else action()
  }
  return (
    <form
      className="settings-section"
      ref={form}
      onSubmit={(e) => e.preventDefault()}
      aria-labelledby="windows-version-title"
    >
      <h2 id="windows-version-title">Auditórium para Windows</h2>
      <p className="mt-2 text-muted">Versión {desktop.info.version} · Beta</p>
      <p className="mt-3">
        Tu biblioteca se conserva al actualizar. Puedes guardar un respaldo
        completo desde Respaldos antes de continuar.
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        {!update && (
          <button
            className="action-button"
            type="button"
            disabled={disabled || busy}
            onClick={() =>
              void run(async (signal) => {
                const value = await desktop.updates.check(signal)
                setUpdate(value)
                setReady(false)
                setMessage(
                  value
                    ? `Disponible: ${value.version}`
                    : 'Tienes la versión más reciente de este canal.',
                )
              })
            }
          >
            Comprobar actualización
          </button>
        )}
        {update && !ready && (
          <button
            className="primary-button"
            type="button"
            disabled={disabled || busy}
            onClick={() =>
              void run(async (signal) => {
                await desktop.updates.download(setProgress, signal)
                setReady(true)
                setMessage(
                  `Versión ${update.version} verificada. Puedes instalarla ahora o continuar usando la aplicación.`,
                )
              })
            }
          >
            Descargar versión {update.version}
          </button>
        )}
        {ready && (
          <button
            className="primary-button"
            type="button"
            disabled={disabled || busy}
            onClick={install}
          >
            Instalar y reiniciar
          </button>
        )}
        {update && (
          <button
            className="action-button"
            type="button"
            disabled={busy}
            onClick={() => {
              setUpdate(null)
              setReady(false)
              setMessage('Puedes actualizar más adelante.')
              void desktop.updates.discard().catch(() => {})
            }}
          >
            Más tarde
          </button>
        )}
      </div>
      {update?.notes && (
        <p className="mt-3 text-sm whitespace-pre-wrap">{update.notes}</p>
      )}
      {busy && (
        <div className="mt-3" role="status">
          <p>
            {cancelling
              ? 'Cancelando…'
              : progress?.phase || message || 'Comprobando…'}
          </p>
          <progress
            className="native-progress"
            {...(progress && progress.totalBytes > 0
              ? { max: progress.totalBytes, value: progress.completedBytes }
              : {})}
          />
          {canCancel && (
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
      {!busy && message && (
        <p className="mt-3" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="field-error mt-3" role="alert">
          {error}
        </p>
      )}
      {desktop.info.mediaError && (
        <p className="field-error mt-3" role="alert">
          {desktop.info.mediaError}
        </p>
      )}
      <details className="mt-5">
        <summary>Archivos de la aplicación</summary>
        <p className="mt-2 text-sm text-muted">
          Aquí se guardan la biblioteca, las preferencias y los puntos de
          recuperación. Los archivos de audio vinculados permanecen en las
          carpetas que elegiste.
        </p>
        <button
          type="button"
          className="action-button mt-3"
          disabled={busy}
          onClick={() => void run(() => desktop.openLibraryFolder(), false)}
        >
          Abrir carpeta de datos
        </button>
      </details>
    </form>
  )
}
