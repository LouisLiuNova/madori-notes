import { delta, edgeAt, point, rotate } from '../domain/geometry.ts'
import { directions } from '../domain/model.ts'
import type { Direction, Edge, Point, RoomType } from '../domain/model.ts'
import type { Pick } from './residential-plan.ts'

export const outlineKinds = [
  '双翼错台',
  '侧翼退台',
  '偏置边廊',
  '折角串联',
  '内庭天井',
  'U形围合',
  'T形放射',
  'Z形错阶',
  '外挑阳台',
] as const

export type OutlineKind = typeof outlineKinds[number]
export type RoutePair = [RoomType, RoomType]

export interface BlueprintPlan {
  name: OutlineKind
  width: number
  height: number
  roomTypes: (RoomType | null)[]
  routes: RoutePair[]
  separations: RoutePair[]
  sharedWalls: RoutePair[]
  bearingCandidates: Edge[][]
  courtyardEdges: Edge[]
  twoBedrooms: boolean
}

interface DraftPlan {
  name: OutlineKind
  w: number
  h: number
  cells: (RoomType | null)[]
  routes: RoutePair[]
  courtyard?: Point[]
  twoBedrooms?: boolean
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

export function hasTwoCellSetbackMask(mask: boolean[], width: number): boolean {
  const xs: number[] = []
  const ys: number[] = []
  mask.forEach((used, cell) => {
    if (!used) return
    xs.push(cell % width)
    ys.push(Math.floor(cell / width))
  })
  if (!xs.length) return false
  const left = Math.min(...xs)
  const right = Math.max(...xs)
  const top = Math.min(...ys)
  const bottom = Math.max(...ys)
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const start = y * width + x
      if (!mask[start] && !mask[start + 1] && !mask[start + width] && !mask[start + width + 1]) return true
    }
  }
  return false
}

function paint(cells: (RoomType | null)[], w: number, room: RoomType | null, left: number, right: number, top: number, bottom: number) {
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      cells[y * w + x] = room
    }
  }
}

function addBalconyTo(cells: (RoomType | null)[], w: number, h: number, random: Pick): { added: boolean; rooms: RoomType[] } {
  const at = ({ x, y }: Point) => x >= 0 && x < w && y >= 0 && y < h ? y * w + x : -1
  const options: { deck: number[]; rooms: RoomType[] }[] = []
  cells.forEach((room, cell) => {
    if (room !== 'living' && room !== 'bedroom') return
    const start = point(w, cell)
    for (const outward of delta) {
      const horizontal = outward.x === 0
      const terrace: number[] = []
      const attached = new Set<RoomType>()
      for (let length = 0; length < 6; length++) {
        const x = start.x + (horizontal ? length : 0)
        const y = start.y + (horizontal ? 0 : length)
        const wall = at({ x, y })
        const host = cells[wall]
        if (host !== 'living' && host !== 'bedroom') break
        const strip = [1, 2].map(depth => ({ x: x + outward.x * depth, y: y + outward.y * depth }))
        if (strip.some(tile => {
          const i = at(tile)
          if (i < 0 || cells[i] !== null) return true
          return delta.some(step => {
            const neighbor = at({ x: tile.x + step.x, y: tile.y + step.y })
            return neighbor >= 0 && neighbor !== wall && cells[neighbor] !== null
          })
        })) break
        attached.add(host)
        terrace.push(...strip.map(at))
        if (length >= 1 && attached.has('living')) {
          options.push({ deck: [...terrace], rooms: [...attached] })
        }
      }
    }
  })
  if (!options.length) return { added: false, rooms: [] }
  // 优先偏好同时贴着客厅和卧室的长阳台（若存在），增强客卧双开间共享露台的多样性。
  const shared = options.filter(option => option.rooms.length > 1)
  const chosen = shared.length && random(2) === 0 ? pick(shared, random) : pick(options, random)
  for (const cell of chosen.deck) cells[cell] = 'balcony'
  return { added: true, rooms: chosen.rooms }
}

