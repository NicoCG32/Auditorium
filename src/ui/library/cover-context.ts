import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import type { CoverLease } from '../../infrastructure/browser/cover-url-cache'
export interface CoversContextValue {
  acquire: (url: string) => CoverLease | undefined
  revision: number
  complete: () => void
  busy: boolean
  activity: ReactNode
}
export const CoversContext = createContext<CoversContextValue | undefined>(
  undefined,
)
export function useLocalCovers() {
  return useContext(CoversContext)
}
export function CoverActivity() {
  return useLocalCovers()?.activity ?? null
}
