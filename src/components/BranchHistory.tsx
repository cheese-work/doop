import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { BranchHistory } from '../../shared/types'
import { api } from '../lib/api'

const context = createContext<Readonly<Record<string, BranchHistory>>>({})

export function BranchHistoryProvider({ canvasId, children }: { canvasId: string | null; children: ReactNode }) {
  const [history, setHistory] = useState<{ id: string; pages: Record<string, BranchHistory> }>()
  useEffect(() => {
    if (!canvasId) return
    let active = true
    void api
      .githubBranchHistory(canvasId)
      .then(({ pages }) => {
        if (active && pages) setHistory({ id: canvasId, pages })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [canvasId])
  return <context.Provider value={history && history.id === canvasId ? history.pages : {}}>{children}</context.Provider>
}

export function useBranchHistory() {
  return useContext(context)
}

export const historicalBranchLabel = { merged: 'Branch merged', deleted: 'Branch deleted' }
