import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BottomDock, type Tab } from './components/BottomDock.tsx'
import { ChartPage } from './components/ChartPage.tsx'
import { checkedToday, checklistItems } from './equipment.ts'
import { Header } from './components/Header.tsx'
import { RenewalNotice } from './components/RenewalNotice.tsx'
import type { LatLon } from './geo.ts'
import { useConditions, weatherTime } from './hooks/useConditions.ts'
import { useGeolocation } from './hooks/useGeolocation.ts'
import { useGoogleAuth } from './hooks/useGoogleAuth.ts'
import { useJmaWarnings } from './hooks/useJmaWarnings.ts'
import { marksToHazards, useOsmHazards } from './hooks/useHazards.ts'
import { useLog } from './hooks/useLog.ts'
import { useMinute } from './hooks/useMinute.ts'
import { useSync } from './hooks/useSync.ts'
import { useWakeLock } from './hooks/useWakeLock.ts'
import { useI18n } from './i18n/useI18n.ts'
import { loadProfile, saveProfile, upcomingRenewals, type Profile } from './profile.ts'
import { portLevels, sunsetAlert, tideAlert, tideCrossing, waveRisk } from './safety.ts'
import { sunTimes } from './sun.ts'
import { usePortTide } from './hooks/usePortTide.ts'
import { loadSettings, saveSettings, SETTINGS_KEY, type Settings } from './settings.ts'
import { loadMsil, MSIL_KEY, saveMsil, type MsilSettings } from './msil.ts'
import { LANG_STORAGE_KEY, savedLang, type Lang } from './i18n/context.ts'
import { loadPrefStamps, savePrefStamps, type PrefSection, type PrefStamps, type PrefValues } from './prefs.ts'
import { applyTheme, loadTheme, saveTheme, THEME_STORAGE_KEY, type ThemePreference } from './theme.ts'
import type { TrackPoint } from './types.ts'
import { assessTrend } from './warning.ts'

