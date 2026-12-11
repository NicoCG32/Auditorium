import { useEffect, useState, useSyncExternalStore } from 'react'
import type { CloudAccount } from '../../application/cloud-account'
import type { LocalSnapshot } from '../../domain/repositories/local-repository'

export function AccountContinuityNotice({
  account,
  snapshot,
  onOpenAccount,
}: {
  account: CloudAccount
  snapshot: LocalSnapshot
  onOpenAccount: () => void
}) {
  const state = useSyncExternalStore(account.subscribe, account.getSnapshot)
  const [dismissed, setDismissed] = useState(false)
  const [pending, setPending] = useState(false)
  const service =
    state.user && !state.recovery ? account.getGuestTransfer() : undefined
  useEffect(() => {
    if (!service) return
    let active = true
    const refresh = () => {
      void service
        .inspect(snapshot)
        .then((value) => {
          if (active) setPending(value.pending)
        })
        .catch(() => {})
    }
    refresh()
    const stop = account.subscribeGuest(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      stop()
      window.removeEventListener('focus', refresh)
    }
  }, [account, service, snapshot])
  if (dismissed || state.recovery || (state.user && !pending)) return null
  return (
    <aside
      className="account-continuity"
      aria-label={
        state.user ? 'Colección local pendiente' : 'Acceso a tu cuenta'
      }
    >
      <div>
        <h2>
          {state.user
            ? 'También hay una colección guardada en este equipo'
            : 'Guarda tu colección en tu cuenta'}
        </h2>
        <p>
          {state.user
            ? 'Puedes incorporarla a tu cuenta y revisar las diferencias sin borrar el original.'
            : 'Ahora estás guardando sólo en este equipo. Inicia sesión para usar tu cuenta y continuar desde otros dispositivos.'}
        </p>
      </div>
      <div className="account-actions">
        <button
          type="button"
          className="primary-button"
          onClick={onOpenAccount}
        >
          {state.user ? 'Revisar y añadir a mi cuenta' : 'Entrar en mi cuenta'}
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => setDismissed(true)}
        >
          {state.user ? 'Ahora no' : 'Continuar sin cuenta'}
        </button>
      </div>
    </aside>
  )
}
