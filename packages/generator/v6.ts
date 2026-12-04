import { catalog, footprint, occupied, usage } from '../domain/catalog.ts'
import { delta, edgeAt, edgesOf, index, point, shiftEdge, sides, turn } from '../domain/geometry.ts'
import { blank, directions, rooms, versions } from '../domain/model.ts'
import type { Board, Direction, Edge, Furniture, Level, Opening, RoomType } from '../domain/model.ts'
import { validate } from '../domain/validate.ts'
import type { Daily } from './daily.ts'
import type { Pick } from './residential-plan.ts'
import { generateV6Blueprint } from './v6-plan.ts'
import type { BlueprintPlan, OutlineKind, RoutePair } from './v6-plan.ts'

type Theme = 'base' | 'living' | 'fengshui' | 'privacy' | 'wifi-cross' | 'wifi-full'
type RouteMode = 'open' | 'swing' | 'sliding'

interface FurnitureSpec {
  type: string
  room: RoomType
  rules: ('wall' | 'window' | 'headWall' | 'headNoWindow' | 'footNoDoor' | 'privacy' | 'direction')[]
  direction?: Direction
  requireRoomConstraint?: boolean
}

const daylightRooms = new Set<RoomType>(['living', 'bedroom', 'kitchen', 'study', 'dining'])
const floorMinByRoom: Record<RoomType, number> = {
  living: 7, bedroom: 7, dining: 4, kitchen: 4, bath: 4, study: 4, balcony: 4, hall: 2,
}
const directionNames: Record<Direction, string> = { N: '北', E: '东', S: '南', W: '西' }

const roomFurniturePool: Record<Exclude<RoomType, 'hall'>, string[]> = {
  bedroom: ['wardrobe', 'nightstand', 'computer'],
  living: ['sofa', 'coffeeTable', 'tvStand', 'rug', 'plant', 'lamp', 'displayCabinet'],
  dining: ['diningTable', 'chair'],
  kitchen: ['stove', 'sink', 'fridge'],
  bath: ['toilet', 'basin', 'shower'],
  study: ['desk', 'bookcase', 'computer'],
  balcony: ['dryingRack', 'outdoorChair', 'planter'],
}

function pick<T>(values: readonly T[], random: Pick): T {
  return values[random(values.length)]
}

function shuffle<T>(values: readonly T[], random: Pick): T[] {
  const copy = [...values]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = random(i + 1)
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

function roomComponents(level: Level, roomTypes: (RoomType | null)[]) {
  const bearing = new Set(level.bearing)
  const seen = new Uint8Array(roomTypes.length)
  const result: { type: RoomType; cells: number[] }[] = []
  for (let start = 0; start < roomTypes.length; start++) {
    const type = roomTypes[start]
    if (!type || seen[start]) continue
    seen[start] = 1
    const queue = [start]
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i]
      const p = point(level.width, current)
      for (let dir = 0; dir < 4; dir++) {
        const next = index(level, p.x + delta[dir].x, p.y + delta[dir].y)
        if (next < 0 || seen[next] || roomTypes[next] !== type || bearing.has(edgeAt(p, dir))) continue
        seen[next] = 1
        queue.push(next)
      }
    }
    result.push({ type, cells: queue })
  }
  return result
}

function exteriorEdgesOf(level: Level, roomTypes: (RoomType | null)[], cells: number[]): Edge[] {
  const cellSet = new Set(cells)
  const result: Edge[] = []
  for (const cell of cells) {
    const p = point(level.width, cell)
    for (let dir = 0; dir < 4; dir++) {
      const next = index(level, p.x + delta[dir].x, p.y + delta[dir].y)
      if (next < 0 && cellSet.has(cell) && roomTypes[cell] !== 'balcony') {
        result.push(edgeAt(p, dir))
      }
    }
  }
  return result
}

function sharedWallsBetween(
  level: Level,
  allEdges: Edge[],
  roomTypes: (RoomType | null)[],
  a: RoomType,
  b: RoomType,
): Edge[] {
  const bearing = new Set(level.bearing)
  const edges: Edge[] = []
  for (const edge of allEdges) {
    if (bearing.has(edge)) continue
    const [x, y] = sides(level, edge)
    if (x < 0 || y < 0) continue
    const rx = roomTypes[x]
    const ry = roomTypes[y]
    if ((rx === a && ry === b) || (rx === b && ry === a)) edges.push(edge)
  }
  return edges
}

function slidingOptions(level: Level, roomTypes: (RoomType | null)[], candidates: Edge[], a: RoomType, b: RoomType) {
  const bearing = new Set(level.bearing)
  const matches = ([x, y]: [number, number]) => {
    const rx = roomTypes[x]
    const ry = roomTypes[y]
    return (rx === a && ry === b) || (rx === b && ry === a)
  }
  const options: Extract<Opening, { kind: 'sliding' }>[] = []
  for (const edge of candidates) {
    for (const pocket of [-1, 1] as const) {
      const next = shiftEdge(edge, pocket)
      if (bearing.has(next)) continue
      if (matches(sides(level, next))) options.push({ edge, kind: 'sliding', pocket })
    }
  }
  return options
}

