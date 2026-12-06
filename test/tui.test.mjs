import assert from "node:assert/strict"
import test from "node:test"
import { createTestApp } from "tui"
import { createDashboard } from "../apps/tui/dist/dashboard.js"

function snapshot(alpha, beta) {
  const program = state => ({ id: "", state, app: "codex", updatedAt: "2026-12-07T00:00:00Z" })
  return {
    sessions: [{
      id: "session:work",
      label: "Project",
      windows: [{
        id: "window:app",
        label: "Agent",
        panes: [
          { id: "block:alpha", label: "first", programs: [program(alpha)] },
          { id: "block:beta", label: "second", programs: [program(beta)] },
        ],
      }],
    }],
  }
}

test("a changed row is highlighted without opening, and Enter preserves selection after reorder", async () => {
  const opened = []
  const dashboard = createDashboard({
    async open(target) { opened.push(target) },
    redraw: () => { app.frame.redraw(); app.settle() },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 75, rows: 12 })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  app.settle()
  assert.match(app.screen().join("\n"), /›\s+working.*first/)
  dashboard.update({
    state: "live",
    snapshot: snapshot("working", "blocked"),
    changes: [{ blockId: "block:beta", statusChanged: true, ownerChanged: true }],
  })
  app.settle()
  const output = app.screen()
  assert.match(output[2], /SC\s+blocked.*second/)
  assert.match(output[3], /›\s+working.*first/)
  assert.deepEqual(opened, [])
  app.press("enter")
  assert.deepEqual(opened, [{ sessionId: "session:work", windowId: "window:app", blockId: "block:alpha" }])
  await new Promise(resolve => setImmediate(resolve))
})

test("shows empty, disconnected and open-failure states", async () => {
  let quit = false
  let deny
  const dashboard = createDashboard({
    open: () => new Promise((_, reject) => { deny = reject }),
    redraw: () => { app.frame.redraw(); app.settle() },
    quit() { quit = true },
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 80, rows: 12 })
  dashboard.update({ state: "live", snapshot: { sessions: [] }, changes: [] })
  app.settle()
  assert.match(app.screen().join("\n"), /No Rex panes/)
  dashboard.update({ state: "reconnecting", snapshot: snapshot("working", "idle"), error: "fixture offline" })
  app.settle()
  assert.match(app.screen().join("\n"), /Reconnecting.*fixture offline/)
  app.press("down")
  app.press("enter")
  app.press("up")
  deny(new Error("Remote Control is disabled"))
  await new Promise(resolve => setImmediate(resolve))
  const screen = app.screen().join("\n")
  assert.match(screen, /›\s+working.*first/)
  assert.match(screen, /Remote Control is disabled · Project \/ Agent \/ second/)
  app.press("q")
  assert.ok(quit)
})

test("Enter opens the newly selected tab when the terminal batches it with Down", () => {
  const opened = []
  const dashboard = createDashboard({
    async open(target) { opened.push(target) },
    redraw: () => { app.frame.redraw(); app.settle() },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 75, rows: 12 })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  app.input("\x1b[200~\x1b[B\r\x1b[201~")
  assert.deepEqual(opened, [])
  app.input("\x1b[B\r")
  assert.deepEqual(opened, [{ sessionId: "session:work", windowId: "window:app", blockId: "block:beta" }])
})
