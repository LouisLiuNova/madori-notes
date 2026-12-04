import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { teaching } from '../../content/levels.ts'
import { legacyTeaching } from '../../content/legacy-levels.ts'
import { occupied } from '../../packages/domain/catalog.ts'
import { point, sides } from '../../packages/domain/geometry.ts'
import { validate } from '../../packages/domain/validate.ts'
import { generateDaily } from '../../packages/generator/daily.ts'

const boardName = '平面图编辑区'
const first = '第一张平面图'

async function at(page: Page, x: number, y: number) {
  return page.getByRole('application', { name: boardName }).evaluate((element, [x, y]) => {
    const point = new DOMPoint(x, y).matrixTransform((element as SVGSVGElement).getScreenCTM()!)
    return { x: point.x, y: point.y }
  }, [x, y] as const)
}
async function click(page: Page, x: number, y: number) {
  const coords = await at(page, x, y)
  await page.mouse.click(coords.x, coords.y)
}
async function drag(page: Page, a: [number, number], b: [number, number]) {
  const start = await at(page, ...a)
  const end = await at(page, ...b)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 5 })
  await page.mouse.up()
}

async function unlock(page: Page, n: number, draft?: (typeof teaching)[number]['reference']) {
  const saves: Record<string, { board: (typeof teaching)[number]['reference']; hints: number; completed?: { at: string; hints: number } }> =
    Object.fromEntries(teaching.slice(0, n - 1).map(({ level, reference }) =>
      [level.id, { board: reference, hints: 0, completed: { at: '2026-11-12T01:00:00.000Z', hints: 0 } }]))
  if (draft) saves[teaching[n - 1].level.id] = { board: draft, hints: 0 }
  await page.getByRole('button', { name: '本地存档' }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: '验收存档.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, saves })),
  })
  await page.getByRole('button', { name: '采用导入草稿' }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '章节', exact: true }).click()
  await page.getByRole('button', { name: new RegExp(teaching[n - 1].level.title) }).click()
  await expect(page.getByRole('heading', { name: teaching[n - 1].level.title })).toBeVisible()
}

test('矩形手势只记一次历史，撤销、重做、刷新和通关解锁', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: first })).toBeVisible()
  await page.getByRole('button', { name: '提交图纸' }).click()
  await expect(page.locator('.finish-status')).toContainText('还有未满足的条件')
  await page.getByRole('button', { name: '矩形', exact: true }).click()
  await drag(page, [5.5, .5], [7.5, 3.5])
  await expect(page.getByText('还有 3 格尚未分配。')).toBeVisible()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.getByText('还有 15 格尚未分配。')).toBeVisible()
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await drag(page, [7.5, 5.5], [7.5, 7.5])
  await expect(page.getByText('全局规则已满足')).toBeVisible()
  await expect(page.locator('.finish-status')).toContainText('已保存')
  await page.reload()
  await expect(page.getByText('全局规则已满足')).toBeVisible()
  await page.getByRole('button', { name: '提交图纸' }).click()
  await expect(page.getByRole('dialog', { name: '委托已完成' })).toBeVisible()
  await page.getByRole('button', { name: '下一关' }).click()
  await expect(page.getByRole('heading', { name: '一室相连' })).toBeFocused()
  expect(errors).toEqual([])
})

