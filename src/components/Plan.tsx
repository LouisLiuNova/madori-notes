import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import DimensionLines from './DimensionLines.tsx'
import FurnitureSymbol from './FurnitureSymbol.tsx'
import type { KeyboardEvent, PointerEvent } from 'react'
import { catalog } from '../../packages/domain/catalog.ts'
import { edgeAt, index, point, segment, shiftEdge, sides } from '../../packages/domain/geometry.ts'
import { rooms } from '../../packages/domain/model.ts'
import type { Board, Edge, Level, Opening, Result } from '../../packages/domain/model.ts'
import { validate } from '../../packages/domain/validate.ts'
import type { Report } from '../../packages/domain/validate.ts'
import { edgeProblem, edit, editTarget, furnitureInPaintOrder, isRectangleTool, keyboardHit, openingPreview, openingNames } from '../app/editor.ts'
import type { Hit, Selection, Tool } from '../app/editor.ts'

import { clampView } from '../app/planView.ts'
import type { Layer, View } from '../app/planView.ts'

const edgeTools = new Set(['open', 'wall', 'swing', 'sliding', 'window'])

interface Props {
  level: Level; board: Board; report: Report; selection: Selection; layers: Layer[]; highlight?: Result
  view: View; setView: (view: View) => void; preview: (board: Board | null) => void
  commit: (board: Board) => void; readOnly: boolean
  selectedObject: string; selectObject: (id: string) => void
  feedback: (message: string) => void
  panMode: boolean; stopView: () => void
  changes?: Pick<Result, 'cells' | 'edges'> & { revision: number }
}

function line(edge: Edge, inset = 0) {
  const { horizontal, x, y } = segment(edge)
  return { x1: x + (horizontal ? inset : 0), x2: x + (horizontal ? 1 - inset : 0),
    y1: y + (horizontal ? 0 : inset), y2: y + (horizontal ? 0 : 1 - inset) }
}

function DoorSymbol({ opening }: { opening: Opening }) {
  const { x, y, horizontal } = segment(opening.edge)
  if (opening.kind === 'window') return <g className="edge-window">
    {[-.036, .036].map(offset => <line key={offset} {...line(opening.edge, .05)}
      transform={horizontal ? `translate(0 ${offset})` : `translate(${offset} 0)`} />)}
  </g>
  if (opening.kind === 'sliding') return <g>
    <line {...line(opening.edge, .08)} className="edge-window" />
    <line {...line(shiftEdge(opening.edge, opening.pocket), .14)} className="edge-pocket" />
  </g>
  const across = opening.side === 1 ? 1 : -1
  const from = opening.hinge === 1 ? 1 : 0
  const tip = .87 * across
  const far = from ? .13 : .87
  const path = horizontal ? `M ${far} 0 A .87 .87 0 0 ${Number(from === Number(across === 1))} ${from} ${tip}`
    : `M 0 ${far} A .87 .87 0 0 ${Number(from !== Number(across === 1))} ${tip} ${from}`
  return <g transform={`translate(${x} ${y})`} className="door">
    <path d={path} />
    {horizontal ? <line x1={from} x2={from} y1={0} y2={tip} /> : <line x1={0} x2={tip} y1={from} y2={from} />}
  </g>
}

