/**
 * Google ドライブとの同期（LeadLog と同じ考え方）。
 * - 地点: 端末ごとのファイル marks-<端末ID>.json に、その端末が最後に変更した地点を書く。
 *   全端末のファイルを読み、ID ごとに新しく変更されたほうを残す。削除は印（deleted）で伝える。
 * - 航跡: 1回の航海ごとに track-<航跡ID>.json。記録を終えた航跡だけを送る。
 *   ドライブから消えた航跡（他の端末で削除）は、この端末からも消す。
 * - 出航地・ボート: profile.json。新しく変更したほうを残す。
 * - 設定（単位・地図・海しるのキー・言語・配色）: prefs.json。まとまりごとに新しく変更したほうを残す。
 * どれも ID で突き合わせるので、何度送り直しても二重にならない。
 */
import { deletePhoto, getAllPhotoInfo, markPhotoSynced, putPhoto, getPhoto, getAllMarks, getAllTracks, getPoints, markMarksSynced, putMark, putTrackWithPoints, removeTrack, syncEpoch, updateTrack } from './db.ts'
import { getDeviceId } from './device.ts'
import { deleteFile, folderExists, FOLDER_GONE, downloadBlob, downloadText, listFolderFiles, uploadFile, type DriveFile } from './drive.ts'
import { MARKS_FILE, TRACK_FILE, marksFileName, marksForDevice, mergeMarks, orphanMarks, trackFileName } from './syncMerge.ts'
import { loadSyncedProfileAt, parseProfile, referencedPhotoIds, saveSyncedProfileAt, type Profile } from './profile.ts'
import { mergePrefs, parsePrefsFile, type Prefs, type PrefStamps, type PrefValues } from './prefs.ts'
import type { Mark, MarksFile, TrackFile } from './types.ts'

export interface ProfileAccess {
  get: () => Profile
  /** ドライブのほうが新しかった時に、端末に反映する */
  apply: (p: Profile) => void
}

export interface PrefsAccess {
  get: () => Prefs
  /** ドライブのほうが新しかったまとまりを、端末に反映する */
  apply: (values: Partial<PrefValues>, stamps: PrefStamps) => void
}

const PROFILE_FILE = 'profile.json'
const PREFS_FILE = 'prefs.json'
const PHOTO_FILE = /^photo-([0-9a-f-]{36})\.jpg$/
const photoFileName = (id: string) => `photo-${id}.jpg`

export interface SyncResult {
  /** ドライブから取り込んだり、消したりして、端末の記録が変わった */
  changed: boolean
}

const stripSynced = <T extends { synced?: boolean }>(x: T): Omit<T, 'synced'> => {
  const { synced: _synced, ...rest } = x
  void _synced
  return rest
}

/** 前に読み書きした JSON。ドライブの更新日時が同じなら、ダウンロードし直さない（5分ごとの同期の通信を減らす） */
const jsonCache = new Map<string, { modifiedTime: string; value: unknown }>()

async function readJson(file: DriveFile): Promise<unknown> {
  const hit = jsonCache.get(file.id)
  if (hit?.modifiedTime === file.modifiedTime) return hit.value
  const value: unknown = JSON.parse(await downloadText(file.id))
  jsonCache.set(file.id, { modifiedTime: file.modifiedTime, value })
  return value
}

const jsonBlob = (value: unknown) => new Blob([JSON.stringify(value)], { type: 'application/json' })

async function writeJson(id: string | undefined, name: string, value: unknown, parentId: string) {
  const res = await uploadFile({ id, name, mimeType: 'application/json', blob: jsonBlob(value), parentId })
  jsonCache.set(res.id, { modifiedTime: res.modifiedTime, value })
}

/** 同期の途中で、ログアウト・アカウントの切り替えがあった */
export const SYNC_CANCELLED = 'sync-cancelled'

