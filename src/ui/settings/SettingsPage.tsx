import { AppearanceControls } from '../appearance/AppearanceControls'
import { OfflinePanel } from '../offline/OfflinePanel'
import { useApplicationSettings } from './application-settings-context'
import { useDesktop } from '../../platform/desktop-context'
import { lazy, Suspense } from 'react'
import type { LocalRepository } from '../../domain/repositories/local-repository'
const DesktopApplicationPanel = lazy(() =>
  import('../../platform/DesktopApplicationPanel').then((m) => ({
    default: m.DesktopApplicationPanel,
  })),
)

export function SettingsPage({
  section,
  onRefresh,
  disabled,
  repository,
}: {
  section: 'appearance' | 'application'
  onRefresh: () => void
  disabled: boolean
  repository?: LocalRepository
}) {
  const { appearance, preview, offline } = useApplicationSettings()
  const desktop = useDesktop()
  if (section === 'appearance')
    return <AppearanceControls appearance={appearance} preview={preview} />
  return (
    <div className="application-settings">
      {desktop && repository && (
        <Suspense fallback={<p role="status">Abriendo ajustes…</p>}>
          <DesktopApplicationPanel
            desktop={desktop}
            repository={repository}
            disabled={disabled}
          />
        </Suspense>
      )}
      {offline ? <OfflinePanel controller={offline} /> : null}
      <section className="settings-section">
        <h2>Actualizar la colección</h2>
        <p className="text-muted">
          Vuelve a leer los álbumes guardados en{' '}
          {desktop ? 'este equipo' : 'este navegador'}.
        </p>
        <button
          type="button"
          className="action-button"
          disabled={disabled}
          onClick={onRefresh}
        >
          Actualizar biblioteca
        </button>
      </section>
    </div>
  )
}
