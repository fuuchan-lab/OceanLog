import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Mark, Synced, Track, TrackPoint } from './types.ts'

export type StoredMark = Mark & Synced
export type StoredTrack = Track & Synced & {
  /** ドライブ上のファイルの更新日時。他の端末で名前を変えた時などに、取り直すかの判断に使う */
  remoteModified?: string
}

interface OceanDB extends DBSchema {
  marks: { key: string; value: StoredMark }
  tracks: { key: string; value: StoredTrack }
  points: { key: [string, number]; value: TrackPoint; indexes: { 'by-track': string } }
  photos: { key: string; value: StoredPhoto }
}

/**
 * 写真（書類・船）。iPhone の Safari では IndexedDB に入れた Blob を後で読めないことがあるため、
 * LeadLog と同じくバイト列（ArrayBuffer）で保存する
 */
export interface StoredPhoto {
  id: string
  data: ArrayBuffer
  type: string
  synced: boolean
}

let dbPromise: Promise<IDBPDatabase<OceanDB>> | null = null

function getDB() {
  dbPromise ??= openDB<OceanDB>('oceanlog', 1, {
    upgrade(db) {
      db.createObjectStore('marks', { keyPath: 'id' })
      db.createObjectStore('tracks', { keyPath: 'id' })
      const points = db.createObjectStore('points', { keyPath: ['trackId', 't'] })
      points.createIndex('by-track', 'trackId')
      db.createObjectStore('photos', { keyPath: 'id' })
    },
  })
  return dbPromise
}

export async function getAllMarks(): Promise<StoredMark[]> {
  return (await getDB()).getAll('marks')
}

export async function putMark(mark: StoredMark) {
  await (await getDB()).put('marks', mark)
}

/** 同期の間に編集されていなければ、同期済みにする（この端末が引き受けた地点は、editedBy も変える） */
export async function markMarksSynced(items: { id: string; updatedAt: number; editedBy: string }[]) {
  const db = await getDB()
  const tx = db.transaction('marks', 'readwrite')
  for (const { id, updatedAt, editedBy } of items) {
    const cur = await tx.store.get(id)
    if (cur && cur.updatedAt === updatedAt) await tx.store.put({ ...cur, editedBy, synced: true })
  }
  await tx.done
}

export async function getAllTracks(): Promise<StoredTrack[]> {
  return (await getDB()).getAll('tracks')
}

export async function getTrack(id: string): Promise<StoredTrack | undefined> {
  return (await getDB()).get('tracks', id)
}

export async function putTrack(track: StoredTrack) {
  await (await getDB()).put('tracks', track)
}

/** 今の内容をもとに航跡を書き換える（読んでから書くまでの間に、別の変更が入って消えないように1つの処理で行う） */
export async function updateTrack(id: string, update: (t: StoredTrack) => StoredTrack): Promise<StoredTrack | undefined> {
  const tx = (await getDB()).transaction('tracks', 'readwrite')
  const cur = await tx.store.get(id)
  const next = cur && update(cur)
  if (next && next !== cur) await tx.store.put(next)
  await tx.done
  return next
}

/**
 * 記録中の航跡に、点（あれば）と、距離などの集計を、まとめて1つの処理で残す（片方だけ残ることがないように）。
 * 帰港・削除した後なら何も書かない。電池切れなどで落ちても残るよう、端末への書き込みが済むのを待つ（strict）
 */
export async function recordPoint(id: string, point: TrackPoint | null, update: (t: StoredTrack) => StoredTrack): Promise<StoredTrack | undefined> {
  const tx = (await getDB()).transaction(['tracks', 'points'], 'readwrite', { durability: 'strict' })
  const cur = await tx.objectStore('tracks').get(id)
  const next = cur && cur.endedAt === null && !cur.deleted ? update(cur) : cur
  if (next && next !== cur) {
    if (point) tx.objectStore('points').put(point).catch(() => {})
    tx.objectStore('tracks').put(next).catch(() => {})
  }
  await tx.done
  return next
}

export async function getPoints(trackId: string): Promise<TrackPoint[]> {
  const points = await (await getDB()).getAllFromIndex('points', 'by-track', trackId)
  return points.sort((a, b) => a.t - b.t)
}

/** その航跡の点すべて（キーは [航跡ID, 時刻]） */
const pointsOf = (trackId: string) => IDBKeyRange.bound([trackId], [trackId, []])

