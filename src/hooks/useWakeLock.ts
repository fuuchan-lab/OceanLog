import { useEffect } from 'react'

/** 画面を消さないようにする（航跡の記録中）。対応していない端末では何もしない */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    let ended = false
    const request = async () => {
      if (lock && !lock.released) return
      try {
        const got = await navigator.wakeLock.request('screen')
        // 待っている間に記録が終わった・別の要求が先に通ったら、すぐに放す（画面がつきっぱなしになる）
        if (ended || (lock && !lock.released)) void got.release()
        else lock = got
      } catch {
        // 省電力モードなどで断られても、記録は続ける
      }
    }
    void request()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void request()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      ended = true
      document.removeEventListener('visibilitychange', onVisible)
      void lock?.release()
    }
  }, [active])
}