function buildDoubleWing(w: number, h: number, tier: number, random: Pick): DraftPlan | undefined {
  const hallWidth = 2 + random(Math.min(2, Math.max(1, w - 7)))
  const hallSpan = w - hallWidth - 6
  if (hallSpan < 0) return
  const hallStart = 3 + random(hallSpan + 1)
  const hallEnd = hallStart + hallWidth
  const cells = Array<RoomType | null>(w * h).fill(null)
  const hallTop = random(3) === 0 ? 1 : 0
  const hallBottom = h - (hallTop === 0 && random(3) === 0 ? 1 : 0)
  paint(cells, w, 'hall', hallStart, hallEnd, hallTop, hallBottom)

  const twoBedrooms = tier > 0 && w >= 9 && h >= 9 && random(4) === 0
  const extras = shuffle(['kitchen', 'bath', 'dining', 'study'] as const, random)
  const leftRooms: RoomType[] = twoBedrooms ? ['bedroom', extras[0]] : ['living', extras[0]]
  const rightRooms: RoomType[] = twoBedrooms ? ['living', 'bedroom'] : ['bedroom', extras[1]]
  if (random(2) === 0) {
    leftRooms.reverse()
    rightRooms.reverse()
  }
  const sidesRooms = random(2) === 0 ? [leftRooms, rightRooms] : [rightRooms, leftRooms]
  const routes: RoutePair[] = []

  for (let side = 0; side < 2; side++) {
    const capacity = side === 0 ? hallStart : w - hallEnd
    const split = 3 + random(Math.max(1, h - 5))
    const bands: [number, number][] = [[0, split], [split, h]]
    for (let b = 0; b < 2; b++) {
      const room = sidesRooms[side][b]
      const [start, end] = bands[b]
      const minW = room === 'bedroom' || room === 'living' ? 3 : 2
      const minH = room === 'bedroom' ? 3 : 2
      if (capacity < minW || end - start < minH) return
      const depth = minW + random(capacity - minW + 1)
      const top = start + random(Math.min(2, end - start - minH) + 1)
      const bottom = end - random(Math.min(2, end - top - minH) + 1)
      if (side === 0) paint(cells, w, room, hallStart - depth, hallStart, top, bottom)
      else paint(cells, w, room, hallEnd, hallEnd + depth, top, bottom)
      routes.push(['hall', room])
    }
  }
  return { name: '双翼错台', w, h, cells, routes, twoBedrooms }
}

function buildSingleWing(w: number, h: number, random: Pick): DraftPlan | undefined {
  const hallWidth = 2 + random(Math.min(2, Math.max(1, w - 7)))
  const hallSpan = w - hallWidth - 6
  if (hallSpan < 0) return
  const hallStart = 3 + random(hallSpan + 1)
  const hallEnd = hallStart + hallWidth
  const cells = Array<RoomType | null>(w * h).fill(null)
  paint(cells, w, 'hall', hallStart, hallEnd, 0, h)

  const singleSide = random(2)
  const third = pick(['kitchen', 'bath', 'dining', 'study'] as const, random)
  const pair = shuffle(['bedroom', third] as RoomType[], random)
  const routes: RoutePair[] = []
  for (let side = 0; side < 2; side++) {
    const capacity = side === 0 ? hallStart : w - hallEnd
    if (side === singleSide) {
      const depth = 3 + random(Math.max(1, capacity - 2))
      const top = random(Math.min(3, h - 4) + 1)
      const bottom = h - random(Math.min(3, h - top - 4) + 1)
      if (side === 0) paint(cells, w, 'living', hallStart - depth, hallStart, top, bottom)
      else paint(cells, w, 'living', hallEnd, hallEnd + depth, top, bottom)
      routes.push(['hall', 'living'])
    } else {
      const split = 3 + random(Math.max(1, h - 5))
      const bands: [number, number][] = [[0, split], [split, h]]
      for (let b = 0; b < 2; b++) {
        const room = pair[b]
        const [start, end] = bands[b]
        const minW = room === 'bedroom' ? 3 : 2
        const minH = room === 'bedroom' ? 3 : 2
        if (capacity < minW || end - start < minH) return
        const depth = minW + random(capacity - minW + 1)
        const top = start + random(Math.min(2, end - start - minH) + 1)
        const bottom = end - random(Math.min(2, end - top - minH) + 1)
        if (side === 0) paint(cells, w, room, hallStart - depth, hallStart, top, bottom)
        else paint(cells, w, room, hallEnd, hallEnd + depth, top, bottom)
        routes.push(['hall', room])
      }
    }
  }
  return { name: '侧翼退台', w, h, cells, routes }
}

function buildSideCorridor(w: number, h: number, tier: number, random: Pick): DraftPlan | undefined {
  // 日式片廊下型：走廊贴左侧边缘，左上角空出至少 2×2 退台，右侧展开 3–4 间房。
  const hallW = 2
  const cutH = 2 + random(Math.min(2, Math.max(1, h - 5)))
  const bodyW = w - hallW
  if (bodyW < 6) return
  const cells = Array<RoomType | null>(w * h).fill(null)
  const hallEndY = h - (random(3) === 0 && h - cutH >= 5 ? 1 : 0)
  paint(cells, w, 'hall', 0, hallW, cutH, hallEndY)

  const splitY = Math.max(3, Math.min(h - 3, cutH + 1 + random(Math.max(1, h - cutH - 3))))
  const topSplitX = hallW + 3 + random(Math.max(1, bodyW - 5))
  const botSplitX = hallW + 3 + random(Math.max(1, bodyW - 5))
  const extras = shuffle(['kitchen', 'study', 'dining', 'bath'] as const, random)
  const twoBedrooms = tier > 0 && w >= 10 && h >= 9 && random(4) === 0
  const routes: RoutePair[] = []

  // 上排：靠近左侧（邻走廊或客厅）和远端两间
  const topLeft: RoomType = 'living'
  const topRight: RoomType = twoBedrooms ? 'bedroom' : extras[0]
  const botLeft: RoomType = twoBedrooms ? extras[0] : 'bedroom'
  const botRight: RoomType = twoBedrooms ? 'bedroom' : extras[1]

  const topTrim = random(2)
  const rightTrim = random(2)
  paint(cells, w, topLeft, hallW, topSplitX, topTrim, splitY)
  paint(cells, w, topRight, topSplitX, w - rightTrim, 0, splitY)
  paint(cells, w, botLeft, hallW, botSplitX, splitY, h)
  paint(cells, w, botRight, botSplitX, w, splitY, h - (random(3) === 0 && h - splitY >= 4 ? 1 : 0))

  routes.push(['hall', topLeft], ['hall', botLeft], [topLeft, topRight], [botLeft, botRight])
  if (twoBedrooms && topRight === 'bedroom' && botRight === 'bedroom') {
    // 防止两间卧室在右侧上下相碰合并：若双卧则改为对角放卧室。
    return undefined
  }
  return { name: '偏置边廊', w, h, cells, routes }
}