test('键盘画图、提示返回、焦点恢复、参考图不提交', async ({ page }) => {
  await page.goto('/')
  const plan = page.getByRole('application', { name: boardName })
  await plan.focus()
  await page.keyboard.press('m')
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByText('还有 3 格尚未分配。')).toBeVisible()
  const hint = page.getByRole('button', { name: '查看提示' })
  await hint.click()
  await page.getByRole('button', { name: '解释线索' }).click()
  await expect(page.getByText('选中客厅，点按填充一格，或拖出矩形填充一块区域。')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(hint).toBeFocused()
  await hint.click()
  await page.getByRole('button', { name: '查看参考图' }).click()
  await expect(page.getByRole('button', { name: '提交图纸' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '返回编辑' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('平面图', { exact: true })).toBeFocused()
  await expect(page.getByText('还有 3 格尚未分配。')).toBeVisible()
})

test('矩形擦除支持单格和选区，并可一次撤销', async ({ page }) => {
  await page.goto('/')
  const plan = page.getByRole('application', { name: boardName })
  const empty = plan.locator('.cell-empty')
  const undo = page.getByRole('button', { name: '撤销', exact: true })
  await expect(empty).toHaveCount(15)
  await expect(page.getByRole('button', { name: /画笔/ })).toHaveCount(0)
  await page.getByRole('button', { name: '矩形擦除', exact: true }).click()
  await click(page, 1.5, 4.5)
  await expect(empty).toHaveCount(16)
  await undo.click()
  await expect(empty).toHaveCount(15)

  const start = await at(page, 1.5, 4.5)
  const far = await at(page, 4.5, 7.5)
  const end = await at(page, 3.5, 6.5)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(far.x, far.y)
  await expect(empty).toHaveCount(31)
  await page.mouse.move(end.x, end.y)
  await page.mouse.up()
  await expect(empty).toHaveCount(24)
  await undo.click()
  await expect(empty).toHaveCount(15)

  await plan.focus()
  await page.keyboard.press('m')
  await page.keyboard.press('e')
  await expect(page.getByRole('button', { name: '矩形擦除', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(empty).toHaveCount(19)
})

test('日题擦除范围可分别清除家具、房间和门窗，整图重置可撤销并保存', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-12T03:00:00Z'))
  const { level, witnesses: [board] } = generateDaily('2026-11-12')
  const fixedWindowCount = level.fixed.filter(item => item.kind === 'window').length
  const furnitureCount = board.furniture.length
  const openCount = board.openEdges.length
  const pocketCount = board.openings.filter(item => item.kind === 'sliding').length
  const slidingDoor = board.openings.find(item => item.kind === 'sliding')!
  const doorCell = sides(level, slidingDoor.edge).find(cell => cell >= 0)!
  const doorPt = point(level.width, doorCell)
  // 选取一个仅被单件家具占据的格，确保点按「仅家具」恰好移除一件家具
  const cellHits = new Map<string, number>()
  for (const item of board.furniture) {
    for (const p of occupied(item)) {
      const k = `${p.x},${p.y}`
      cellHits.set(k, (cellHits.get(k) ?? 0) + 1)
    }
  }
  const singleFurniture = board.furniture.find(item => occupied(item).some(p => cellHits.get(`${p.x},${p.y}`) === 1))!
  const furniturePt = occupied(singleFurniture).find(p => cellHits.get(`${p.x},${p.y}`) === 1)!
  const boxMinX = Math.min(furniturePt.x, doorPt.x)
  const boxMinY = Math.min(furniturePt.y, doorPt.y)
  const boxMaxX = Math.max(furniturePt.x, doorPt.x)
  const boxMaxY = Math.max(furniturePt.y, doorPt.y)

  await page.goto('/')
  await page.getByRole('button', { name: '本地存档' }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: '日题草稿.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, saves: { [level.id]: { board, hints: 0 } } })),
  })
  await page.getByRole('button', { name: '采用导入草稿' }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '每日挑战', exact: true }).click()
  await expect(page.getByRole('heading', { name: '每日建筑委托' })).toBeVisible()
  const scope = page.getByRole('combobox', { name: '擦除范围' })
  const undo = page.getByRole('button', { name: '撤销', exact: true })
  const reset = page.getByRole('button', { name: '重置图纸', exact: true })
  const empty = page.locator('.cell-empty')
  const furniture = page.locator('g.object')
  const pocket = page.locator('.edge-pocket:not(.placement *)')
  const openWalls = page.locator('.edge-open')
  const fixedWindows = page.locator('g.edge-window:not(.placement *)')
  await expect(furniture).toHaveCount(furnitureCount)
  await expect(openWalls).toHaveCount(openCount)
  await expect(pocket).toHaveCount(pocketCount)

  await page.getByRole('button', { name: '矩形擦除', exact: true }).click()
  await scope.selectOption('furniture')
  await click(page, furniturePt.x + 0.5, furniturePt.y + 0.5)
  await expect(furniture).toHaveCount(furnitureCount - 1)
  await expect(empty).toHaveCount(0)
  await expect(pocket).toHaveCount(pocketCount)
  await undo.click()

  await scope.selectOption('openings')
  await click(page, doorPt.x + 0.5, doorPt.y + 0.5)
  await expect(pocket).toHaveCount(pocketCount - 1)
  await expect(furniture).toHaveCount(furnitureCount)
  await expect(empty).toHaveCount(0)
  await undo.click()

  await scope.selectOption('roomsFurniture')
  await drag(page, [boxMinX + 0.5, boxMinY + 0.5], [boxMaxX + 0.5, boxMaxY + 0.5])
  expect(await furniture.count()).toBeLessThan(furnitureCount)
  expect(await empty.count()).toBeGreaterThan(0)
  expect(await page.locator('.edge-invalid').count()).toBeGreaterThanOrEqual(1)
  await undo.click()

  const usablePts = level.usable.flatMap((used, cell) => used ? [point(level.width, cell)] : [])
  const startUsable = usablePts[0]
  const endUsable = usablePts[usablePts.length - 1]
  await scope.selectOption('all')
  await drag(page, [startUsable.x + 0.5, startUsable.y + 0.5], [endUsable.x + 0.5, endUsable.y + 0.5])
  expect(await furniture.count()).toBeLessThan(furnitureCount)
  expect(await openWalls.count()).toBeLessThanOrEqual(openCount)
  await expect(page.locator('.edge-invalid')).toHaveCount(0)
  await expect(fixedWindows).toHaveCount(fixedWindowCount)
  await undo.click()

  await reset.click()
  const confirmation = page.getByRole('dialog', { name: '重置图纸？' })
  await expect(confirmation).toBeVisible()
  await expect(confirmation.getByRole('button', { name: '取消' })).toBeFocused()
  await expect(furniture).toHaveCount(furnitureCount)
  await page.keyboard.press('Enter')
  await expect(confirmation).toHaveCount(0)
  await expect(reset).toBeFocused()
  await expect(empty).toHaveCount(0)
  await expect(openWalls).toHaveCount(openCount)

  await reset.click()
  await confirmation.getByRole('button', { name: '确认重置' }).click()
  await expect(confirmation).toHaveCount(0)
  await expect(undo).toBeFocused()
  await expect(reset).toBeDisabled()
  // v6 日题采用 0% 预填空白建筑壳体开局
  await expect(empty).toHaveCount(level.usable.filter(Boolean).length)
  await expect(openWalls).toHaveCount(0)
  await expect(fixedWindows).toHaveCount(fixedWindowCount)
  await undo.click()
  await expect(furniture).toHaveCount(furnitureCount)
  await expect(pocket).toHaveCount(pocketCount)
  await expect(openWalls).toHaveCount(openCount)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(page.locator('.finish-status')).toContainText('已保存')
  await page.reload()
  await expect(reset).toBeDisabled()
  await expect(empty).toHaveCount(level.usable.filter(Boolean).length)
  await expect(furniture).toHaveCount(0)
})

test('拉门只放在连续隔墙，墙被擦掉后显示冲突且可撤销', async ({ page }) => {
  await page.goto('/')
  const draft = { ...teaching[7].reference, openings: [teaching[7].reference.openings[1]] }
  await unlock(page, 8, draft)
  const undo = page.getByRole('button', { name: '撤销' })
  const pocket = page.locator('.edge-pocket:not(.placement *)')
  await page.getByRole('button', { name: '拉门', exact: true }).click()
  await click(page, 2, 4.5)
  await click(page, 3.5, 3)
  await expect(pocket).toHaveCount(1)
  await expect(page.locator('.placement.invalid')).toHaveCount(1)
  await expect(page.locator('.plan-target-label')).toHaveText('×')
  await expect(page.locator('.edit-feedback')).toContainText('拉门需要两段连续的普通隔墙')
  await expect(undo).toBeDisabled()
  await click(page, 3, 3.5)
  await expect(pocket).toHaveCount(2)
  await expect(page.getByText('全局规则已满足')).toBeVisible()
  await page.getByRole('button', { name: '矩形擦除', exact: true }).click()
  await click(page, 3.5, 3.5)
  await expect(page.locator('.edge-invalid')).toHaveCount(1)
  await expect(pocket).toHaveCount(1)
  await undo.click()
  await expect(pocket).toHaveCount(2)
  await undo.click()
  await expect(pocket).toHaveCount(1)
  await expect(page.getByText('餐厅需要开口和一条通往主入口的路线。')).toBeVisible()
})

test('外窗只放在外墙，推门只能放在墙段上', async ({ page }) => {
  await page.goto('/')
  const draft = { ...teaching[8].reference, openings: [], openEdges: [] }
  await unlock(page, 9, draft)
  const windows = page.locator('g.edge-window:not(.placement *)')
  const doors = page.locator('g.door:not(.placement *)')
  const undo = page.getByRole('button', { name: '撤销' })
  await page.getByRole('button', { name: '外窗', exact: true }).click()
  await click(page, 4, 3.5)
  await click(page, 9, 3.5)
  await click(page, 8.67, 4.5)
  await expect(windows).toHaveCount(1)
  await expect(undo).toBeDisabled()
  await click(page, 9, 4.5)
  await expect(windows).toHaveCount(2)
  await undo.click()
  await page.getByRole('button', { name: '推门', exact: true }).click()
  await click(page, 6, 3.5)
  await expect(doors).toHaveCount(1)
  await expect(undo).toBeDisabled()
  await click(page, 4, 3.5)
  await expect(doors).toHaveCount(2)
})

test('家具摆放和移动驱动覆盖、全局状态与提交', async ({ page }) => {
  await page.goto('/')
  const draft = {
    ...teaching[19].reference,
    furniture: teaching[19].reference.furniture.filter(item => item.type === 'smartFridge'),
  }
  await unlock(page, 20, draft)
  await page.getByRole('button', { name: /智能电视 2×1/ }).click()
  await page.keyboard.press('r')
  await click(page, 3.5, 1.5)
  await expect(page.getByText('智能电视的所有占地都需要 Wi-Fi。')).toBeVisible()
  await page.getByRole('button', { name: /路由器 1×1/ }).click()
  await click(page, 5.5, 2.5)
  await page.getByRole('checkbox', { name: 'Wi-Fi' }).check()
  await expect(page.locator('.wifi-radius')).toHaveCount(1)
  await expect(page.getByText('全局规则已满足')).toBeVisible()
  await page.getByRole('button', { name: '移动', exact: true }).click()
  await drag(page, [5.5, 2.5], [5.5, 7.5])
  await expect(page.getByText('智能电视的所有占地都需要 Wi-Fi。')).toBeVisible()
  await page.getByRole('button', { name: '撤销' }).click()
  await page.getByRole('button', { name: '提交图纸' }).click()
  await expect(page.getByRole('dialog', { name: '委托已完成' })).toBeVisible()
})

test('主题切换不改变命中位置和进度', async ({ page }) => {
  await page.goto('/')
  const trigger = page.locator('.theme-trigger')
  await trigger.click()
  for (const theme of ['奉书', '若竹', '藤霞', '工业蓝图', '原色构成']) {
    await page.getByRole('button', { name: theme, exact: true }).last().click()
    for (const mode of ['亮色', '暗色']) {
      await page.getByRole('button', { name: mode, exact: true }).click()
      await expect(page.locator('html')).toHaveAttribute('data-mode', mode === '亮色' ? 'light' : 'dark')
      await expect(page.getByText('还有 15 格尚未分配。')).toBeVisible()
    }
  }
  await page.keyboard.press('Escape')
  await click(page, 5.5, .5)
  await expect(page.getByText('还有 14 格尚未分配。')).toBeVisible()
})

test('日题可直接进入，重载后继续原图', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '每日挑战', exact: true }).click()
  await expect(page.getByRole('heading', { name: '每日建筑委托' })).toBeVisible()
  const initial = await page.locator('.cell-empty').count()
  expect(initial).toBeGreaterThan(0)
  const last = page.locator('[data-cell]:has(.cell-empty)').last()
  const cell = Number(await last.getAttribute('data-cell'))
  const size = Number((await page.locator('.sheet-size').innerText()).split('×')[0].trim())
  await click(page, cell % size + .5, Math.floor(cell / size) + .5)
  await expect(page.locator('.cell-empty')).toHaveCount(initial - 1)
  await expect(page.locator('.finish-status')).toContainText('已保存')
  await page.reload()
  await expect(page.getByRole('heading', { name: '每日建筑委托' })).toBeVisible()
  await expect(page.locator('.cell-empty')).toHaveCount(initial - 1)
})

