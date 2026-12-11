import { useEffect, useMemo, useRef, useState } from 'react'
import type { CloudAccount } from '../../application/cloud-account'
import {
  guestTransferChoices,
  type GuestTransferReview,
} from '../../application/guest-library-transfer'
import {
  reviewImport,
  type ImportChoices,
} from '../../application/library-imports'
import { sameSnapshot } from '../../domain/sync'
import { useDraftGuard } from '../navigation/draft-context'
import { formatScore, listeningLabels } from '../library/labels'
import {
  primaryTypeLabels,
  categoryLabels,
  publicationLabels,
} from '../../domain/catalog/classification'

function Difference({ value }: { value: unknown }) {
  if (Array.isArray(value))
    return (
      <p>
        {value
          .map((row: unknown) => {
            if (!row || typeof row !== 'object') return ''
            const fields = row as Record<string, unknown>
            const label = fields.name ?? fields.title
            const detail = fields.country ?? fields.originalYear
            return typeof label === 'string'
              ? `${label}${typeof detail === 'string' || typeof detail === 'number' ? ` (${detail})` : ''}`
              : ''
          })
          .filter(Boolean)
          .join(', ')}
      </p>
    )
  const row =
    value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const fields: Record<string, string> = {
    name: 'Nombre',
    title: 'Título',
    country: 'País',
    originalYear: 'Año',
    editionLabel: 'Edición',
    format: 'Formato',
    personalNotes: 'Comentario',
    notes: 'Notas',
    description: 'Descripción',
    genres: 'Géneros',
    acquiredAt: 'Adquisición',
    discNumber: 'Disco',
    trackNumber: 'Pista',
    position: 'Posición',
  }
  return (
    <>
      <dl>
        {Object.entries(fields).map(([key, label]) => {
          const v = row[key]
          if (v === undefined) return null
          const text = Array.isArray(v)
            ? (v as unknown[])
                .filter((item): item is string => typeof item === 'string')
                .join(', ')
            : typeof v === 'string' || typeof v === 'number'
              ? String(v)
              : ''
          return (
            <div key={key}>
              <dt>{label}</dt>
              <dd>{text || 'Sin datos'}</dd>
            </div>
          )
        })}
      </dl>
      {typeof row.scoreUnits === 'number' && (
        <p>Nota: {formatScore(row.scoreUnits / 2)} / 10</p>
      )}
      {typeof row.listeningStatus === 'string' && (
        <p>
          Escucha:{' '}
          {listeningLabels[row.listeningStatus as keyof typeof listeningLabels]}
        </p>
      )}
      {'addedAt' in row && (
        <p>{row.deletedAt ? 'Álbum retirado' : 'Álbum en la colección'}</p>
      )}
      {Array.isArray(row.links) && row.links.length > 0 && (
        <ul>
          {row.links.map(
            (link: { id: string; label?: string; url: string }) => (
              <li key={link.id}>{link.label || link.url}</li>
            ),
          )}
        </ul>
      )}
      {typeof row.primaryType === 'string' && (
        <p>
          {primaryTypeLabels[row.primaryType as keyof typeof primaryTypeLabels]}
        </p>
      )}
      {Array.isArray(row.categories) && row.categories.length > 0 && (
        <p>
          {(row.categories as string[])
            .map(
              (value) => categoryLabels[value as keyof typeof categoryLabels],
            )
            .join(', ')}
        </p>
      )}
      {typeof row.publicationStatus === 'string' && (
        <p>
          {
            publicationLabels[
              row.publicationStatus as keyof typeof publicationLabels
            ]
          }
        </p>
      )}
      {row.coverImage || row.coverUrl ? <p>Portada registrada</p> : null}
      {typeof row.medium === 'string' && (
        <p>
          {row.medium === 'physical' ? 'Ejemplar físico' : 'Ejemplar digital'}
        </p>
      )}
      {typeof row.status === 'string' && (
        <p>
          Deseo:{' '}
          {row.status === 'active'
            ? 'Pendiente'
            : row.status === 'fulfilled'
              ? 'Conseguido'
              : 'Cancelado'}
        </p>
      )}
    </>
  )
}