function buildLSeries(w: number, h: number, random: Pick): DraftPlan | undefined {
  // L 形折角串联：右上挖空 >= 2×2 退台；上方厨房 -> 餐厅夹心 -> 下方客厅 -> 侧翼卧室，天然油烟隔离。
  const cutW = 2 + random(Math.min(3, Math.max(1, w - 5)))
  const cutH = 2 + random(Math.min(2, Math.max(1, h - 6)))
  const armW = w - cutW
  if (armW < 4) return
  const lowY = cutH + 2 + random(Math.max(1, h - cutH - 5))
  if (h - lowY < 3) return
  const hallW = 2
  const bedW = 3 + random(Math.min(2, Math.max(1, w - hallW - 5)))
  const bedX = w - bedW
  if (bedX - hallW < 3) return

  const cells = Array<RoomType | null>(w * h).fill(null)
  paint(cells, w, 'kitchen', 0, armW, 0, cutH)
  paint(cells, w, 'dining', 0, Math.min(armW, bedX), cutH, lowY)
  paint(cells, w, 'hall', 0, hallW, lowY, h)
  paint(cells, w, 'living', hallW, bedX, lowY, h)

  const rightSpan = h - cutH
  const routes: RoutePair[] = [['hall', 'living'], ['living', 'dining'], ['dining', 'kitchen'], ['living', 'bedroom']]
  if (rightSpan >= 5 && random(2) === 0) {
    const bedBottom = cutH + 3 + random(Math.max(1, rightSpan - 4))
    const lowerRight = pick(['study', 'bath'] as const, random)
    paint(cells, w, 'bedroom', bedX, w, cutH, bedBottom)
    paint(cells, w, lowerRight, bedX, w, bedBottom, h)
    routes.push(['living', lowerRight])
  } else {
    const trim = random(Math.min(2, Math.max(1, rightSpan - 3)))
    paint(cells, w, 'bedroom', bedX, w, cutH, h - trim)
  }
  return { name: '折角串联', w, h, cells, routes }
}

function buildCourtyard(w: number, h: number, random: Pick): DraftPlan | undefined {
  // 内庭天井（町屋）：中央挖 2×2 室外天井，3–4 间采光房环绕天井。
  const cx = 3 + random(Math.max(1, w - 7))
  const cy = 2 + random(Math.max(1, h - 6))
  if (w - (cx + 2) < 3 || h - (cy + 2) < 3) return
  const cells = Array<RoomType | null>(w * h).fill(null)

  const upperLeft: RoomType = 'living'
  const rightWing: RoomType = 'bedroom'
  const lowerRight = pick(['study', 'kitchen', 'dining'] as const, random)
  const lowerLeft = pick(['bath', 'study', 'kitchen'] as const, random)
  const distinctLeft = lowerLeft === lowerRight ? 'bath' : lowerLeft

  // 左翼 + 上沿 L 形客厅环抱天井西北角
  paint(cells, w, upperLeft, 0, cx + 2, 0, cy)
  paint(cells, w, upperLeft, 0, cx, cy, cy + 2)
  // 右翼卧室贴天井东侧并向下多延 1 格，与底部走廊共享实边（可装拉门/推门）
  const bedBottom = Math.min(h - 2, cy + 3)
  paint(cells, w, rightWing, cx + 2, w, 0, bedBottom)
  // 底部走廊从南缘深入，横跨天井下方并直抵东翼卧室左侧
  const hallLeft = Math.max(2, cx - 1)
  const hallRight = Math.min(w - 3, cx + 2)
  if (hallRight - hallLeft < 2) return
  paint(cells, w, 'hall', hallLeft, hallRight, cy + 2, h)
  const routes: RoutePair[] = [['hall', upperLeft], ['hall', rightWing], ['hall', lowerRight]]
  if (hallLeft >= 2) {
    paint(cells, w, distinctLeft, 0, hallLeft, cy + 2, h - random(2))
    routes.push(['hall', distinctLeft])
  }
  paint(cells, w, lowerRight, hallRight, w, bedBottom, h)

  // 天井 2×2 保持室外空缺
  const courtyard: Point[] = []
  for (let y = cy; y < cy + 2; y++) {
    for (let x = cx; x < cx + 2; x++) {
      cells[y * w + x] = null
      courtyard.push({ x, y })
    }
  }
  // 可选把左下外角轻度内缩，增强外轮廓多样性
  if (random(2) === 0 && h - (cy + 2) >= 4) paint(cells, w, null, 0, 2, h - 1, h)

  return { name: '内庭天井', w, h, cells, routes, courtyard }
}

