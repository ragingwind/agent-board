import { parentPort, workerData } from "node:worker_threads"
import { board } from "@vercel/board"
import { watchVercelConnection } from "./vercel.js"

const port = parentPort
if (!port) throw new Error("Vercel connection requires a worker port")

try {
  const threadUrl = typeof workerData === "string" ? workerData : undefined
  for await (const snapshot of watchVercelConnection(board(), threadUrl, new AbortController().signal)) {
    port.postMessage(snapshot)
  }
} catch {
  port.postMessage(null)
}
