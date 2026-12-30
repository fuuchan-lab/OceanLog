import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contourLines, parseGrid, simplify, toLonLat } from './depthGrid.ts'

test('平面直角座標（第7系）から緯度経度', () => {
  // pyproj（EPSG:6675 → 6668）で計算した値
  const cases: [number, number, number, number][] = [[0, 0, 137.1666666667, 36.0000000000], [-126000, -18000, 136.9697943136, 34.8640652349], [-150000, -60000, 136.5121521646, 34.6461057548], [-100000, 30000, 137.4957220250, 35.0981619376]]
  for (const [north, east, lon, lat] of cases) {
    const got = toLonLat(7, north, east)
    assert.ok(Math.abs(got[0] - lon) < 1e-8 && Math.abs(got[1] - lat) < 1e-8, `${got} / ${lon},${lat}`)
  }
})

test('固定幅の格子を読む。数が合わなければ失敗', () => {
  const text = '   -1.50 1234.56-1234.56\n    2.00    3.00    4.00\n'
  assert.deepEqual([...parseGrid(text, 3, 2, 8, 10, true).values].map((v) => Math.round(v * 100) / 100), [-1.5, 1234.56, -1234.56, 2, 3, 4])
  assert.equal(parseGrid(text, 3, 2, 8, 10, false).values[0], 1.5)
  assert.throws(() => parseGrid(text, 3, 3, 8, 10, true), /数が合わない/)
})

test('すり鉢の等深線は、閉じた1本の円になる', () => {
  const n = 101
  const values = new Float32Array(n * n)
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) values[r * n + c] = 50 - Math.hypot(c - 50, r - 50)
  const lines = contourLines({ cols: n, rows: n, values }, 20.25)
  assert.equal(lines.length, 1)
  assert.deepEqual(lines[0][0], lines[0].at(-1))
  for (const [x, y] of lines[0]) assert.ok(Math.abs(Math.hypot(x - 50, y - 50) - 29.75) < 0.02)
  const s = simplify(lines[0], 0.2)
  assert.ok(s.length < lines[0].length / 3 && s.length > 8)
})

test('斜面の等深線は、端から端までの1本。向かい合う角の場所でも線が切れない', () => {
  const slope = Float32Array.from({ length: 200 }, (_, i) => (i % 20) + 0.5)
  const lines = contourLines({ cols: 20, rows: 10, values: slope }, 5)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].length, 10)
  const saddle = contourLines({ cols: 2, rows: 2, values: Float32Array.from([10, 0, 10, 0].map((_, i) => [10, 0, 0, 10][i])) }, 5)
  assert.equal(saddle.length, 2)
})