function buildUCourt(w: number, h: number, tier: number, random: Pick): DraftPlan | undefined {
  // U 形围合：顶部中段向内深凹室外院，两翼前探形成三面采光围合。
  const courtW = 2 + random(Math.min(2, Math.max(1, w - 7)))
  const courtX = 3 + random(Math.max(1, w - courtW - 5))
  const courtH = 2 + random(Math.min(3, Math.max(1, h - 5)))
  const rightStart = courtX + courtW
  if (w - rightStart < 3 || h - courtH < 3) return

  const cells = Array<RoomType | null>(w * h).fill(null)
  const twoBedrooms = tier > 0 && w >= 9 && h >= 9 && random(4) === 0
  const extras = shuffle(['kitchen', 'study', 'dining', 'bath'] as const, random)

  // 中央底部走廊正对凹院
  paint(cells, w, 'hall', courtX, rightStart, courtH, h)
  const routes: RoutePair[] = []

  // 左探翼：如果高 >= 6 可上下拆 2 间，否则整翼
  const leftSplit = h >= 6 && random(2) === 0 ? Math.max(3, courtH + 1) : h
  const leftTop: RoomType = 'bedroom'
  paint(cells, w, leftTop, 0, courtX, 0, leftSplit)
  if (leftSplit < h && h - leftSplit >= 2) {
    const leftBot: RoomType = twoBedrooms ? extras[0] : 'bath'
    paint(cells, w, leftBot, 0, courtX, leftSplit, h)
    routes.push(['hall', leftTop], ['hall', leftBot])
  } else {
    routes.push(['hall', leftTop])
  }

  // 右探翼：上段与下段
  const rightSplit = h >= 6 && random(2) === 0 ? Math.max(2, courtH + 1) : h
  const rightTop: RoomType = twoBedrooms ? 'bedroom' : extras[0]
  if (rightSplit < h && h - rightSplit >= 3) {
    paint(cells, w, rightTop, rightStart, w, 0, rightSplit)
    paint(cells, w, 'living', rightStart, w, rightSplit, h)
    routes.push(['hall', rightTop], ['hall', 'living'])
  } else {
    paint(cells, w, 'living', rightStart, w, 0, h)
    routes.push(['hall', 'living'])
    if (leftSplit === h) {
      // 确保至少有 4 种房间（含走廊）
      const extraY = Math.max(3, courtH + 1)
      if (h - extraY < 2) return
      paint(cells, w, extras[0], 0, courtX, extraY, h)
      routes.push(['hall', extras[0]])
    }
  }
  return { name: 'U形围合', w, h, cells, routes, twoBedrooms: twoBedrooms && rightTop === 'bedroom' && rightSplit < h && h - rightSplit >= 3 }
}

function buildTHub(w: number, h: number, random: Pick): DraftPlan | undefined {
  // T 形放射：底部双角退台（各至少 2×2），玄关中柄向上接入中枢客厅，向三翼辐射功能房。
  const cutH = 2 + random(Math.min(2, Math.max(1, h - 5)))
  const topH = h - cutH
  if (topH < 5) return
  const maxCut = Math.max(2, Math.floor((w - 3) / 2))
  const leftCut = 2 + random(Math.min(2, maxCut - 1))
  const rightCut = 2 + random(Math.min(2, maxCut - 1))
  const stemStart = leftCut
  const stemEnd = w - rightCut
  if (stemEnd - stemStart < 3) return

  const cells = Array<RoomType | null>(w * h).fill(null)
  const extras = shuffle(['kitchen', 'study', 'dining', 'bath'] as const, random)
  const routes: RoutePair[] = []

  // 下柄：玄关走廊
  paint(cells, w, 'hall', stemStart, stemEnd, topH, h)

  if (w >= 9 && random(2) === 0) {
    // 宽幅三翼放射：左翼卧室、中枢客厅、右翼厨/书/卫
    const leftW = 3 + random(Math.min(2, Math.max(1, stemStart)))
    const rightW = 3 + random(Math.min(2, Math.max(1, w - leftW - 5)))
    const midEnd = w - rightW
    if (midEnd - leftW < 3) return
    const leftSplit = topH >= 6 && random(2) === 0 ? 3 : topH
    paint(cells, w, 'bedroom', 0, leftW, 0, leftSplit)
    if (leftSplit < topH) {
      paint(cells, w, extras[1], 0, leftW, leftSplit, topH)
      routes.push(['living', extras[1]])
    }
    paint(cells, w, 'living', leftW, midEnd, 0, topH)
    const rightSplit = topH >= 6 && random(2) === 0 ? 3 : topH
    paint(cells, w, extras[0], midEnd, w, 0, rightSplit)
    if (rightSplit < topH) {
      paint(cells, w, extras[2], midEnd, w, rightSplit, topH)
      routes.push(['living', extras[2]])
    }
    routes.push(['hall', 'living'], ['living', 'bedroom'], ['living', extras[0]])
  } else {
    // 紧凑 T 形中枢（8×8+ 均完美）：左上卧室、左下辅助房、右上厨/书、右中大厅连下柄
    const leftW = Math.max(3, Math.floor(w / 2) - random(2))
    const bedH = 3 + random(Math.max(1, topH - 4))
    const topRightH = 2 + random(Math.max(1, topH - 4))
    paint(cells, w, 'bedroom', 0, leftW, 0, bedH)
    paint(cells, w, extras[1], 0, Math.max(2, stemStart), bedH, topH)
    paint(cells, w, extras[0], leftW, w, 0, topRightH)
    paint(cells, w, 'living', Math.max(2, stemStart), w, topRightH, topH)
    // 保证客厅横向包住走廊柄口，同时邻接 bedroom / extras[0] / extras[1]
    paint(cells, w, 'living', Math.min(stemStart, leftW), w, Math.max(topRightH, bedH - 1), topH)
    routes.push(['hall', 'living'], ['living', 'bedroom'], ['living', extras[0]], ['living', extras[1]])
  }
  return { name: 'T形放射', w, h, cells, routes }
}