function describeLevel(plan: BlueprintPlan, theme: Theme, tier: number, playerWindow: boolean, hasBearing: boolean): { brief: string; tip: string } {
  const outlineBrief: Record<OutlineKind, string> = {
    双翼错台: '在错落双翼建筑壳体中规划各功能分区与动线',
    侧翼退台: '利用一大两小的非对称退台壳体划分起居与私密空间',
    偏置边廊: '依托一侧贴边走廊展开各功能区，兼顾采光与通行',
    折角串联: '在 L 形折角壳体中组织递进动线，做好厨客隔离',
    内庭天井: '围绕屋中 2×2 室外天井排布采光房间与动线',
    U形围合: '借助内凹庭院与双探翼格局，拉开动静与干湿分区',
    T形放射: '以中枢客厅向三翼辐射各功能区，统筹门洞与家具',
    Z形错阶: '在斜阶双向退台壳体中理顺纵深动线与多面采光',
    外挑阳台: '统筹室内外分区与外挑阳台出入口，区分栏杆与外窗',
  }
  const themeSuffix: Record<Theme, string> = {
    base: '，让所有房间自然采光并顺利连通。',
    living: '，补齐生活家具并满足靠墙或临窗布置要求。',
    fengshui: '，兼顾安寝风水与门窗轴线避冲。',
    privacy: '，避免从入户门直视私密家具区域。',
    'wifi-cross': '，规划路由器位置让跨房智能设备稳定联网。',
    'wifi-full': '，合理布局路由器实现指定区域全格满信号覆盖。',
  }
  const tips: string[] = []
  if (plan.name === '内庭天井') tips.push('中央 2×2 空缺属于室外天井，周围边缘均为可开窗的外墙。')
  else if (plan.name === '外挑阳台') tips.push('阳台外缘是栏杆而非外窗，请为室内房间保留真实外墙窗。')
  else if (plan.twoBedrooms) tips.push('两间同类卧室不可共享边，请用走廊或其他房间把它们隔开。')
  else tips.push('从入户门与固定外窗反推各功能区方位，走廊大小可按动线灵活调整。')

  if (hasBearing) tips.push('粗线承重墙不能开门或跨放家具，但可作为床头或家具的实墙靠背。')
  if (playerWindow) tips.push('留意需采光却暂无固定窗的房间，记得在其外墙补开外窗。')
  if (theme === 'fengshui') tips.push('注意床头需整段贴实墙且避开窗洞，床尾与门窗轴线也需错开或用高柜遮挡。')
  else if (theme === 'privacy') tips.push('可打开「视线」图层，通过错位隔墙、拉门收纳墙或装饰柜挡住主入口直视。')
  else if (theme === 'wifi-cross' || theme === 'wifi-full') tips.push('Wi-Fi 覆盖半径为 4 格且可穿墙，多台路由器取并集覆盖；注意绕开禁放区。')
  else if (tier > 0) tips.push('拉门需要连续两段普通隔墙（洞口加收纳墙），布置家具时留出可达使用格。')

  return {
    brief: `${outlineBrief[plan.name]}${themeSuffix[theme]}`,
    tip: tips.slice(0, 2).join(''),
  }
}

function computeSight(level: Level, board: Board): Set<number> {
  // 轻量追踪主入口直线视线，避免在家具预过滤阶段执行全量 validate()
  const sight = new Set<number>()
  const entry = sides(level, level.entrance).find(cell => cell >= 0) ?? -1
  if (entry < 0) return sight
  const p0 = point(level.width, entry)
  const outDir = delta.findIndex((_, d) => edgeAt(p0, d) === level.entrance)
  if (outDir < 0) return sight
  const dir = (outDir + 2) % 4
  const openSet = new Set(board.openEdges)
  const bearing = new Set(level.bearing)
  const openingMap = new Map<Edge, Opening['kind']>()
  for (const item of [...level.fixed, ...board.openings]) {
    openingMap.set(item.edge, item.kind)
    if (item.kind === 'sliding') openingMap.set(shiftEdge(item.edge, item.pocket), 'window')
  }
  const pocketSet = new Set(board.openings.filter(item => item.kind === 'sliding').map(item => shiftEdge(item.edge, item.pocket)))
  let current = entry
  while (current >= 0) {
    sight.add(current)
    const cp = point(level.width, current)
    const edge = edgeAt(cp, dir)
    const next = index(level, cp.x + delta[dir].x, cp.y + delta[dir].y)
    if (next < 0 || bearing.has(edge) || pocketSet.has(edge)) break
    const sameRoom = board.roomTypes[next] === board.roomTypes[current]
    const passable = sameRoom || openSet.has(edge) || openingMap.has(edge)
    if (!passable) break
    current = next
  }
  return sight
}

function solveOpenings(
  level: Level,
  allEdges: Edge[],
  board: Board,
  routes: { a: RoomType; b: RoomType; mode: RouteMode }[],
  needWindowRoom: RoomType | undefined,
  random: Pick,
): boolean {
  const occupiedEdges = new Set<Edge>(level.fixed.map(item => item.edge))
  const bearing = new Set(level.bearing)
  const comps = roomComponents(level, board.roomTypes)
  const compOfCell = new Int16Array(board.roomTypes.length).fill(-1)
  comps.forEach((comp, idx) => comp.cells.forEach(cell => { compOfCell[cell] = idx }))

  const connectPair = (a: RoomType, b: RoomType, mode: RouteMode, requiredComp?: number): boolean => {
    let edges = sharedWallsBetween(level, allEdges, board.roomTypes, a, b).filter(edge => !occupiedEdges.has(edge))
    if (requiredComp !== undefined) {
      edges = edges.filter(edge => sides(level, edge).some(cell => cell >= 0 && compOfCell[cell] === requiredComp))
    }
    if (!edges.length) return false
    if (mode === 'sliding') {
      const options = slidingOptions(level, board.roomTypes, edges, a, b)
        .filter(option => !occupiedEdges.has(option.edge) && !occupiedEdges.has(shiftEdge(option.edge, option.pocket)))
      if (!options.length) return false
      const chosen = pick(options, random)
      board.openings.push(chosen)
      occupiedEdges.add(chosen.edge)
      occupiedEdges.add(shiftEdge(chosen.edge, chosen.pocket))
      return true
    }
    const edge = pick(edges, random)
    occupiedEdges.add(edge)
    if (mode === 'swing') {
      const [s0] = sides(level, edge)
      const side: 0 | 1 = board.roomTypes[s0] === b ? 0 : 1
      board.openings.push({ edge, kind: 'swing', side, hinge: random(2) as 0 | 1 })
    } else {
      board.openEdges.push(edge)
    }
    return true
  }

  // 先确保每条声明的路线都打通（若涉及双卧室，先为每个卧室分量各打通一条）
  const bedComps = comps.map((comp, idx) => ({ comp, idx })).filter(({ comp }) => comp.type === 'bedroom')
  for (const route of routes) {
    if (bedComps.length === 2 && (route.a === 'bedroom' || route.b === 'bedroom')) {
      for (const { idx } of bedComps) {
        const mode: RouteMode = route.mode === 'sliding' ? (level.openingTypes.includes('swing') ? 'swing' : 'sliding') : route.mode
        if (!connectPair(route.a, route.b, mode, idx)) {
          if (!connectPair(route.a, route.b, route.mode, idx)) return false
        }
      }
    } else {
      if (!connectPair(route.a, route.b, route.mode)) return false
    }
  }

  // 若存在尚无开口或不可达的连通分量（如双卧室第二间未贴路线），自动补通相邻普通隔墙
  const connectedComps = new Set<number>()
  const adjComps = new Map<number, Set<number>>()
  const linkEdges = [
    ...board.openEdges,
    ...board.openings.filter(item => item.kind !== 'window').map(item => item.edge),
  ]
  for (const edge of linkEdges) {
    const [c0, c1] = sides(level, edge)
    if (c0 < 0 || c1 < 0) continue
    const g0 = compOfCell[c0]
    const g1 = compOfCell[c1]
    if (g0 === g1 || g0 < 0 || g1 < 0) continue
    if (!adjComps.has(g0)) adjComps.set(g0, new Set())
    if (!adjComps.has(g1)) adjComps.set(g1, new Set())
    adjComps.get(g0)!.add(g1)
    adjComps.get(g1)!.add(g0)
  }
  const entryCell = sides(level, level.entrance).find(cell => cell >= 0) ?? -1
  if (entryCell < 0 || compOfCell[entryCell] < 0) return false
  const walk = [compOfCell[entryCell]]
  connectedComps.add(walk[0])
  for (let i = 0; i < walk.length; i++) {
    for (const next of adjComps.get(walk[i]) ?? []) {
      if (!connectedComps.has(next)) { connectedComps.add(next); walk.push(next) }
    }
  }
  if (connectedComps.size < comps.length) {
    for (let idx = 0; idx < comps.length; idx++) {
      if (connectedComps.has(idx)) continue
      const candidates: Edge[] = []
      for (const cell of comps[idx].cells) {
        const p = point(level.width, cell)
        for (let dir = 0; dir < 4; dir++) {
          const edge = edgeAt(p, dir)
          if (bearing.has(edge) || occupiedEdges.has(edge)) continue
          const next = index(level, p.x + delta[dir].x, p.y + delta[dir].y)
          if (next >= 0 && connectedComps.has(compOfCell[next])) candidates.push(edge)
        }
      }
      if (!candidates.length) return false
      const edge = pick(candidates, random)
      occupiedEdges.add(edge)
      if (level.openingTypes.includes('swing')) {
        board.openings.push({ edge, kind: 'swing', side: 0, hinge: 0 })
      } else {
        board.openEdges.push(edge)
      }
      connectedComps.add(idx)
    }
  }

  // 若需要玩家新增外窗，为缺窗采光房选择一条可用外墙放窗
  if (needWindowRoom) {
    const targetComps = comps.filter(comp => comp.type === needWindowRoom)
    for (const comp of targetComps) {
      const ext = exteriorEdgesOf(level, board.roomTypes, comp.cells).filter(edge => !occupiedEdges.has(edge))
      const hasFixed = ext.some(edge => level.fixed.some(item => item.edge === edge && item.kind === 'window'))
      if (hasFixed) continue
      const available = ext.filter(edge => !occupiedEdges.has(edge))
      if (!available.length) return false
      const chosen = pick(available, random)
      occupiedEdges.add(chosen)
      board.openings.push({ edge: chosen, kind: 'window' })
    }
  }

  return true
}

