import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { LanguageProvider } from './i18n'
import { reportWindowError } from './CrashNotes'
import { showTheme } from './ThemeChoice'
import './styles.css'

// Errors nothing else caught are noted on this computer (#337). Nothing is sent anywhere.
window.addEventListener('error', (event) => {
  if (event.error !== undefined || event.message) reportWindowError(event.error ?? event.message)
})
window.addEventListener('unhandledrejection', (event) => reportWindowError(event.reason))

// The saved look is already on the page from the first paint; this sets the same colours inline, then drops that rule (#371).
showTheme(window.studio.theme.initial)
window.studio.theme.settleFirstPaint()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </StrictMode>
)
