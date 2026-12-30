/**
 * 防災庁（旧 内閣府）「津波断層モデル(5)地形データ」の格子 → 等深線（GeoJSON）。アプリには含めない、データ作成用の道具。
 * 格子の並び（列数・行数・左上の座標・符号）は、配布元の説明書と計算範囲設定に合わせて引数で渡す。
 */

/** 平面直角座標系の原点（緯度・経度、度）。愛知県は第7系 */
export const ZONES: Record<number, [number, number]> = { 6: [36, 136], 7: [36, 137 + 1 / 6], 8: [36, 138.5] }

const A = 6378137
const N = 1 / (2 * 298.257222101 - 1)
const M0 = 0.9999
const rad = Math.PI / 180

// 国土地理院「平面直角座標から緯度経度への換算」（河瀬 2011）の係数
const BETA = [
  N / 2 - (2 / 3) * N ** 2 + (37 / 96) * N ** 3 - N ** 4 / 360,
  N ** 2 / 48 + N ** 3 / 15 - (437 / 1440) * N ** 4,
  (17 / 480) * N ** 3 - (37 / 840) * N ** 4,
  (4397 / 161280) * N ** 4,
]
const DELTA = [
  2 * N - (2 / 3) * N ** 2 - 2 * N ** 3 + (116 / 45) * N ** 4,
  (7 / 3) * N ** 2 - (8 / 5) * N ** 3 - (227 / 45) * N ** 4,
  (56 / 15) * N ** 3 - (136 / 35) * N ** 4,
  (4279 / 630) * N ** 4,
]
const S = [
  1 + N ** 2 / 4 + N ** 4 / 64,
  -1.5 * (N - N ** 3 / 8),
  (15 / 16) * (N ** 2 - N ** 4 / 4),
  (-35 / 48) * N ** 3,
  (315 / 512) * N ** 4,
]
const meridian = (lat: number) => ((M0 * A) / (1 + N)) * (S[0] * lat + S.slice(1).reduce((s, a, i) => s + a * Math.sin(2 * (i + 1) * lat), 0))
const ABAR = ((M0 * A) / (1 + N)) * S[0]

/** 平面直角座標（north: 北向き X、east: 東向き Y、m）→ [経度, 緯度]（度） */
export function toLonLat(zone: number, north: number, east: number): [number, number] {
  const [lat0, lon0] = ZONES[zone]
  const xi = (north + meridian(lat0 * rad)) / ABAR
  const eta = east / ABAR
  let xi1 = xi
  let eta1 = eta
  BETA.forEach((b, i) => {
    const k = 2 * (i + 1)
    xi1 -= b * Math.sin(k * xi) * Math.cosh(k * eta)
    eta1 -= b * Math.cos(k * xi) * Math.sinh(k * eta)
  })
  const chi = Math.asin(Math.sin(xi1) / Math.cosh(eta1))
  const lat = chi + DELTA.reduce((s, d, i) => s + d * Math.sin(2 * (i + 1) * chi), 0)
  return [lon0 + Math.atan(Math.sinh(eta1) / Math.cos(xi1)) / rad, lat / rad]
}

export interface Grid {
  cols: number
  rows: number
  /** 深さ (m)。海が正、陸が負 */
  values: Float32Array
}

/** 固定幅の数値の並び（隣の数字と空白なしでくっつくことがある）を読む。数が合わなければ失敗にする */
export function parseGrid(text: string, cols: number, rows: number, width: number, perLine: number, seaPositive: boolean): Grid {
  const values = new Float32Array(cols * rows)
  let n = 0
  for (const line of text.split(/\r?\n/)) {
    for (let i = 0; i < perLine && i * width < line.length; i++) {
      const cell = line.slice(i * width, (i + 1) * width).trim()
      if (cell === '') continue
      const v = Number(cell)
      if (!Number.isFinite(v)) throw new Error(`数値でない: "${cell}"`)
      if (n < values.length) values[n] = seaPositive ? v : -v
      n++
    }
  }
  if (n !== values.length) throw new Error(`数が合わない: ${n} 個（${cols}×${rows} = ${values.length} のはず）`)
  return { cols, rows, values }
}