test('慢速日题显示加载状态，返回章节后可以重新打开', async ({ page }) => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route('**/api/health', route => route.fulfill({ json: { status: 'ok', cloud: true } }))
  let requests = 0
  await page.route('**/api/daily?*', async route => {
    if (++requests === 1) {
      started.resolve()
      await release.promise
    }
    await route.fulfill({ status: 503, json: {} })
  })
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: '主要导航' })
  await nav.getByRole('button', { name: '每日挑战' }).click()
  await started.promise
  await expect(nav.getByRole('button', { name: '正在打开…' })).toBeDisabled()
  await nav.getByRole('button', { name: '章节' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /01 第一张平面图/ }).click()
  const response = page.waitForResponse('**/api/daily?*')
  release.resolve()
  await (await response).finished()
  await expect(page.getByRole('heading', { name: first })).toBeFocused()
  await nav.getByRole('button', { name: '每日挑战' }).click()
  await expect(page.getByRole('heading', { name: '每日建筑委托' })).toBeFocused()
  await expect(page.getByRole('alert')).toHaveText('正式日题暂不可读取，已打开本地日题。')
  expect(requests).toBe(2)
})

test('参考图加载可关闭，失败后可在提示弹窗重试', async ({ page }) => {
  const date = '2026-11-12'
  await page.clock.setFixedTime(new Date(`${date}T03:00:00Z`))
  const { level, witnesses: [board] } = generateDaily(date)
  const release = Promise.withResolvers<void>()
  let requests = 0
  await page.route('**/api/health', route => route.fulfill({ json: { status: 'ok', cloud: true } }))
  await page.route('**/api/daily?*', route => route.fulfill({ json: { level } }))
  await page.route('**/api/daily/solution', async route => {
    const attempt = ++requests
    if (attempt === 1) await release.promise
    await route.fulfill(attempt === 2 ? { status: 503, json: {} } : { json: { board } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '每日挑战', exact: true }).click()
  const hint = page.getByRole('button', { name: '查看提示' })
  const dialog = page.getByRole('dialog', { name: '委托提示' })
  await hint.click()
  await dialog.getByRole('button', { name: '查看参考图' }).click()
  await expect(dialog.getByRole('button', { name: '正在打开参考图…' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(hint).toBeFocused()
  const response = page.waitForResponse('**/api/daily/solution')
  release.resolve()
  await (await response).finished()
  await hint.click()
  await dialog.getByRole('button', { name: '查看参考图' }).click()
  await expect(dialog.getByRole('status')).toHaveText('参考图暂时无法读取，请重试。')
  await dialog.getByRole('button', { name: '查看参考图' }).click()
  await expect(page.getByRole('button', { name: '返回编辑' })).toBeFocused()
  expect(requests).toBe(3)
})

test('窄屏直接选择房间和家具，触屏绘图无横向溢出', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL })
  try {
    const page = await context.newPage()
    await page.goto('/')
    const plan = page.getByRole('application', { name: boardName })
    const tools = page.getByRole('complementary', { name: '绘图工具' })
    await page.getByRole('button', { name: '矩形擦除', exact: true }).tap()
    await page.getByRole('button', { name: '绘图工具', exact: true }).tap()
    await tools.getByRole('button', { name: '客厅', exact: true }).tap()
    await expect(plan).toHaveAttribute('data-tool', 'rect')
    await plan.scrollIntoViewIfNeeded()
    const cell = await at(page, 5.5, .5)
    await page.touchscreen.tap(cell.x, cell.y)
    await page.getByRole('button', { name: /^条件 / }).tap()
    await expect(page.getByText('还有 14 格尚未分配。')).toBeVisible()

    const draft20 = { ...teaching[19].reference, furniture: [] }
    await unlock(page, 20, draft20)
    await page.getByRole('combobox', { name: '选择家具' }).selectOption('smartTv')
    await page.getByRole('button', { name: '旋转预览', exact: true }).tap()
    await expect(page.getByText(/智能电视 · 1×2/)).toBeInViewport()
    await plan.scrollIntoViewIfNeeded()
    const coords = await at(page, 3.5, 1.5)
    await page.touchscreen.tap(coords.x, coords.y)
    await expect(plan.locator('.placement')).toBeVisible()
    await expect(plan.locator('[data-object]')).toHaveCount(0)
    await page.touchscreen.tap(coords.x, coords.y)
    await expect(plan.locator('[data-object]')).toHaveCount(1)
    await page.getByRole('button', { name: '撤销', exact: true }).tap()
    await expect(plan.locator('[data-object]')).toHaveCount(0)
    await page.getByRole('button', { name: '移动', exact: true }).tap()
    await expect(plan).toHaveAttribute('data-tool', 'move')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  } finally {
    await context.close()
  }
})

test('320 像素触屏可定位问题并完整操作参考图，遵循减少动态效果偏好', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', baseURL,
  })
  try {
    const page = await context.newPage()
    await page.goto('/')
    const plan = page.getByRole('application', { name: boardName })
    await page.getByRole('button', { name: /^条件 / }).tap()
    const hint = page.getByRole('button', { name: '查看提示' })
    const dialog = page.getByRole('dialog', { name: '委托提示' })
    await hint.tap()
    await expect(dialog).toHaveCSS('animation-name', 'none')
    await dialog.getByRole('button', { name: '定位问题' }).tap()
    await expect(plan.locator('.cell-mark').first()).toBeInViewport()
    await expect(plan.locator('.cell').first()).toHaveCSS('transition-duration', '0s')

    await hint.tap()
    await dialog.getByRole('button', { name: '查看参考图' }).tap()
    const center = page.getByRole('button', { name: '居中' })
    await expect(center).toBeInViewport({ ratio: 1 })
    await page.getByRole('button', { name: '放大' }).tap()
    await center.tap()
    await expect(page.getByText('100%', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '绘图工具', exact: true }).tap()
    const room = page.getByRole('button', { name: '客厅', exact: true })
    await expect(room).toBeDisabled()
    const layerButton = page.getByRole('button', { name: '图层', exact: true })
    await layerButton.tap()
    const layers = page.getByRole('dialog', { name: '辅助图层' })
    await layers.getByRole('checkbox', { name: '动线' }).check()
    await layers.getByRole('button', { name: '返回图纸' }).tap()
    await expect(layerButton).toBeFocused()
    await page.getByRole('button', { name: '返回编辑' }).tap()
    await expect(room).toBeEnabled()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  } finally {
    await context.close()
  }
})

