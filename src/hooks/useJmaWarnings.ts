import { useEffect, useState } from 'react'
import { describeError } from '../errors.ts'
import { distance, type LatLon } from '../geo.ts'
import { fetchWarnings, type AreaWarnings } from '../jma.ts'

export interface WarningsState {
  /** 出航地と現在地の、市区町村ごとの注意報・警報（同じ地域は1つにまとめる） */
  areas: AreaWarnings[]
  fetchedAt: number | null
  error: string | null
}

const REFRESH_MS = 10 * 60_000
// 番号は、保存した内容の意味が変わった時に増やす（1 は、更新の止まった古いデータから取ったもの）
const CACHE_KEY = 'oceanlog-jma-warnings-2'
const OLD_CACHE_KEY = 'oceanlog-jma-warnings'
/** これより古い保存は出さない（時刻だけの表示では、前の日のものと区別できないため） */
const CACHE_MAX_MS = 12 * 3_600_000

function loadCache(): WarningsState {
  try {
    localStorage.removeItem(OLD_CACHE_KEY)
    const raw = localStorage.getItem(CACHE_KEY)
    const saved = raw ? (JSON.parse(raw) as WarningsState) : null
    if (saved?.fetchedAt && Date.now() - saved.fetchedAt < CACHE_MAX_MS) return { ...saved, error: null }
  } catch {
    // 無視
  }
  return { areas: [], fetchedAt: null, error: null }
}

/**
 * 気象庁の注意報・警報を、出航地と現在地（陸の近く）について10分ごとに確認する。
 * 沖では電波がないことが多いので、最後に取れたものを保存して、取得時刻と一緒に出す
 */
export function useJmaWarnings(points: (LatLon | null)[], lang: 'ja' | 'en'): WarningsState {
  const [state, setState] = useState<WarningsState>(loadCache)
  // 位置の細かい揺れで取り直さないよう、約1km 単位に丸めた位置で判断する
  const key = points
    .filter((p): p is LatLon => p !== null)
    .map((p) => `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`)
    .join('|')

  useEffect(() => {
    if (!key) return
    const targets = key.split('|').map((s) => {
      const [lat, lon] = s.split(',').map(Number)
      return { lat, lon }
    })
    // 近い位置（2km 以内）は1回だけ調べる
    const unique = targets.filter((p, i) => targets.findIndex((q) => distance(p, q) < 2000) === i)
    let cancelled = false
    let triedAt = 0
    const run = async () => {
      // 画面に出ていない間は取りに行かない（戻った時に取り直す）
      if (navigator.onLine === false || document.visibilityState !== 'visible') return
      triedAt = Date.now()
      const results = await Promise.allSettled(unique.map((p) => fetchWarnings(p, lang)))
      if (cancelled) return
      const failed = results.find((r) => r.status === 'rejected')
      if (failed) {
        // 取れなかった時は「何も出ていない」にせず、前に取れたものを残して、取れなかったことを知らせる
        console.error('[jma]', failed.reason)
        setState((s) => ({ ...s, error: describeError(failed.reason) }))
        return
      }
      const areas: AreaWarnings[] = []
      for (const r of results) {
        const v = r.status === 'fulfilled' ? r.value : null
        if (v && !areas.some((a) => a.area.class20 === v.area.class20)) areas.push(v)
      }
      const next: WarningsState = { areas, fetchedAt: Date.now(), error: null }
      setState(next)
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(next))
      } catch {
        // 保存できなくても表示はできる
      }
    }
    void run()
    const timer = setInterval(() => void run(), REFRESH_MS)
    const onVisible = () => {
      if (Date.now() - triedAt >= REFRESH_MS) void run()
    }
    window.addEventListener('online', run)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      clearInterval(timer)
      window.removeEventListener('online', run)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [key, lang])

  return state
}
