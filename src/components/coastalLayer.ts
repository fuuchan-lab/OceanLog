import L from 'leaflet'
import { GSI_COASTAL, GSI_COASTAL_MIN_ZOOM, tileUrl, type TileXYZ } from '../tiles.ts'
import { loadWater, type Water } from '../waterMask.ts'

/**
 * 等深線（国土地理院の沿岸海域土地条件図）のレイヤー。
 * 図は昭和〜平成の調査で、その後の埋め立てが反映されていないため、今の水面の所だけを切り抜いて重ねる。
 * 今の水面の形が取得できない時は、陸を海と見せてしまわないよう、図を出さずに onError で知らせる
 */
export function coastalLayer(onError: () => void): L.GridLayer {
  const Layer = L.GridLayer.extend({
    createTile(coords: L.Coords, done: L.DoneCallback) {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 256 * Math.min(2, Math.ceil(window.devicePixelRatio || 1))
      draw(canvas, coords).then(
        () => done(undefined, canvas),
        (e: Error) => {
          onError()
          done(e, canvas)
        },
      )
      return canvas
    },
  })
  const LayerCtor = Layer as unknown as new (options: L.GridLayerOptions) => L.GridLayer
  // タイルはズーム14〜16だけなので、13 では 14 のタイルを縮め、17 からは 16 のタイルを広げて使う
  return new LayerCtor({
    attribution: GSI_COASTAL[0].attribution,
    minZoom: GSI_COASTAL_MIN_ZOOM - 1,
    minNativeZoom: GSI_COASTAL_MIN_ZOOM,
    maxNativeZoom: GSI_COASTAL[0].maxZoom,
    maxZoom: 18,
    opacity: 0.7,
  })
}

async function draw(canvas: HTMLCanvasElement, t: TileXYZ) {
  const images = (await Promise.all(GSI_COASTAL.map((s) => loadImage(tileUrl(s.url, t))))).filter((i) => i !== null)
  if (images.length === 0) return
  const water = await loadWater(t.z, t.x, t.y)
  const ctx = canvas.getContext('2d')!
  for (const img of images) {
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    img.close()
  }
  if (water === 'all') return
  ctx.globalCompositeOperation = 'destination-in'
  const mask = waterCanvas(water, canvas.width)
  ctx.drawImage(mask, 0, 0)
  // iPhone は canvas のメモリーの上限が小さいので、使い終わったらすぐに空にする
  mask.width = mask.height = 0
}

/** 水面を塗った画像（切り抜きの型） */
function waterCanvas(water: Exclude<Water, 'all'>, size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  for (const rings of water) {
    ctx.beginPath()
    for (const ring of rings) {
      ring.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x * size, p.y * size) : ctx.lineTo(p.x * size, p.y * size)))
      ctx.closePath()
    }
    ctx.fill('evenodd')
    // 隣り合う多角形の境目に、細いすき間を出さない
    ctx.stroke()
  }
  return canvas
}

/** 図の画像。その場所に図がない・取得できない時は null */
async function loadImage(url: string): Promise<ImageBitmap | null> {
  try {
    // 切り抜くには CORS で取得する。以前 <img> で保存された（切り抜きに使えない）キャッシュに当たらないよう、URL を変える
    const res = await fetch(`${url}?cors=1`, { mode: 'cors' })
    return res.ok ? await createImageBitmap(await res.blob()) : null
  } catch {
    return null
  }
}
