import { useEffect, useState } from 'react'

/**
 * 1分ごとと、画面に戻った時に描き直す。位置が届かない時（GPS なし・屋内）も、
 * 日没・危険潮位までの残り時間や日付の変わり目を、古いままにしない。画面に出ていない間は何もしない
 */
export function useMinute() {
  const [, setTick] = useState(0)
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1)
    }
    const timer = setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
}