export async function syncAll(folderId: string, profile: ProfileAccess, prefs: PrefsAccess): Promise<SyncResult> {
  const deviceId = getDeviceId()
  // 途中でアカウントが変わったら、そこでやめる（前のアカウントに送ったものを「同期済み」にすると、
  // 次のアカウントで「ドライブに無い = 他の端末で削除した」と取り違えて、端末の航跡を消してしまう）
  const epoch = syncEpoch()
  const check = () => {
    if (syncEpoch() !== epoch) throw new Error(SYNC_CANCELLED)
  }
  const files = await listFolderFiles(folderId)
  check()
  let changed = false
  // 設定・船の情報・地点は、まとめて同時に読み始める（失敗は、それぞれを使う所で扱う）
  const reads = new Map<string, Promise<unknown>>()
  for (const f of files) {
    if (f.name !== PREFS_FILE && f.name !== PROFILE_FILE && !MARKS_FILE.test(f.name)) continue
    const read = readJson(f)
    read.catch(() => {})
    reads.set(f.id, read)
  }

  // --- 設定（単位・地図・海しるのキー・言語・配色）。まとまりごとに新しいほうを残す ---
  const prefsFile = files.find((f) => f.name === PREFS_FILE)
  let remotePrefs: ReturnType<typeof parsePrefsFile> | null = null
  if (prefsFile) {
    try {
      remotePrefs = parsePrefsFile(await reads.get(prefsFile.id))
    } catch (e) {
      console.error('[sync-prefs-read]', e)
    }
  }
  // 読めなかった時は、ドライブの設定を上書きしない
  if (!prefsFile || remotePrefs) {
    const merge = mergePrefs(prefs.get(), remotePrefs)
    if (Object.keys(merge.apply).length > 0) prefs.apply(merge.apply, merge.stamps)
    if (merge.upload) {
      await writeJson(prefsFile?.id, PREFS_FILE, merge.upload, folderId)
      check()
    }
  }

  // --- 出航地・ボート ---
  const profileFile = files.find((f) => f.name === PROFILE_FILE)
  let remoteProfile: Profile | null = null
  if (profileFile) {
    try {
      remoteProfile = parseProfile(await reads.get(profileFile.id))
    } catch (e) {
      console.error('[sync-profile-read]', e)
    }
  }
  check()
  const localProfile = profile.get()
  let current = localProfile
  if (remoteProfile && remoteProfile.updatedAt > localProfile.updatedAt) {
    current = remoteProfile
    profile.apply(remoteProfile)
    saveSyncedProfileAt(remoteProfile.updatedAt)
  } else if (localProfile.updatedAt > 0 && (!profileFile || (remoteProfile && localProfile.updatedAt !== loadSyncedProfileAt()))) {
    // ドライブの内容を読めなかった時は、新しいかどうか分からないので上書きしない
    await writeJson(profileFile?.id, PROFILE_FILE, localProfile, folderId)
    check()
    saveSyncedProfileAt(localProfile.updatedAt)
  }

  // --- 写真（書類・船）。profile.json が指している写真だけを持つ ---
  // 送っている間に増えた写真も残すよう、今の内容も合わせる
  const wanted = new Set([...referencedPhotoIds(current), ...referencedPhotoIds(profile.get())])
  const remotePhotos = new Map<string, string>()
  for (const f of files) {
    const m = PHOTO_FILE.exec(f.name)
    if (m) remotePhotos.set(m[1], f.id)
  }
  const localPhotos = await getAllPhotoInfo()
  for (const p of localPhotos) {
    if (!wanted.has(p.id)) {
      // 削除した写真（他の端末で消した場合も、profile.json から外れる）。
      // アプリを開いてから撮って、まだ送っていない写真は、海図の位置合わせの途中など、これから保存するものかもしれないので消さない
      if (p.synced || !p.fresh) await deletePhoto(p.id)
      continue
    }
    if (!p.synced) {
      const blob = await getPhoto(p.id)
      if (blob) {
        check()
        await uploadFile({ id: remotePhotos.get(p.id), name: photoFileName(p.id), mimeType: blob.type || 'image/jpeg', blob, parentId: folderId })
        check()
        await markPhotoSynced(p.id)
      }
    }
  }
  const localIds = new Set(localPhotos.map((p) => p.id))
  for (const id of wanted) {
    const fileId = remotePhotos.get(id)
    if (localIds.has(id) || !fileId) continue
    check()
    try {
      await putPhoto(id, await downloadBlob(fileId), true)
      changed = true
    } catch (e) {
      console.error('[sync-photo-read]', id, e)
    }
  }
  // どこからも使われていないドライブの写真は消す（profile.json を最新にした後なので、他の端末の写真を消すことはない）
  // ドライブの profile.json を読めなかった時は、他の端末が足した写真かもしれないので消さない
  if ((remoteProfile || !profileFile) && current.updatedAt === loadSyncedProfileAt()) {
    for (const [id, fileId] of remotePhotos) if (!wanted.has(id)) await deleteFile(fileId)
  }

  // --- 地点 ---
  check()
  const remoteMarks: Mark[] = []
  let ownFileId: string | undefined
  for (const f of files) {
    const m = MARKS_FILE.exec(f.name)
    if (!m) continue
    if (m[1] === deviceId) ownFileId = f.id
    try {
      const data = (await reads.get(f.id)) as MarksFile
      if (Array.isArray(data.marks)) remoteMarks.push(...data.marks)
    } catch (e) {
      console.error('[sync-marks-read]', f.name, e)
    }
  }
  const localMarks = await getAllMarks()
  check()
  const result = mergeMarks(localMarks.map(stripSynced), remoteMarks)
  const { fromRemote } = result
  for (const m of fromRemote) await putMark({ ...m, synced: true })
  // 別の端末が変更した地点で、このドライブに無いものは、この端末のファイルに書いて引き受ける
  const orphans = new Set(orphanMarks(result.merged, remoteMarks, deviceId).map((m) => m.id))
  const merged = result.merged.map((m) => (orphans.has(m.id) ? { ...m, editedBy: deviceId } : m))
  if (fromRemote.length > 0) changed = true
  const unsynced = localMarks.filter((m) => !m.synced)
  if (unsynced.length > 0 || orphans.size > 0 || (!ownFileId && merged.some((m) => m.editedBy === deviceId))) {
    const body: MarksFile = { app: 'OceanLog', version: 1, deviceId, marks: marksForDevice(merged, deviceId) }
    await writeJson(ownFileId, marksFileName(deviceId), body, folderId)
    check()
    await markMarksSynced(
      localMarks.flatMap((m) => (!m.synced || orphans.has(m.id) ? [{ id: m.id, updatedAt: m.updatedAt, editedBy: orphans.has(m.id) ? deviceId : m.editedBy }] : [])),
    )
  }

  // --- 航跡 ---
  const remoteTracks = new Map<string, { id: string; modifiedTime: string }>()
  for (const f of files) {
    const m = TRACK_FILE.exec(f.name)
    if (m) remoteTracks.set(m[1], { id: f.id, modifiedTime: f.modifiedTime })
  }
  const localTracks = await getAllTracks()
  const localTrackIds = new Set(localTracks.map((t) => t.id))
  // 同期済みの航跡がドライブに無い = 他の端末で削除した。ただし、フォルダーごとゴミ箱に入れた時も「無い」ように見えるので、
  // フォルダーがあることを確かめてから、端末の航跡を消す
  if (localTracks.some((t) => t.synced && !t.deleted && t.endedAt !== null && !remoteTracks.has(t.id)) && !(await folderExists(folderId))) {
    throw new Error(FOLDER_GONE)
  }

  for (const track of localTracks) {
    check()
    const remote = remoteTracks.get(track.id)
    if (track.deleted) {
      if (remote) await deleteFile(remote.id)
      await removeTrack(track.id)
      continue
    }
    if (track.endedAt === null) continue // 記録中
    if (!track.synced) {
      const points = await getPoints(track.id)
      check()
      const body: TrackFile = {
        app: 'OceanLog',
        version: 1,
        track: stripSynced(track),
        points: points.map(({ trackId: _id, ...p }) => {
          void _id
          return p
        }),
      }
      const res = await uploadFile({
        id: remote?.id,
        name: trackFileName(track.id),
        mimeType: 'application/json',
        blob: jsonBlob(body),
        parentId: folderId,
      })
      check()
      // 送っている間に名前を変えた・消した場合は、その変更を残し、次の同期でもう一度送る
      await updateTrack(track.id, (cur) => (cur.updatedAt === track.updatedAt ? { ...cur, synced: true, remoteModified: res.modifiedTime } : cur))
      continue
    }
    if (!remote) {
      // 同期済みなのにドライブから消えている = 他の端末で削除した
      await removeTrack(track.id)
      changed = true
    } else if (track.remoteModified && remote.modifiedTime !== track.remoteModified) {
      // 他の端末で名前などを変えた
      await importTrack(track.id, remote, check)
      changed = true
    }
  }

  for (const [trackId, remote] of remoteTracks) {
    if (localTrackIds.has(trackId)) continue
    check()
    await importTrack(trackId, remote, check)
    changed = true
  }
  return { changed }
}

async function importTrack(trackId: string, remote: { id: string; modifiedTime: string }, check: () => void) {
  try {
    const data = JSON.parse(await downloadText(remote.id)) as TrackFile
    if (!data.track || data.track.id !== trackId || !Array.isArray(data.points)) return
    check()
    await putTrackWithPoints(
      { ...data.track, synced: true, remoteModified: remote.modifiedTime },
      data.points.map((p) => ({ ...p, trackId })),
    )
  } catch (e) {
    if (e instanceof Error && e.message === SYNC_CANCELLED) throw e
    console.error('[sync-track-read]', trackId, e)
  }
}
