import { useEffect, useState } from 'react'
import { getPhoto, onPhotoSaved } from '../db.ts'

/** 端末に保存した写真を表示する。写真の ID が変わったら読み直す */
export function usePhotoUrl(id: string | null, version = 0): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUrl(null)
      return
    }
    let objectUrl: string | null = null
    let cancelled = false
    const load = async () => {
      const blob = await getPhoto(id)
      if (cancelled || objectUrl) return
      if (!blob) {
        setUrl(null)
        return
      }
      objectUrl = URL.createObjectURL(blob)
      setUrl(objectUrl)
    }
    void load()
    // まだ端末にない写真（ほかの端末で撮ったもの）は、同期で届いたら表示する
    const off = onPhotoSaved((saved) => {
      if (saved === id && !objectUrl) void load()
    })
    return () => {
      cancelled = true
      off()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [id, version])
  return url
}
