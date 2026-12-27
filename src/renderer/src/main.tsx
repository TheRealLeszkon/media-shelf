// Fast Refresh preamble as a module (dev only; empty in production) so the CSP needs no inline script.
import '@vitejs/plugin-react/preamble'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { MediaShelfApi } from '@shared/ipc'
import { App } from './App'
import './styles/global.css'

async function start() {
  let api: MediaShelfApi | undefined = window.mediaShelf
  // Opened outside Electron (plain browser during UI work): use the in-memory mock. Separate chunk.
  if (!api) api = (await import('./mocks/preview')).createPreviewApi()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App api={api} />
    </StrictMode>
  )
}

void start()