/** 航跡と、その点をすべて端末から消す */
export async function removeTrack(trackId: string) {
  const db = await getDB()
  const tx = db.transaction(['tracks', 'points'], 'readwrite')
  tx.objectStore('tracks').delete(trackId).catch(() => {})
  tx.objectStore('points').delete(pointsOf(trackId)).catch(() => {})
  await tx.done
}

/**
 * 他の端末の航跡を、点ごとまとめて保存する（前の内容とは入れ替える）。
 * ダウンロードしている間に、この端末で名前を変えた・消した時は、その変更を残して何もしない
 */
export async function putTrackWithPoints(track: StoredTrack, points: TrackPoint[]) {
  const db = await getDB()
  const tx = db.transaction(['tracks', 'points'], 'readwrite')
  const cur = await tx.objectStore('tracks').get(track.id)
  if (!cur || cur.synced) {
    const store = tx.objectStore('points')
    store.delete(pointsOf(track.id)).catch(() => {})
    // 失敗は tx.done で受け取る
    for (const p of points) store.put(p).catch(() => {})
    tx.objectStore('tracks').put(track).catch(() => {})
  }
  await tx.done
}

let epoch = 0
/** 「未同期に戻す」をするたびに変わる番号。前のアカウントの同期が残っていて、後から「同期済み」にしてしまうのを防ぐ */
export const syncEpoch = () => epoch

/**
 * ログアウト・アカウントの切り替えの時に、すべてを「未同期」に戻す。
 * 別のアカウントのドライブに無い航跡を「他の端末で削除された」と取り違えて消さないため。
 * 次にログインしたアカウントのドライブへ、改めて送る
 */
export async function markAllUnsynced() {
  epoch++
  const db = await getDB()
  const tx = db.transaction(['marks', 'tracks'], 'readwrite')
  for (const m of await tx.objectStore('marks').getAll()) await tx.objectStore('marks').put({ ...m, synced: false })
  for (const t of await tx.objectStore('tracks').getAll()) await tx.objectStore('tracks').put({ ...t, synced: false, remoteModified: undefined })
  await tx.done
  const photos = db.transaction('photos', 'readwrite')
  // 写真は大きいので、1枚ずつ読む
  for (let c = await photos.store.openCursor(); c; c = await c.continue()) await c.update({ ...c.value, synced: false })
  await photos.done
  photoSynced.clear()
}

/** 写真が同期済みか。同期のたびに、全部の写真の中身を読み込まないように覚えておく */
const photoSynced = new Map<string, boolean>()
/** アプリを開いてから、この端末で足した写真 */
const freshPhotos = new Set<string>()

export async function putPhoto(id: string, blob: Blob, synced = false) {
  const data = await blob.arrayBuffer()
  await (await getDB()).put('photos', { id, data, type: blob.type || 'image/jpeg', synced })
  photoSynced.set(id, synced)
  if (!synced) freshPhotos.add(id)
  photoListeners.forEach((f) => f(id))
}

const photoListeners = new Set<(id: string) => void>()

/** 写真が端末に入った時に知らせる（ほかの端末の写真を、同期で取ってきた時など） */
export function onPhotoSaved(listener: (id: string) => void): () => void {
  photoListeners.add(listener)
  return () => void photoListeners.delete(listener)
}

export async function getPhoto(id: string): Promise<Blob | null> {
  const p = await (await getDB()).get('photos', id)
  return p ? new Blob([p.data], { type: p.type }) : null
}

export async function getAllPhotoInfo(): Promise<{ id: string; synced: boolean; fresh: boolean }[]> {
  const db = await getDB()
  const out: { id: string; synced: boolean; fresh: boolean }[] = []
  for (const id of await db.getAllKeys('photos')) {
    let synced = photoSynced.get(id)
    if (synced === undefined) {
      synced = (await db.get('photos', id))?.synced ?? false
      photoSynced.set(id, synced)
    }
    out.push({ id, synced, fresh: freshPhotos.has(id) })
  }
  return out
}

export async function markPhotoSynced(id: string) {
  const db = await getDB()
  const cur = await db.get('photos', id)
  if (!cur) return
  await db.put('photos', { ...cur, synced: true })
  photoSynced.set(id, true)
}

export async function deletePhoto(id: string) {
  await (await getDB()).delete('photos', id)
  photoSynced.delete(id)
}