type Pt = [number, number]

/**
 * 深さ level の等深線（マーチングスクエア）。座標は格子の番号（列, 行。マスの中心が整数）。
 * 線はつなげて、できるだけ長い折れ線にする
 */
export function contourLines(g: Grid, level: number): Pt[][] {
  // 辺ごとに番号を付け、線の端がどの辺にあるかでつなぐ（横の辺: 2k、縦の辺: 2k+1）
  const links = new Map<number, number[]>()
  const at = (c: number, r: number) => g.values[r * g.cols + c]
  const link = (a: number, b: number) => {
    for (const [p, q] of [[a, b], [b, a]]) {
      const l = links.get(p)
      if (l) l.push(q)
      else links.set(p, [q])
    }
  }
  for (let r = 0; r < g.rows - 1; r++) {
    for (let c = 0; c < g.cols - 1; c++) {
      const v = [at(c, r), at(c + 1, r), at(c + 1, r + 1), at(c, r + 1)]
      const code = v.reduce((s, x, i) => s | (x >= level ? 1 << i : 0), 0)
      if (code === 0 || code === 15) continue
      const k = r * g.cols + c
      const top = 2 * k
      const right = 2 * (k + 1) + 1
      const bottom = 2 * (k + g.cols)
      const left = 2 * k + 1
      if (code === 5 || code === 10) {
        // 向かい合う角どうしが同じ側: 中央の値で、どちらにつなぐか決める
        const joined = (v[0] + v[1] + v[2] + v[3]) / 4 >= level
        if ((code === 5) === joined) {
          link(top, right)
          link(left, bottom)
        } else {
          link(top, left)
          link(right, bottom)
        }
        continue
      }
      const cut: number[] = []
      const deep = (i: number) => ((code >> i) & 1) === 1
      if (deep(0) !== deep(1)) cut.push(top)
      if (deep(1) !== deep(2)) cut.push(right)
      if (deep(2) !== deep(3)) cut.push(bottom)
      if (deep(3) !== deep(0)) cut.push(left)
      link(cut[0], cut[1])
    }
  }
  const point = (e: number): Pt => {
    const k = e >> 1
    const c = k % g.cols
    const r = (k - c) / g.cols
    const [c2, r2] = e & 1 ? [c, r + 1] : [c + 1, r]
    const a = at(c, r)
    const b = at(c2, r2)
    const t = (level - a) / (b - a)
    return [c + (c2 - c) * t, r + (r2 - r) * t]
  }
  const lines: Pt[][] = []
  const walk = (start: number) => {
    const line = [point(start)]
    let cur = start
    for (;;) {
      const next = links.get(cur)?.pop()
      if (next === undefined) break
      const back = links.get(next)!
      back.splice(back.indexOf(cur), 1)
      line.push(point(next))
      cur = next
    }
    if (line.length > 1) lines.push(line)
  }
  // 端のある線を先に、残りは輪
  for (const [e, l] of links) if (l.length === 1) walk(e)
  for (const [e, l] of links) while (l.length > 0) walk(e)
  return lines
}

/** 折れ線の間引き（ダグラス・ポイカー）。tolerance は格子の数 */
export function simplify(line: Pt[], tolerance: number): Pt[] {
  const keep = new Uint8Array(line.length)
  keep[0] = keep[line.length - 1] = 1
  const stack: [number, number][] = [[0, line.length - 1]]
  while (stack.length > 0) {
    const [a, b] = stack.pop()!
    const [ax, ay] = line[a]
    const dx = line[b][0] - ax
    const dy = line[b][1] - ay
    const len = Math.hypot(dx, dy)
    let far = 0
    let at = -1
    for (let i = a + 1; i < b; i++) {
      const x = line[i][0] - ax
      const y = line[i][1] - ay
      const d = len > 0 ? Math.abs(x * dy - y * dx) / len : Math.hypot(x, y)
      if (d > far) {
        far = d
        at = i
      }
    }
    if (far > tolerance) {
      keep[at] = 1
      stack.push([a, at], [at, b])
    }
  }
  return line.filter((_, i) => keep[i])
}
