import { Suspense, useEffect, useImperativeHandle, useMemo, useRef } from 'react'
import type { Ref, RefObject } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import { ContactShadows, Environment, Html, Lightformer, OrbitControls, useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import type { Plan, Room } from '../api/types'
import { useTheme } from '../state/theme'
import { tidyPlanWithShift } from '../lib/tidyPlan'

export interface SceneHandle {
  zoom: (factor: number) => void
  reset: () => void
  /** The group holding the model, for exporting to .glb */
  getModel: () => THREE.Object3D | null
}

interface Props {
  plan: Plan
  modelUrl: string | null
  selected: string | null
  onSelect: (roomId: string) => void
  handle: Ref<SceneHandle>
  /** A div laid over the canvas that room labels render into (keeps them outside the canvas's own DOM). */
  labelLayer: RefObject<HTMLDivElement | null>
  /**
   * Show the raw 3D scans from the build. Off by default: reconstructions from a handful of listing photos are
   * torn and streaky, so the clean room model is the better picture unless someone asks for the scan.
   */
  showScans?: boolean
}

const WALL_T = 0.1
const WALL_H = 2.4
const INNER_H = 1.0
const FRONT_H = 0.25

// an open-plan "Living / kitchen" keeps a wood floor; terraces, patios and balconies are paved and open to the sky
const isWet = (r: Room) =>
  /bath|shower|wc|toilet|utility|cloak|en.?suite/i.test(r.name) ||
  (/kitchen/i.test(r.name) && !/living|dining|reception|lounge|family|open.?plan|studio/i.test(r.name))
const isOutdoor = (r: Room) => /terrace|balcony|patio|deck|garden(?! ?room)/i.test(r.name)
const isStone = (r: Room) => isWet(r) || isOutdoor(r) || /garage|car ?port|workshop/i.test(r.name)

/** A canvas texture drawn once and shared: oak planks for living rooms, stone tiles for wet rooms. */
function canvasTexture(draw: (g: CanvasRenderingContext2D, n: number) => void, n = 1024) {
  const c = document.createElement('canvas')
  c.width = c.height = n
  draw(c.getContext('2d')!, n)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

let seed = 11
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)

// 1 texture repeat = 1.6 m of floor
const FLOOR_TILE = 1.6
let textures: { wood: THREE.CanvasTexture; stone: THREE.CanvasTexture } | null = null
function floorTextures() {
  if (textures) return textures
  const wood = canvasTexture((g, n) => {
    const rows = 8, h = n / rows
    for (let r = 0; r < rows; r++) {
      let x = -rnd() * n
      while (x < n) {
        const w = n * (0.35 + rnd() * 0.5), l = 52 + rnd() * 10
        g.fillStyle = `hsl(${30 + rnd() * 6}, ${38 + rnd() * 10}%, ${l}%)`
        g.fillRect(x, r * h, w, h)
        for (let k = 0; k < 36; k++) {
          g.strokeStyle = `rgba(90, 55, 25, ${0.04 + rnd() * 0.06})`
          g.lineWidth = 0.6 + rnd() * 1.2
          const y = r * h + rnd() * h
          g.beginPath()
          g.moveTo(x, y)
          g.bezierCurveTo(x + w / 3, y + (rnd() - 0.5) * 6, x + (2 * w) / 3, y + (rnd() - 0.5) * 6, x + w, y)
          g.stroke()
        }
        g.fillStyle = 'rgba(60, 38, 20, 0.35)'
        g.fillRect(x, r * h, 1.5, h)
        x += w
      }
      g.fillStyle = 'rgba(60, 38, 20, 0.35)'
      g.fillRect(0, r * h, n, 1.5)
    }
  })
  const stone = canvasTexture((g, n) => {
    const k = 4, s = n / k
    for (let i = 0; i < k; i++)
      for (let j = 0; j < k; j++) {
        g.fillStyle = `hsl(${210 + rnd() * 20}, 8%, ${84 + rnd() * 6}%)`
        g.fillRect(i * s, j * s, s, s)
        for (let v = 0; v < 140; v++) {
          g.fillStyle = `rgba(120, 125, 135, ${rnd() * 0.08})`
          g.fillRect(i * s + rnd() * s, j * s + rnd() * s, 2 + rnd() * 10, 1 + rnd() * 3)
        }
      }
    g.strokeStyle = 'rgba(150, 150, 150, 0.8)'
    g.lineWidth = 3
    for (let i = 0; i <= k; i++) {
      g.beginPath(); g.moveTo(i * s, 0); g.lineTo(i * s, n); g.stroke()
      g.beginPath(); g.moveTo(0, i * s); g.lineTo(n, i * s); g.stroke()
    }
  })
  return (textures = { wood, stone })
}

/** The room's floor texture, repeated to the room's size so planks and tiles keep their real scale. */
function useFloorMap(room: Room) {
  const stone = isStone(room)
  return useMemo(() => {
    const t = (stone ? floorTextures().stone : floorTextures().wood).clone()
    t.needsUpdate = true
    t.repeat.set(room.width / FLOOR_TILE, room.depth / FLOOR_TILE)
    return t
  }, [stone, room.width, room.depth])
}

/** Wall pieces for one room: each edge inset by half a wall thickness, so neighbours sit side by side. */
function wallsFor(r: Room, plan: Plan) {
  const eps = 1e-6
  const h = WALL_T / 2
  const edges = [
    // [x, z, length, along X?, which side]
    { x: r.x + r.width / 2, z: r.y + h, len: r.width, alongX: true, ext: Math.abs(r.y) < eps, front: false },
    { x: r.x + r.width / 2, z: r.y + r.depth - h, len: r.width, alongX: true, ext: Math.abs(r.y + r.depth - plan.depth) < eps, front: true },
    { x: r.x + h, z: r.y + r.depth / 2, len: r.depth, alongX: false, ext: Math.abs(r.x) < eps, front: false },
    { x: r.x + r.width - h, z: r.y + r.depth / 2, len: r.depth, alongX: false, ext: Math.abs(r.x + r.width - plan.width) < eps, front: true },
  ]
  // Dollhouse cutaway: outside walls at the back are full height, outside walls facing the camera are cut low,
  // inside walls are half height so you can see into every room.
  return edges.map((e) => ({ ...e, height: e.ext ? (e.front ? FRONT_H : isOutdoor(r) ? INNER_H : WALL_H) : INNER_H }))
}

function RoomMesh({ room, plan, selected, onSelect, labelLayer }: { room: Room; plan: Plan; selected: boolean; onSelect: (id: string) => void; labelLayer: RefObject<HTMLDivElement | null> }) {
  const floorColor = selected ? '#A9BED6' : isOutdoor(room) ? '#E4DCCD' : '#FFFFFF'
  const walls = useMemo(() => wallsFor(room, plan), [room, plan])
  const map = useFloorMap(room)
  return (
    <group>
      <mesh
        position={[room.x + room.width / 2, 0.025, room.y + room.depth / 2]}
        receiveShadow
        onClick={(e) => {
          e.stopPropagation()
          onSelect(room.id)
        }}
        onPointerOver={(e) => {
          e.stopPropagation()
          document.body.style.cursor = 'pointer'
        }}
        onPointerOut={() => (document.body.style.cursor = '')}
      >
        <boxGeometry args={[room.width - 0.02, 0.05, room.depth - 0.02]} />
        <meshStandardMaterial color={floorColor} map={map} roughness={isOutdoor(room) ? 0.85 : isWet(room) ? 0.35 : 0.55} envMapIntensity={0.6} />
      </mesh>
      {walls.map((w, i) => (
        <mesh key={i} position={[w.x, w.height / 2 + 0.05, w.z]} castShadow receiveShadow>
          <boxGeometry args={w.alongX ? [w.len, w.height, WALL_T] : [WALL_T, w.height, w.len]} />
          <meshStandardMaterial color="#F2EFEA" roughness={0.92} envMapIntensity={0.5} />
        </mesh>
      ))}
      <Html position={[room.x + room.width / 2, 0.3, room.y + room.depth / 2]} center zIndexRange={[10, 0]} portal={labelLayer as RefObject<HTMLElement>}>
        <div className="room-label">{room.name}</div>
      </Html>
    </group>
  )
}

function PlanModel({ plan, selected, onSelect, labelLayer }: { plan: Plan; selected: string | null; onSelect: (id: string) => void; labelLayer: RefObject<HTMLDivElement | null> }) {
  return (
    <>
      {plan.rooms.map((r) => (
        <RoomMesh key={r.id} room={r} plan={plan} selected={selected === r.id} onSelect={onSelect} labelLayer={labelLayer} />
      ))}
    </>
  )
}

const HIGHLIGHT = new THREE.Color('#547ba2')

// Scans are shown as a dollhouse: cut at waist height (an architectural cutaway) and trimmed to their room,
// so you look into each room instead of at a crumpled lid. New builds are cut on the server
// (backend/core/assemble.py); this does the same for models built before that.
const SCAN_CUT_H = 1.25
// ...and trimmed this far in from the room's edges: in models built before the server dropped the scans' own
// walls, those walls sit right at the edge (furniture against a wall loses only a sliver)
const SCAN_EDGE_TRIM = 0.15

// plan: the plan the model was built on; offset: where its origin is in the world (x, z)
function GltfModel({ url, plan, offset, selected, onSelect }: { url: string; plan: Plan; offset: [number, number]; selected: string | null; onSelect: (id: string) => void }) {
  const { scene } = useGLTF(url)
  const [offsetX, offsetZ] = offset
  // The backend's .glb uses metres, y up, origin at the floor plan's top-left corner (x right, z down
  // the page), like the plan. Its nodes are named "floor__<roomId>", "wall__<roomId>__<n>" and "scan__<roomId>"
  // ("__" because three.js strips ':' from node names).
  const floors = useMemo(() => {
    const found: Record<string, THREE.MeshStandardMaterial> = {}
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      const mat = mesh.material as THREE.MeshStandardMaterial
      mat.side = THREE.DoubleSide // scans are single-sided surfaces seen from both sides
      // The rooms' floors and walls are drawn by PlanModel from the joined-up plan, so models built before rooms
      // were joined don't show gaps between rooms; only the scans come from the model file.
      if (/^(floor|wall)__/.test(mesh.name)) {
        mesh.visible = false
        return
      }
      if (mesh.name.startsWith('scan__')) {
        // clipping planes work in world space: the model sits shifted so the plan is centred on the origin
        const room = plan.rooms.find((r) => r.id === mesh.name.slice(6))
        const ox = offsetX + SCAN_EDGE_TRIM, oz = offsetZ + SCAN_EDGE_TRIM, t2 = 2 * SCAN_EDGE_TRIM
        const planes = [new THREE.Plane(new THREE.Vector3(0, -1, 0), SCAN_CUT_H)]
        if (room)
          planes.push(
            new THREE.Plane(new THREE.Vector3(1, 0, 0), -(room.x + ox)),
            new THREE.Plane(new THREE.Vector3(-1, 0, 0), room.x + room.width - t2 + ox),
            new THREE.Plane(new THREE.Vector3(0, 0, 1), -(room.y + oz)),
            new THREE.Plane(new THREE.Vector3(0, 0, -1), room.y + room.depth - t2 + oz),
          )
        const own = mat.clone()
        if (own.map) own.map.anisotropy = 8
        own.clippingPlanes = planes
        mesh.material = own
      }
    })
    return found
  }, [scene, plan, offsetX, offsetZ])

  useEffect(() => {
    for (const [id, mat] of Object.entries(floors)) {
      mat.emissive = id === selected ? HIGHLIGHT : new THREE.Color(0x000000)
      mat.emissiveIntensity = id === selected ? 0.45 : 0
    }
  }, [floors, selected])

  return (
    <primitive
      object={scene}
      onClick={(e: { stopPropagation: () => void; object: THREE.Object3D }) => {
        e.stopPropagation()
        let o: THREE.Object3D | null = e.object
        while (o && !/^(floor|scan|wall)__/.test(o.name)) o = o.parent
        if (o) onSelect(o.name.split('__')[1])
      }}
    />
  )
}

