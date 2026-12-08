import { createContext, useContext } from 'react'
import type { DesktopRuntime } from './desktop'

export const DesktopContext = createContext<DesktopRuntime | undefined>(
  undefined,
)
export function useDesktop() {
  return useContext(DesktopContext)
}