test('导出和导入提供可读取的存档', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: first })).toBeVisible()
  await click(page, 5.5, .5)
  await page.getByRole('button', { name: '本地存档' }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出存档' }).click()
  const file = await download
  const stream = await file.createReadStream()
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  const output = JSON.parse(Buffer.concat(chunks).toString())
  expect(output.schemaVersion).toBe(1)
  expect(validate(teaching[0].level, output.saves[teaching[0].level.id].board).global[0].message).toContain('14')
})


test('两间卧室分别满足面积、外窗和走廊动线后才能提交', async ({ page }) => {
  await page.goto('/')
  await unlock(page, 3)
  const rectangle = page.getByRole('button', { name: '矩形', exact: true })
  await rectangle.click()
  await page.getByRole('button', { name: '卧室', exact: true }).click()
  await drag(page, [.5, .5], [3.5, 2.5])
  await drag(page, [.5, 4.5], [3.5, 7.5])
  await page.getByRole('button', { name: '客厅', exact: true }).click()
  await drag(page, [5.5, .5], [7.5, 5.5])
  await page.getByRole('button', { name: '走廊', exact: true }).click()
  await drag(page, [4.5, .5], [4.5, 7.5])
  await drag(page, [.5, 3.5], [3.5, 3.5])
  await page.getByRole('button', { name: '提交图纸' }).click()
  await expect(page.locator('.finish-status')).toContainText('还有未满足的条件')
  await page.getByRole('button', { name: '开放', exact: true }).click()
  for (const [x, y] of [[2.5, 3], [2.5, 4], [5, 3.5]]) await click(page, x, y)
  await expect(page.getByText('全局规则已满足')).toBeVisible()
  await page.getByRole('button', { name: '提交图纸' }).click()
  await expect(page.getByRole('dialog', { name: '委托已完成' })).toBeVisible()
})

