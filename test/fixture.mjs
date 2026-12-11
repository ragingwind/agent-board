import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"

export const rexFixture = fileURLToPath(new URL("fixtures/rex.mjs", import.meta.url))
export const paneTarget = {
  sessionId: "session:alpha",
  windowId: "window:tab",
  blockId: "block:pane",
}

export function fixtureSnapshot(state, owner) {
  return {
    sessions: [
      {
        id: paneTarget.sessionId,
        label: "Build project",
        windows: [
          {
            id: paneTarget.windowId,
            label: "Build tab",
            panes: [
              {
                id: paneTarget.blockId,
                label: "First pane",
                owner,
                programs: state ? [{ id: "", state, app: "codex", updatedAt: "2026-12-07T00:00:00Z" }] : [],
              },
            ],
          },
        ],
      },
    ],
  }
}

export function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "agent-board-test-"))
  const file = name => join(dir, name)
  let stop
  t.after(async () => {
    try {
      await stop?.()
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  writeFileSync(file("calls"), "")
  writeFileSync(file("events"), "")
  function write(name, data) {
    writeFileSync(file(name + ".new"), JSON.stringify(data))
    renameSync(file(name + ".new"), file(name))
  }
  write("hosts", { hosts: [] })
  write("snapshot", fixtureSnapshot())
  write("clients", { clients: [] })
  return {
    env: {
      ...process.env,
      XDG_STATE_HOME: dir,
      REX_BOARD_FIXTURE: dir,
      REX_BIN: rexFixture,
      REX_SERVER: "",
      REX_BLOCK: "",
      REX_CLIENT: "",
    },
    write,
    stopBeforeCleanup(callback) {
      stop = callback
    },
    touch(name) {
      writeFileSync(file(name), "")
    },
    remove(name) {
      rmSync(file(name), { force: true })
    },
    event(event, server) {
      appendFileSync(
        file(server ? server + ".events" : "events"),
        (typeof event === "string" ? event : JSON.stringify(event)) + "\n",
      )
    },
    calls() {
      return readFileSync(file("calls"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line))
    },
  }
}

export function statusEvent(name = "program_status_changed") {
  return { type: "session_event", payload: { event: { type: "block_event", payload: { name } } } }
}

export async function startAgentBoard(
  t,
  env,
  args = [],
  entry = fileURLToPath(new URL("../packages/server/bin/agent-board-server.mjs", import.meta.url)),
) {
  const child = spawn(process.execPath, [entry, ...args], {
    env: { ...process.env, ...env, AGENT_BOARD_PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let stderr = ""
  child.stderr.on("data", chunk => {
    stderr += chunk
  })
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, "exit")
    child.kill()
    await exited
  })
  return Promise.race([
    once(child.stdout, "data").then(([chunk]) => new URL(chunk.toString().trim()).href),
    once(child, "exit").then(() => {
      throw new Error(`Agent Board server exited: ${stderr}`)
    }),
  ])
}

export async function until(predicate, description, wait = 4_000) {
  const end = Date.now() + wait
  while (Date.now() < end) {
    const value = await predicate()
    if (value) return value
    await delay(30)
  }
  throw new Error("Timed out waiting for " + description)
}
import { spawn } from "node:child_process"
import { once } from "node:events"
