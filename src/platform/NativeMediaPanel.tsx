import { useEffect, useMemo, useRef, useState } from 'react'
import type { DesktopMedia, DesktopProgress, DesktopRuntime } from './desktop'
import type { LocalIdentity } from '../domain/identity'
import { audioScope } from '../domain/audio'
import { useDraftGuard } from '../ui/navigation/draft-context'
import { LocalAudioPlayer } from '../ui/library/LocalAudioPlayer'

function sizeLabel(bytes: number) {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

export default function NativeMediaPanel({
  desktop,
  identity,
  albumId,
  blocked,
}: {
  desktop: DesktopRuntime
  identity: LocalIdentity
  albumId: string
  blocked: boolean
}) {
  const scope = audioScope(identity)
  const [media, setMedia] = useState<DesktopMedia[]>([])
  const [reading, setReading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const [progress, setProgress] = useState<DesktopProgress>()
  const [cancelling, setCancelling] = useState(false)
  const [canCancel, setCanCancel] = useState(false)
  const [page, setPage] = useState(0)
  const controller = useRef<AbortController | undefined>(undefined)
  const active = useRef(true)
  const form = useRef<HTMLFormElement>(null)
  useDraftGuard({
    id: `native-audio:${albumId}`,
    label: 'Archivos del álbum',
    dirty: false,
    busy,
    pendingRead: false,
    form,
  })
  useEffect(() => {
    active.current = true
    let current = true
    desktop
      .listMedia(scope, albumId)
      .then((rows) => {
        if (current) {
          setMedia(rows)
          setReading(false)
          setPage(0)
        }
      })
      .catch((error) => {
        if (current) {
          setFailure(
            error instanceof Error
              ? error.message
              : 'No pudimos leer los archivos vinculados.',
          )
          setReading(false)
        }
      })
    return () => {
      current = false
      active.current = false
      controller.current?.abort()
    }
  }, [desktop, scope, albumId])
  const ordered = useMemo(
    () =>
      [...media].sort((a, b) =>
        a.name.localeCompare(b.name, 'es', { numeric: true }),
      ),
    [media],
  )
  const last = Math.max(0, Math.ceil(ordered.length / 50) - 1)
  const selectedPage = Math.min(page, last)
  const rows = ordered.slice(selectedPage * 50, selectedPage * 50 + 50)
  async function pick(folder: boolean) {
    if (busy || blocked) return
    const operation = new AbortController()
    controller.current = operation
    setBusy(true)
    setCancelling(false)
    setCanCancel(true)
    setFailure('')
    setNotice('')
    setProgress(undefined)
    try {
      const result = await desktop.pickMedia(
        scope,
        albumId,
        folder,
        (value) => {
          if (active.current) setProgress(value)
        },
        operation.signal,
      )
      if (active.current) {
        setMedia(result.media)
        setNotice(
          result.cancelled
            ? 'Selección cancelada.'
            : 'Archivos vinculados. Sus originales permanecen en su carpeta.',
        )
      }
    } catch (error) {
      if (active.current) {
        if (operation.signal.aborted) setNotice('Operación cancelada.')
        else
          setFailure(
            error instanceof Error
              ? error.message
              : 'No pudimos vincular los archivos.',
          )
      }
    } finally {
      if (active.current) {
        setBusy(false)
        setProgress(undefined)
      }
      if (controller.current === operation) controller.current = undefined
    }
  }
  async function remove(id: string) {
    if (busy || blocked) return
    setBusy(true)
    setCancelling(false)
    setCanCancel(false)
    setFailure('')
    setNotice('')
    try {
      await desktop.removeMedia(scope, id)
      const rows = await desktop.listMedia(scope, albumId)
      if (active.current) {
        setMedia(rows)
        setNotice('Vínculo retirado. El archivo permanece en su carpeta.')
      }
    } catch (error) {
      if (active.current)
        setFailure(
          error instanceof Error
            ? error.message
            : 'No pudimos retirar el vínculo.',
        )
    } finally {
      if (active.current) setBusy(false)
    }
  }
  async function relocate(id: string) {
    if (busy || blocked) return
    const operation = new AbortController()
    controller.current = operation
    setBusy(true)
    setCancelling(false)
    setCanCancel(true)
    setFailure('')
    setNotice('')
    setProgress(undefined)
    try {
      const result = await desktop.relocateMedia(
        scope,
        id,
        (value) => {
          if (active.current) setProgress(value)
        },
        operation.signal,
      )
      if (active.current) {
        setMedia(result.media)
        setNotice(
          result.cancelled ? 'Selección cancelada.' : 'Ubicación actualizada.',
        )
      }
    } catch (error) {
      if (active.current)
        setFailure(
          operation.signal.aborted
            ? 'Operación cancelada.'
            : error instanceof Error
              ? error.message
              : 'No pudimos actualizar la ubicación.',
        )
    } finally {
      if (active.current) {
        setBusy(false)
        setProgress(undefined)
      }
      if (controller.current === operation) controller.current = undefined
    }
  }
  return (
    <section
      className="native-media"
      aria-label="Archivos vinculados a este álbum"
      data-native-audio-drop
    >
      <h4 className="font-semibold">Archivos de este equipo</h4>
      <p className="mt-2 text-sm text-muted">
        El audio permanece en su carpeta. Puedes incluirlo en el respaldo
        completo.
      </p>
      <div className="form-actions mt-3">
        <button
          type="button"
          className="action-button"
          disabled={blocked || busy || reading}
          onClick={() => void pick(false)}
        >
          Vincular archivos
        </button>
        <button
          type="button"
          className="text-button"
          disabled={blocked || busy || reading}
          onClick={() => void pick(true)}
        >
          Elegir carpeta de este álbum
        </button>
      </div>
      {busy && (
        <div className="mt-3" role="status">
          <p>
            {cancelling
              ? 'Cancelando…'
              : !canCancel
                ? 'Actualizando archivos…'
                : progress
                  ? `Vinculando ${progress.name || 'archivos'}…`
                  : 'Elige los archivos en la ventana de Windows.'}
          </p>
          {progress && progress.totalBytes > 0 && (
            <>
              <progress
                className="w-full"
                max={progress.totalBytes}
                value={progress.completedBytes}
                aria-label="Progreso de archivos"
              />
              <p className="text-sm text-muted">
                {sizeLabel(progress.completedBytes)} de{' '}
                {sizeLabel(progress.totalBytes)}
              </p>
            </>
          )}
          {canCancel && (
            <button
              type="button"
              className="text-button mt-2"
              disabled={cancelling}
              onClick={() => {
                setCancelling(true)
                controller.current?.abort()
              }}
            >
              Cancelar operación
            </button>
          )}
        </div>
      )}
      {reading && <p role="status">Leyendo archivos vinculados…</p>}
      {failure && (
        <p role="alert" className="field-error mt-3">
          {failure}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm">
          {notice}
        </p>
      )}
      {rows.length > 0 && (
        <ul className="mt-4 grid gap-4">
          {rows.map((row) => (
            <li className="audio-item" key={`${scope}:${row.id}:${row.sha256}`}>
              <p className="font-semibold wrap-anywhere">{row.name}</p>
              <p className="text-xs text-muted">
                {sizeLabel(row.size)}
                {row.managed ? ' · Copia restaurada' : ''}
              </p>
              {!row.available && (
                <p className="text-sm">
                  Archivo no disponible. Comprueba la unidad o vuelve a
                  vincularlo.
                </p>
              )}
              <LocalAudioPlayer
                name={row.name}
                disabled={blocked || busy || !row.available}
                load={(signal) => desktop.playMedia(scope, row.id, signal)}
              />
              <div className="form-actions mt-2">
                {!row.available && (
                  <button
                    type="button"
                    className="action-button"
                    disabled={blocked || busy}
                    onClick={() => void relocate(row.id)}
                  >
                    Volver a ubicar
                  </button>
                )}
                <button
                  type="button"
                  className="text-button"
                  disabled={blocked || busy}
                  onClick={() => {
                    void desktop
                      .revealMedia(scope, row.id)
                      .catch((error) =>
                        setFailure(
                          error instanceof Error
                            ? error.message
                            : 'No pudimos abrir la ubicación.',
                        ),
                      )
                  }}
                >
                  Abrir ubicación
                </button>
                <button
                  type="button"
                  className="text-button"
                  disabled={blocked || busy}
                  onClick={() => void remove(row.id)}
                >
                  Quitar vínculo
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {ordered.length > 50 && (
        <nav
          className="collection-pagination mt-3"
          aria-label="Páginas de audio"
        >
          <button
            type="button"
            className="text-button"
            disabled={selectedPage === 0}
            onClick={() => setPage(selectedPage - 1)}
          >
            Anterior
          </button>
          <span>
            {selectedPage * 50 + 1}–
            {Math.min(ordered.length, (selectedPage + 1) * 50)} de{' '}
            {ordered.length} archivos
          </span>
          <button
            type="button"
            className="text-button"
            disabled={selectedPage === last}
            onClick={() => setPage(selectedPage + 1)}
          >
            Siguiente
          </button>
        </nav>
      )}
    </section>
  )
}