function buildZStep(w: number, h: number, random: Pick): DraftPlan | undefined {
  // Z 形错阶：右上与左下对角双向退台，拉长空间纵深。
  const cutRight = 2 + random(Math.min(3, Math.max(1, w - 6)))
  const cutLeft = 2 + random(Math.min(3, Math.max(1, w - 6)))
  const topSpan = w - cutRight
  if (topSpan < 6) return
  const midY = 3 + random(Math.max(1, h - 6))
  if (h - midY < 4) return

  const hallW = 2
  const hallX = cutLeft
  if (hallX + hallW > w - 3 || hallX >= topSpan) return

  const cells = Array<RoomType | null>(w * h).fill(null)
  const extras = shuffle(['kitchen', 'study', 'dining', 'bath'] as const, random)
  const topSplitX = Math.max(3, Math.min(topSpan - 3, hallX + 1))
  const rightTop = extras[0]
  const botRight = extras[1]

  // 上翼：左上卧室 + 上右功能房（右上角空出 cutRight × midY 退台）
  paint(cells, w, 'bedroom', 0, topSplitX, 0, midY + 1)
  paint(cells, w, rightTop, topSplitX, topSpan, 0, midY)
  // 中轴转折走廊（左下角空出 cutLeft × (h - midY - 1) 退台）
  paint(cells, w, 'hall', hallX, hallX + hallW, midY + 1, h)
  // 走廊向北探出一格连接上翼两房
  const bridgeX = Math.min(topSplitX, hallX + hallW - 1)
  paint(cells, w, 'hall', bridgeX, Math.min(topSpan, bridgeX + 1), midY, midY + 1)
  // 下右翼：客厅 + 底部辅助房
  const rightStart = hallX + hallW
  const lowerSplit = midY + 2 + random(Math.max(1, h - midY - 4))
  if (lowerSplit - midY < 3 && h - lowerSplit >= 2) {
    paint(cells, w, 'living', Math.max(bridgeX + 1, rightStart), w, midY, lowerSplit + 1)
    paint(cells, w, botRight, rightStart, w, lowerSplit + 1, h)
  } else {
    paint(cells, w, 'living', Math.max(bridgeX + 1, rightStart), w, midY, Math.min(h - 2, midY + 3))
    paint(cells, w, botRight, rightStart, w, Math.min(h - 2, midY + 3), h)
  }

  const routes: RoutePair[] = [['hall', 'bedroom'], ['hall', rightTop], ['hall', 'living'], ['hall', botRight]]
  return { name: 'Z形错阶', w, h, cells, routes }
}

