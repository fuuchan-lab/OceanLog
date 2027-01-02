import L from 'leaflet'
// 地図を回す（航行モード中に、スマホの向きに合わせる）。leaflet-rotate は L（グローバル）を書き換える
import 'leaflet-rotate'
import 'leaflet/dist/leaflet.css'
import { useEffect, useRef } from 'react'
import type { LatLon } from '../geo.ts'
import type { Fix } from '../hooks/useGeolocation.ts'
import type { HomePort } from '../profile.ts'
import { isValidTileUrl, type Settings } from '../settings.ts'
import { BASE_LAYERS, GEBCO_WMS, SEAMARKS } from '../tiles.ts'
import { MARK_ICONS, type Mark, type TrackPoint } from '../types.ts'
import { GAP_MS, splitSegments } from '../voyage.ts'
import type { Hazard, WaterLevel } from '../hazards.ts'
import type { MsilSettings } from '../msil.ts'
import { coastalLayer } from './coastalLayer.ts'
import { msilLayer } from './msilLayer.ts'
import { chartOverlay } from './chartOverlay.ts'
import type { UserChart } from '../chartGeo.ts'
import type { VesselKind } from '../vessels.ts'

/** 地図に出す周りの船（AIS）。位置は推定済み、文言は翻訳済みで受け取る */
export interface VesselMarker {
  id: number
  lat: number
  lon: number
  /** 向き（度、真方位）。分からなければ null */
  heading: number | null
  kind: VesselKind
  moving: boolean
  /** 近づいてくる船（最接近が近い） */
  warn: boolean
  /** 地図の上の名前（短く） */
  name: string
  /** タップした時の説明（複数行） */
  detail: string[]
}

interface Props {
  settings: Settings
  fix: Fix | null
  follow: boolean
  /** 地図を指で動かしたら、現在地の追従をやめる */
  onUserMove: () => void
  livePoints: TrackPoint[]
  /** 一覧から選んで表示している航跡 */
  shownTrack: TrackPoint[] | null
  marks: Mark[]
  ports: HomePort[]
  /** この位置へ移動する（一覧で地点を選んだ時など）。値が変わるたびに動く */
  focus: (LatLon & { zoom?: number; key: number }) | null
  onMarkClick: (mark: Mark) => void
  /** 地図の中心が変わった時（地点の登録・海図の保存の範囲に使う） */
  onCenter: (center: LatLon, zoom: number) => void
  /** OpenSeaMap に登録された危険物（暗岩・洗岩・沈船など） */
  hazards: Hazard[]
  /** 海しるの項目（自分のキーで表示） */
  msil: MsilSettings
  onMsilError: () => void
  /** 等深線の図を切り抜くための、今の海岸線が取得できなかった時 */
  onDepthError: () => void
  /** 地図を回す角度（度、時計回り）。0 なら北が上 */
  rotation: number
  /** 自分で撮影・アップロードした海図（位置合わせ済みのものを重ねる） */
  userCharts: UserChart[]
  /** 周りの船（AIS） */
  vessels: VesselMarker[]
}

type RotatableMap = L.Map & { setBearing: (deg: number) => void; getBearing: () => number }

/** 前に見ていた場所（別の画面に切り替えて戻った時に、同じ所を開く） */
let lastView: { center: L.LatLngExpression; zoom: number } | null = null

/**
 * 船の絵の向き。地図を回した分は CSS の変数 --map-rot で足す。
 * 向きを変えている間は1秒に何度も角度が変わるので、そのたびに絵を作り直さず、変数1つを書き換えて回す
 */
const turn = (course: number) => `transform:rotate(calc(${course}deg + var(--map-rot, 0deg)))`
const roundCourse = (course: number | null) => (course === null ? null : Math.round(course) % 360)

const shipIcon = (course: number | null) =>
  L.divIcon({
    className: 'ship-icon',
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    html:
      course === null
        ? '<svg viewBox="0 0 34 34"><circle cx="17" cy="17" r="8" class="ship-body"/><circle cx="17" cy="17" r="3" fill="#fff"/></svg>'
        : `<svg viewBox="0 0 34 34" style="${turn(course)}"><path d="M17 3 25 29 17 24 9 29z" class="ship-body"/></svg>`,
  })

