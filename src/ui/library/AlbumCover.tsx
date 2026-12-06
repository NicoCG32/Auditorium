import { useEffect, useState } from 'react'
import { useLocalCovers } from './cover-context'
import { coverSourceSchema } from '../../domain/covers'

interface AlbumCoverProps {
  title: string
  url?: string | undefined
  image?: string | undefined
  compact?: boolean
}

export function AlbumCover({
  title,
  url,
  image,
  compact = false,
}: AlbumCoverProps) {
  const local = useLocalCovers()
  const [cached, setCached] = useState<{
    url: string
    source: string | undefined
    revision: number
  }>()
  const acquire = coverSourceSchema.safeParse(url).success
    ? local?.acquire
    : undefined
  const revision = local?.revision ?? 0
  useEffect(() => {
    if (image || !url || !acquire) return
    const lease = acquire(url)
    if (!lease) return
    let active = true
    void lease.source.then((source) => {
      if (active) setCached({ url, source, revision })
    })
    return () => {
      active = false
      lease.release()
    }
  }, [url, image, acquire, revision])
  const waiting =
    !image &&
    url &&
    acquire &&
    (cached?.url !== url || cached?.revision !== revision)
  const source =
    image ||
    (waiting ? undefined : cached?.url === url ? cached?.source || url : url)
  return (
    <CoverImage
      key={source ?? ''}
      title={title}
      source={source}
      compact={compact}
    />
  )
}

function CoverImage({
  title,
  source,
  compact,
}: {
  title: string
  source: string | undefined
  compact: boolean
}) {
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  return (
    <div
      className={`cover-container${compact ? ' cover-container-compact' : ''}`}
    >
      {source && !failed ? (
        <img
          key={attempt}
          className="album-cover-image"
          src={source}
          alt={`Portada de ${title}`}
          width={480}
          height={480}
          referrerPolicy="no-referrer"
          decoding="async"
          loading={compact ? 'lazy' : 'eager'}
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="album-art" aria-hidden="true">
          <div className="album-disc">
            <span className="album-disc-center" />
          </div>
          <span className="album-initial">{Array.from(title)[0]}</span>
        </div>
      )}
      {!compact &&
        (!source ? (
          <p className="mt-3 text-xs text-muted">Sin portada registrada</p>
        ) : failed ? (
          <>
            <p className="mt-3 text-sm text-muted" role="status">
              No pudimos cargar la portada.
            </p>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setAttempt((value) => value + 1)
                setFailed(false)
              }}
            >
              Reintentar portada
            </button>
          </>
        ) : null)}
    </div>
  )
}
