import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { I18nProvider } from './i18n/I18nProvider.tsx'
import { applyTheme, loadTheme } from './theme.ts'

applyTheme(loadTheme())

// 端末の空きが少なくなっても、記録・写真・保存した海図をブラウザに消されにくくする（対応していなければ何もしない）
void navigator.storage?.persist?.().catch(() => {})

// 新しい版に入れ替わった後、開いたままの古い画面は、後から読み込む部品（波・気象、設定など）を読めず、画面が真っ白になる。
// その時は読み込み直す（記録中の航跡は端末に残っていて、続きから記録する）。すぐ繰り返さないよう、1分に1回まで
window.addEventListener('vite:preloadError', () => {
  try {
    const key = 'oceanlog-chunk-reload'
    if (Date.now() - (Number(sessionStorage.getItem(key)) || 0) < 60_000) return
    sessionStorage.setItem(key, String(Date.now()))
  } catch {
    return
  }
  location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
)