test('旧版草稿可以导入和继续绘图，独立于新版关卡进度', async ({ page }) => {
  await page.goto('/')
  const { level } = legacyTeaching[1]
  await page.getByRole('button', { name: '本地存档' }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: '旧版.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, saves: { [level.id]: { board: level.initial, hints: 0 } } })),
  })
  await page.getByRole('button', { name: '采用导入草稿' }).click()
  await page.getByText('旧版教学草稿', { exact: true }).click()
  await page.getByRole('button', { name: level.title, exact: true }).click()
  await expect(page.getByRole('heading', { name: level.title })).toBeVisible()
  await page.reload()
  await expect(page.getByText('旧版教学', { exact: false }).first()).toBeVisible()
  await page.getByRole('button', { name: '章节', exact: true }).click()
  await expect(page.getByRole('button', { name: /02 一室相连/ })).toBeDisabled()
})

test('平移与键盘定位可在 300% 编辑图纸，平移不写入历史', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const plan = page.getByRole('application', { name: boardName })
  const zoom = page.getByRole('button', { name: '放大' })
  for (let i = 0; i < 8; i++) await zoom.click()
  await expect(page.getByText('300%', { exact: true })).toBeVisible()
  const before = await plan.getAttribute('viewBox')
  const pan = page.getByRole('button', { name: '平移', exact: true })
  await pan.click()
  await plan.scrollIntoViewIfNeeded()
  await drag(page, [4.1, 4.6], [3.1, 3.6])
  await expect(plan).not.toHaveAttribute('viewBox', before!)
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled()
  await pan.click()
  await plan.focus()
  await page.keyboard.press('ArrowRight')
  const cursor = plan.locator('.cell-hover')
  await expect(cursor).toBeInViewport()
  await page.keyboard.press('Enter')
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
  await expect(cursor).toBeInViewport()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeEnabled()
})