export function GuestTransferPanel({
  account,
  disabled,
  onBusyChange,
}: {
  account: CloudAccount
  disabled: boolean
  onBusyChange: (busy: boolean) => void
}) {
  const service = account.getGuestTransfer()
  const [summary, setSummary] = useState<{ pending: boolean; albums: number }>()
  const [prepared, setPrepared] = useState<GuestTransferReview>()
  const [choices, setChoices] = useState<ImportChoices>({})
  const [automatic, setAutomatic] = useState<ImportChoices>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [page, setPage] = useState(0)
  const lock = useRef(false),
    form = useRef<HTMLFormElement>(null),
    heading = useRef<HTMLHeadingElement>(null)
  const review = useMemo(
    () => (prepared ? reviewImport(prepared.prepared, choices) : undefined),
    [prepared, choices],
  )
  const changed = Boolean(
    prepared &&
    review?.snapshot &&
    !sameSnapshot(prepared.prepared.expected, review.snapshot),
  )
  useEffect(() => {
    let active = true
    const refresh = () => {
      void service
        .inspect()
        .then((value) => {
          if (active) setSummary(value)
        })
        .catch(() => {})
    }
    refresh()
    const stop = account.subscribeGuest(refresh)
    return () => {
      active = false
      stop()
    }
  }, [account, service])
  useEffect(() => {
    if (prepared) heading.current?.focus()
  }, [prepared])
  useDraftGuard({
    id: 'account-import',
    label: 'Colección de este equipo',
    dirty: false,
    busy,
    pendingRead: Boolean(prepared),
    form,
  })
  async function run(action: () => Promise<void>) {
    if (lock.current || disabled) return
    lock.current = true
    setBusy(true)
    onBusyChange(true)
    setError('')
    setMessage('')
    try {
      await action()
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'No pudimos incorporar los datos. Las dos colecciones se conservan.',
      )
    } finally {
      lock.current = false
      setBusy(false)
      onBusyChange(false)
    }
  }
  async function prepare() {
    await run(async () => {
      const next = await account.prepareGuestTransfer()
      if (next.service !== service)
        throw new Error('La sesión cambió. Vuelve a abrir tu cuenta.')
      setPrepared(next.review)
      const initial = guestTransferChoices(next.review.prepared)
      setChoices(initial)
      setAutomatic(initial)
      setPage(0)
    })
  }
  async function confirm() {
    if (!prepared) return
    await run(async () => {
      const synced = await account.confirmGuestTransfer(
        service,
        prepared,
        choices,
      )
      setPrepared(undefined)
      setSummary({ pending: false, albums: summary?.albums ?? 0 })
      setMessage(
        synced
          ? 'Datos añadidos y sincronizados con tu cuenta.'
          : 'Datos añadidos a la copia de tu cuenta en este dispositivo. Revisa la sincronización para completar el envío.',
      )
    })
  }
  if (
    summary &&
    !summary.pending &&
    summary.albums === 0 &&
    !prepared &&
    !message
  )
    return null
  const conflicts = review?.conflicts.filter((row) => !automatic[row.key]) ?? []
  const lastPage = Math.max(0, Math.ceil(conflicts.length / 10) - 1)
  const currentPage = Math.min(page, lastPage)
  return (
    <section
      className="account-transfer"
      aria-labelledby="guest-transfer-heading"
    >
      <h3 id="guest-transfer-heading" ref={heading} tabIndex={-1}>
        Colección de este equipo
      </h3>
      <p>
        Añade a tu cuenta los álbumes, notas, valoraciones, ejemplares y deseos
        que guardaste sin iniciar sesión. La colección original se conserva.
      </p>
      {!prepared && (
        <>
          {summary && (
            <p>
              {summary.pending
                ? `${summary.albums} álbumes activos guardados en este equipo para revisar.`
                : 'La colección revisada ya está incorporada. Puedes volver a comprobarla si lo necesitas.'}
            </p>
          )}
          <button
            type="button"
            className={summary?.pending ? 'primary-button' : 'action-button'}
            disabled={busy || disabled}
            onClick={() => void prepare()}
          >
            Revisar colección de este equipo
          </button>
        </>
      )}
      {prepared && review && (
        <form
          ref={form}
          onSubmit={(event) => {
            event.preventDefault()
            if (review.snapshot && changed) void confirm()
          }}
        >
          <p>
            En este equipo:{' '}
            {
              prepared.original.library.userAlbums.filter(
                (row) => !row.deletedAt,
              ).length
            }{' '}
            álbumes activos. En tu cuenta:{' '}
            {
              prepared.prepared.expected.library.userAlbums.filter(
                (row) => !row.deletedAt,
              ).length
            }
            .
          </p>
          <p>
            Se conservan los datos de la cuenta que no aparecen en esta
            colección. El audio y las portadas descargadas permanecen en su
            colección local; usa Respaldos para trasladar esos archivos.
          </p>
          {conflicts.length > 0 ? (
            <>
              <p>{review.unresolved} diferencias por decidir.</p>
              {conflicts.some((row) => row.kind === 'record') && (
                <div className="account-actions">
                  <button
                    type="button"
                    className="action-button"
                    disabled={busy}
                    onClick={() =>
                      setChoices((previous) => ({
                        ...previous,
                        ...Object.fromEntries(
                          conflicts
                            .filter((row) => row.kind === 'record')
                            .map((row) => [row.key, 'current']),
                        ),
                      }))
                    }
                  >
                    Conservar versiones de mi cuenta
                  </button>
                  <button
                    type="button"
                    className="action-button"
                    disabled={busy}
                    onClick={() =>
                      setChoices((previous) => ({
                        ...previous,
                        ...Object.fromEntries(
                          conflicts
                            .filter((row) => row.kind === 'record')
                            .map((row) => [row.key, 'incoming']),
                        ),
                      }))
                    }
                  >
                    Usar versiones de este equipo
                  </button>
                </div>
              )}
              <ol className="account-differences">
                {conflicts
                  .slice(currentPage * 10, (currentPage + 1) * 10)
                  .map((conflict) => (
                    <li key={conflict.key}>
                      <h4>{conflict.label}</h4>
                      <div className="account-comparison">
                        <div>
                          <strong>Mi cuenta</strong>
                          <Difference value={conflict.current} />
                        </div>
                        <div>
                          <strong>Este equipo</strong>
                          <Difference value={conflict.incoming} />
                        </div>
                      </div>
                      <label>
                        Qué conservar: {conflict.label}
                        <select
                          className="text-input"
                          disabled={busy}
                          value={choices[conflict.key] ?? ''}
                          onChange={(event) =>
                            setChoices((previous) => ({
                              ...previous,
                              [conflict.key]: event.target.value,
                            }))
                          }
                        >
                          <option value="">Elige una opción</option>
                          {conflict.options.map((option) => (
                            <option key={option.value} value={option.value}>
                              {conflict.kind === 'record'
                                ? option.value === 'current'
                                  ? 'Conservar lo de mi cuenta'
                                  : 'Usar lo de este equipo'
                                : conflict.kind === 'duplicate'
                                  ? option.value === 'skip'
                                    ? 'Conservar el álbum de mi cuenta'
                                    : 'Añadir como otro álbum'
                                  : option.value === 'distinct'
                                    ? 'Es otro artista'
                                    : option.label.replace(
                                        / · [0-9a-f]{8}$/i,
                                        '',
                                      )}
                            </option>
                          ))}
                        </select>
                      </label>
                    </li>
                  ))}
              </ol>
              {lastPage > 0 && (
                <div
                  className="account-actions"
                  aria-label="Páginas de diferencias"
                >
                  <button
                    type="button"
                    className="action-button"
                    disabled={busy || currentPage === 0}
                    onClick={() => setPage(currentPage - 1)}
                  >
                    Anterior
                  </button>
                  <span>
                    {currentPage + 1} de {lastPage + 1}
                  </span>
                  <button
                    type="button"
                    className="action-button"
                    disabled={busy || currentPage === lastPage}
                    onClick={() => setPage(currentPage + 1)}
                  >
                    Siguiente
                  </button>
                </div>
              )}
            </>
          ) : (
            <p>Las colecciones se pueden combinar sin resolver diferencias.</p>
          )}
          {review.problem && (
            <p role="alert">Revisa las elecciones: {review.problem}</p>
          )}
          {!changed && review.snapshot && (
            <p>Estos datos ya están en tu cuenta.</p>
          )}
          <div className="account-actions">
            <button
              type="button"
              className="primary-button"
              disabled={busy || !review.snapshot || !changed}
              onClick={() => void confirm()}
            >
              Añadir a mi cuenta
            </button>
            <button
              type="button"
              className="action-button"
              disabled={busy}
              onClick={() => {
                setPrepared(undefined)
                setError('')
              }}
            >
              Cancelar revisión
            </button>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => void prepare()}
            >
              Actualizar revisión
            </button>
          </div>
        </form>
      )}
      {busy && (
        <p role="status">Comparando y guardando los datos de tu colección…</p>
      )}
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  )
}