function Controls({ handle, plan, model }: { handle: Ref<SceneHandle>; plan: Plan; model: RefObject<THREE.Group | null> }) {
  const controls = useRef<OrbitControlsImpl>(null)
  const camera = useThree((s) => s.camera)
  const size = Math.max(plan.width, plan.depth)
  // walls are the same height in any home, so a small plan needs the camera further back to fit them in
  const home = useMemo(() => new THREE.Vector3((size + WALL_H) * 0.75, (size + WALL_H) * 0.85, size + WALL_H), [size])

  useEffect(() => {
    camera.position.copy(home)
    controls.current?.target.set(0, 0, 0)
    controls.current?.update()
  }, [camera, home])

  useImperativeHandle(handle, () => ({
    zoom: (factor: number) => {
      const c = controls.current
      if (!c) return
      const offset = camera.position.clone().sub(c.target).multiplyScalar(factor)
      const len = THREE.MathUtils.clamp(offset.length(), size * 0.4, size * 4)
      camera.position.copy(c.target).add(offset.setLength(len))
      c.update()
    },
    reset: () => {
      camera.position.copy(home)
      controls.current?.target.set(0, 0, 0)
      controls.current?.update()
    },
    getModel: () => model.current,
  }))

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enableDamping
      maxPolarAngle={Math.PI / 2.1}
      minDistance={size * 0.4}
      maxDistance={size * 4}
    />
  )
}

