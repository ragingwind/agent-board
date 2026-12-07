import { parentPort, workerData } from "node:worker_threads"
import { board } from "@vercel/board"
import { type VercelDisplay, watchVercelConnection } from "./vercel.js"

const port = parentPort
if (!port) throw new Error("Vercel connection requires a worker port")

try {
  const display = workerData as VercelDisplay
  for await (const snapshot of watchVercelConnection(board({ ensure: false }), display, new AbortController().signal)) {
    port.postMessage(snapshot)
  }
} catch {
  port.postMessage(null)
}
