import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { I18nProvider } from './i18n/I18nProvider.tsx'
import { applyTheme, loadTheme } from './theme.ts'

applyTheme(loadTheme())

// 端末の空きが少なくなっても、記録・写真・保存した海図をブラウザに消されにくくする（対応していなければ何もしない）
void navigator.storage?.persist?.().catch(() => {})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
)
