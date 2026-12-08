import {
  downloadBackup,
  downloadCatalog,
} from '../infrastructure/browser/backup-download'
import { useDesktop } from './desktop-context'

export function useJsonSave() {
  const desktop = useDesktop()
  return async (text: string, date: string, prefix = 'auditorium') => {
    if (desktop)
      return desktop.saveJson(
        text,
        `${prefix}-${date.replace(/[:.]/g, '-')}.json`,
      )
    if (prefix === 'auditorium-catalogo') downloadCatalog(text, date)
    else downloadBackup(text, date, prefix)
    return true
  }
}