// 最初に開く「航行」（海図）以外の画面は、開いた時に読み込む（最初の表示を速くする）。
// オフライン用には、どれもあらかじめ端末に保存される（PWA のプリキャッシュ）
const DocsPage = lazy(() => import('./components/DocsPage.tsx').then((m) => ({ default: m.DocsPage })))
const EquipmentPage = lazy(() => import('./components/EquipmentPage.tsx').then((m) => ({ default: m.EquipmentPage })))
const LogPage = lazy(() => import('./components/LogPage.tsx').then((m) => ({ default: m.LogPage })))
const SettingsPage = lazy(() => import('./components/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage })))
const TidePage = lazy(() => import('./components/TidePage.tsx').then((m) => ({ default: m.TidePage })))
const SeaPage = lazy(() => import('./components/SeaPage.tsx').then((m) => ({ default: m.SeaPage })))

type View = Tab | 'log' | 'equip'

export default function App() {
  const { t, lang, setLang } = useI18n()
  // ヘルプの「戻る」から来た時（#settings）は、設定の画面を開く
  const [view, setView] = useState<View>(() => (location.hash === '#settings' ? 'settings' : 'chart'))
  const geo = useGeolocation()
  const fix = geo.fix
  const [settings, setSettingsState] = useState<Settings>(loadSettings)
  const [profile, setProfileState] = useState<Profile>(loadProfile)
  const profileRef = useRef(profile)
  profileRef.current = profile
  const [shownTrack, setShownTrack] = useState<TrackPoint[] | null>(null)
  const [focus, setFocus] = useState<(LatLon & { zoom?: number; key: number }) | null>(null)

  const auth = useGoogleAuth()
  const requestSync = useRef<() => void>(() => {})
  const [autoReturned, setAutoReturned] = useState(false)
  const log = useLog(
    geo.stale ? null : fix,
    () => requestSync.current(),
    () => {
      setAutoReturned(true)
      navigator.vibrate?.([200, 100, 200])
    },
  )

  const [msil, setMsilState] = useState<MsilSettings>(loadMsil)
  const [theme, setThemeState] = useState<ThemePreference>(loadTheme)

  // 設定は、変えた日時をまとまりごとに記録して、Google ドライブの prefs.json で別の端末と共通にする
  const prefStamps = useRef<PrefStamps>(loadPrefStamps({ settings: SETTINGS_KEY, msil: MSIL_KEY, lang: LANG_STORAGE_KEY, theme: THEME_STORAGE_KEY }))
  const touchPref = (key: PrefSection) => {
    prefStamps.current = { ...prefStamps.current, [key]: Date.now() }
    savePrefStamps(prefStamps.current)
    requestSync.current()
  }
  const prefValues = useRef<PrefValues>({ settings, msil, lang: savedLang(), theme })
  prefValues.current = { settings, msil, lang: savedLang(), theme }

  const setMsil = (m: MsilSettings) => {
    setMsilState(m)
    saveMsil(m)
    touchPref('msil')
  }

  const setSettings = (s: Settings) => {
    setSettingsState(s)
    saveSettings(s)
    touchPref('settings')
  }

  const chooseLang = (l: Lang) => {
    setLang(l)
    touchPref('lang')
  }

  const chooseTheme = (v: ThemePreference) => {
    setThemeState(v)
    saveTheme(v)
    applyTheme(v)
    touchPref('theme')
  }

  const setLangRef = useRef(setLang)
  setLangRef.current = setLang
  const prefsAccess = useMemo(
    () => ({
      get: () => ({ values: prefValues.current, stamps: prefStamps.current }),
      apply: (values: Partial<PrefValues>, stamps: PrefStamps) => {
        prefStamps.current = stamps
        savePrefStamps(stamps)
        if (values.settings) {
          setSettingsState(values.settings)
          saveSettings(values.settings)
        }
        if (values.msil) {
          setMsilState(values.msil)
          saveMsil(values.msil)
        }
        if (values.lang) setLangRef.current(values.lang)
        if (values.theme) {
          setThemeState(values.theme)
          saveTheme(values.theme)
          applyTheme(values.theme)
        }
      },
    }),
    [],
  )

  /** 出航地・ボート・書類を変える。変えた日時を付けて保存し、同期する */
  const updateProfile = useCallback((update: (p: Profile) => Profile) => {
    const next = { ...update(profileRef.current), updatedAt: Date.now() }
    profileRef.current = next
    setProfileState(next)
    saveProfile(next)
    requestSync.current()
  }, [])

  const profileAccess = useMemo(
    () => ({
      get: () => profileRef.current,
      apply: (p: Profile) => {
        profileRef.current = p
        setProfileState(p)
        saveProfile(p)
      },
    }),
    [],
  )
  // トークンの取り直しを待つ間は、ドライブとの同期をしない
  const sync = useSync(auth.needsReauth ? null : auth.account, profileAccess, prefsAccess, () => void log.reload(), auth.expire)
  requestSync.current = sync.request

  const port = profile.ports.find((p) => p.id === profile.activePortId) ?? profile.ports[0] ?? null
  // 「出港」を押してから帰港するまでが「航行モード」
  const underway = log.activeTrack !== null
  // 記録中は、どの画面を見ていても画面を消さない（画面が消えると位置が届かず、記録が止まる）
  useWakeLock(underway)
  // 天気・波・潮・日の出の基準の場所: 海に出るまでは出航地、出港してからは現在地（出航地が未登録なら現在地）
  // 波・気象と日没・干満の画面では、現在地と出航地を切り替えられる（出港・帰港した時は、自動の選択に戻す）
  const [basisChoice, setBasisChoice] = useState<'here' | 'port' | null>(null)
  const [basisFor, setBasisFor] = useState(underway)
  if (basisFor !== underway) {
    setBasisFor(underway)
    setBasisChoice(null)
  }
  const basisIsHere = !port || (basisChoice ?? (underway ? 'here' : 'port')) === 'here'
  const basis = basisIsHere ? fix : port
  const basisLabel = basisIsHere ? (underway ? t('basis.underway') : t('basis.here')) : t('basis.port', { port: port.name })
  const conditions = useConditions(basis)
  // 危険物（暗岩・洗岩など）: 航行モード中は現在地、それ以外は見ている地図の周り
  const [mapCenter, setMapCenter] = useState<LatLon | null>(null)
  const osmHazards = useOsmHazards(underway ? fix : (mapCenter ?? basis))
  const hazards = useMemo(() => [...osmHazards, ...marksToHazards(log.marks)], [osmHazards, log.marks])
  const warnings = useJmaWarnings([port, underway ? fix : null], lang)

  // 波・気象のボタンの「！」: 気象庁の注意報・警報・波高の危険・気圧の急な低下
  const data = conditions.data
  const alert =
    warnings.areas.some((a) => a.list.length > 0) ||
    (data?.marine ? waveRisk(data.marine.waves, profile.boat.dangerWave, Date.now()).level === 'warning' : false) ||
    (data?.weather ? assessTrend(data.weather.pressure, t, weatherTime(data)).level === 'warning' : false)

  // 日没・干満のボタンの「！」: 出航地の危険潮位が近い・日没が近い（日出から日没までの航行限定の船）
  const portTide = usePortTide(port)
  useMinute()
  const now = Date.now()
  const here = basis
  const noon = new Date(now)
  noon.setHours(12, 0, 0, 0)
  const tideWarn =
    (port !== null && portTide.seaLevel.length > 0 && tideAlert(tideCrossing(portLevels(port, portTide.seaLevel), port.dangerLevel, now), now)) ||
    (here !== null && sunsetAlert(sunTimes(noon.getTime(), here.lat, here.lon).sunset, now, profile.boat.daylightOnly, log.activeTrack !== null))

  // 法定備品のチェックの進み具合（今日チェックした数 / 項目の数）
  const equipItems = checklistItems(profile.equipment, profile.boat.type, profile.boat.daylightOnly, lang).filter((i) => !profile.equipment.hidden.includes(i.id))
  const equipChecked = checkedToday(profile.equipment, now)
  const equipTotal = equipItems.length
  const equipDone = equipItems.filter((i) => equipChecked.includes(i.id)).length

  // 免許の更新・次回の船舶検査（1か月前から知らせる）
  const renewals = useMemo(() => upcomingRenewals(profile, noon.getTime()), [profile, noon.getTime()]) // eslint-disable-line react-hooks/exhaustive-deps

  const go = (tab: View) => {
    setView(tab)
    window.scrollTo({ top: 0 })
  }

  // 航跡の記録中は、新しい版への切り替えを待つ（public/appver.js）
  const recordingTrack = log.activeTrack !== null
  useEffect(() => {
    ;(window as Window & { appBusy?: () => boolean }).appBusy = () => recordingTrack
  }, [recordingTrack])

  return (
    <div className={`app${view === 'chart' ? ' app-chart' : ''}`}>
      <Header auth={auth} sync={sync} unsyncedCount={log.unsyncedCount} />
      {autoReturned && (
        <p className="banner banner-none" role="status" onClick={() => setAutoReturned(false)}>
          ⚓ {t('track.autoReturned')}
        </p>
      )}
      {view !== 'chart' && <RenewalNotice renewals={renewals} onOpen={() => go('docs')} />}

      {view === 'chart' && (
        <>
          <ChartPage
            geo={geo}
            log={log}
            profile={profile}
            settings={settings}
            onSettings={setSettings}
            onSelectPort={(id) => updateProfile((p) => ({ ...p, activePortId: id }))}
            shownTrack={shownTrack}
            onClearShown={() => setShownTrack(null)}
            focus={focus}
            hazards={osmHazards}
            msil={msil}
            onMsil={setMsil}
            onMapCenter={setMapCenter}
          />
          <button className="secondary log-open" onClick={() => go('log')}>
            📒 {t('log.open', { tracks: log.tracks.length, marks: log.marks.length })}
          </button>
          <button className="secondary log-open" onClick={() => go('equip')}>
            ✅ {t('equip.open', { done: equipDone, total: equipTotal })}
          </button>
        </>
      )}

      {/* 開いた時に読み込む画面（読み込み中は、一瞬だけ「読み込み中…」） */}
      <Suspense fallback={<p className="muted">{t('common.loading')}</p>}>
      {view === 'equip' && <EquipmentPage profile={profile} onChange={updateProfile} onBack={() => go('chart')} />}

      {view === 'log' && (
        <LogPage
          log={log}
          account={auth.account}
          onBack={() => go('chart')}
          onShowTrack={(points) => {
            setShownTrack(points)
            go('chart')
          }}
          onShowMark={(at) => {
            setFocus({ lat: at.lat, lon: at.lon, zoom: 15, key: Date.now() })
            go('chart')
          }}
        />
      )}

      {(view === 'sea' || view === 'tide') && (
        <div className="basis-bar">
          <p className="basis" role="note">
            📍 {basisLabel}
          </p>
          {port && (
            <div className="seg basis-seg" role="radiogroup" aria-label={t('basis.choose')}>
              <button role="radio" aria-checked={basisIsHere} className={basisIsHere ? 'on' : ''} onClick={() => setBasisChoice('here')}>
                📍 {t('basis.optHere')}
              </button>
              <button role="radio" aria-checked={!basisIsHere} className={!basisIsHere ? 'on' : ''} onClick={() => setBasisChoice('port')}>
                🏠 {t('basis.optPort')}
              </button>
            </div>
          )}
          {basisIsHere && !fix && <p className="muted small">{t('pos.waiting')}</p>}
        </div>
      )}

      {view === 'sea' && (
        <SeaPage
          safety={{
            fix,
            conditions: data,
            profile,
            warnings,
            hazards,
            underway,
            onSelectPort: (id) => updateProfile((p) => ({ ...p, activePortId: id })),
            onOpenSettings: () => go('settings'),
          }}
          weather={{ state: conditions, onRefresh: () => void conditions.refresh(), unit: settings.windUnit, at: basis ?? data?.at ?? null }}
          wave={{ marine: data?.marine ?? null, dangerWave: profile.boat.dangerWave }}
          position={{ geo }}
        />
      )}

      {view === 'tide' && <TidePage at={basis ?? data?.at ?? null} conditions={data} profile={profile} underway={basisIsHere} />}

      {view === 'docs' && <DocsPage profile={profile} onChange={updateProfile} signedIn={auth.account !== null} sync={sync} />}

      {view === 'settings' && (
        <SettingsPage
          auth={auth}
          sync={sync}
          unsyncedCount={log.unsyncedCount}
          profile={profile}
          onProfile={updateProfile}
          settings={settings}
          onSettings={setSettings}
          here={fix}
          msil={msil}
          onMsil={setMsil}
          onLang={chooseLang}
          theme={theme}
          onTheme={chooseTheme}
        />
      )}

      </Suspense>

      <BottomDock tab={view === 'log' || view === 'equip' ? 'chart' : view} onTab={go} recording={log.activeTrack !== null} alert={alert} tideAlert={tideWarn} docsAlert={renewals.length > 0} />
      <div data-appver />
    </div>
  )
}
