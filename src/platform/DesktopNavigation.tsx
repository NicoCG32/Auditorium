import { useEffect } from 'react'
import type { DesktopRuntime } from './desktop'
import { useDesktop } from './desktop-context'
import { useNavigation } from '../ui/navigation/navigation-context'
import { useApplicationSettings } from '../ui/settings/application-settings-context'

export function DesktopNavigation() {
  const desktop = useDesktop()
  return desktop ? <WindowsNavigation desktop={desktop} /> : null
}

function WindowsNavigation({ desktop }: { desktop: DesktopRuntime }) {
  const navigation = useNavigation()
  const { appearance } = useApplicationSettings()
  useEffect(() => {
    let active = true
    const remove = desktop.onCloseRequested(() => {
      if (active)
        navigation?.requestAction(() => {
          void desktop.close()
        })
    })
    return () => {
      active = false
      void remove.then((off) => off()).catch(() => {})
    }
  }, [desktop, navigation])
  useEffect(() => {
    void desktop.setTheme(appearance.theme).catch(() => {})
  }, [desktop, appearance.theme])
  useEffect(() => {
    function open(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        !(event.target instanceof Element)
      )
        return
      const link = event.target.closest<HTMLAnchorElement>('a[href]')
      if (!link) return
      const url = new URL(link.href, window.location.href)
      if (
        !['http:', 'https:', 'mailto:'].includes(url.protocol) ||
        url.origin === window.location.origin
      )
        return
      event.preventDefault()
      void desktop.openExternal(url.href).catch(() => {})
    }
    document.addEventListener('click', open)
    return () => document.removeEventListener('click', open)
  }, [desktop])
  return null
}
