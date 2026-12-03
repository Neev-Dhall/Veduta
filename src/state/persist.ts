// Keeps the current project in IndexedDB so a refresh doesn't send you back to Upload.
// IndexedDB stores File objects as they are, so the floor plan and photos survive too.
// Every call fails quietly (private browsing, storage full, old browser): the app then
// simply works as before, in memory only.

import type { PhotoMatch, Plan } from '../api/types'

const DB_NAME = 'veduta'
const STORE = 'project'
const KEY = 'current'
/** Bump when the saved shape changes in a way old saves can't be read. */
const VERSION = 1

export interface SavedProject {
  version: number
  floorPlan: File | null
  photos: { id: string; file: File }[]
  projectId: string | null
  plan: Plan | null
  matches: PhotoMatch[]
  assignments: Record<string, string>
  jobId: string | null
  modelUrl: string | null
  panoramas: Record<string, string>
  address: string
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode)
        const req = op(tx.objectStore(STORE))
        tx.oncomplete = () => resolve(req.result)
        tx.onerror = tx.onabort = () => reject(tx.error)
      }),
  )
}

export async function loadProject(): Promise<SavedProject | null> {
  try {
    const saved = (await run('readonly', (s) => s.get(KEY))) as SavedProject | undefined
    return saved && saved.version === VERSION ? saved : null
  } catch {
    return null
  }
}

export async function saveProject(project: Omit<SavedProject, 'version'>): Promise<void> {
  try {
    await run('readwrite', (s) => s.put({ ...project, version: VERSION }, KEY))
  } catch {
    // nothing to do: the project stays in memory for this visit
  }
}

export async function clearProject(): Promise<void> {
  try {
    await run('readwrite', (s) => s.delete(KEY))
  } catch {
    // ignore
  }
}