export default function Plan({ level, board, report, selection, layers, highlight, view, setView, preview, commit, readOnly, selectedObject, selectObject, feedback, panMode, stopView, changes }: Props) {
  const svg = useRef<SVGSVGElement>(null)
  const viewRef = useRef(view)
  useLayoutEffect(() => { viewRef.current = view }, [view])
  const gesture = useRef<{ id: number; start: Hit; last: Hit; before: Board; next: Board; selection: Selection; touchPlacement: boolean } | null>(null)
  const touches = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ x: number; y: number; length: number; view: View; scale: number } | null>(null)
  const pan = useRef<{ id: number; x: number; y: number; view: View; scale: number } | null>(null)
  const spaceHeld = useRef(false)
  const [rectDrag, setRectDrag] = useState<{ start: Hit; end: Hit } | null>(null)
  const [touchAnchor, setTouchAnchor] = useState<{ hit: Hit; tool: Tool } | null>(null)
  const [keyboardActive, setKeyboardActive] = useState(false)
  const [placing, setPlacing] = useState(false)
  const [hover, setHover] = useState<Hit | null>(null)
  const [cursor, setCursor] = useState(() => Math.max(0, level.usable.findIndex(Boolean)))
  const [keyboardSide, setKeyboardSide] = useState(0)
  const [keyboardAnchor, setKeyboardAnchor] = useState<{ hit: Hit; tool: Tool } | null>(null)
  const keyboardStart = keyboardAnchor?.tool === selection.tool ? keyboardAnchor.hit : null
  if (keyboardAnchor && !keyboardStart) setKeyboardAnchor(null)
  const width = level.width + 3.15
  const height = level.height + 2.47

  useEffect(() => {
    const element = svg.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      stopView()
      const current = viewRef.current
      const factor = Math.exp(-event.deltaY * 0.004)
      const zoom = Math.max(1, Math.min(3, current.zoom * factor))
      if (Math.abs(zoom - current.zoom) < 0.001) return
      const rect = element.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const scale = 1 / (element.getScreenCTM()?.a || 1)
      const nextScale = scale * current.zoom / zoom
      const offsetX = event.clientX - rect.left - rect.width / 2
      const offsetY = event.clientY - rect.top - rect.height / 2
      setView(clampView({
        zoom,
        x: current.x + offsetX * (scale - nextScale),
        y: current.y + offsetY * (scale - nextScale),
      }, width, height))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [width, height, setView, stopView])

  const highlightCells = new Set(highlight?.cells)
  const highlightEdges = new Set(highlight?.edges)
  const outline = new Set(report.global.filter(item => item.status === 'conflict').flatMap(item => item.objects))
  const invalidOpenings = new Set(report.global.filter(item => item.status === 'conflict' && item.id.startsWith('opening-')).map(item => item.id))
  const structure = layers.includes('结构')
  const cursorHit = keyboardHit(level, cursor, keyboardSide)
  const rectSelection = useMemo(() => {
    if (!isRectangleTool(selection.tool) || readOnly || panMode) return null
    const range = rectDrag ?? (keyboardStart ? { start: keyboardStart, end: cursorHit } : null)
    if (!range || range.start.cell < 0 || range.end.cell < 0) return null
    const a = point(level.width, range.start.cell)
    const b = point(level.width, range.end.cell)
    const x = Math.min(a.x, b.x)
    const y = Math.min(a.y, b.y)
    const w = Math.abs(a.x - b.x) + 1
    const h = Math.abs(a.y - b.y) + 1
    if (w === 1 && h === 1 && !keyboardStart) return null
    let usable = 0
    for (let cy = y; cy < y + h; cy++) {
      for (let cx = x; cx < x + w; cx++) {
        if (index(level, cx, cy) >= 0) usable++
      }
    }
    return { x, y, w, h, usable }
  }, [cursorHit, keyboardStart, level, panMode, readOnly, rectDrag, selection.tool])
  const placement = selection.tool === 'furniture' || edgeTools.has(selection.tool)
  const target = readOnly || panMode || placing ? null : hover ?? (touchAnchor?.tool === selection.tool ? touchAnchor.hit : null) ??
    (keyboardActive ? cursorHit : null)
  const aimedObject = target && (selection.tool === 'move' || selection.tool === 'remove')
    ? editTarget(level, board, target, selection) : undefined
  const targetOpening = aimedObject && 'edge' in aimedObject ? aimedObject : undefined
  const targetObject = aimedObject && 'id' in aimedObject ? aimedObject : undefined
  const placementPreview = useMemo(() => {
    if (!target || !placement) return null
    if (edgeTools.has(selection.tool)) return {
      opening: openingPreview(target.edge, selection),
      edge: target.edge,
      problem: edgeProblem(level, board, target.edge, selection),
    }
    const item = { ...point(level.width, target.cell), id: 'placement-preview', type: selection.furniture, rotation: selection.rotation }
    if (target.cell < 0) return { edge: target.edge, problem: '请选择图纸内的可用格。' }
    // Use a fresh ID so imported drafts cannot be mistaken for the preview.
    item.id = crypto.randomUUID()
    const candidate = validate(level, { ...board, furniture: [...board.furniture, item] })
    const problem = candidate.global.find(result => result.status === 'conflict' && result.objects.includes(item.id))?.message
    return { item, problem }
  }, [board, level, placement, selection, target])
  const [localProblem, setLocalProblem] = useState<{ hit: Hit; tool: Tool } | null>(null)
  const failed = !readOnly && localProblem?.tool === selection.tool ? localProblem : null

  function announceFailure(at: Hit, current: Selection, base: Board) {
    const message = edgeTools.has(current.tool) ? edgeProblem(level, base, at.edge, current) :
      current.tool === 'remove' ? '这里没有可移除的物件。' :
      current.tool === 'move' ? '请选择要移动的家具，再拖到目标格。' :
      current.tool === 'furniture' && at.cell < 0 ? '请选择图纸内的可用格。' : undefined
    if (!message) return
    setLocalProblem({ hit: at, tool: current.tool })
    feedback(message)
  }

  function selectAt(at: Hit, current: Selection) {
    const object = editTarget(level, board, at, current)
    selectObject(object && 'id' in object ? object.id : '')
  }

  function hit(event: PointerEvent<SVGSVGElement>): Hit | null {
    const element = svg.current
    const matrix = element?.getScreenCTM()
    if (!element || !matrix) return null
    const coords = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
    const x = Math.min(level.width - 1, Math.max(0, Math.floor(coords.x)))
    const y = Math.min(level.height - 1, Math.max(0, Math.floor(coords.y)))
    if (coords.x < -.35 || coords.x > level.width + .35 || coords.y < -.35 || coords.y > level.height + .35) return null
    const distances = [Math.abs(coords.y - y), Math.abs(x + 1 - coords.x), Math.abs(y + 1 - coords.y), Math.abs(coords.x - x)]
    const distance = Math.min(...distances)
    if (edgeTools.has(selection.tool) && distance > .28) return null
    return { cell: index(level, x, y), edge: edgeAt({ x, y }, distances.indexOf(distance)), nearEdge: distance <= .18 }
  }

  function pointerDown(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 && event.button !== 1) return
    stopView()
    if (event.pointerType !== 'touch') event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    if (event.pointerType === 'touch') {
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (touches.current.size > 1) {
        const [a, b] = [...touches.current.values()]
        pinch.current = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, length: Math.hypot(a.x - b.x, a.y - b.y),
          view, scale: 1 / (event.currentTarget.getScreenCTM()?.a || 1) }
        pan.current = null
        gesture.current = null
        setRectDrag(null)
        setPlacing(false)
        setHover(null)
        setTouchAnchor(null)
        preview(null)
        return
      }
    }
    if (panMode || spaceHeld.current || readOnly || event.button === 1) {
      pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY, view,
        scale: 1 / (event.currentTarget.getScreenCTM()?.a || 1) }
      setHover(null)
      setTouchAnchor(null)
      return
    }
    const target = hit(event)
    if (!target) return
    setLocalProblem(null)
    setKeyboardActive(false)
    const touchPlacement = event.pointerType === 'touch' && placement
    setPlacing(placement && !touchPlacement)
    if (selection.tool === 'move') selectAt(target, selection)
    const next = selection.tool === 'move' || touchPlacement ? board : edit(level, board, target, selection, target)
    gesture.current = { id: event.pointerId, start: target, last: target, before: board, next, selection, touchPlacement }
    setRectDrag(isRectangleTool(selection.tool) && target.cell >= 0 ? { start: target, end: target } : null)
    if (!touchPlacement) setTouchAnchor(null)
    setHover(target)
    if (target.cell >= 0) setCursor(target.cell)
    if (next !== board) preview(next)
  }

  function pointerMove(event: PointerEvent<SVGSVGElement>) {
    if (touches.current.has(event.pointerId)) touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const camera = pinch.current
    if (camera) {
      if (touches.current.size < 2) return
      const [a, b] = [...touches.current.values()]
      const zoom = Math.max(1, Math.min(3, camera.view.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, camera.length)))
      const rect = event.currentTarget.getBoundingClientRect()
      const scale = camera.scale * camera.view.zoom / zoom
      const x = (a.x + b.x) / 2 - rect.left - rect.width / 2
      const y = (a.y + b.y) / 2 - rect.top - rect.height / 2
      setView(clampView({ zoom, x: camera.view.x + (camera.x - rect.left - rect.width / 2) * camera.scale - x * scale,
        y: camera.view.y + (camera.y - rect.top - rect.height / 2) * camera.scale - y * scale }, width, height))
      return
    }
    const drag = pan.current
    if (drag?.id === event.pointerId) {
      setView(clampView({ ...drag.view, x: drag.view.x - (event.clientX - drag.x) * drag.scale,
        y: drag.view.y - (event.clientY - drag.y) * drag.scale }, width, height))
      return
    }
    if (panMode || spaceHeld.current || readOnly) return
    if (event.pointerType === 'touch' && !gesture.current) return
    const target = hit(event)
    setHover(target)
    const action = gesture.current
    if (!action || action.id !== event.pointerId || !target || (action.last.cell === target.cell && action.last.edge === target.edge)) return
    if (isRectangleTool(action.selection.tool) || action.selection.tool === 'move') {
      action.next = edit(level, action.before, target, action.selection, action.start)
      if (isRectangleTool(action.selection.tool) && target.cell >= 0) {
        setRectDrag({ start: action.start, end: target })
      }
    } else if (!action.touchPlacement && (action.selection.tool === 'open' || action.selection.tool === 'wall')) {
      action.next = edit(level, action.next, target, action.selection, action.start)
    }
    action.last = target
    if (!action.touchPlacement) preview(action.next)
  }

  function pointerEnd(event: PointerEvent<SVGSVGElement>, cancel = false) {
    if (pan.current?.id === event.pointerId) pan.current = null
    touches.current.delete(event.pointerId)
    if (!touches.current.size) pinch.current = null
    const action = gesture.current
    if (action?.id !== event.pointerId) return
    gesture.current = null
    setRectDrag(null)
    setPlacing(false)
    preview(null)
    if (cancel) { setHover(null); setTouchAnchor(null); return }
    if (action.touchPlacement) {
      const at = action.last
      const anchored = touchAnchor?.tool === action.selection.tool && touchAnchor.hit.cell === at.cell &&
        (!edgeTools.has(action.selection.tool) || touchAnchor.hit.edge === at.edge)
      setHover(null)
      if (!anchored) {
        setTouchAnchor({ hit: at, tool: action.selection.tool })
        return
      }
      setTouchAnchor(null)
      action.next = edit(level, action.before, at, action.selection, at)
    }
    if (action.before !== action.next) {
      commit(action.next)
      setHover(null)
    } else if (action.selection.tool !== 'move' || !editTarget(level, action.before, action.start, action.selection)) {
      announceFailure(action.last, action.selection, action.before)
    }
  }

  function revealCell(cell: number) {
    const { x, y } = point(level.width, cell)
    const left = -1.58 + width * (1 - 1 / view.zoom) / 2 + view.x
    const top = -.65 + height * (1 - 1 / view.zoom) / 2 + view.y
    const dx = x < left ? x - left : Math.max(0, x + 1 - left - width / view.zoom)
    const dy = y < top ? y - top : Math.max(0, y + 1 - top - height / view.zoom)
    if (dx || dy) setView(clampView({ ...view, x: view.x + dx, y: view.y + dy }, width, height))
  }

  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (event.key === ' ') {
      event.preventDefault()
      spaceHeld.current = true
      return
    }
    setKeyboardActive(true)
    setHover(null)
    const keys = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft']
    const direction = keys.indexOf(event.key)
    if (direction >= 0) {
      event.preventDefault()
      if (readOnly || panMode) {
        setView(clampView({ ...view, x: view.x + [0, .65, 0, -.65][direction],
          y: view.y + [-.65, 0, .65, 0][direction] }, width, height))
        return
      }
      if (event.shiftKey) { setKeyboardSide(direction); return }
      const { x, y } = point(level.width, cursor)
      const dx = [0, 1, 0, -1][direction]
      const dy = [-1, 0, 1, 0][direction]
      for (let step = 1; step < Math.max(level.width, level.height); step++) {
        const next = index(level, x + dx * step, y + dy * step)
        if (next >= 0) { setCursor(next); revealCell(next); break }
      }
      return
    }
    if (event.key === 'Escape') {
      gesture.current = null
      setRectDrag(null)
      setPlacing(false)
      setHover(null)
      setKeyboardActive(false)
      setKeyboardAnchor(null)
      setTouchAnchor(null)
      preview(null)
      return
    }
    if (event.key !== 'Enter' || readOnly || panMode) return
    event.preventDefault()
    const target = keyboardHit(level, cursor, keyboardSide)
    if ((isRectangleTool(selection.tool) || selection.tool === 'move') && !keyboardStart) {
      if (selection.tool === 'move') selectAt(target, selection)
      setKeyboardAnchor({ hit: target, tool: selection.tool })
      return
    }
    const start = keyboardStart ?? target
    const next = edit(level, board, target, selection, start)
    setKeyboardAnchor(null)
    setLocalProblem(null)
    if (next !== board) commit(next)
    else if (selection.tool !== 'move' || !editTarget(level, board, start, selection)) announceFailure(start, selection, board)
  }

  return <svg ref={svg} role="application" tabIndex={0} aria-label="平面图编辑区" aria-describedby="board-keys"
    className="plan" data-tool={selection.tool} data-pan={panMode || readOnly}
    viewBox={`${-1.58 + width * (1 - 1 / view.zoom) / 2 + view.x} ${-.65 + height * (1 - 1 / view.zoom) / 2 + view.y} ${width / view.zoom} ${height / view.zoom}`}
    onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerEnd}
    onPointerCancel={event => pointerEnd(event, true)} onLostPointerCapture={event => pointerEnd(event, true)}
    onPointerLeave={() => setHover(null)} onBlur={() => { setKeyboardAnchor(null); setKeyboardActive(false); spaceHeld.current = false }}
    onKeyDown={onKeyDown} onKeyUp={event => { if (event.key === ' ') spaceHeld.current = false }}>
    <defs>
      <pattern id="paper-grid" width=".25" height=".25" patternUnits="userSpaceOnUse">
        <path d="M .25 0 H 0 V .25" className="micro-grid" />
      </pattern>
      <pattern id="unassigned" width=".16" height=".16" patternUnits="userSpaceOnUse">
        <path d="M -.04 .04 L .04 -.04 M 0 .16 L .16 0 M .12 .20 L .20 .12" className="hatch" />
      </pattern>
      <pattern id="reachable" width=".25" height=".25" patternUnits="userSpaceOnUse">
        <circle cx=".125" cy=".125" r=".025" className="path-dot" />
      </pattern>
    </defs>
    <rect width={width * 3} height={height * 3} x={-width} y={-height} fill="url(#paper-grid)" />
    {structure && <DimensionLines level={level} />}
    {level.usable.map((usable, cell) => {
      if (!usable) return null
      const { x, y } = point(level.width, cell)
      const type = board.roomTypes[cell]
      return <g key={cell} data-cell={cell}>
        <rect x={x} y={y} width="1" height="1" className={`cell ${type ? `room-${type}` : 'cell-empty'}`} />
        {!type && <rect x={x} y={y} width="1" height="1" fill="url(#unassigned)" />}
        {layers.includes('Wi-Fi') && report.wifi.has(cell) && <rect x={x} y={y} width="1" height="1" className="wifi-cell" />}
        {layers.includes('动线') && report.reachable.has(cell) && <rect x={x} y={y} width="1" height="1" fill="url(#reachable)" />}
        {layers.includes('动线') && report.useCells.has(cell) && <circle cx={x + .5} cy={y + .5} r=".13" className="use-cell" />}
        {layers.includes('视线') && report.sight.has(cell) && <rect x={x + .39} y={y + .39} width=".22" height=".22" className="sight-cell" />}
        {highlightCells.has(cell) && <rect x={x + .06} y={y + .06} width=".88" height=".88" className="cell-mark" />}
      </g>
    })}
    {layers.includes('分区') && report.rooms.map(room => {
      const centroid = room.cells.reduce((sum, cell) => {
        const p = point(level.width, cell)
        return { x: sum.x + p.x / room.cells.length, y: sum.y + p.y / room.cells.length }
      }, { x: 0, y: 0 })
      const cell = room.cells.reduce((best, candidate) => {
        const distance = (i: number) => { const p = point(level.width, i); return (p.x - centroid.x) ** 2 + (p.y - centroid.y) ** 2 }
        return distance(candidate) < distance(best) ? candidate : best
      })
      const { x, y } = point(level.width, cell)
      return <g key={room.cells[0]} className="room-label" transform={`translate(${x + .5} ${y + .5})`}>
        <rect x="-.59" y="-.36" width="1.18" height=".72" rx=".05" />
        <text y="-.03">{rooms[room.type]}</text>
        <text y=".22" className="room-size">{room.cells.length} 格</text>
      </g>
    })}
    {[...report.boundaries].map(([edge, boundary]) => {
      if (boundary === 'none' || boundary === 'swing' || boundary === 'sliding' || boundary === 'window' || boundary === 'pocket') return null
      if (boundary === 'open' && !layers.includes('分区')) return null
      if (!structure && (boundary === 'wall' || boundary === 'bearing')) return null
      return <line key={edge} {...line(edge)} className={`edge edge-${boundary} ${highlightEdges.has(edge) ? 'edge-mark' : ''}`} />
    })}
    {[...level.fixed, ...board.openings].map((opening, i) => {
      const key = `${opening.edge}-${i}`
      return invalidOpenings.has(`opening-${i}`)
        ? <line key={key} {...line(opening.edge)} className="edge-invalid" />
        : <DoorSymbol key={key} opening={opening} />
    })}
    {furnitureInPaintOrder(board)
      .map(item => Object.hasOwn(catalog, item.type) && <FurnitureSymbol key={item.id} item={item} invalid={outline.has(item.id)}
        selected={item.id === selectedObject || item.id === targetObject?.id || highlight?.objects.includes(item.id)} />)}
    {layers.includes('Wi-Fi') && board.furniture.filter(item => catalog[item.type]?.radius).map(item =>
      <circle key={item.id} cx={item.x + .5} cy={item.y + .5} r={catalog[item.type].radius} className="wifi-radius" />)}
    {[...highlightEdges].map(edge => <line key={edge} {...line(edge, .07)} className="edge-mark" />)}
    {(() => {
      const { x, y, horizontal } = segment(level.entrance)
      const outward = sides(level, level.entrance)[0] === -1 ? -1 : 1
      const angle = horizontal ? (outward === 1 ? 0 : 180) : (outward === -1 ? 90 : 270)
      return <g className="entry-label" transform={`translate(${x + (horizontal ? .5 : 0)} ${y + (horizontal ? 0 : .5)})`}>
        <path d="M 0 .17 L -.09 .31 H .09 Z" transform={`rotate(${angle})`} />
        <text x={horizontal ? 0 : outward * .56} y={horizontal ? outward * .52 : 0}
          textAnchor="middle" dominantBaseline="central">主入口</text>
      </g>
    })()}
    <g className="drawing-scale" transform={`translate(${level.width + .34} ${level.height - .62})`}>
      <path d="M 0 0 V .11 H 1 V 0 M .5 0 V .11" /><text x=".5" y=".34">1000</text>
    </g>
    <g className="north-arrow" transform={`translate(${level.width + .75} .18)`}>
      <text y="0">N</text><path d="M 0 .16 L -.12 .52 L 0 .46 L .12 .52 Z" />
    </g>
    {changes && <g key={changes.revision} className="edit-confirmation" aria-hidden="true">
      {changes.cells.map(cell => {
        const { x, y } = point(level.width, cell)
        return <rect key={cell} x={x + .035} y={y + .035} width=".93" height=".93" />
      })}
      {changes.edges.map(edge => <line key={edge} {...line(edge, .08)} />)}
    </g>}
    {target && !placement && target.cell >= 0 && <rect
      x={point(level.width, target.cell).x + .06} y={point(level.width, target.cell).y + .06}
      width=".88" height=".88" className="cell-hover" />}
    {targetOpening && <line {...line(targetOpening.edge)} className="edge-hover" />}
    {targetOpening?.kind === 'sliding' && <line {...line(shiftEdge(targetOpening.edge, targetOpening.pocket))} className="edge-hover" />}
    {placementPreview?.item && <FurnitureSymbol item={placementPreview.item} preview invalid={Boolean(placementPreview.problem)} />}
    {placementPreview?.edge && <g className={placementPreview.problem ? 'placement invalid' : 'placement'}>
      <line {...line(placementPreview.edge, .05)} className="edge-hover" />
      {placementPreview.opening && <DoorSymbol opening={placementPreview.opening} />}
    </g>}
    {failed && <line {...line(failed.hit.edge, .07)} className="edge-invalid" />}
    {rectSelection && <g className="rect-preview-group" aria-hidden="true">
      <rect x={rectSelection.x + .03} y={rectSelection.y + .03} width={rectSelection.w - .06} height={rectSelection.h - .06} className="rect-preview" />
      <text className="rect-preview-label" x={rectSelection.x + rectSelection.w / 2} y={Math.max(.26, rectSelection.y - .12)}>
        {selection.tool === 'eraseRect' ? `擦除 ${rectSelection.w}×${rectSelection.h}` : `${rectSelection.w}×${rectSelection.h} · ${rectSelection.usable} 格`}
      </text>
    </g>}
    {keyboardStart && <rect x={point(level.width, keyboardStart.cell).x + .1} y={point(level.width, keyboardStart.cell).y + .1}
      width=".8" height=".8" className="cell-mark" />}
    {target && (placementPreview || aimedObject) && (() => {
      const position = target.cell >= 0 ? point(level.width, target.cell) : segment(target.edge)
      const label = placementPreview ? placementPreview.problem ? '×' : '✓' :
        targetObject ? catalog[targetObject.type].name : targetOpening ? openingNames[targetOpening.kind] : ''
      return <text className="plan-target-label" x={position.x + .5} y={position.y + .23}>{label}</text>
    })()}
  </svg>
}
