import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { PhotoMatch, Plan } from '../api/types'
import { tidyPlan } from '../lib/tidyPlan'
import { clearProject, loadProject, saveProject } from './persist'
import type { SavedProject } from './persist'

export interface Photo {
  id: string
  file: File
  url: string
}

export interface FloorPlanFile {
  file: File
  url: string
}

interface ProjectState {
  floorPlan: FloorPlanFile | null
  photos: Photo[]
  projectId: string | null
  plan: Plan | null
  matches: PhotoMatch[]
  /** photoId → roomId ("" = not decided, "skip" = not this property) */
  assignments: Record<string, string>
  jobId: string | null
  modelUrl: string | null
  /** roomId → 360° image URL */
  panoramas: Record<string, string>
  /** Optional street address, for the street view in the walk-through */
  address: string
}

interface ProjectApi extends ProjectState {
  setFloorPlan: (file: File | null) => void
  addPhotos: (files: File[]) => void
  removePhoto: (id: string) => void
  setMatchResult: (projectId: string, plan: Plan, matches: PhotoMatch[]) => void
  assign: (photoId: string, roomId: string) => void
  setJob: (jobId: string | null) => void
  setBuildResult: (modelUrl: string | null, panoramas: Record<string, string>) => void
  setAddress: (address: string) => void
  reset: () => void
}

const empty: ProjectState = {
  floorPlan: null,
  photos: [],
  projectId: null,
  plan: null,
  matches: [],
  assignments: {},
  jobId: null,
  modelUrl: null,
  panoramas: {},
  address: '',
}

const Ctx = createContext<ProjectApi | null>(null)

let counter = 0
const newId = () => `photo-${Date.now().toString(36)}-${(counter++).toString(36)}`

/** Small edits (typing the address, picking rooms) wait this long, so a burst of them is one write. */
const SAVE_DELAY_MS = 300

function fromSaved(saved: SavedProject): ProjectState {
  // blob: links (the mock backend's panoramas) don't survive a refresh, so drop them
  const panoramas = Object.fromEntries(Object.entries(saved.panoramas ?? {}).filter(([, url]) => !url.startsWith('blob:')))
  return {
    floorPlan: saved.floorPlan ? { file: saved.floorPlan, url: URL.createObjectURL(saved.floorPlan) } : null,
    photos: (saved.photos ?? []).map((p) => ({ id: p.id, file: p.file, url: URL.createObjectURL(p.file) })),
    projectId: saved.projectId ?? null,
    plan: saved.plan ?? null,
    matches: saved.matches ?? [],
    assignments: saved.assignments ?? {},
    jobId: saved.jobId ?? null,
    modelUrl: saved.modelUrl?.startsWith('blob:') ? null : (saved.modelUrl ?? null),
    panoramas,
    address: saved.address ?? '',
  }
}

export function ProjectProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ProjectState>(empty)
  // Screens send you back to Upload when there's no plan, so nothing renders until the saved project is back.
  const [restored, setRestored] = useState(false)
  const lastSaved = useRef<ProjectState>(empty)

  useEffect(() => {
    let cancelled = false
    loadProject().then((saved) => {
      if (cancelled) return
      if (saved) {
        const restoredState = fromSaved(saved)
        lastSaved.current = restoredState
        setState(restoredState)
      }
      setRestored(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!restored) return // don't overwrite the saved project before it's been read
    // Moving to another step (new files, a plan, a build, a model) is saved straight away, so a refresh
    // right after it lands on the new step; only small edits wait.
    const prev = lastSaved.current
    const stepChanged =
      state.floorPlan !== prev.floorPlan ||
      state.photos !== prev.photos ||
      state.plan !== prev.plan ||
      state.jobId !== prev.jobId ||
      state.modelUrl !== prev.modelUrl
    const timer = setTimeout(() => {
      lastSaved.current = state
      if (!state.floorPlan && state.photos.length === 0 && !state.plan) {
        void clearProject()
        return
      }
      void saveProject({
        floorPlan: state.floorPlan?.file ?? null,
        photos: state.photos.map((p) => ({ id: p.id, file: p.file })),
        projectId: state.projectId,
        plan: state.plan,
        matches: state.matches,
        assignments: state.assignments,
        jobId: state.jobId,
        modelUrl: state.modelUrl,
        panoramas: state.panoramas,
        address: state.address,
      })
    }, stepChanged ? 0 : SAVE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [state, restored])

  const setFloorPlan = useCallback((file: File | null) => {
    setState((s) => {
      if (s.floorPlan) URL.revokeObjectURL(s.floorPlan.url)
      return { ...s, floorPlan: file ? { file, url: URL.createObjectURL(file) } : null, plan: null, matches: [] }
    })
  }, [])

  const addPhotos = useCallback((files: File[]) => {
    const added = files
      .filter((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name))
      .map((file) => ({ id: newId(), file, url: URL.createObjectURL(file) }))
    setState((s) => ({ ...s, photos: [...s.photos, ...added], plan: null, matches: [] }))
  }, [])

  const removePhoto = useCallback((id: string) => {
    setState((s) => {
      const p = s.photos.find((x) => x.id === id)
      if (p) URL.revokeObjectURL(p.url)
      return { ...s, photos: s.photos.filter((x) => x.id !== id), plan: null, matches: [] }
    })
  }, [])

  const setMatchResult = useCallback((projectId: string, plan: Plan, matches: PhotoMatch[]) => {
    const assignments: Record<string, string> = {}
    for (const m of matches) assignments[m.photoId] = m.confident && m.roomId ? m.roomId : ''
    // rooms joined at their shared walls (the backend does this too; this covers older servers and the mock)
    setState((s) => ({ ...s, projectId, plan: tidyPlan(plan), matches, assignments, jobId: null, modelUrl: null, panoramas: {} }))
  }, [])

  const assign = useCallback((photoId: string, roomId: string) => {
    setState((s) => ({ ...s, assignments: { ...s.assignments, [photoId]: roomId } }))
  }, [])

  const setJob = useCallback((jobId: string | null) => setState((s) => ({ ...s, jobId })), [])
  const setBuildResult = useCallback(
    (modelUrl: string | null, panoramas: Record<string, string>) => setState((s) => ({ ...s, modelUrl, panoramas })),
    [],
  )

  const setAddress = useCallback((address: string) => setState((s) => ({ ...s, address })), [])

  const reset = useCallback(() => {
    setState((s) => {
      if (s.floorPlan) URL.revokeObjectURL(s.floorPlan.url)
      s.photos.forEach((p) => URL.revokeObjectURL(p.url))
      return empty
    })
  }, [])

  const value = useMemo<ProjectApi>(
    () => ({ ...state, setFloorPlan, addPhotos, removePhoto, setMatchResult, assign, setJob, setBuildResult, setAddress, reset }),
    [state, setFloorPlan, addPhotos, removePhoto, setMatchResult, assign, setJob, setBuildResult, setAddress, reset],
  )
  return <Ctx.Provider value={value}>{restored ? children : null}</Ctx.Provider>
}

export function useProject(): ProjectApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useProject must be used inside ProjectProvider')
  return v
}

/** Final assignments to send to the build: undecided photos fall back to the model's best guess. */
export function resolvedAssignments(matches: PhotoMatch[], assignments: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of matches) {
    const chosen = assignments[m.photoId]
    const fallback = m.roomId ?? m.candidates?.[0] ?? 'skip'
    out[m.photoId] = chosen || fallback
  }
  return out
}