function furnitureCandidates(
  level: Level,
  board: Board,
  spec: FurnitureSpec,
  landings: Set<number>,
  sight: Set<number>,
  allOpenings: Opening[],
  id: string,
): Furniture[] {
  const def = catalog[spec.type]
  const bearing = new Set(level.bearing)
  const openingMap = new Map<Edge, Opening['kind']>(allOpenings.map(item => [item.edge, item.kind]))
  const windowEdges = new Set<Edge>(allOpenings.filter(item => item.kind === 'window').map(item => item.edge))
  const doorEdges = new Set<Edge>(allOpenings.filter(item => item.kind !== 'window').map(item => item.edge))
  const openEdgeSet = new Set<Edge>(board.openEdges)

  const isSolidBoundary = (p: { x: number; y: number }, dir: number) => {
    const edge = edgeAt(p, dir)
    if (openingMap.has(edge) || openEdgeSet.has(edge)) return false
    const next = index(level, p.x + delta[dir].x, p.y + delta[dir].y)
    if (next < 0) return board.roomTypes[index(level, p.x, p.y)] !== 'balcony'
    return board.roomTypes[next] !== spec.room || bearing.has(edge)
  }

  const results: Furniture[] = []
  for (let cell = 0; cell < board.roomTypes.length; cell++) {
    if (board.roomTypes[cell] !== spec.room) continue
    const origin = point(level.width, cell)
    for (let dirIndex = 0; dirIndex < directions.length; dirIndex++) {
      const rotation = directions[dirIndex]
      if (spec.rules.includes('direction') && spec.direction && turn(rotation, 2) !== spec.direction) continue
      const object: Furniture = { id, type: spec.type, x: origin.x, y: origin.y, rotation }
      const pts = occupied(object)
      const indices = pts.map(p => index(level, p.x, p.y))
      if (indices.some(i => i < 0 || board.roomTypes[i] !== spec.room)) continue
      if (def.layer === 'solid' && indices.some(i => landings.has(i))) continue
      // 不能跨越承重墙
      const cellSet = new Set(indices)
      let crossesBearing = false
      for (const p of pts) {
        for (let d = 0; d < 4; d++) {
          const ni = index(level, p.x + delta[d].x, p.y + delta[d].y)
          if (ni >= 0 && cellSet.has(ni) && bearing.has(edgeAt(p, d))) { crossesBearing = true; break }
        }
        if (crossesBearing) break
      }
      if (crossesBearing) continue

      // 至少一个使用格落在房间内（usage === 'none' 除外）
      if (def.usage !== 'none') {
        const useCells = usage(level, object).filter(i => i >= 0 && board.roomTypes[i] === spec.room)
        if (!useCells.length) continue
      }

      // 隐私规则预过滤
      if (spec.rules.includes('privacy') && indices.some(i => sight.has(i))) continue

      // 背面/床头贴实墙、避窗、临窗
      const backLine = footprint(object, Array.from({ length: def.width }, (_, x) => ({ x, y: 0 })))
      const backFace = directions.indexOf(rotation)
      if ((spec.rules.includes('wall') || spec.rules.includes('headWall')) &&
          !backLine.every(p => isSolidBoundary(p, backFace))) continue
      if (spec.rules.includes('headNoWindow') &&
          backLine.some(p => windowEdges.has(edgeAt(p, backFace)))) continue
      if (spec.rules.includes('window') &&
          !backLine.some(p => windowEdges.has(edgeAt(p, backFace)))) continue

      // 床尾轴线避开门洞（静态快速过滤：检查沿床尾直走直到墙前是否撞到门）
      if (spec.rules.includes('footNoDoor')) {
        const footFace = directions.indexOf(turn(rotation, 2))
        const footLine = footprint(object, Array.from({ length: def.width }, (_, x) => ({ x, y: def.height - 1 })))
        let blockedByDoor = false
        for (const p of footLine) {
          let cur = index(level, p.x, p.y)
          while (cur >= 0) {
            const cp = point(level.width, cur)
            const edge = edgeAt(cp, footFace)
            if (doorEdges.has(edge)) { blockedByDoor = true; break }
            const next = index(level, cp.x + delta[footFace].x, cp.y + delta[footFace].y)
            if (next < 0 || bearing.has(edge) || (board.roomTypes[next] !== board.roomTypes[cur] && !openEdgeSet.has(edge))) break
            cur = next
          }
          if (blockedByDoor) break
        }
        if (blockedByDoor) continue
      }

      results.push(object)
    }
  }
  return results
}

