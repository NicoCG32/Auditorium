import { Component, Suspense, useLayoutEffect, type ReactNode } from 'react'

export function ScreenContent({
  children,
  onReady,
  onRetry,
  location = '',
}: {
  children: ReactNode
  onReady: () => void
  onRetry: () => void
  location?: string
}) {
  return (
    <ScreenBoundary onRetry={onRetry}>
      <Suspense fallback={<ScreenLoading />}>
        <ScreenReady onReady={onReady} location={location}>
          {children}
        </ScreenReady>
      </Suspense>
    </ScreenBoundary>
  )
}

export function ScreenLoading() {
  return (
    <section className="screen-loading">
      <p role="status">Abriendo esta sección…</p>
      <div className="screen-loading-lines" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </section>
  )
}

/** Restore position only after a suspended screen has actually mounted. */
function ScreenReady({
  onReady,
  children,
  location,
}: {
  onReady: () => void
  children: ReactNode
  location: string
}) {
  useLayoutEffect(onReady, [onReady, location])
  return children
}

class ScreenBoundary extends Component<
  { children: ReactNode; onRetry: () => void },
  { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <section className="library-empty" aria-labelledby="screen-error-title">
        <h2 id="screen-error-title" className="text-xl font-semibold">
          No pudimos abrir esta pantalla
        </h2>
        <p className="mt-3 text-muted" role="alert">
          Puedes volver a intentarlo o ir a otra sección. Si sigue fallando,
          vuelve a abrir la aplicación.
        </p>
        <button
          type="button"
          className="action-button mt-5"
          onClick={this.props.onRetry}
        >
          Volver a intentar
        </button>
      </section>
    )
  }
}
