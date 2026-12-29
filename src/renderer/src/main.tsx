import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { reportWindowError } from './CrashNotes'
import './styles.css'

// Errors nothing else caught are noted on this computer (#337). Nothing is sent anywhere.
window.addEventListener('error', (event) => {
  if (event.error !== undefined || event.message) reportWindowError(event.error ?? event.message)
})
window.addEventListener('unhandledrejection', (event) => reportWindowError(event.reason))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
