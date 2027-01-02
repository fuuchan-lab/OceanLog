import { useCallback, useEffect, useRef, useState } from 'react'
import { describeError, isNetworkError, needsUserGesture } from '../errors.ts'
import { FOLDER_GONE, forgetFolder } from '../drive.ts'
import { SYNC_CANCELLED, syncAll, type PrefsAccess, type ProfileAccess } from '../sync.ts'
import type { DriveAccount } from './useGoogleAuth.ts'

export interface SyncState {
  status: 'idle' | 'syncing' | 'error' | 'offline'
  lastSyncAt: number | null
  error: string | null
  syncNow: () => Promise<void>
  /** 記録を変えた時に呼ぶ。少し待ってから同期する */
  request: () => void
  /** 変更があり、同期を待っている（数秒後に送る） */
  pending: boolean
}

/** ログイン中は、記録を変えた時・ネットが戻った時・定期的に、Google ドライブと同期する */
export function useSync(account: DriveAccount | null, profile: ProfileAccess, prefs: PrefsAccess, onRemoteChange: () => void, onAuthExpired: () => void): SyncState {
  const [status, setStatus] = useState<SyncState['status']>('idle')
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const running = useRef(false)
  const again = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const folderId = account?.folderId ?? null
  const onRemoteChangeRef = useRef(onRemoteChange)
  const onAuthExpiredRef = useRef(onAuthExpired)
  const profileRef = useRef(profile)
  const prefsRef = useRef(prefs)
  const syncNowRef = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    onRemoteChangeRef.current = onRemoteChange
    onAuthExpiredRef.current = onAuthExpired
    profileRef.current = profile
    prefsRef.current = prefs
  })

  const syncNow = useCallback(async () => {
    if (!folderId) return
    if (running.current) {
      again.current = true
      return
    }
    if (navigator.onLine === false) {
      setStatus('offline')
      return
    }
    running.current = true
    setPending(false)
    setStatus('syncing')
    try {
      await syncAll(
        folderId,
        { get: () => profileRef.current.get(), apply: (p) => profileRef.current.apply(p) },
        { get: () => prefsRef.current.get(), apply: (v, s) => prefsRef.current.apply(v, s) },
      )
      setStatus('idle')
      setError(null)
      setLastSyncAt(Date.now())
      // 送っている間に消した航跡などは、ここで一覧に反映する
      onRemoteChangeRef.current()
    } catch (e) {
      const message = e instanceof Error ? e.message : ''
      // 途中でログアウト・アカウントの切り替えがあっただけ
      if (message === SYNC_CANCELLED) {
        setStatus('idle')
        return
      }
      console.error('[sync]', e)
      // 保存先のフォルダーが無くなっていた: 次のタップでつなぎ直し、フォルダーを作り直して、端末の記録を全部送り直す
      if (message === FOLDER_GONE) {
        forgetFolder()
        onAuthExpiredRef.current()
      }
      // ログインの期限（約1時間）が切れ、操作なしでは取り直せなかった: 次に画面をタップした時に取り直す
      if (needsUserGesture(e)) onAuthExpiredRef.current()
      setStatus(isNetworkError(e) ? 'offline' : 'error')
      setError(describeError(e))
    } finally {
      running.current = false
      if (again.current) {
        again.current = false
        // 同期中に頼まれた分を、続けてもう一度（自分自身を直接呼ばず、ref から呼ぶ）
        void syncNowRef.current()
      }
    }
  }, [folderId])

  useEffect(() => {
    syncNowRef.current = syncNow
  }, [syncNow])

  const request = useCallback(() => {
    if (!folderId) return
    setPending(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void syncNow(), 3000)
  }, [syncNow, folderId])

  useEffect(() => {
    if (!folderId) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void syncNow()
    const onOnline = () => void syncNow()
    // 画面に出ていない間は、定期的な同期をしない（電池と通信の節約）。戻った時に同期する
    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncNow()
    }
    const interval = setInterval(onVisible, 5 * 60_000)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    return () => {
      clearInterval(interval)
      // ログアウトした後に、前のアカウントへ送らない
      clearTimeout(timer.current)
      setPending(false)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
    }
  }, [folderId, syncNow])

  return { status, lastSyncAt, error, syncNow, request, pending }
}