/** 海図の記号に近い絵（暗岩: ＋と点線の円、洗岩: ＋と4つの点、干出岩: ＊、沈船、障害物） */
function hazardSvg(kind: Hazard['kind'], level: WaterLevel): string {
  const cross = '<path d="M16 7v18M7 16h18"/>'
  if (kind === 'wreck') return '<path d="M5 18h22M10 18v-7M16 18v-9M22 18v-7"/><circle cx="16" cy="16" r="13" class="hz-danger"/>'
  if (kind === 'obstruction') return '<circle cx="16" cy="16" r="10" class="hz-danger"/><text x="16" y="19.5" text-anchor="middle">Ob</text>'
  if (level === 'submerged') return `${cross}<circle cx="16" cy="16" r="12" class="hz-danger"/>`
  if (level === 'awash') return `${cross}<circle cx="10" cy="10" r="1.8" class="hz-dot"/><circle cx="22" cy="10" r="1.8" class="hz-dot"/><circle cx="10" cy="22" r="1.8" class="hz-dot"/><circle cx="22" cy="22" r="1.8" class="hz-dot"/>`
  if (level === 'covers') return '<path d="M16 6v20M7.3 11l17.4 10M7.3 21l17.4-10"/>'
  return '<circle cx="16" cy="16" r="5" class="hz-dot"/>'
}

export const hazardIcon = (kind: Hazard['kind'], level: WaterLevel, mine = false) =>
  L.divIcon({
    className: `hazard-icon${mine ? ' hazard-mine' : ''}`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    // 白い縁取りは、同じ形を太い白線で下に描く（filter の影は、数が多いと地図を動かす時に重い）
    html: `<svg viewBox="0 0 32 32"><g class="hz-halo">${hazardSvg(kind, level)}</g>${hazardSvg(kind, level)}</svg>`,
  })

/** 周りの船: 上から見た船の形を、向いている方向に回す。向きが分からなければ菱形 */
const vesselIcon = (kind: VesselKind, moving: boolean, warn: boolean, course: number | null) =>
  L.divIcon({
    className: `vessel-icon vessel-${kind}${moving ? '' : ' vessel-moored'}${warn ? ' vessel-warn' : ''}`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    html:
      course === null
        ? '<svg viewBox="0 0 26 26"><path d="M13 5 21 13 13 21 5 13z" class="vessel-body"/></svg>'
        : `<svg viewBox="0 0 26 26" style="${turn(course)}">${warn ? '<circle cx="13" cy="13" r="12" class="vessel-ring"/>' : ''}<path d="M13 2C16 5 17.5 9 17.5 14V23H8.5V14C8.5 9 10 5 13 2z" class="vessel-body"/></svg>`,
  })

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const markIcon = (emoji: string, cls = '') =>
  L.divIcon({ className: `mark-icon ${cls}`, iconSize: [30, 30], iconAnchor: [15, 28], html: `<span>${emoji}</span>` })

/** 航跡の点（1分おき）。タップで時刻 */
const trackDot = (p: TrackPoint, cls: string) =>
  L.circleMarker([p.lat, p.lon], { radius: 3.5, className: `${cls}-dot`, weight: 1.5 }).bindTooltip(
    new Date(p.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  )

/** 航跡の表示: 点（1分おき）・区間の中は実線・記録がない区間は点線。line は最後の区間の線 */
function trackLayer(points: TrackPoint[], cls: string): { group: L.LayerGroup; line: L.Polyline | null } {
  const group = L.layerGroup()
  let line: L.Polyline | null = null
  const segments = splitSegments(points)
  segments.forEach((seg, i) => {
    line = L.polyline(seg.map((p) => [p.lat, p.lon] as L.LatLngTuple), { className: cls, weight: 3 })
    group.addLayer(line)
    const next = segments[i + 1]
    if (next) {
      const a = seg[seg.length - 1]
      const b = next[0]
      group.addLayer(L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { className: `${cls} track-gap`, weight: 2, dashArray: '4 6' }))
    }
  })
  for (const p of points) group.addLayer(trackDot(p, cls))
  return { group, line }
}