function placeFurnitureBacktrack(
  level: Level,
  board: Board,
  specs: FurnitureSpec[],
  random: Pick,
): boolean {
  const allOpenings = [...level.fixed, ...board.openings]
  const landings = new Set([
    level.entrance,
    ...board.openEdges,
    ...allOpenings.filter(item => item.kind !== 'window').map(item => item.edge),
  ].flatMap(edge => sides(level, edge)).filter(cell => cell >= 0))

  const sight = specs.some(spec => spec.rules.includes('privacy')) ? computeSight(level, board) : new Set<number>()

  // 占地大的家具优先摆放，极大提升回溯成功率
  const ordered = specs
    .map((spec, idx) => ({ spec, area: catalog[spec.type].width * catalog[spec.type].height, id: `${spec.type}-${idx + 1}` }))
    .sort((a, b) => b.area - a.area)

  const candidatesList = ordered.map(entry =>
    shuffle(furnitureCandidates(level, board, entry.spec, landings, sight, allOpenings, entry.id), random).slice(0, 12))
  if (candidatesList.some(list => !list.length)) return false

  const solidUsed = new Set<number>()
  const floorUsed = new Set<number>()
  const chosen: Furniture[] = []
  let steps = 0

  function dfs(pos: number): boolean {
    if (pos === ordered.length) return true
    if (++steps > 80) return false
    const layer = catalog[ordered[pos].spec.type].layer
    const bucket = layer === 'solid' ? solidUsed : floorUsed
    for (const candidate of candidatesList[pos]) {
      const cells = occupied(candidate).map(p => index(level, p.x, p.y))
      if (cells.some(c => bucket.has(c))) continue
      cells.forEach(c => bucket.add(c))
      chosen.push(candidate)
      if (dfs(pos + 1)) return true
      chosen.pop()
      cells.forEach(c => bucket.delete(c))
    }
    return false
  }

  if (!dfs(0)) return false
  board.furniture.push(...chosen)
  return true
}

function placeRouters(
  level: Level,
  board: Board,
  allowedRooms: RoomType[],
  minRouters: number,
  maxRouters: number,
  fullWifiRoom: RoomType | undefined,
  random: Pick,
): boolean {
  const allOpenings = [...level.fixed, ...board.openings]
  const landings = new Set([
    level.entrance,
    ...board.openEdges,
    ...allOpenings.filter(item => item.kind !== 'window').map(item => item.edge),
  ].flatMap(edge => sides(level, edge)).filter(cell => cell >= 0))
  const solidUsed = new Set<number>(
    board.furniture.filter(item => catalog[item.type].layer === 'solid')
      .flatMap(item => occupied(item).map(p => index(level, p.x, p.y))),
  )

  // 计算所有必须被 Wi-Fi 覆盖的目标格
  const required = new Set<number>()
  for (const item of board.furniture) {
    if (catalog[item.type].smart) {
      occupied(item).forEach(p => required.add(index(level, p.x, p.y)))
    }
  }
  if (fullWifiRoom) {
    board.roomTypes.forEach((type, cell) => { if (type === fullWifiRoom) required.add(cell) })
  }
  const targets = [...required].filter(cell => cell >= 0)
  const targetPts = targets.map(cell => point(level.width, cell))

  // 列出所有合法路由器候选格
  const routerCells: { cell: number; x: number; y: number; covers: Set<number> }[] = []
  for (let cell = 0; cell < board.roomTypes.length; cell++) {
    const room = board.roomTypes[cell]
    if (!room || !allowedRooms.includes(room) || landings.has(cell) || solidUsed.has(cell)) continue
    const p = point(level.width, cell)
    const hasUse = delta.some(step => {
      const ni = index(level, p.x + step.x, p.y + step.y)
      return ni >= 0 && board.roomTypes[ni] === room && !solidUsed.has(ni)
    })
    if (!hasUse) continue
    const covers = new Set<number>()
    targetPts.forEach((tp, i) => {
      if ((tp.x - p.x) ** 2 + (tp.y - p.y) ** 2 <= 16) covers.add(targets[i])
    })
    routerCells.push({ cell, x: p.x, y: p.y, covers })
  }
  if (!routerCells.length) return false

  const shuffled = shuffle(routerCells, random)
  // 1 台路由器解
  if (minRouters <= 1) {
    const single = shuffled.find(r => r.covers.size === targets.length)
    if (single) {
      board.furniture.push({ id: 'router-1', type: 'router', x: single.x, y: single.y, rotation: 'N' })
      return true
    }
  }
  // 2 台路由器并集解
  if (maxRouters >= 2 && shuffled.length >= 2) {
    const top = [...shuffled].sort((a, b) => b.covers.size - a.covers.size).slice(0, 18)
    for (let i = 0; i < top.length; i++) {
      for (let j = i + 1; j < top.length; j++) {
        const a = top[i]
        const b = top[j]
        if (targets.every(t => a.covers.has(t) || b.covers.has(t))) {
          board.furniture.push(
            { id: 'router-1', type: 'router', x: a.x, y: a.y, rotation: 'N' },
            { id: 'router-2', type: 'router', x: b.x, y: b.y, rotation: 'N' },
          )
          return true
        }
      }
    }
  }
  return false
}