test('双指接管取消待落定矩形，参考图可双指缩放', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL })
  try {
    const page = await context.newPage()
    await page.goto('/')
    const plan = page.getByRole('application', { name: boardName })
    const cdp = await context.newCDPSession(page)
    async function pinch() {
      await plan.scrollIntoViewIfNeeded()
      const a = await at(page, 5.5, 1.5)
      const b = await at(page, 3.5, 2.5)
      const first = { ...a, id: 0 }
      const second = { ...b, id: 1 }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first, second] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove',
        touchPoints: [{ ...first, x: first.x + 40 }, { ...second, x: second.x - 40 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await expect(plan.locator('.cell-empty')).toHaveCount(15)
    await pinch()
    await expect(page.getByText('100%', { exact: true })).toHaveCount(0)
    await expect(plan.locator('.cell-empty')).toHaveCount(15)
    await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: /^条件 / }).tap()
    await page.getByRole('button', { name: '查看提示' }).tap()
    await page.getByRole('button', { name: '查看参考图' }).tap()
    await page.getByRole('button', { name: '居中' }).tap()
    await expect(page.getByText('100%', { exact: true })).toBeVisible()
    await pinch()
    await expect(page.getByText('100%', { exact: true })).toHaveCount(0)
    await expect(plan.locator('.cell-empty')).toHaveCount(0)
  } finally {
    await context.close()
  }
})