function buildBalconyPlan(w: number, h: number, tier: number, random: Pick): DraftPlan | undefined {
  // 留出 2 格深外挑露台区：尺寸 >= 10 时在压缩室内画幅生成多样原型；紧凑尺寸（8–9 格）构造专用错台+南向露台骨架。
  if (h >= 10) {
    const innerH = h - 2
    const baseBuilders = [
      () => buildDoubleWing(w, innerH, tier, random),
      () => buildSingleWing(w, innerH, random),
      () => buildSideCorridor(w, innerH, tier, random),
      () => buildUCourt(w, innerH, tier, random),
      () => buildTHub(w, innerH, random),
    ]
    const inner = pick(baseBuilders, random)()
    if (inner && hasTwoCellSetbackMask(inner.cells.map(Boolean), inner.w)) {
      const cells = Array<RoomType | null>(w * h).fill(null)
      const shiftY = random(2) === 0 ? 0 : 2
      inner.cells.forEach((room, cell) => {
        if (!room) return
        const p = point(inner.w, cell)
        cells[(p.y + shiftY) * w + p.x] = room
      })
      const result = addBalconyTo(cells, w, h, random)
      if (result.added) {
        const routes: RoutePair[] = [...inner.routes]
        for (const host of result.rooms) routes.push([host, 'balcony'])
        return { ...inner, name: '外挑阳台', w, h, cells, routes }
      }
    }
  }

  // 紧凑型外挑阳台（8×8 至 16×16 通用）：上翼卧室/辅助房 + 错台走廊 + 中段客厅 + 外挑 2 格深阳台
  const hallW = 2
  const hallStart = 3 + random(Math.max(1, w - 7))
  const hallEnd = hallStart + hallW
  const indoorBottom = h - 2
  if (indoorBottom < 6) return
  const cells = Array<RoomType | null>(w * h).fill(null)
  const extra = pick(['kitchen', 'bath', 'study', 'dining'] as const, random)
  const split = 3 + random(Math.max(1, indoorBottom - 5))
  const routes: RoutePair[] = [['hall', 'living'], ['hall', 'bedroom'], ['hall', extra]]

  paint(cells, w, 'hall', hallStart, hallEnd, 0, indoorBottom)
  // 左侧退台：上段卧室、下段客厅（或整段退台让出 2×2 角部退台）
  const leftCut = random(2)
  paint(cells, w, 'bedroom', leftCut, hallStart, 0, split)
  paint(cells, w, 'living', 0, hallStart, split, indoorBottom)
  // 右侧：上段空出至少 2×2 退台，下段放辅助房或扩大客厅形成客卧/双开间共享露台
  const rightTopEmpty = Math.max(2, split)
  paint(cells, w, extra, hallEnd, w, rightTopEmpty, indoorBottom)

  if (!hasTwoCellSetbackMask(cells.map(Boolean), w)) return
  const result = addBalconyTo(cells, w, h, random)
  if (!result.added) return
  for (const host of result.rooms) routes.push([host, 'balcony'])
  return { name: '外挑阳台', w, h, cells, routes }
}

function componentsOf(cells: (RoomType | null)[], w: number, h: number) {
  const seen = new Uint8Array(cells.length)
  const list: { type: RoomType; cells: number[] }[] = []
  for (let start = 0; start < cells.length; start++) {
    const type = cells[start]
    if (!type || seen[start]) continue
    seen[start] = 1
    const queue = [start]
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i]
      const { x, y } = point(w, current)
      for (const step of delta) {
        const nx = x + step.x
        const ny = y + step.y
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue
        const next = ny * w + nx
        if (!seen[next] && cells[next] === type) {
          seen[next] = 1
          queue.push(next)
        }
      }
    }
    list.push({ type, cells: queue })
  }
  return list
}

