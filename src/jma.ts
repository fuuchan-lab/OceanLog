/**
 * 気象庁の注意報・警報（日本国内）。気象庁ホームページの公開データを使う（出典: 気象庁。政府標準利用規約に準じて無料で利用できる）。
 * 1. 位置 → 市区町村コード: 国土地理院の逆ジオコーダー（海の上では見つからない）
 * 2. 市区町村コード → 気象庁の地域（class20）と、その府県予報区（office）: 気象庁の area.json
 * 3. 府県予報区の注意報・警報の JSON から、その市区町村の分を取り出す
 * 2026年5月28日に体系が変わり（レベル4の危険警報の新設・土砂災害の独立・洪水の廃止）、それより前の data/warning/ は更新が止まった。
 * 今は data/r8/ を使う。コードの表は、気象庁のページ（bosai/warning）のプログラムと同じ
 */
import type { LatLon } from './geo.ts'

/** 注意報・警報の種類のコード → 名前（日本語）と強さ */
const NAMES: Record<string, { ja: string; en: string; level: 'advisory' | 'warning' | 'emergency' }> = {
  '02': { ja: '暴風雪警報', en: 'Snowstorm warning', level: 'warning' },
  '03': { ja: 'レベル3大雨警報', en: 'Level 3 heavy rain warning', level: 'warning' },
  '05': { ja: '暴風警報', en: 'Storm warning', level: 'warning' },
  '06': { ja: '大雪警報', en: 'Heavy snow warning', level: 'warning' },
  '07': { ja: '波浪警報', en: 'High wave warning', level: 'warning' },
  '08': { ja: 'レベル3高潮警報', en: 'Level 3 storm surge warning', level: 'warning' },
  '09': { ja: 'レベル3土砂災害警報', en: 'Level 3 landslide warning', level: 'warning' },
  '10': { ja: 'レベル2大雨注意報', en: 'Level 2 heavy rain advisory', level: 'advisory' },
  '12': { ja: '大雪注意報', en: 'Heavy snow advisory', level: 'advisory' },
  '13': { ja: '風雪注意報', en: 'Wind and snow advisory', level: 'advisory' },
  '14': { ja: '雷注意報', en: 'Thunderstorm advisory', level: 'advisory' },
  '15': { ja: '強風注意報', en: 'Strong wind advisory', level: 'advisory' },
  '16': { ja: '波浪注意報', en: 'High wave advisory', level: 'advisory' },
  '17': { ja: '融雪注意報', en: 'Snowmelt advisory', level: 'advisory' },
  '19': { ja: 'レベル2高潮注意報', en: 'Level 2 storm surge advisory', level: 'advisory' },
  '20': { ja: '濃霧注意報', en: 'Dense fog advisory', level: 'advisory' },
  '21': { ja: '乾燥注意報', en: 'Dry air advisory', level: 'advisory' },
  '22': { ja: 'なだれ注意報', en: 'Avalanche advisory', level: 'advisory' },
  '23': { ja: '低温注意報', en: 'Low temperature advisory', level: 'advisory' },
  '24': { ja: '霜注意報', en: 'Frost advisory', level: 'advisory' },
  '25': { ja: '着氷注意報', en: 'Icing advisory', level: 'advisory' },
  '26': { ja: '着雪注意報', en: 'Snow accretion advisory', level: 'advisory' },
  '29': { ja: 'レベル2土砂災害注意報', en: 'Level 2 landslide advisory', level: 'advisory' },
  '32': { ja: '暴風雪特別警報', en: 'Snowstorm emergency warning', level: 'emergency' },
  '33': { ja: 'レベル5大雨特別警報', en: 'Level 5 heavy rain emergency warning', level: 'emergency' },
  '35': { ja: '暴風特別警報', en: 'Storm emergency warning', level: 'emergency' },
  '36': { ja: '大雪特別警報', en: 'Heavy snow emergency warning', level: 'emergency' },
  '37': { ja: '波浪特別警報', en: 'High wave emergency warning', level: 'emergency' },
  '38': { ja: 'レベル5高潮特別警報', en: 'Level 5 storm surge emergency warning', level: 'emergency' },
  '39': { ja: 'レベル5土砂災害特別警報', en: 'Level 5 landslide emergency warning', level: 'emergency' },
  '43': { ja: 'レベル4大雨危険警報', en: 'Level 4 heavy rain urgent warning', level: 'emergency' },
  '48': { ja: 'レベル4高潮危険警報', en: 'Level 4 storm surge urgent warning', level: 'emergency' },
  '49': { ja: 'レベル4土砂災害危険警報', en: 'Level 4 landslide urgent warning', level: 'emergency' },
}

