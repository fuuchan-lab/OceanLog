import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keepPrevious, weatherTime, type Conditions } from './hooks/useConditions.ts'

const H = 3_600_000
const at = { lat: 35.3, lon: 139.5 }
const weather = { cloudCover: 1 } as Conditions['weather']
const marine = { waves: [] } as unknown as Conditions['marine']

test('片方だけ取れなかった時は、近くの新しい前の結果を、その時刻と一緒に残す', () => {
  const prev: Conditions = { weather, marine, at, fetchedAt: 10 * H }
  const noMarine = keepPrevious({ weather, marine: null, at, fetchedAt: 11 * H }, prev)
  assert.equal(noMarine.marine, marine)
  assert.equal(noMarine.marineAt, 10 * H)
  assert.equal(weatherTime(noMarine), 11 * H)
  const noWeather = keepPrevious({ weather: null, marine, at, fetchedAt: 11 * H }, prev)
  assert.equal(noWeather.weather, weather)
  assert.equal(weatherTime(noWeather), 10 * H)
  // 続けて失敗しても、3時間より古いものは残さない
  assert.equal(keepPrevious({ weather, marine: null, at, fetchedAt: 13.5 * H }, noMarine).marine, null)
  // 離れた場所のものは残さない
  assert.equal(keepPrevious({ weather, marine: null, at: { lat: 35.5, lon: 139.5 }, fetchedAt: 11 * H }, prev).marine, null)
})