function dedupeRoutes(routes: RoutePair[]): RoutePair[] {
  const seen = new Set<string>()
  const unique: RoutePair[] = []
  for (const [a, b] of routes) {
    if (a === b) continue
    const key = a < b ? `${a}:${b}` : `${b}:${a}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push([a, b])
  }
  return unique
}

function isRoomConnected(cells: (RoomType | null)[], w: number, h: number, type: RoomType, expectedCount: number): boolean {
  const start = cells.indexOf(type)
  if (start < 0) return expectedCount === 0
  const seen = new Uint8Array(cells.length)
  seen[start] = 1
  const queue = [start]
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]
    const p = point(w, current)
    for (const step of delta) {
      const nx = p.x + step.x
      const ny = p.y + step.y
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue
      const next = ny * w + nx
      if (!seen[next] && cells[next] === type) {
        seen[next] = 1
        queue.push(next)
      }
    }
  }
  return queue.length === expectedCount
}

function carveOrganicNotches(draft: DraftPlan, random: Pick) {
  // 在建筑外边缘做 1–3 次安全的小尺度立面微退台，显著增强同尺寸下的轮廓多样性（尤其在 8×8 网格下）。
  const { w, h, cells } = draft
  const counts = new Map<RoomType, number>()
  for (const room of cells) {
    if (room) counts.set(room, (counts.get(room) ?? 0) + 1)
  }
  const minKeep: Record<RoomType, number> = {
    living: 10, bedroom: 10, dining: 6, kitchen: 6, bath: 6, study: 6, balcony: 4, hall: 5,
  }
  const notches = 1 + random(3)
  for (let n = 0; n < notches; n++) {
    const candidates: number[] = []
    for (let i = 0; i < cells.length; i++) {
      const room = cells[i]
      if (!room || room === 'balcony' || (draft.twoBedrooms && room === 'bedroom')) continue
      if ((counts.get(room) ?? 0) <= minKeep[room]) continue
      const p = point(w, i)
      // 必须位于建筑外边缘（至少有 2 条相邻外边，即角部或突出部）
      let outside = 0
      for (const step of delta) {
        const nx = p.x + step.x
        const ny = p.y + step.y
        if (nx < 0 || nx >= w || ny < 0 || ny >= h || cells[ny * w + nx] === null) outside++
      }
      if (outside >= 2) candidates.push(i)
    }
    if (!candidates.length) break
    for (const cell of shuffle(candidates, random).slice(0, 6)) {
      const room = cells[cell]!
      const nextCount = (counts.get(room) ?? 0) - 1
      cells[cell] = null
      if (isRoomConnected(cells, w, h, room, nextCount)) {
        counts.set(room, nextCount)
        break
      }
      cells[cell] = room
    }
  }
}

function transformDraft(draft: DraftPlan, width: number, height: number, facing: Direction, mirror: boolean, random: Pick): BlueprintPlan | undefined {
  carveOrganicNotches(draft, random)
  const { w, h, cells } = draft
  const roomTypes = Array<RoomType | null>(width * height).fill(null)
  const mapPoint = ({ x, y }: Point): Point => {
    const mx = mirror ? w - 1 - x : x
    return rotate({ x: mx, y }, w, h, facing)
  }
  cells.forEach((room, cell) => {
    if (!room) return
    const p = mapPoint(point(w, cell))
    roomTypes[p.y * width + p.x] = room
  })

  // 1. 轮廓 2×2 退台双检查（整体轮廓 & 去除阳台后的室内轮廓）
  const usableMask = roomTypes.map(Boolean)
  const indoorMask = roomTypes.map(type => type !== null && type !== 'balcony')
  if (!hasTwoCellSetbackMask(usableMask, width) || !hasTwoCellSetbackMask(indoorMask, width)) return

  // 2. 房间连通分量校验：非卧室严格 1 间，卧室严格 1 或 2 间，全部房型数 >= 4
  const comps = componentsOf(roomTypes, width, height)
  const byType = new Map<RoomType, number[][]>()
  for (const comp of comps) {
    const list = byType.get(comp.type) ?? []
    list.push(comp.cells)
    byType.set(comp.type, list)
  }
  const allowed = [...byType.keys()]
  if (allowed.length < 4 || !byType.has('hall') || !byType.has('living') || !byType.has('bedroom')) return
  const expectedBeds = draft.twoBedrooms ? 2 : 1
  for (const [type, group] of byType) {
    if (type === 'bedroom') {
      if (group.length !== expectedBeds) return
      if (group.some(area => area.length < 9)) return
    } else {
      if (group.length !== 1) return
      const minCells = type === 'living' ? 9 : type === 'hall' ? 4 : 5
      if (group[0].length < minCells) return
    }
  }

  // 3. 统计所有房间对的共享边与外墙边
  const pairEdges = new Map<string, Edge[]>()
  const exteriorCount = new Map<number, number>()
  const compOfCell = new Int16Array(roomTypes.length).fill(-1)
  comps.forEach((comp, idx) => comp.cells.forEach(cell => { compOfCell[cell] = idx }))

  for (let cell = 0; cell < roomTypes.length; cell++) {
    const type = roomTypes[cell]
    if (!type) continue
    const p = point(width, cell)
    for (let dir = 0; dir < 4; dir++) {
      const nx = p.x + delta[dir].x
      const ny = p.y + delta[dir].y
      const edge = edgeAt(p, dir)
      if (nx < 0 || nx >= width || ny < 0 || ny >= height || !roomTypes[ny * width + nx]) {
        exteriorCount.set(compOfCell[cell], (exteriorCount.get(compOfCell[cell]) ?? 0) + 1)
      } else if (dir === 1 || dir === 2) {
        const other = roomTypes[ny * width + nx]!
        if (other !== type) {
          const key = type < other ? `${type}:${other}` : `${other}:${type}`
          const list = pairEdges.get(key) ?? []
          list.push(edge)
          pairEdges.set(key, list)
        }
      }
    }
  }

  // 入户走廊及每个需采光房间都必须有外墙边
  for (let idx = 0; idx < comps.length; idx++) {
    const { type } = comps[idx]
    if (type === 'balcony') continue
    if (type === 'hall' || type === 'living' || type === 'bedroom' || type === 'kitchen' || type === 'study' || type === 'dining') {
      if ((exteriorCount.get(idx) ?? 0) === 0) return
    }
  }

  // 4. 校验并补齐 routes：所有指定 routes 必须真实相邻，且全图通过 routes 连通
  const routes = dedupeRoutes(draft.routes)
  const pairKey = (a: RoomType, b: RoomType) => a < b ? `${a}:${b}` : `${b}:${a}`
  for (const [a, b] of routes) {
    if (!byType.has(a) || !byType.has(b) || !(pairEdges.get(pairKey(a, b))?.length)) return
  }
  // 检查每个房间类型均从 hall 可达（图连通）
  const reached = new Set<RoomType>(['hall'])
  let changed = true
  while (changed) {
    changed = false
    for (const [a, b] of routes) {
      if (reached.has(a) && !reached.has(b)) { reached.add(b); changed = true }
      else if (reached.has(b) && !reached.has(a)) { reached.add(a); changed = true }
    }
  }
  if (reached.size !== allowed.length) return

  // 5. 提取自然隔离对（separations）与共用实墙对（sharedWalls）
  const routeKeys = new Set(routes.map(([a, b]) => pairKey(a, b)))
  const isolationPairs: RoutePair[] = [
    ['bath', 'living'], ['bath', 'kitchen'], ['bath', 'dining'],
    ['kitchen', 'living'], ['kitchen', 'bedroom'],
  ]
  const separations = isolationPairs.filter(([a, b]) =>
    byType.has(a) && byType.has(b) && !(pairEdges.get(pairKey(a, b))?.length))

  const sharedWalls: RoutePair[] = []
  for (const [key, edges] of pairEdges) {
    if (edges.length < 2 || routeKeys.has(key)) continue
    const [a, b] = key.split(':') as RoutePair
    if (a !== 'balcony' && b !== 'balcony') sharedWalls.push([a, b])
  }

  // 6. 提取承重剪力墙候选（连续 2–3 段普通隔墙，且移除后该对房间若在 routes 上仍留 >= 2 段普通隔墙）
  const bearingCandidates: Edge[][] = []
  for (const [key, edges] of pairEdges) {
    const isRoute = routeKeys.has(key)
    const minLeft = isRoute ? 2 : 0
    if (edges.length < minLeft + 2) continue
    // 按水平/垂直分组并排序寻找连续段
    const horizontal = edges.filter(e => e.startsWith('H:')).sort((a, b) => {
      const [, ax, ay] = a.split(':').map(Number)
      const [, bx, by] = b.split(':').map(Number)
      return ay - by || ax - bx
    })
    const vertical = edges.filter(e => e.startsWith('V:')).sort((a, b) => {
      const [, ax, ay] = a.split(':').map(Number)
      const [, bx, by] = b.split(':').map(Number)
      return ax - bx || ay - by
    })
    for (const group of [horizontal, vertical]) {
      let run: Edge[] = []
      for (const edge of group) {
        if (!run.length) { run = [edge]; continue }
        const [axis, px, py] = run[run.length - 1].split(':')
        const [, nx, ny] = edge.split(':')
        const consecutive = axis === 'H' ? Number(py) === Number(ny) && Number(nx) === Number(px) + 1
          : Number(px) === Number(nx) && Number(ny) === Number(py) + 1
        if (consecutive) run.push(edge)
        else {
          if (run.length >= 2 && edges.length - 2 >= minLeft) bearingCandidates.push(run.slice(0, Math.min(3, edges.length - minLeft)))
          run = [edge]
        }
      }
      if (run.length >= 2 && edges.length - 2 >= minLeft) bearingCandidates.push(run.slice(0, Math.min(3, edges.length - minLeft)))
    }
  }

  // 7. 提取天井内墙外窗边（仅内庭天井原型有）
  const courtyardEdges: Edge[] = []
  if (draft.courtyard?.length) {
    const hole = new Set(draft.courtyard.map(p => {
      const mapped = mapPoint(p)
      return mapped.y * width + mapped.x
    }))
    for (const cell of hole) {
      const p = point(width, cell)
      for (let dir = 0; dir < 4; dir++) {
        const nx = p.x + delta[dir].x
        const ny = p.y + delta[dir].y
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && roomTypes[ny * width + nx]) {
          courtyardEdges.push(edgeAt(p, dir))
        }
      }
    }
  }

  return {
    name: draft.name,
    width,
    height,
    roomTypes,
    routes,
    separations,
    sharedWalls,
    bearingCandidates,
    courtyardEdges,
    twoBedrooms: Boolean(draft.twoBedrooms),
  }
}

export function generateV6Blueprint(
  width: number,
  height: number,
  tier: number,
  random: Pick,
  preferred?: OutlineKind,
): BlueprintPlan | undefined {
  const facing = directions[random(directions.length)]
  const mirror = random(2) === 1
  const sideways = facing === 'E' || facing === 'W'
  const w = sideways ? height : width
  const h = sideways ? width : height
  const kind = preferred ?? pick(outlineKinds, random)

  let draft: DraftPlan | undefined
  switch (kind) {
    case '双翼错台': draft = buildDoubleWing(w, h, tier, random); break
    case '侧翼退台': draft = buildSingleWing(w, h, random); break
    case '偏置边廊': draft = buildSideCorridor(w, h, tier, random); break
    case '折角串联': draft = buildLSeries(w, h, random); break
    case '内庭天井': draft = buildCourtyard(w, h, random); break
    case 'U形围合': draft = buildUCourt(w, h, tier, random); break
    case 'T形放射': draft = buildTHub(w, h, random); break
    case 'Z形错阶': draft = buildZStep(w, h, random); break
    case '外挑阳台': draft = buildBalconyPlan(w, h, tier, random); break
  }
  if (!draft) return
  return transformDraft(draft, width, height, facing, mirror, random)
}