export function ModelScene({ plan: rawPlan, modelUrl, selected, onSelect, handle, labelLayer, showScans = false }: Props) {
  const model = useRef<THREE.Group>(null)
  const dark = useTheme().resolved === 'dark'
  // rooms joined at shared walls; the model file's scans are placed on the plan as it was when they were built
  // (rawPlan), so they're shifted by however far the joined plan's origin moved
  const { plan, shift } = useMemo(() => tidyPlanWithShift(rawPlan), [rawPlan])
  const extent = Math.hypot(plan.width, plan.depth) / 2 + WALL_H
  return (
    <Canvas shadows="soft" camera={{ fov: 40, near: 0.1, far: 200 }} dpr={[1, 2]} onCreated={({ gl }) => { gl.localClippingEnabled = true }}>
      {/* Matches --stage in styles.css. The model itself keeps its natural colours in dark mode. */}
      <color attach="background" args={[dark ? '#161A21' : '#EEF1F5']} />
      {/* soft studio light: a big window-like softbox overhead and two fills, for real reflections and shading */}
      <Environment resolution={256} frames={1}>
        <Lightformer form="rect" intensity={2.2} color="#fff6ea" position={[0, 9, 0]} rotation-x={Math.PI / 2} scale={[14, 10, 1]} />
        <Lightformer form="rect" intensity={1.1} color="#eaf1ff" position={[-10, 4, 4]} rotation-y={Math.PI / 2} scale={[10, 4, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#fff1df" position={[10, 3, -6]} rotation-y={-Math.PI / 2} scale={[10, 3, 1]} />
      </Environment>
      <hemisphereLight args={['#fff8ef', '#b9b3aa', 0.35]} />
      <directionalLight position={[0.8 * extent, 1.4 * extent, extent]} intensity={1.6} color="#fff1dc" castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} shadow-normalBias={0.02} shadow-radius={6}>
        <orthographicCamera attach="shadow-camera" args={[-extent, extent, extent, -extent, 0.5, 4 * extent]} />
      </directionalLight>
      {/* Centre the plan on the origin so orbiting feels natural */}
      <group ref={model} position={[-plan.width / 2, 0, -plan.depth / 2]}>
        <PlanModel plan={plan} selected={selected} onSelect={onSelect} labelLayer={labelLayer} />
        {modelUrl && showScans && (
          <group position={[-shift[0], 0, -shift[1]]}>
            <Suspense fallback={null}>
              <GltfModel url={modelUrl} plan={rawPlan} offset={[-plan.width / 2 - shift[0], -plan.depth / 2 - shift[1]]} selected={selected} onSelect={onSelect} />
            </Suspense>
          </group>
        )}
      </group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]} receiveShadow>
        <planeGeometry args={[80, 80]} />
        <shadowMaterial opacity={dark ? 0.35 : 0.12} />
      </mesh>
      {/* contact shadow under the model, so it sits on the ground instead of floating */}
      <ContactShadows position={[0, -0.005, 0]} scale={Math.max(plan.width, plan.depth) * 1.6} resolution={1024} blur={2.4} far={3} opacity={dark ? 0.6 : 0.45} />
      <Controls handle={handle} plan={plan} model={model} />
    </Canvas>
  )
}