function tryAddScreenCabinet(level: Level, board: Board, random: Pick): boolean {
  // 当存在穿堂煞或隐私冲突时，尝试在视线/对冲轴线上摆放一件高柜装饰柜充当屏风。
  const report = validate(level, board)
  if (report.complete) return true
  const conflict = report.level.find(item => item.status === 'conflict')
  if (!conflict) return false
  const allOpenings = [...level.fixed, ...board.openings]
  const landings = new Set([
    level.entrance,
    ...board.openEdges,
    ...allOpenings.filter(item => item.kind !== 'window').map(item => item.edge),
  ].flatMap(edge => sides(level, edge)).filter(cell => cell >= 0))
  const solidUsed = new Set<number>(
    board.furniture.filter(item => catalog[item.type].layer === 'solid')
      .flatMap(item => occupied(item).map(p => index(level, p.x, p.y))),
  )

  // 收集视线格作为优先阻断位
  const targetCells = [...report.sight].filter(cell => {
    const room = board.roomTypes[cell]
    return room !== null && room !== 'balcony' && !landings.has(cell) && !solidUsed.has(cell)
  })
  const candidates: Furniture[] = []
  for (const cell of shuffle(targetCells, random).slice(0, 12)) {
    const room = board.roomTypes[cell]!
    const origin = point(level.width, cell)
    for (const rotation of directions) {
      const item: Furniture = { id: 'displayCabinet-screen', type: 'displayCabinet', x: origin.x, y: origin.y, rotation }
      const cells = occupied(item).map(p => index(level, p.x, p.y))
      if (cells.some(c => c < 0 || board.roomTypes[c] !== room || landings.has(c) || solidUsed.has(c))) continue
      candidates.push(item)
    }
  }
  for (const item of candidates.slice(0, 8)) {
    board.furniture.push(item)
    if (validate(level, board).complete) return true
    board.furniture.pop()
  }
  return false
}

function buildFurnitureSpecs(
  plan: BlueprintPlan,
  allowed: RoomType[],
  tier: number,
  theme: Theme,
  fixedWindows: Opening[],
  level: Level,
  random: Pick,
): { specs: FurnitureSpec[]; routerRooms: RoomType[]; noRouterRooms: RoomType[]; fullWifiRoom?: RoomType; minRouters: number; maxRouters: number } {
  const specs: FurnitureSpec[] = []
  const usedTypes = new Set<string>()
  const add = (spec: FurnitureSpec) => {
    if (usedTypes.has(spec.type)) return
    usedTypes.add(spec.type)
    specs.push(spec)
  }

  // 入门：0–2 件轻量家具，重在分区与采光推理
  if (tier === 0) {
    const count = random(3) // 0, 1, 2
    const candidates: { room: RoomType; type: string }[] = []
    for (const room of allowed) {
      if (room === 'hall') continue
      if (room === 'bedroom') candidates.push({ room, type: 'bed' })
      for (const type of roomFurniturePool[room]) candidates.push({ room, type })
    }
    for (const chosen of shuffle(candidates, random).slice(0, count)) {
      add({ type: chosen.type, room: chosen.room, rules: [] })
    }
    return { specs, routerRooms: [], noRouterRooms: [], minRouters: 0, maxRouters: 0 }
  }

  // 标准与进阶：卧室默认配床
  const bedRules: FurnitureSpec['rules'] = []
  if (theme === 'fengshui') {
    bedRules.push('headWall', 'headNoWindow')
    if (tier === 2) bedRules.push('footNoDoor')
  } else if (theme === 'privacy') {
    bedRules.push('privacy')
  } else if (tier === 1 && random(2) === 0) {
    bedRules.push('headWall')
  }
  add({ type: 'bed', room: 'bedroom', rules: bedRules })

  // 辅助家具按当前存在的房间抽选（覆盖 29 种目录家具）
  const targetTotal = tier === 1 ? 3 + random(2) : 4 + random(3)
  const extraRooms = shuffle(allowed.filter(r => r !== 'hall'), random)

  // 智能主题优先加入智能设备
  let routerRooms: RoomType[] = []
  let noRouterRooms: RoomType[] = []
  let fullWifiRoom: RoomType | undefined
  let minRouters = 0
  let maxRouters = 0

  if (theme === 'wifi-cross' || theme === 'wifi-full') {
    minRouters = 1
    maxRouters = theme === 'wifi-full' ? 2 : 1
    // 选一个允许放路由器的区域（hall 或 living）
    const host: RoomType = random(2) === 0 ? 'hall' : 'living'
    routerRooms = [host]
    noRouterRooms = allowed.filter(room => room !== host)

    if (theme === 'wifi-cross') {
      const smartOptions: FurnitureSpec[] = []
      if (host !== 'living') smartOptions.push({ type: 'smartTv', room: 'living', rules: random(2) === 0 ? ['wall'] : [] })
      if (allowed.includes('kitchen')) smartOptions.push({ type: 'smartFridge', room: 'kitchen', rules: [] })
      const lampRoom: RoomType = allowed.includes('study') && random(2) === 0 ? 'study' : 'bedroom'
      smartOptions.push({ type: 'smartLamp', room: lampRoom, rules: [], requireRoomConstraint: true })
      const robotRoom: RoomType = host === 'living' ? 'living' : (allowed.includes('dining') ? 'dining' : 'living')
      smartOptions.push({ type: 'robot', room: robotRoom, rules: [], requireRoomConstraint: true })

      for (const smart of shuffle(smartOptions, random).slice(0, tier === 2 ? 2 + random(2) : 2)) {
        add(smart)
      }
    } else {
      // 全房覆盖目标：优先 balcony / study / living / bedroom（且不能是 host）
      const fullCandidates = (['balcony', 'study', 'living', 'bedroom'] as RoomType[])
        .filter(room => allowed.includes(room) && room !== host)
      fullWifiRoom = pick(fullCandidates, random)
      // 顺带配 1 件智能设备提升联动感
      if (allowed.includes('kitchen') && random(2) === 0) {
        add({ type: 'smartFridge', room: 'kitchen', rules: [] })
      } else if (host !== 'living' && random(2) === 0) {
        add({ type: 'smartTv', room: 'living', rules: [] })
      } else {
        add({ type: 'smartLamp', room: 'bedroom', rules: [], requireRoomConstraint: true })
      }
    }
  }

  // 为其他房间补充生活家具，保证成套感与 29 种全覆盖
  const hasWindowIn = (room: RoomType) => fixedWindows.some(({ edge }) =>
    sides(level, edge).some(cell => cell >= 0 && plan.roomTypes[cell] === room))

  for (const room of extraRooms) {
    if (specs.length >= targetTotal) break
    const pool = shuffle(roomFurniturePool[room as Exclude<RoomType, 'hall'>], random)
    for (const type of pool) {
      if (specs.length >= targetTotal) break
      if (usedTypes.has(type)) continue
      // 避免厨房同时放 fridge 与 smartFridge，客厅同时放 tvStand 与 smartTv
      if (type === 'fridge' && usedTypes.has('smartFridge')) continue
      if (type === 'tvStand' && usedTypes.has('smartTv')) continue
      const rules: FurnitureSpec['rules'] = []
      let direction: Direction | undefined
      if (theme === 'living' || tier === 2) {
        if ((type === 'sofa' || type === 'tvStand' || type === 'stove' || type === 'wardrobe' || type === 'bookcase') && random(3) === 0) {
          rules.push('wall')
        } else if ((type === 'sink' || type === 'desk') && hasWindowIn(room) && random(2) === 0) {
          rules.push('window')
          if (type === 'desk' && random(2) === 0) {
            // 若书房固定窗位于某个方向外墙，则推导匹配朝向
            const win = fixedWindows.find(({ edge }) => sides(level, edge).some(c => c >= 0 && plan.roomTypes[c] === 'study'))
            if (win) {
              const inner = sides(level, win.edge).find(c => c >= 0 && plan.roomTypes[c] === 'study')
              if (inner !== undefined) {
                const p = point(level.width, inner)
                const outDir = delta.findIndex((_, d) => edgeAt(p, d) === win.edge)
                if (outDir >= 0) {
                  rules.push('direction')
                  direction = turn(directions[outDir], 2)
                }
              }
            }
          }
        }
      }
      add({ type, room, rules, direction })
      break
    }
  }

  // 视线隐私或穿堂煞主题时，允许玩家使用高柜装饰柜作屏风
  if ((theme === 'privacy' || (theme === 'fengshui' && tier === 2)) && !usedTypes.has('displayCabinet') && random(2) === 0) {
    add({ type: 'displayCabinet', room: 'living', rules: [] })
  }

  return { specs, routerRooms, noRouterRooms, fullWifiRoom, minRouters, maxRouters }
}

