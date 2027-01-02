/**
 * 今の水面（海・川）の形。国土地理院 最適化ベクトルタイル（PMTiles。年に数回、全国が更新される）の「水域」から取り出す。
 * 古い調査の図（沿岸海域土地条件図）を、今も水面の所にだけ重ねるために使う（その後に埋め立てられた所は、今の地図を見せる）。
 * 1枚ずつの .pbf の配信は 2023年10月で更新が止まっているので使わない
 */
import type { PMTiles } from 'pmtiles'

export const WATER_URL = 'https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles'
/** 取り出したタイルを端末に保存するキャッシュ。電波がない時と、同じ場所を何度も取らないため */
export const WATER_CACHE = 'water-mask'
/** これより古い保存は、電波があれば取り直す */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
/** 海の水域。ほかは川・池など */
const SEA_CODE = 5100
/** 陸の中の小さな池・水路（1ヘクタール未満）には、図を重ねない */
const MIN_INLAND_M2 = 10000

type Ring = { x: number; y: number }[]

/** 水面の多角形（タイルの左上を 0,0、右下を 1,1 とする）。'all' はタイル全体が水面 */
export type Water = Ring[][] | 'all'

/** 輪の面積（向きによって正・負）。穴は逆向きなので、足し合わせると穴を引いた面積になる */
function signedArea(ring: Ring): number {
  let s = 0
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    s += a.x * b.y - b.x * a.y
  }
  return s / 2
}

/** 図を重ねる水面か（海はすべて、川・池は大きいものだけ） */
export function isOpenWater(code: number, rings: Ring[], tileMeters: number): boolean {
  if (code === SEA_CODE) return true
  return Math.abs(rings.reduce((s, r) => s + signedArea(r), 0)) * tileMeters ** 2 >= MIN_INLAND_M2
}

/** タイル1枚の、地上での幅（m） */
export function tileMeters(z: number, y: number): number {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)))
  return (40075016.686 * Math.cos(lat)) / 2 ** z
}

let archive: PMTiles | null = null

async function fetchTile(z: number, x: number, y: number): Promise<ArrayBuffer> {
  const { PMTiles } = await import('pmtiles')
  archive ??= new PMTiles(WATER_URL)
  try {
    // タイルがないのは、陸のない沖合（空のデータとして扱う）
    return (await archive.getZxy(z, x, y))?.data ?? new ArrayBuffer(0)
  } catch (e) {
    // 失敗した目次を覚えたままにしない（電波が戻ったら読み直せるように）
    archive = null
    throw e
  }
}

/** 保存しておく枚数の上限。超えたら、先に保存したものから消す */
const MAX_SAVED = 3000
let pruned = false

/** たまりすぎた保存を減らす（アプリを開くごとに1回だけ） */
async function prune(cache: Cache) {
  if (pruned) return
  pruned = true
  const keys = await cache.keys()
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SAVED))) await cache.delete(k)
}

async function loadTile(z: number, x: number, y: number): Promise<ArrayBuffer> {
  const cache = typeof caches === 'undefined' ? null : await caches.open(WATER_CACHE)
  const key = `${WATER_URL}?tile=${z}/${x}/${y}`
  const saved = await cache?.match(key)
  if (saved && Date.now() - Number(saved.headers.get('x-saved-at')) < MAX_AGE_MS) return saved.arrayBuffer()
  try {
    const data = await fetchTile(z, x, y)
    // 保存できなくても（容量がないなど）、表示は続ける
    await cache?.put(key, new Response(data, { headers: { 'x-saved-at': String(Date.now()) } })).catch(() => {})
    if (cache) void prune(cache).catch(() => {})
    return data
  } catch (e) {
    if (saved) return saved.arrayBuffer()
    throw e
  }
}

/** タイルの範囲の、今の水面。取得できず保存もなければ例外 */
export async function loadWater(z: number, x: number, y: number): Promise<Water> {
  const data = await loadTile(z, x, y)
  if (data.byteLength === 0) return 'all'
  const [{ VectorTile }, { PbfReader }] = await Promise.all([import('@mapbox/vector-tile'), import('pbf')])
  const layer = new VectorTile(new PbfReader(new Uint8Array(data))).layers.WA
  const out: Ring[][] = []
  const meters = tileMeters(z, y)
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const f = layer.feature(i)
    const rings = f.loadGeometry().map((r) => r.map((p) => ({ x: p.x / layer.extent, y: p.y / layer.extent })))
    if (isOpenWater(Number(f.properties.vt_code), rings, meters)) out.push(rings)
  }
  return out
}
