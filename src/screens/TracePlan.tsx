import { useEffect, useState, type PointerEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { Header } from '../components/Header'
import { useProject } from '../state/ProjectContext'
import { blueprint, detectRooms, pdfPreview, traceId, type Box, type Mark } from '../lib/blueprint'
import './trace.css'

type Point = [number, number]
type PageTrace = { rooms: Mark[]; width: string }
function point(e: PointerEvent<HTMLDivElement>): Point {
  const rect = e.currentTarget.getBoundingClientRect()
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  return [clamp((e.clientX - rect.left) / rect.width), clamp((e.clientY - rect.top) / rect.height)]
}
const boxFor = ([x, y]: Point, [u, v]: Point): Box => [Math.min(x, u), Math.min(y, v), Math.max(x, u), Math.max(y, v)]

export default function TracePlan() {
  const { floorPlan, photos, setMatchResult, plan: previous, localOnly, assignments, assign } = useProject()
  const draft = localOnly ? previous?.trace : undefined
  const navigate = useNavigate()
  const { state } = useLocation()
  const [page, setPage] = useState(draft?.page ?? 1)
  const [pages, setPages] = useState(1)
  const [preview, setPreview] = useState<{ src: string; aspect: number; id: string; initial: PageTrace } | null>(null)
  const [error, setError] = useState(false)
  const [edits, setEdits] = useState<Record<number, PageTrace>>({})
  const current = edits[page] ?? preview?.initial ?? { rooms: [], width: '' }
  const { rooms, width } = current
  const edit = (patch: Partial<PageTrace>) => setEdits(all => ({
    ...all, [page]: { ...(all[page] ?? current), ...patch },
  }))
  const setRooms = (rooms: Mark[]) => edit({ rooms })
  const [drag, setDrag] = useState<{ start: Point; box: Box } | null>(null)

  useEffect(() => {
    if (!floorPlan) return
    const ctl = new AbortController()
    async function read() {
      const { file, url } = floorPlan!
      const { src, pages } = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
        ? await pdfPreview(file, page, ctl.signal) : { src: url, pages: 1 }
      const image = new Image()
      image.src = src
      await image.decode()
      ctl.signal.throwIfAborted()
      const result = draft?.page === page ? { rooms: draft.rooms, metres: draft.width }
        : await detectRooms(image).catch(() => ({ rooms: [], metres: 10 }))
      const id = await traceId(file, page)
      if (ctl.signal.aborted) return
      setPages(pages)
      setPreview({ src, aspect: image.naturalWidth / image.naturalHeight, id,
        initial: { rooms: result.rooms, width: String(result.metres) } })
    }
    read().catch(() => { if (!ctl.signal.aborted) setError(true) })
    return () => ctl.abort()
  }, [floorPlan, page, draft])

  if (!floorPlan) return <Navigate to="/" replace />
  const plan = preview && blueprint(rooms, Number(width), preview.aspect)
  const changePage = (next: number) => {
    setPreview(null)
    setDrag(null)
    setError(false)
    setPage(next)
  }
  function build() {
    if (!plan || !preview) return
    const trace = { page, width: Number(width), rooms }
    const matches = photos.map(p => ({ photoId: p.id, roomId: null, confident: false, reason: 'Choose a room or leave this photo out.' }))
    setMatchResult(preview.id, { ...plan, trace }, matches, true)
    if (draft?.page === page && previous) {
      for (const { id } of photos) {
        const old = draft.rooms[previous.rooms.findIndex(r => r.id === assignments[id])]
        const index = rooms.findIndex(r => r.box === old?.box)
        if (index >= 0) assign(id, plan.rooms[index].id)
        else if (assignments[id] === 'skip') assign(id, 'skip')
      }
    }
    navigate(photos.length ? '/review' : '/view')
  }
  return <>
    <Header step={0} />
    <main className="page">
      <h1 className="page-title">Check your floor plan</h1>
      {state?.reason && <p role="status" className="notice">{state.reason}</p>}
      <p className="lede">Drag from corner to corner to add a room. Remove incorrect boxes and redraw them. Name rooms for suitable furniture.</p>
      {pages > 1 && <div className="trace-pages">
        <button className="btn" disabled={page <= 1} onClick={() => changePage(page - 1)}>Previous</button>
        Page {page} of {pages} · One floor at a time
        <button className="btn" disabled={page >= pages} onClick={() => changePage(page + 1)}>Next</button>
      </div>}
      {error ? <p className="error" role="alert">This file couldn’t be displayed. Try an unlocked PDF or a screenshot of the plan.</p>
        : !preview ? <p role="status">Looking for rooms on this device…</p>
        : <div className="trace-layout">
          <section className="card trace-stage">
            <div className="trace-drawing" style={{ width: `min(100%, ${preview.aspect * 67}vh)` }}
              onPointerDown={e => {
                if (!e.isPrimary || e.button !== 0) return
                e.currentTarget.setPointerCapture(e.pointerId)
                const start = point(e)
                setDrag({ start, box: boxFor(start, start) })
              }}
              onPointerMove={e => { if (drag && e.isPrimary) setDrag({ ...drag, box: boxFor(drag.start, point(e)) }) }}
              onPointerCancel={() => setDrag(null)}
              onPointerUp={e => {
                if (!drag || !e.isPrimary) return
                const box = boxFor(drag.start, point(e))
                if (box[2] - box[0] > 0.005 && box[3] - box[1] > 0.005) {
                  setRooms([...rooms, { box, name: `Room ${rooms.length + 1}` }])
                }
                setDrag(null)
              }}>
              <img src={preview.src} draggable={false} alt="Floor plan with numbered room outlines" />
              {[...rooms.map(r => r.box), ...(drag ? [drag.box] : [])].map(([l, t, r, b], i) =>
                <span key={i} style={{ left: `${l * 100}%`, top: `${t * 100}%`, width: `${(r - l) * 100}%`, height: `${(b - t) * 100}%` }}>
                  <b>{i + 1}</b>
                </span>)}
            </div>
          </section>
          <section className="card trace-list">
            <div className="card-head">
              <h2>Rooms ({rooms.length})</h2>
              <button className="btn" disabled={!rooms.length} onClick={() => setRooms([])}>Clear all</button>
            </div>
            <label>Overall width (m)
              <input className="text-input" type="number" min="0.5" max="100" step="any" value={width} onChange={e => edit({ width: e.target.value })} />
            </label>
            <p className="muted small">Check the estimate from the leftmost to the rightmost room. This sets the scale for all rooms.</p>
            {!rooms.length && <p>Draw the first room on the plan.</p>}
            {rooms.map(({ name }, i) => <div key={i} className="trace-room">
              <b>{i + 1}</b>
              <input className="text-input" aria-label={`Room ${i + 1} name`} value={name} maxLength={80}
                onChange={e => setRooms(rooms.map((r, j) => j === i ? { ...r, name: e.target.value } : r))} />
              <button className="btn" aria-label={`Remove room ${i + 1}`} onClick={() => setRooms(rooms.filter((_, j) => i !== j))}>Remove</button>
            </div>)}
            {rooms.length > 0 && !plan && <p role="alert">Each room must be at least 0.5 m across. Keep both floor dimensions within 100 m.</p>}
          </section>
        </div>}
      <div className="actions">
        <Link className="btn" to="/">Back to upload</Link>
        <button className="btn btn-lg btn-primary" disabled={!plan} onClick={build}>{photos.length ? 'Assign photos' : 'Open model'}</button>
      </div>
    </main>
  </>
}