/** Leaflet の地図（海図）。React からは、表示する中身を渡すだけにする */
export function MapView({ settings, fix, follow, onUserMove, livePoints, shownTrack, marks, ports, focus, onMarkClick, onCenter, hazards, msil, onMsilError, onDepthError, rotation, userCharts, vessels }: Props) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const layers = useRef<{
    base?: L.TileLayer
    seamarks?: L.TileLayer
    depth?: L.GridLayer
    myCharts?: L.GridLayer
    custom?: L.TileLayer
    ship?: L.Marker
    shipCourse?: number | null
    accuracy?: L.Circle
    live?: { group: L.LayerGroup; line: L.Polyline | null; points: TrackPoint[] }
    shown?: L.LayerGroup
    marks?: L.LayerGroup
    ports?: L.LayerGroup
    hazards?: L.LayerGroup
    msil?: L.TileLayer[]
    vessels?: L.LayerGroup
    vesselMarkers?: Map<number, { marker: L.Marker; sig: string }>
  }>({})
  const cb = useRef({ onUserMove, onMarkClick, onCenter, onMsilError, onDepthError })
  useEffect(() => {
    cb.current = { onUserMove, onMarkClick, onCenter, onMsilError, onDepthError }
  })

  // 地図を作る（1回だけ）
  useEffect(() => {
    if (!el.current || map.current) return
    const start = fix ?? ports[0] ?? { lat: 35.3, lon: 139.5 }
    // 回転は、アプリが setBearing で決める（指での回転・プラグインのボタンやコンパスは使わない）
    const options = { zoomControl: true, attributionControl: true, rotate: true, bearing: 0, rotateControl: false, touchRotate: false, shiftKeyRotate: false, compassBearing: false }
    const m = L.map(el.current, options as L.MapOptions).setView(lastView?.center ?? [start.lat, start.lon], lastView?.zoom ?? (fix ? 13 : 10))
    L.control.scale({ imperial: false, metric: true, position: 'bottomleft' }).addTo(m)
    m.on('dragstart', () => cb.current.onUserMove())
    const report = () => {
      const c = m.getCenter()
      lastView = { center: c, zoom: m.getZoom() }
      cb.current.onCenter({ lat: c.lat, lon: c.lng }, m.getZoom())
    }
    m.on('moveend', report)
    report()
    map.current = m
    // 画面の切り替えで大きさが変わった時に、タイルを読み直す
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => m.invalidateSize()) : null
    ro?.observe(el.current)
    return () => {
      ro?.disconnect()
      m.remove()
      map.current = null
      layers.current = {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 地図の種類・海図記号・自分で用意したタイル
  useEffect(() => {
    const m = map.current
    if (!m) return
    const l = layers.current
    l.base?.remove()
    l.seamarks?.remove()
    l.custom?.remove()
    l.depth?.remove()
    l.depth = undefined
    if (settings.baseLayer === 'gebco') {
      l.base = L.tileLayer.wms(GEBCO_WMS.url, { layers: GEBCO_WMS.layers, format: 'image/png', attribution: GEBCO_WMS.attribution, maxZoom: 18 })
    } else {
      const src = BASE_LAYERS[settings.baseLayer]
      l.base = L.tileLayer(src.url, { attribution: src.attribution, maxZoom: 18, maxNativeZoom: src.maxZoom })
    }
    l.base.addTo(m)
    // 等深線（地理院の沿岸海域土地条件図）。古い調査の図なので、今の水面の所だけに重ねる
    if (settings.gsiDepth) l.depth = coastalLayer(() => cb.current.onDepthError()).addTo(m)
    if (isValidTileUrl(settings.customTileUrl)) {
      l.custom = L.tileLayer(settings.customTileUrl, { attribution: settings.customTileAttribution, maxZoom: 18, opacity: 0.9 }).addTo(m)
    }
    if (settings.seamarks) {
      l.seamarks = L.tileLayer(SEAMARKS.url, { attribution: SEAMARKS.attribution, maxZoom: 18 }).addTo(m)
    }
  }, [settings.baseLayer, settings.seamarks, settings.customTileUrl, settings.customTileAttribution, settings.gsiDepth])

  // 自分の海図（写真・スキャン）。基準点・画像が変わったら作り直す
  const chartsSig = settings.myCharts ? userCharts.map((c) => `${c.id}:${c.points.map((p) => `${p.px},${p.py},${p.lat},${p.lon}`).join(';')}`).join('|') : ''
  useEffect(() => {
    const m = map.current
    if (!m) return
    const l = layers.current
    l.myCharts?.remove()
    l.myCharts = chartsSig ? chartOverlay(userCharts, settings.myChartsOpacity).addTo(m) : undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartsSig])
  // 濃さは、作り直さずに変える
  useEffect(() => {
    layers.current.myCharts?.setOpacity(settings.myChartsOpacity)
  }, [settings.myChartsOpacity])

  // 自船の位置
  useEffect(() => {
    const m = map.current
    if (!m || !fix) return
    const l = layers.current
    const ll: L.LatLngExpression = [fix.lat, fix.lon]
    const course = roundCourse(fix.course)
    if (!l.ship) {
      l.accuracy = L.circle(ll, { radius: fix.accuracy, className: 'accuracy-circle', interactive: false }).addTo(m)
      l.ship = L.marker(ll, { icon: shipIcon(course), zIndexOffset: 1000, interactive: false }).addTo(m)
    } else {
      l.ship.setLatLng(ll)
      if (l.shipCourse !== course) l.ship.setIcon(shipIcon(course))
      l.accuracy?.setLatLng(ll).setRadius(fix.accuracy)
    }
    l.shipCourse = course
    if (follow) m.panTo(ll, { animate: true })
  }, [fix, follow])

  // 地図を回す（1° 未満の変化は無視して、描き直しを減らす）
  useEffect(() => {
    const m = map.current as RotatableMap | null
    if (!m?.setBearing) return
    const cur = m.getBearing()
    const diff = Math.abs(((rotation - cur + 540) % 360) - 180)
    if (diff < 1) return
    m.setBearing(rotation)
    el.current?.style.setProperty('--map-rot', `${rotation}deg`)
  }, [rotation])

  // 記録中の航跡: 1分おきの点と、それを結ぶ線（アプリを閉じていて記録がない区間は点線）
  useEffect(() => {
    const m = map.current
    if (!m) return
    const l = layers.current
    const prev = l.live
    const added = livePoints.at(-1)
    const last = prev?.points.at(-1)
    // 同じ区間に1点増えただけなら、全部は作り直さずに足す（長い航海では数千点になる）
    if (prev?.line && added && last && livePoints.length === prev.points.length + 1 && livePoints.at(-2) === last && added.t - last.t < GAP_MS) {
      prev.line.addLatLng([added.lat, added.lon])
      prev.group.addLayer(trackDot(added, 'track-live'))
      prev.points = livePoints
      return
    }
    prev?.group.remove()
    const next = trackLayer(livePoints, 'track-live')
    next.group.addTo(m)
    l.live = { ...next, points: livePoints }
  }, [livePoints])

  // 一覧から選んだ航跡
  useEffect(() => {
    const m = map.current
    if (!m) return
    const l = layers.current
    l.shown?.remove()
    l.shown = undefined
    if (shownTrack && shownTrack.length > 0) {
      l.shown = trackLayer(shownTrack, 'track-shown').group.addTo(m)
      m.fitBounds(L.latLngBounds(shownTrack.map((p) => [p.lat, p.lon] as L.LatLngTuple)), { padding: [30, 30] })
      cb.current.onUserMove()
    }
  }, [shownTrack])

  // 記録した地点
  useEffect(() => {
    const m = map.current
    if (!m) return
    const l = layers.current
    l.marks?.remove()
    l.marks = L.layerGroup(
      marks.map((mk) =>
        L.marker([mk.lat, mk.lon], {
          icon:
            mk.kind === 'rockSubmerged' || mk.kind === 'rockAwash'
              ? hazardIcon('rock', mk.kind === 'rockSubmerged' ? 'submerged' : 'awash', true)
              : markIcon(MARK_ICONS[mk.kind]),
          title: mk.name,
        })
          .bindTooltip(mk.name, { direction: 'top', offset: [0, -24] })
          .on('click', () => cb.current.onMarkClick(mk)),
      ),
    ).addTo(m)
  }, [marks])

  // 海しるの項目（暗岩・洗岩・海底地形など。使う人が自分で利用登録したキーで取得する）
  const msilKey = msil.key
  const msilShown = msil.layers.filter((l) => msil.enabled.includes(l.id))
  const msilSig = msilShown.map((l) => l.url).join('|')
  useEffect(() => {
    const m = map.current
    if (!m) return
    const l = layers.current
    for (const layer of l.msil ?? []) layer.remove()
    l.msil = msilKey ? msilShown.map((x) => msilLayer(x.url, msilKey, () => cb.current.onMsilError()).addTo(m)) : []
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msilKey, msilSig])

  // OpenSeaMap の危険物（暗岩・洗岩・干出岩・沈船・障害物）
  useEffect(() => {
    const m = map.current
    if (!m) return
    const l = layers.current
    l.hazards?.remove()
    l.hazards = L.layerGroup(
      hazards.map((h) =>
        L.marker([h.lat, h.lon], { icon: hazardIcon(h.kind, h.level), zIndexOffset: -100 }).bindTooltip(
          [h.name, h.depth !== null ? `${h.depth}m` : ''].filter(Boolean).join(' ') || h.kind,
        ),
      ),
    ).addTo(m)
  }, [hazards])

  // 周りの船（AIS）。毎回作り直すと開いている説明が閉じるので、船ごとに位置と絵だけ更新する
  useEffect(() => {
    const m = map.current
    if (!m) return
    const l = layers.current
    if (!l.vessels) l.vessels = L.layerGroup().addTo(m)
    const shown = (l.vesselMarkers ??= new Map())
    const keep = new Set<number>()
    for (const v of vessels) {
      keep.add(v.id)
      const course = roundCourse(v.heading)
      const sig = `${v.kind}|${v.moving}|${v.warn}|${course}`
      const html = `<b>${escapeHtml(v.name)}</b>${v.detail.map((d) => `<br>${escapeHtml(d)}`).join('')}`
      const cur = shown.get(v.id)
      if (cur) {
        cur.marker.setLatLng([v.lat, v.lon])
        if (cur.sig !== sig) cur.marker.setIcon(vesselIcon(v.kind, v.moving, v.warn, course))
        cur.marker.setPopupContent(html)
        cur.sig = sig
      } else {
        const marker = L.marker([v.lat, v.lon], { icon: vesselIcon(v.kind, v.moving, v.warn, course), zIndexOffset: v.warn ? 500 : 0, title: v.name })
          .bindPopup(html, { className: 'vessel-popup', offset: [0, -6], autoPanPaddingTopLeft: [10, 110], autoPanPaddingBottomRight: [60, 20] })
          .addTo(l.vessels)
        shown.set(v.id, { marker, sig })
      }
    }
    for (const [id, cur] of shown) {
      if (keep.has(id)) continue
      cur.marker.remove()
      shown.delete(id)
    }
  }, [vessels])

  // 出航地
  useEffect(() => {
    const m = map.current
    if (!m) return
    const l = layers.current
    l.ports?.remove()
    l.ports = L.layerGroup(
      ports.map((p) =>
        L.marker([p.lat, p.lon], { icon: markIcon('🏠', 'port-icon'), title: p.name }).bindTooltip(p.name, {
          direction: 'top',
          offset: [0, -24],
        }),
      ),
    ).addTo(m)
  }, [ports])

  useEffect(() => {
    if (focus && map.current) map.current.setView([focus.lat, focus.lon], focus.zoom ?? Math.max(map.current.getZoom(), 14))
  }, [focus])

  return <div className="map" ref={el} />
}