test('拖绘只实时更新图纸，落定才强调新达成条件', async ({ page }) => {
  await page.goto('/')
  const plan = page.getByRole('application', { name: boardName })
  await drag(page, [5.5, .5], [7.5, 3.5])
  const submit = page.getByRole('button', { name: '提交图纸' })
  const a = await at(page, 7.5, 5.5)
  const b = await at(page, 7.5, 7.5)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y)
  await expect(plan.locator('.cell-empty')).toHaveCount(0)
  await expect(submit).toHaveAttribute('data-ready', 'false')
  await expect(page.locator('.just-satisfied')).toHaveCount(0)
  await page.mouse.up()
  await expect(submit).toHaveAttribute('data-ready', 'true')
  await expect(page.getByText('所有条件已满足，可以提交图纸。').filter({ visible: true }).last()).toBeVisible()
  await submit.click()
  const result = page.getByRole('dialog', { name: '委托已完成' })
  await expect(result.getByText(first)).toBeVisible()
  await expect(result.locator('.completion-stamp')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(submit).toBeFocused()
  await submit.click()
  await result.getByRole('button', { name: '下一关' }).click()
  await expect(page.getByRole('heading', { name: '一室相连' })).toBeFocused()
  await expect(page.locator('.completion-stamp')).toHaveCount(0)
})