/** 船に関わりの大きい種類（波・風・高潮・霧・雷）。一覧で先に出す */
const MARINE_CODES = new Set(['02', '05', '07', '08', '13', '14', '15', '16', '19', '20', '32', '35', '37', '38', '48'])

export interface JmaWarning {
  code: string
  name: string
  level: 'advisory' | 'warning' | 'emergency'
  /** 船に関わりの大きい種類 */
  marine: boolean
  status: string
}

export function describeWarning(code: string, status: string, lang: 'ja' | 'en'): JmaWarning {
  const known = NAMES[code]
  return {
    code,
    name: known ? known[lang] : lang === 'ja' ? `注意報・警報（${code}）` : `Advisory/warning (${code})`,
    level: known?.level ?? 'advisory',
    marine: MARINE_CODES.has(code),
    status,
  }
}

export interface AreaTable {
  offices: Record<string, { name: string }>
  class10s: Record<string, { name: string; parent: string }>
  class15s: Record<string, { name: string; parent: string }>
  class20s: Record<string, { name: string; parent: string }>
}

export interface JmaArea {
  /** 気象庁の市区町村の地域コード (7桁) */
  class20: string
  name: string
  /** 府県予報区のコード (6桁) */
  office: string
}

/**
 * 地理院の市区町村コード（5桁）から気象庁の地域を探す。
 * 政令指定都市の区（例: 14101 横浜市西区）は、気象庁では市（1410000 横浜市）単位なので、区の桁を 0 にして探し直す
 */
export function findArea(muniCd: string, table: AreaTable): JmaArea | null {
  const candidates = [`${muniCd}00`, `${muniCd.slice(0, 4)}000`, `${muniCd.slice(0, 3)}0000`]
  for (const code of candidates) {
    const c20 = table.class20s[code]
    if (!c20) continue
    const c15 = table.class15s[c20.parent]
    const c10 = c15 ? table.class10s[c15.parent] : undefined
    if (!c10) continue
    return { class20: code, name: c20.name, office: c10.parent }
  }
  return null
}

/** 種類（大雨・土砂災害・高潮・風・波・雪・その他）ごとの発表。府県予報区のファイルに並んで入っている */
interface WarningReport {
  reportDatetime?: string
  warning?: { class20Items?: { areaCode: string; kinds?: { code?: string; status?: string }[] }[] }
}

/**
 * 府県予報区の注意報・警報の JSON から、その市区町村に出ているもの（解除・なしは除く）。
 * その市区町村がどこにも載っていなければ、形式が変わったとみなして例外にする（「何も出ていない」と取り違えないため）
 */
export function warningsFor(json: WarningReport[], class20: string, lang: 'ja' | 'en'): { list: JmaWarning[]; reportAt: string | null } {
  const byCode = new Map<string, JmaWarning>()
  let found = false
  let reportAt: string | null = null
  for (const report of Array.isArray(json) ? json : []) {
    for (const area of report.warning?.class20Items ?? []) {
      if (area.areaCode !== class20) continue
      found = true
      if (report.reportDatetime && (!reportAt || report.reportDatetime > reportAt)) reportAt = report.reportDatetime
      for (const w of area.kinds ?? []) {
        if (!w.code || !w.status || w.status === '解除' || w.status.includes('なし')) continue
        byCode.set(w.code, describeWarning(w.code, w.status, lang))
      }
    }
  }
  if (!found) throw new Error('jma-warning-format')
  const rank = { emergency: 0, warning: 1, advisory: 2 }
  const list = [...byCode.values()].sort((a, b) => rank[a.level] - rank[b.level] || Number(b.marine) - Number(a.marine))
  return { list, reportAt }
}

