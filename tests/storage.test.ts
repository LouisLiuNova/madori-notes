import { describe, expect, it } from 'vitest'
import { teaching } from '../content/levels.ts'
import { legacyTeaching } from '../content/legacy-levels.ts'
import { generateDaily } from '../packages/generator/daily.ts'
import { mergeSaves, readArchive } from '../src/app/storage.ts'

describe('本地存档', () => {
  it('版本和字段异常保留原存档，合并保留首次完成', () => {
    const { level, reference } = structuredClone(teaching[0])
    const first = { board: reference, hints: 1, completed: { at: '2026-11-01T00:00:00.000Z', hints: 1 } }
    const replay = { board: level.initial, hints: 2, completed: { at: '2026-11-02T00:00:00.000Z', hints: 2 } }
    const existing = { [level.id]: first }
    const loaded = readArchive({ schemaVersion: 1, saves: { [level.id]: replay } })
    expect(mergeSaves(existing, loaded, true)[level.id]).toEqual({ ...replay, completed: first.completed })
    expect(() => readArchive({ schemaVersion: 2, saves: existing })).toThrow()
    expect(() => readArchive({ schemaVersion: 1, saves: { [level.id]: { ...replay, board: {} } } })).toThrow()
    expect(existing[level.id]).toEqual(first)
  })

  it('兼容读取 v1 与 v2 旧版教学草稿', () => {
    const v1 = legacyTeaching[0]
    const v2 = legacyTeaching.find(item => item.level.id === 'lesson-01-2')!
    const loaded = readArchive({
      schemaVersion: 1,
      saves: {
        [v1.level.id]: { board: v1.reference, hints: 0 },
        [v2.level.id]: { board: v2.reference, hints: 1 },
      },
    })
    expect(Object.keys(loaded).sort()).toEqual(['lesson-01', 'lesson-01-2'])
  })

  it('兼容读取 v5 与 v6 日题存档', () => {
    const v5 = generateDaily('2026-11-12', '2026-11-12', undefined, '5')
    const v6 = generateDaily('2026-11-12', '2026-11-12', undefined, '6')
    const loaded = readArchive({
      schemaVersion: 1,
      saves: {
        [v5.level.id]: { board: v5.witnesses[0], hints: 0 },
        [v6.level.id]: { board: v6.witnesses[0], hints: 1 },
      },
    })
    expect(Object.keys(loaded).sort()).toEqual(['daily-2026-11-12-5', 'daily-2026-11-12-6'])
  })
})
