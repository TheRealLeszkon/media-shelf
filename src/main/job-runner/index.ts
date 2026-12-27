// Job runner utility process entry point (design D1). Started by the main process with
// utilityProcess.fork(); talks to it over process.parentPort. Never touches SQLite: main persists.
import type { MainToRunner, RunnerToMain } from '../jobs/protocol'
import { RunnerHost } from './host'

const port = process.parentPort
const host = new RunnerHost({ send: (msg: RunnerToMain) => port.postMessage(msg) })

port.on('message', (e: { data: MainToRunner }) => {
  try {
    host.handle(e.data)
  } catch (err) {
    port.postMessage({ t: 'log', level: 'error', message: String((err as Error)?.stack ?? err) } satisfies RunnerToMain)
  }
})

// Crash rather than limp on: main restarts the runner, which reloads the queue from SQLite.
process.on('uncaughtException', (err) => {
  port.postMessage({ t: 'log', level: 'error', message: String(err?.stack ?? err) } satisfies RunnerToMain)
  process.exit(1)
})