function roomComponentCountOf(level: Level, roomTypes: (RoomType | null)[], target: RoomType, bearing: Set<Edge>): number {
  const seen = new Uint8Array(roomTypes.length)
  let count = 0
  for (let start = 0; start < roomTypes.length; start++) {
    if (roomTypes[start] !== target || seen[start]) continue
    count++
    seen[start] = 1
    const queue = [start]
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i]
      const p = point(level.width, current)
      for (let dir = 0; dir < 4; dir++) {
        const next = index(level, p.x + delta[dir].x, p.y + delta[dir].y)
        if (next < 0 || seen[next] || roomTypes[next] !== target || bearing.has(edgeAt(p, dir))) continue
        seen[next] = 1
        queue.push(next)
      }
    }
  }
  return count
}

function perturbLayout(
  level: Level,
  allEdges: Edge[],
  base: (RoomType | null)[],
  minAreas: Map<RoomType, number>,
  anchored: Set<number>,
  separations: RoutePair[],
  expectedByType: Map<RoomType, number>,
  random: Pick,
): (RoomType | null)[] | undefined {
  const bearing = new Set(level.bearing)
  const sepSet = new Set(separations.flatMap(([a, b]) => [`${a}:${b}`, `${b}:${a}`]))
  const current = [...base]
  const counts = new Map<RoomType, number>()
  for (const room of current) {
    if (room) counts.set(room, (counts.get(room) ?? 0) + 1)
  }
  const steps = 1 + random(3) // 1–3 格真实边界微调

  for (let step = 0; step < steps; step++) {
    const edits: { cell: number; to: RoomType }[] = []
    for (const edge of allEdges) {
      if (bearing.has(edge)) continue
      const [a, b] = sides(level, edge)
      if (a < 0 || b < 0) continue
      const ra = current[a]
      const rb = current[b]
      if (!ra || !rb || ra === rb || ra === 'balcony' || rb === 'balcony') continue
      if (!anchored.has(a)) edits.push({ cell: a, to: rb })
      if (!anchored.has(b)) edits.push({ cell: b, to: ra })
    }
    if (!edits.length) break
    let applied = false
    for (const edit of shuffle(edits, random).slice(0, 8)) {
      const from = current[edit.cell]!
      // 检查源房间移出该格后是否仍满足面积下限
      const fromMin = minAreas.get(from) ?? 2
      const fromCount = counts.get(from) ?? 0
      if (fromCount - 1 < fromMin) continue
      // 检查目标房间移入该格后是否破坏任何隔离对
      const p = point(level.width, edit.cell)
      const violatesSep = delta.some(d => {
        const ni = index(level, p.x + d.x, p.y + d.y)
        const nr = ni >= 0 ? current[ni] : null
        return nr !== null && sepSet.has(`${edit.to}:${nr}`)
      })
      if (violatesSep) continue

      current[edit.cell] = edit.to
      if (roomComponentCountOf(level, current, from, bearing) === expectedByType.get(from) &&
          roomComponentCountOf(level, current, edit.to, bearing) === expectedByType.get(edit.to)) {
        counts.set(from, fromCount - 1)
        counts.set(edit.to, (counts.get(edit.to) ?? 0) + 1)
        applied = true
        break
      }
      current[edit.cell] = from
    }
    if (!applied) break
  }
  return current
}