test('异步拖绘报告迟到时不覆盖落定后的图纸状态', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker
    window.Worker = class extends NativeWorker {
      override postMessage(data: unknown) {
        setTimeout(() => super.postMessage(data), 350)
      }
    }
  })
  await page.goto('/')
  await drag(page, [5.5, .5], [7.5, 3.5])
  await drag(page, [7.5, 5.5], [7.5, 7.5])
  const plan = page.getByRole('application', { name: boardName })
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(plan.locator('.cell-empty')).toHaveCount(3)
  await page.waitForTimeout(450)
  await expect(page.getByText('还有 3 格尚未分配。')).toBeVisible()
  await expect(page.getByRole('button', { name: '提交图纸' })).toHaveAttribute('data-ready', 'false')
})

test('重叠家具可选中上层旋转，底层可移除并恢复', async ({ page }) => {
  await page.goto('/')
  const draft13 = { ...teaching[12].reference, furniture: [] }
  await unlock(page, 13, draft13)
  const plan = page.getByRole('application', { name: boardName })
  const move = page.getByRole('button', { name: '移动', exact: true })
  const undo = page.getByRole('button', { name: '撤销', exact: true })
  const sofa = page.getByRole('button', { name: /沙发 3×1/ })
  const rug = page.getByRole('button', { name: /地毯 2×2/ })
  const level = teaching[12].level
  const anchor = teaching[12].reference.roomTypes.findIndex(type => type === 'living')
  expect(anchor).toBeGreaterThanOrEqual(0)
  const x = anchor % level.width + .5
  const y = Math.floor(anchor / level.width) + .5
  for (const [first, second] of [[sofa, rug], [rug, sofa]]) {
    await first.click()
    await click(page, x, y)
    await second.click()
    await click(page, x, y)
    await expect(plan.locator('[data-object]')).toHaveCount(2)
    await move.click()
    await click(page, x, y)
    await expect(page.getByText('已选中 沙发')).toBeVisible()
    const selected = plan.locator('[data-object].selected').last()
    const shape = selected.locator(':scope > g')
    await page.getByRole('button', { name: '旋转选中家具' }).click()
    await expect(shape).toHaveAttribute('transform', /rotate\(90\)/)
    await undo.click()
    await expect(shape).not.toHaveAttribute('transform', /rotate\(90\)/)
    await page.getByRole('button', { name: '移除', exact: true }).click()
    await page.getByRole('button', { name: '切换重叠目标' }).click()
    await click(page, x, y)
    await expect(plan.locator('[data-object]')).toHaveCount(1)
    await expect(plan.locator('[data-object] title').last()).toHaveText('沙发')
    await undo.click()
    await expect(plan.locator('[data-object]')).toHaveCount(2)
    await undo.click()
    await undo.click()
  }
})

test('手机横屏可收起工具和委托清单，布局无横向溢出', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, baseURL })
  try {
    const page = await context.newPage()
    await page.goto('/')
    await page.getByRole('button', { name: '绘图工具', exact: true }).tap()
    await expect(page.getByRole('button', { name: '客厅', exact: true })).toBeVisible()
    await page.getByRole('button', { name: /^条件 / }).tap()
    await expect(page.getByRole('heading', { name: '委托清单' })).toBeVisible()
    await page.getByRole('button', { name: '返回图纸' }).tap()
    await expect(page.getByRole('application', { name: boardName })).toBeFocused()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  } finally {
    await context.close()
  }
})
