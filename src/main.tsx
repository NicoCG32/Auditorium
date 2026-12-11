import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { IndexedDbRepository } from './infrastructure/repositories/indexeddb-repository'
import { AuditoriumDatabase } from './infrastructure/db/database'
import './styles/base.css'
import './styles/collection.css'
import './styles/app-shell.css'
import './styles/personal-design.css'
import './styles/account.css'
import { createOfflineController } from './infrastructure/browser/offline-controller'
import {
  cloudConfiguration,
  createCloudClient,
} from './infrastructure/supabase/client'
import { CloudAccount } from './application/cloud-account'
import { consumeAuthReturnError } from './infrastructure/supabase/auth-browser'
import { DesktopContext } from './platform/desktop-context'

const rootElement = document.getElementById('root')

if (!rootElement) {
  throw new Error('No se encontró el elemento raíz de la aplicación.')
}

const repository = new IndexedDbRepository()
const cloud = cloudConfiguration()
const offline =
  import.meta.env.MODE === 'desktop' ? undefined : createOfflineController()
offline?.start()
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    repository.close()
    offline?.stop()
  })

const root = createRoot(rootElement)
async function start() {
  const desktop =
    import.meta.env.MODE === 'desktop'
      ? await import('./platform/windows').then((module) =>
          module.createWindowsRuntime(),
        )
      : undefined
  const decorate = desktop
    ? await import('./platform/native-backups').then(async (module) => {
        const recovery = await desktop.backups.pending()
        if (recovery) {
          let target = repository
          if (recovery.repositoryName !== repository.storageName) {
            const prefix = cloud
              ? `auditorium-account:${new URL(cloud.url).hostname}:`
              : ''
            const existing = await indexedDB.databases()
            if (
              !prefix ||
              !recovery.repositoryName.startsWith(prefix) ||
              !existing.some((db) => db.name === recovery.repositoryName)
            )
              throw new Error(
                'No encontramos la biblioteca de la restauración.',
              )
            target = new IndexedDbRepository({
              database: new AuditoriumDatabase(recovery.repositoryName),
            })
          }
          try {
            await module.finishNativeRestore(desktop, target, recovery)
          } finally {
            if (target !== repository) target.close()
          }
        }
        return (source: IndexedDbRepository) =>
          module.withNativeCovers(source, desktop)
      })
    : (source: IndexedDbRepository) => source
  const localRepository = decorate(repository)
  let account: CloudAccount | undefined
  try {
    if (cloud) {
      const namespace = new URL(cloud.url).hostname
      account = new CloudAccount(
        createCloudClient(cloud, {
          desktop: import.meta.env.MODE === 'desktop',
        }),
        localRepository,
        namespace,
        (id) =>
          decorate(
            new IndexedDbRepository({
              database: new AuditoriumDatabase(
                `auditorium-account:${namespace}:${id}`,
              ),
            }),
          ),
        consumeAuthReturnError(),
      )
    }
  } catch {
    // Restricted browser session storage still permits the independent local UI.
    account = undefined
  }
  root.render(
    <StrictMode>
      <DesktopContext value={desktop}>
        <App
          repository={localRepository}
          {...(offline ? { offline } : {})}
          {...(account ? { account } : {})}
        />
      </DesktopContext>
    </StrictMode>,
  )
}
void start().catch(() => {
  root.render(
    <main className="library-empty">
      <h1>No pudimos abrir Auditórium</h1>
      <p>
        Vuelve a abrir la aplicación para reintentar. La biblioteca guardada se
        conserva.
      </p>
      <button
        type="button"
        className="action-button"
        onClick={() => window.location.reload()}
      >
        Volver a intentar
      </button>
    </main>,
  )
})