export function generateDailyV6(
  date: string,
  seed: string,
  size: number | undefined,
  attempt: number,
  random: Pick,
  signature: (board: Board) => string,
  fixedTier?: number,
): Daily | undefined {
  const tier = fixedTier ?? random(3)
  const width = size ?? 8 + random(5)
  const height = size ?? 8 + random(5)
  const plan = generateV6Blueprint(width, height, tier, random)
  if (!plan) return

  const { roomTypes } = plan
  const usable = roomTypes.map(Boolean)
  const allowed = [...new Set(roomTypes.filter((type): type is RoomType => type !== null))]

  // 主题选择
  let theme: Theme = 'base'
  if (tier === 1) {
    theme = pick(['living', 'living', 'fengshui', 'privacy', 'wifi-cross'] as const, random)
  } else if (tier === 2) {
    theme = pick(['fengshui', 'privacy', 'wifi-cross', 'wifi-full'] as const, random)
  }

  // 承重墙启用（标准/进阶按概率启用 1 段 2–3 格承重剪力墙）
  const bearing: Edge[] = tier > 0 && plan.bearingCandidates.length && random(3) !== 0
    ? pick(plan.bearingCandidates, random)
    : []

  const level: Level = {
    ...versions,
    generatorVersion: '6',
    seed,
    date,
    id: `daily-${date}-6`,
    title: '每日建筑委托',
    brief: '',
    tip: '',
    difficulty: (['入门', '标准', '进阶'] as const)[tier],
    width,
    height,
    usable,
    entrance: 'H:0:0',
    bearing,
    fixed: [],
    roomTypes: allowed,
    openingTypes: [],
    furnitureTypes: [],
    constraints: [],
    // 0% 预填空白建筑壳体开局（与教学关 v3 对齐）
    initial: blank(roomTypes.length),
  }

  // 1. 固定主入口（位于 hall 外墙）
  const comps = roomComponents(level, roomTypes)
  const hallComp = comps.find(comp => comp.type === 'hall')
  if (!hallComp) return
  const hallExteriors = exteriorEdgesOf(level, roomTypes, hallComp.cells)
  if (!hallExteriors.length) return
  level.entrance = pick(hallExteriors, random)
  level.fixed.push({
    edge: level.entrance,
    kind: 'swing',
    side: sides(level, level.entrance)[0] === -1 ? 1 : 0,
    hinge: 0,
  })

  // 2. 固定外窗与可选玩家自建外窗
  const courtyardSet = new Set(plan.courtyardEdges)
  const litComps = comps.filter(comp => daylightRooms.has(comp.type))
  // 筛选参与采光约束的房间类型（必含 living、bedroom，其余采光房全含或含主要房）
  const playerWindowCandidate = tier > 0 && litComps.length >= 3 && !plan.twoBedrooms && random(3) === 0
    ? pick(litComps.filter(comp => comp.type !== 'bedroom'), random)
    : undefined
  const needWindowRoom = playerWindowCandidate?.type

  for (const comp of litComps) {
    if (playerWindowCandidate && comp === playerWindowCandidate) continue
    const ext = exteriorEdgesOf(level, roomTypes, comp.cells).filter(edge => edge !== level.entrance)
    if (!ext.length) return
    // 内庭天井原型优先将固定窗落在天井内墙上
    const courtExt = ext.filter(edge => courtyardSet.has(edge))
    const chosen = courtExt.length && random(3) !== 0 ? pick(courtExt, random) : pick(ext, random)
    level.fixed.push({ kind: 'window', edge: chosen })
  }

  // 3. 功能房面积与采光约束（移除走廊 hall 的面积下限！）
  const minAreas = new Map<RoomType, number>()
  const bedComps = comps.filter(comp => comp.type === 'bedroom').sort((a, b) => a.cells.length - b.cells.length)
  let totalMinArea = 0

  if (bedComps.length === 2) {
    const mins = bedComps.map(comp => {
      const slack = Math.min(3 - tier, Math.max(0, comp.cells.length - floorMinByRoom.bedroom))
      return comp.cells.length - slack
    })
    totalMinArea += mins[0] + mins[1]
    minAreas.set('bedroom', mins[0] + mins[1])
    level.constraints.push({
      kind: 'slots',
      type: 'bedroom',
      slots: [
        [{ kind: 'area', min: mins[0] }, { kind: 'window' }],
        [{ kind: 'area', min: mins[1] }, { kind: 'window' }],
      ],
      label: `两间卧室分别至少 ${mins[0]} 格和 ${mins[1]} 格，各有外窗`,
    })
  }

  for (const type of allowed) {
    if (type === 'hall') continue
    if (type === 'bedroom' && bedComps.length === 2) continue
    const comp = comps.find(item => item.type === type)!
    const floorMin = floorMinByRoom[type]
    const slack = Math.min(3 - tier, Math.max(0, comp.cells.length - floorMin))
    const min = comp.cells.length - slack
    minAreas.set(type, min)
    totalMinArea += min
    const daylight = daylightRooms.has(type)
    level.constraints.push({
      kind: 'slots',
      type,
      slots: [[{ kind: 'area', min }, ...(daylight ? [{ kind: 'window' } as const] : [])]],
      label: `${rooms[type]}至少 ${min} 格${daylight ? '，且有外窗' : ''}`,
    })
  }

  // 4. 动线连通、门型与隔离/共用墙关系
  const openingToolSet = new Set<Opening['kind']>()
  if (needWindowRoom) {
    openingToolSet.add('window')
    level.constraints.push({
      kind: 'opening',
      type: 'window',
      min: 1,
      exterior: true,
      player: true,
      label: '新增至少一扇外窗',
    })
  }

  let hasSliding = false
  const allEdges = [...edgesOf(level)]
  const resolvedRoutes: { a: RoomType; b: RoomType; mode: RouteMode }[] = []
  for (const [a, b] of plan.routes) {
    const wallEdges = sharedWallsBetween(level, allEdges, roomTypes, a, b)
    const canSlide = slidingOptions(level, roomTypes, wallEdges, a, b).length > 0
    let mode: RouteMode = 'open'
    if (a === 'balcony' || b === 'balcony') {
      mode = tier > 0 && canSlide && random(2) === 0 ? 'sliding' : 'swing'
    } else if (a === 'bath' || b === 'bath') {
      mode = 'swing'
    } else if (tier > 0 && (a === 'bedroom' || b === 'bedroom')) {
      mode = canSlide && (!hasSliding || random(2) === 0) ? 'sliding' : 'swing'
    } else if (tier > 0 && canSlide && !hasSliding && random(3) === 0) {
      mode = 'sliding'
    }
    if (mode === 'swing') openingToolSet.add('swing')
    if (mode === 'sliding') { openingToolSet.add('sliding'); hasSliding = true }
    resolvedRoutes.push({ a, b, mode })
    const relationText = mode === 'sliding' ? '以拉门相通' : mode === 'swing' ? '以推门相通' : '开放相通'
    level.constraints.push({
      kind: 'relation',
      types: [a, b],
      mode: mode === 'open' ? 'open' : 'door',
      label: `${rooms[a]}与${rooms[b]}${relationText}`,
    })
  }

  if (hasSliding) {
    level.constraints.push({
      kind: 'opening',
      type: 'sliding',
      min: 1,
      player: true,
      label: '新增至少一扇拉门',
    })
  }

  // 干湿/油烟隔离（最多挑 2 条最有辨识度的隔离约束）
  const activeSeparations = shuffle(plan.separations, random).slice(0, tier === 0 ? 1 : 2)
  for (const [a, b] of activeSeparations) {
    level.constraints.push({
      kind: 'relation',
      types: [a, b],
      mode: 'separate',
      label: `${rooms[a]}与${rooms[b]}不相邻`,
    })
  }

  // 跨墙 Wi-Fi 或进阶结构时，按概率加入 1 条共用实墙约束
  if ((theme === 'wifi-cross' || theme === 'living') && plan.sharedWalls.length && random(2) === 0) {
    const [a, b] = pick(plan.sharedWalls, random)
    level.constraints.push({
      kind: 'relation',
      types: [a, b],
      mode: 'wall',
      label: `${rooms[a]}与${rooms[b]}有共用实墙`,
    })
  }

  level.openingTypes = [...openingToolSet]

  // 5. 家具与专题机制包
  const { specs, routerRooms, noRouterRooms, fullWifiRoom, minRouters, maxRouters } =
    buildFurnitureSpecs(plan, allowed, tier, theme, level.fixed, level, random)

  const furnitureTypeSet = new Set<string>(specs.map(spec => spec.type))
  if (minRouters > 0) furnitureTypeSet.add('router')
  level.furnitureTypes = [...furnitureTypeSet]

  for (const spec of specs) {
    level.constraints.push({
      kind: 'furniture',
      type: spec.type,
      min: 1,
      ...(spec.requireRoomConstraint && { room: spec.room }),
      label: `${spec.requireRoomConstraint ? rooms[spec.room] + '内的' : ''}${catalog[spec.type].name}至少 1 件`,
    })
    for (const rule of spec.rules) {
      const label = {
        wall: `${catalog[spec.type].name}背面全段靠实墙`,
        window: `${catalog[spec.type].name}背面临窗`,
        headWall: '床头全段贴实墙',
        headNoWindow: '床头避开窗洞',
        footNoDoor: '床尾轴线避开门洞',
        privacy: `从主入口不可直视${catalog[spec.type].name}`,
        direction: `${catalog[spec.type].name}正面朝${spec.direction ? directionNames[spec.direction] : '南'}`,
      }[rule]
      level.constraints.push({
        kind: 'furnitureRule',
        type: spec.type,
        rule,
        label,
        ...(rule === 'direction' && spec.direction ? { direction: spec.direction } : {}),
      })
    }
  }

  if (minRouters > 0) {
    const host = routerRooms[0]
    level.constraints.push({
      kind: 'furniture',
      type: 'router',
      min: minRouters,
      room: host,
      label: `${rooms[host]}内至少有 ${minRouters} 台路由器`,
    })
    for (const room of noRouterRooms) {
      level.constraints.push({
        kind: 'roomRule',
        type: room,
        predicates: [{ kind: 'noRouter' }],
        label: `${rooms[room]}内禁止放路由器`,
      })
    }
    if (fullWifiRoom) {
      level.constraints.push({
        kind: 'roomRule',
        type: fullWifiRoom,
        predicates: [{ kind: 'wifi' }],
        label: `${rooms[fullWifiRoom]}全格覆盖 Wi-Fi`,
      })
    }
  }

  // 进阶风水有概率启用穿堂煞（门窗中心轴不可无遮挡对冲），稍后通过预验证确认可解
  const wantNoFacing = theme === 'fengshui' && tier === 2 && random(2) === 0
  if (wantNoFacing) {
    level.constraints.push({ kind: 'noFacing', label: '门窗中心轴不可无遮挡对冲' })
    if (!level.furnitureTypes.includes('displayCabinet')) level.furnitureTypes.push('displayCabinet')
  }

  const copy = describeLevel(plan, theme, tier, Boolean(needWindowRoom), bearing.length > 0)
  level.brief = copy.brief
  level.tip = copy.tip

  // 6. 多分区见证采样与权威判定器复验
  const anchored = new Set<number>(level.fixed.flatMap(({ edge }) => sides(level, edge)).filter(c => c >= 0))
  const target = [4, 3, 2][tier]
  const witnesses: Board[] = []
  const layouts = new Set<string>()
  const expectedByType = new Map<RoomType, number>()
  for (const comp of comps) expectedByType.set(comp.type, (expectedByType.get(comp.type) ?? 0) + 1)

  const solveForLayout = (candidateRooms: (RoomType | null)[]): Board | undefined => {
    const board = blank(roomTypes.length)
    board.roomTypes = candidateRooms
    if (!solveOpenings(level, allEdges, board, resolvedRoutes, needWindowRoom, random)) return
    if (specs.length && !placeFurnitureBacktrack(level, board, specs, random)) return
    if (minRouters > 0 && !placeRouters(level, board, routerRooms, minRouters, maxRouters, fullWifiRoom, random)) return
    if (validate(level, board).complete) return board
    if ((wantNoFacing || theme === 'privacy') && level.furnitureTypes.includes('displayCabinet')) {
      if (tryAddScreenCabinet(level, board, random)) return board
    }
    return undefined
  }

  for (let pass = 0; pass < 28 && witnesses.length < target; pass++) {
    // 若连续 5 次尝试连 1 份见证都无法解出，立即早停切入下一个候选以保持毫秒级速度
    if (pass === 5 && witnesses.length === 0) return
    const candidateRooms = pass < 2 && witnesses.length === 0
      ? [...roomTypes]
      : perturbLayout(level, allEdges, roomTypes, minAreas, anchored, activeSeparations, expectedByType, random)
    if (!candidateRooms) continue
    const layoutKey = candidateRooms.join(',')
    if (layouts.has(layoutKey)) continue
    const solved = solveForLayout(candidateRooms)
    if (!solved) continue
    layouts.add(layoutKey)
    witnesses.push(solved)
  }

  if (witnesses.length < target) return

  const groups = ['邻接', '建筑边界']
  if (level.furnitureTypes.length) groups.push('家具')
  if (bearing.length || needWindowRoom) groups.push('结构开口')
  if (theme === 'fengshui') groups.push('风水')
  if (theme === 'privacy') groups.push('视线')
  if (theme === 'wifi-cross' || theme === 'wifi-full') groups.push('Wi-Fi')

  const usableCount = usable.filter(Boolean).length
  const spare = 1 - totalMinArea / usableCount

  return {
    level,
    witnesses,
    quality: {
      spare,
      groups,
      witnessKeys: witnesses.map(signature),
      attempts: attempt + 1,
      outline: plan.name,
    },
  }
}
