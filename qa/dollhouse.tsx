// The /view dollhouse for one of qa/cases.js's plans, without going through upload: qa/dollhouse.html?case=<id>
import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ModelScene } from '../src/viewer/ModelScene'
import type { SceneHandle } from '../src/viewer/ModelScene'
import { ThemeProvider } from '../src/state/theme'
import { tidyPlan } from '../src/lib/tidyPlan'
import type { Plan } from '../src/api/types'
import '../src/styles.css'
// @ts-expect-error plain JS fixtures
import { CASES } from './cases.js'

function Dollhouse({ plan }: { plan: Plan }) {
  const scene = useRef<SceneHandle>(null)
  const labels = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState<string | null>(plan.rooms[0]?.id ?? null)
  return (
    <div className="stage">
      <ModelScene plan={plan} modelUrl={null} selected={selected} onSelect={setSelected} handle={scene} labelLayer={labels} />
      <div ref={labels} className="label-layer" />
    </div>
  )
}

const c = (CASES as { id: string; plan: Plan }[]).find((x) => x.id === new URLSearchParams(location.search).get('case')) ?? CASES[0]
createRoot(document.getElementById('root')!).render(<ThemeProvider><Dollhouse plan={tidyPlan(c.plan)} /></ThemeProvider>)
