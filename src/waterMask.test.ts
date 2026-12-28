import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isOpenWater, tileMeters } from './waterMask.ts'

const square = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]

test('タイルの幅は、日本のズーム14で約2km', () => {
  assert.ok(Math.abs(tileMeters(14, 6498) - 2007) < 10)
})

test('海はすべて、川・池は大きいものだけに重ねる', () => {
  const pond = [square(0.1, 0.1, 0.02)] // 約40m四方
  assert.equal(isOpenWater(5100, pond, 2000), true)
  assert.equal(isOpenWater(5200, pond, 2000), false)
  assert.equal(isOpenWater(5200, [square(0, 0, 0.2)], 2000), true)
})

test('ほとんどが穴（島）の水面は、水の部分の広さで判断する', () => {
  const hole = [...square(0.0005, 0.0005, 0.199)].reverse()
  assert.equal(isOpenWater(5200, [square(0, 0, 0.2), hole], 2000), false)
})