const AREA_URL = 'https://www.jma.go.jp/bosai/common/const/area.json'
const AREA_CACHE_KEY = 'oceanlog-jma-area'

let areaTable: Promise<AreaTable> | null = null

/** 気象庁の地域の表。大きいので一度取ったら端末に保存する（地域の区分はめったに変わらない） */
function loadAreaTable(): Promise<AreaTable> {
  areaTable ??= (async () => {
    try {
      const raw = localStorage.getItem(AREA_CACHE_KEY)
      if (raw) return JSON.parse(raw) as AreaTable
    } catch {
      // 取り直す
    }
    const res = await fetch(AREA_URL)
    if (!res.ok) throw new Error(`jma-area-${res.status}`)
    const full = (await res.json()) as AreaTable
    // 必要な項目だけ保存する
    const slim: AreaTable = { offices: {}, class10s: {}, class15s: {}, class20s: {} }
    for (const [k, v] of Object.entries(full.offices)) slim.offices[k] = { name: v.name }
    for (const key of ['class10s', 'class15s', 'class20s'] as const) {
      for (const [k, v] of Object.entries(full[key])) slim[key][k] = { name: v.name, parent: v.parent }
    }
    try {
      localStorage.setItem(AREA_CACHE_KEY, JSON.stringify(slim))
    } catch {
      // 保存できなくても、その回は使える
    }
    return slim
  })().catch((e: unknown) => {
    areaTable = null
    throw e
  })
  return areaTable
}

/** 位置の市区町村コード（地理院）。海の上などで見つからなければ null */
async function muniCodeAt(p: LatLon): Promise<string | null> {
  const res = await fetch(
    `https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${p.lat.toFixed(5)}&lon=${p.lon.toFixed(5)}`,
  )
  if (!res.ok) throw new Error(`gsi-reverse-${res.status}`)
  const data = (await res.json()) as { results?: { muniCd?: string } }
  const cd = data.results?.muniCd
  return cd && /^\d{4,5}$/.test(cd) ? cd.padStart(5, '0') : null
}

/** 海の上の位置（港の中の桟橋など）は、まわりのこの距離 (m) に陸を探す */
const LAND_RINGS_M = [500, 1500, 4000]
const nearestMuni = new Map<string, string | null>()

/** 位置の市区町村コード。海の上なら、近くの陸の市区町村。沖で見つからなければ null */
async function muniCode(p: LatLon): Promise<string | null> {
  const key = `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`
  const known = nearestMuni.get(key)
  if (known !== undefined) return known
  let found = await muniCodeAt(p)
  for (const r of LAND_RINGS_M) {
    if (found) break
    const around = Array.from({ length: 8 }, (_, i) => {
      const a = (i * Math.PI) / 4
      return { lat: p.lat + (r * Math.cos(a)) / 111_320, lon: p.lon + (r * Math.sin(a)) / (111_320 * Math.cos((p.lat * Math.PI) / 180)) }
    })
    found = (await Promise.all(around.map(muniCodeAt))).find((c) => c !== null) ?? null
  }
  nearestMuni.set(key, found)
  return found
}

/** 日本の周辺か（それ以外では気象庁の情報は使わない） */
export function inJapan(p: LatLon): boolean {
  return p.lat > 20 && p.lat < 46.5 && p.lon > 122 && p.lon < 154.5
}

export interface AreaWarnings {
  area: JmaArea
  list: JmaWarning[]
  reportAt: string | null
}

export async function fetchWarnings(p: LatLon, lang: 'ja' | 'en'): Promise<AreaWarnings | null> {
  if (!inJapan(p)) return null
  const cd = await muniCode(p)
  if (!cd) return null
  const area = findArea(cd, await loadAreaTable())
  if (!area) return null
  const res = await fetch(`https://www.jma.go.jp/bosai/warning/data/r8/${area.office}.json`)
  if (!res.ok) throw new Error(`jma-warning-${res.status}`)
  return { area, ...warningsFor((await res.json()) as WarningReport[], area.class20, lang) }
}

/** 気象庁のページ（その地域の注意報・警報） */
export function jmaPageUrl(area: JmaArea): string {
  return `https://www.jma.go.jp/bosai/warning/#area_type=class20s&area_code=${area.class20}&lang=ja`
}
