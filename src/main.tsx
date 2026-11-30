/*
 * Browser entry point (loaded by index.html). Mounts <App /> inside the one
 * app-wide ErrorBoundary, so a crash in any view replaces the whole screen with
 * the "Something went wrong" card.
 * StrictMode mounts effects twice in development only, so every effect must
 * clean up after itself (see the timers in App.tsx).
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ui/ErrorBoundary'

// A deploy replaced the chunk this tab expects: reload once to pick up the new build.
window.addEventListener('vite:preloadError', (event) => {
  if (ErrorBoundary.reloadOnce()) event.preventDefault()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
