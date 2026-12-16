import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { detectBoardSource, readBoardEnv, readBoardSettings } from "@agent-board/sdk/config"
import { createTestApp, widthOf } from "tui"
import { agentIconLookup } from "../apps/terminal-board/dist/agent-icons.js"
import { defaultConfig, loadConfig } from "../apps/terminal-board/dist/config.js"
import { createBoardProjection } from "../packages/server/dist/projection.js"
import { createDashboard as createView, formatTerminalNotification } from "../apps/terminal-board/dist/dashboard.js"
import { generateHostAliases } from "../apps/terminal-board/dist/host-aliases.js"
import { createLayoutKeyDecoder, layoutKeyInput } from "../apps/terminal-board/dist/terminal-keys.js"

function createDashboard(options) {
  const projection = createBoardProjection()
  const view = createView(options)
  return {
    ...view,
    update(update) {
      projection.receive(update)
      view.update(projection.view())
    },
  }
}

function agentPane(id, state, title) {
  return { id, label: title, programs: [{ id: "", state, title, app: "codex" }] }
}

function snapshot(alpha, beta) {
  return {
    sessions: [
      {
        id: "session:work",
        label: "Project",
        host: "This Mac",
        windows: [
          {
            id: "window:app",
            label: "Agent",
            panes: [agentPane("block:alpha", alpha, "first"), agentPane("block:beta", beta, "second")],
          },
        ],
      },
    ],
  }
}

test("Herdr uses the adapter's states and shows the pane as its open target", () => {
  const dashboard = createView({
    async open() {},
    redraw: () => app.frame.redraw(),
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 170, rows: 14 })
  const source = {
    id: "herdr",
    label: "Herdr",
    states: [
      { id: "idle", shortcut: "i" },
      { id: "working", shortcut: "w" },
      { id: "unknown", shortcut: "u" },
    ],
  }
  const tasks = [
    { id: "build", title: "Build", state: "working", host: "Herdr", pane: "pane-1" },
    { id: "review", title: "Review", state: "idle", host: "Herdr" },
  ]
  dashboard.update({ state: "live", snapshot: { tasks, source }, ownerChangedIds: [] })
  app.settle()
  assert.match(app.screen()[0], /idle\(1\).*working\(1\).*unknown\(0\)/)
  assert.match(app.screen()[2], /○ working\s+Build.*herdr\s*$/)
  app.press("w")
  const filtered = app.screen().join("\n")
  assert.match(filtered, /\[working\(1\)\]/)
  assert.doesNotMatch(filtered, /Review/)
  app.press("m")
  const details = app.screen().join("\n")
  assert.match(details, /Status: ○ working/)
  assert.match(details, /Source: herdr/)
  assert.match(details, /Pane: pane-1/)
})

test("keeps dimmed Source and Age in fixed columns and freezes completed durations", t => {
  const start = Date.parse("2026-12-08T00:00:00Z")
  t.mock.timers.enable({ apis: ["Date"], now: start + 125_000 })
  const dashboard = createView({
    async open() {},
    redraw: () => app.frame.redraw(),
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 170, rows: 16 })
  const task = {
    id: "timed",
    title: "Build",
    state: "working",
    updatedAt: new Date(start + 5_000).toISOString(),
    startedAt: new Date(start).toISOString(),
    host: "This Mac",
    agent: "codex",
  }
  const review = {
    id: "review",
    title: "Review",
    state: "idle",
    host: "build-host",
    agent: "claude-code",
    updatedAt: new Date(start + 116_000).toISOString(),
  }
  const archive = {
    ...review,
    id: "archive",
    title: "Archive",
    host: "isla-hkm-dev-01",
    updatedAt: new Date(start - 100 * 86_400_000).toISOString(),
  }
  const update = task =>
    dashboard.update({ state: "live", snapshot: { tasks: [task, review, archive] }, ownerChangedIds: [] })
  update(task)
  app.settle()
  const [, , buildRow, reviewRow, archiveRow] = app.screen()
  const agentX = buildRow.indexOf("codex")
  assert.equal(agentX, 2)
  assert.equal(reviewRow.indexOf("claude"), agentX)
  const hostX = buildRow.indexOf("local")
  assert.equal(reviewRow.indexOf("build-host"), hostX)
  assert.equal(archiveRow.indexOf("isla-hkm-de…"), hostX)
  assert.equal(archiveRow.indexOf("100d"), 164)
  assert.match(archiveRow, /isla-hkm-de… 100d$/)
  for (const [row, y, title, host, age] of [
    [buildRow, 2, "Build", "local", "2m"],
    [reviewRow, 3, "Review", "build-host", "9s"],
    [archiveRow, 4, "Archive", "isla-hkm-de…", "100d"],
  ]) {
    assert.equal(widthOf(row), 168)
    assert.ok(row.endsWith(age))
    assert.equal(app.cell(widthOf(row.slice(0, row.indexOf(title))), y).dim, false)
    assert.equal(app.cell(widthOf(row.slice(0, row.indexOf(host))), y).dim, true)
    assert.equal(app.cell(168 - age.length, y).dim, true)
  }
  const message = `${"로그를 읽었습니다. ".repeat(9)}Final message is visible`
  update({ ...task, message })
  app.settle()
  assert.match(app.screen()[2], /…\s+local\s+2m$/)
  assert.doesNotMatch(app.screen()[2], /Final message is visible/)
  app.resize(302, 16)
  const wideRow = app.screen()[2]
  assert.ok(wideRow.includes(message))
  assert.equal(widthOf(wideRow.slice(0, wideRow.lastIndexOf("local"))), hostX + 132)
  assert.equal(widthOf(wideRow), 300)
  assert.equal(app.cell(300, 2).text, " ")
  assert.equal(app.cell(301, 2).text, " ")
  update(task)
  app.resize(170, 16)
  t.mock.timers.setTime(start + 126_000)
  app.frame.redraw()
  app.settle()
  assert.match(app.screen()[3], /claude ◌ idle\s+Review\s+build-host +10s$/)
  assert.equal(app.screen()[3].indexOf("build-host"), reviewRow.indexOf("build-host"))
  app.resize(54, 16)
  assert.match(
    app.screen().find(line => line.includes("Build")),
    / +2m$/,
  )
  app.resize(170, 16)
  app.press("m")
  assert.match(app.screen().join("\n"), /Updated: 2m ago/)
  assert.match(app.screen().join("\n"), /Elapsed: 2m 6s/)

  t.mock.timers.setTime(start + 150_000)
  app.frame.redraw()
  app.settle()
  assert.match(app.screen().join("\n"), /Elapsed: 2m 30s/)
  update({ ...task, state: "done", finishedAt: new Date(start + 150_000).toISOString() })
  t.mock.timers.setTime(start + 245_000)
  app.frame.redraw()
  app.settle()
  assert.match(app.screen().join("\n"), /Updated: 4m ago/)
  assert.match(app.screen().join("\n"), /Elapsed: 2m 30s/)
})

test("host aliases distinguish mixed families and stay unique within the display width", () => {
  const labels = [
    "isla-hkm-dev-001",
    "isla-hkm-dev-002",
    "harbor-sfo-dev-001",
    "harbor-sfo-dev-002",
    "corp-east-gpu-01",
    "corp-east-gpu-02",
    "rack_prod_eu_01",
    "rack_prod_eu_02",
    "gpu-training-west",
    "長いホストの名前東",
    "長いホストの名前西",
    "studio",
  ]
  const overrides = { "gpu-training-west": "train-west", "corp-east-gpu-01": "studio" }
  const aliases = generateHostAliases(labels, overrides)
  assert.deepEqual(aliases, generateHostAliases(labels.toReversed(), overrides))
  assert.equal(aliases.get("isla-hkm-dev-001"), "hkm-dev-001")
  assert.equal(aliases.get("harbor-sfo-dev-001"), "sfo-dev-001")
  assert.equal(aliases.get("corp-east-gpu-01"), "gpu-01")
  assert.equal(aliases.get("rack_prod_eu_01"), "eu_01")
  assert.equal(aliases.get("gpu-training-west"), "train-west")
  assert.equal(aliases.get("studio"), "studio")
  for (const width of [12, 10, 4]) {
    const values = [...generateHostAliases(labels, overrides, width).values()]
    assert.equal(values.length, labels.length)
    assert.equal(new Set(values.map(value => value.toLowerCase())).size, labels.length)
    assert.ok(values.every(value => widthOf(value) <= width))
  }
})

test("the board uses the full host inventory for aliases and keeps original names searchable", () => {
  const dashboard = createView({
    async open() {},
    redraw: () => app.frame.redraw(),
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 170, rows: 16 })
  const original = "isla-hkm-dev-001"
  dashboard.update({
    state: "live",
    snapshot: {
      hosts: [
        { label: original, state: "live" },
        { label: "isla-hkm-dev-002", state: "live" },
        { label: "harbor-sfo-dev-001", state: "reconnecting" },
      ],
      tasks: [
        { id: "host-task", title: "Build", state: "working", host: original },
        { id: "second-task", title: "Review", state: "idle", host: "isla-hkm-dev-002" },
      ],
    },
    ownerChangedIds: [],
  })
  app.settle()
  assert.match(app.screen()[2], /Build\s+hkm-dev-001$/)
  assert.match(app.screen()[3], /Review\s+dev-002$/)
  app.press("w")
  app.press("/")
  app.input(original)
  app.press("enter")
  assert.match(app.screen()[2], /Build\s+hkm-dev-001$/)
  app.press("m")
  assert.match(app.screen().join("\n"), /Source: isla-hkm-dev-001/)
})

test("an unfocused update stays colored until the row is selected, without moving focus or opening a tab", async () => {
  const opened = []
  const dashboard = createDashboard({
    async open(target) {
      opened.push(target)
    },
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 200, rows: 12 })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  app.settle()
  assert.match(app.screen().join("\n"), /^ {2}codex {2}○ working\s+first/m)
  const normalColor = app.cell(9, 3).fg
  const changed = snapshot("working", "blocked")
  dashboard.update({
    state: "live",
    snapshot: changed,
    changes: [{ blockId: "block:beta", statusChanged: true, ownerChanged: true }],
  })
  app.settle()
  const output = app.screen()
  assert.match(output[2], /◕ blocked\s+second\s+Owner changed/)
  assert.notEqual(app.cell(9, 2).fg, normalColor)
  dashboard.update({ state: "live", snapshot: changed, changes: [] })
  assert.notEqual(app.cell(9, 2).fg, normalColor)
  assert.doesNotMatch(output.join("\n"), /Updated/)
  assert.match(output[3], /^ {2}codex {2}○ working\s+first/)
  assert.equal(app.cell(9, 3).inverse, true)
  assert.deepEqual(opened, [])
  app.press("enter")
  assert.deepEqual(opened, [JSON.stringify([undefined, "block:alpha", ""])])
  await new Promise(resolve => setImmediate(resolve))

  app.press("up")
  assert.match(app.screen()[2], /^ {2}codex {2}◕ blocked\s+second/)
  assert.equal(app.cell(9, 2).inverse, true)
  assert.equal(app.cell(9, 2).fg, normalColor)
  const focused = snapshot("working", "done")
  dashboard.update({ state: "live", snapshot: focused, changes: [] })
  assert.match(app.screen()[2], /^ {2}codex {2}⬤ done\s+second/)
  app.press("down")
  assert.equal(app.cell(9, 2).fg, normalColor)

  dashboard.update({ state: "live", snapshot: changed, changes: [] })
  assert.notEqual(app.cell(9, 2).fg, normalColor)
  for (let step = 0; step < 3; step++) app.press("right")
  assert.match(app.screen()[2], /^ {2}codex {2}◕ blocked\s+second/)
  for (let step = 0; step < 4; step++) app.press("right")
  app.press("down")
  assert.equal(app.cell(9, 2).fg, normalColor)
})

test("shows empty, disconnected and open-failure states", async () => {
  let deny
  const dashboard = createDashboard({
    open: () =>
      new Promise((_, reject) => {
        deny = reject
      }),
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 120, rows: 12 })
  dashboard.update({ state: "live", snapshot: { sessions: [] }, changes: [] })
  app.settle()
  assert.match(
    app.screen()[0],
    /^inbox\(0\) {2}\| {2}\[all\(0\)\] {2}idle\(0\) {2}working\(0\) {2}blocked\(0\) {2}done\(0\) {2}error\(0\)\s+0 tasks$/,
  )
  const allStart = app.screen()[0].indexOf("[all(0)]")
  assert.equal(app.cell(allStart + 1, 0).underline, true)
  assert.equal(app.cell(allStart + 2, 0).underline, false)
  assert.equal(app.cell(allStart + 5, 0).underline, false)
  assert.equal(app.cell(app.screen()[0].indexOf("working"), 0).underline, true)
  assert.equal(app.cell(app.screen()[0].indexOf("inbox") + 4, 0).underline, true)
  assert.match(app.screen().at(-1), /^Search \/ /)
  assert.match(app.screen().join("\n"), /No tasks reported/)
  app.press("right")
  assert.match(app.screen()[0], /\[idle\(0\)\]/)
  assert.match(app.screen()[2], /No tasks in this filter/)
  app.press("left")
  const cached = snapshot("working", "idle")
  dashboard.update({ state: "live", snapshot: cached, changes: [] })
  dashboard.update({ state: "reconnecting", snapshot: cached, error: "fixture offline" })
  app.settle()
  assert.match(app.screen().join("\n"), /Reconnecting.*fixture offline/)
  app.press("down")
  app.press("enter")
  app.press("up")
  deny(new Error("Remote Control is disabled"))
  await new Promise(resolve => setImmediate(resolve))
  const screen = app.screen().join("\n")
  assert.match(screen, /^ {2}codex {2}◉ working\s+first\s+Reconnecting/m)
  assert.match(screen, /Remote Control is disabled · local \/ Project \/ Agent \/ second/)
})

test("Enter opens the newly selected tab when the terminal batches it with Down", () => {
  const opened = []
  const dashboard = createDashboard({
    async open(target) {
      opened.push(target)
    },
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 75, rows: 12 })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  app.input("\x1b[200~\x1b[B\r\x1b[201~")
  assert.deepEqual(opened, [])
  app.input("\x1b[B\r")
  assert.deepEqual(opened, [JSON.stringify([undefined, "block:beta", ""])])
})

test("remote panes show their host and pass it to tab navigation even if another host is offline", () => {
  const opened = []
  const dashboard = createDashboard({
    async open(target) {
      opened.push(target)
    },
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 215, rows: 12 })
  const data = snapshot("working", "idle")
  data.sessions[0].server = "builder"
  data.sessions[0].host = "Build host"
  data.hosts = [
    { server: "builder", label: "Build host", state: "live" },
    { server: "offline", label: "Offline host", state: "reconnecting", error: "fixture offline" },
  ]
  dashboard.update({ state: "live", snapshot: data, changes: [] })
  const screen = app.screen().join("\n")
  assert.match(screen, /1\/2 hosts/)
  assert.doesNotMatch(screen, /Project \/ Agent/)
  assert.match(screen, /codex {2}○ working\s+first\s+Build host$/m)
  assert.match(screen, /Offline host reconnecting/)
  app.press("enter")
  assert.deepEqual(opened, [JSON.stringify(["builder", "block:alpha", ""])])
})

test("shows the agent icon or fallback at the start of each row", () => {
  const dashboard = createView({
    config: {
      ...defaultConfig,
      agentIcons: {
        bespoke: fileURLToPath(new URL("../apps/terminal-board/assets/agents/chatgpt.png", import.meta.url)),
        "broken-icon": fileURLToPath(new URL("../apps/terminal-board/assets/agents/", import.meta.url)),
      },
    },
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 120, rows: 21, graphics: true })
  const matched = [
    "CHATGPT",
    "codex",
    "openai-codex",
    "claude-code",
    "gemini",
    "fx",
    "grok",
    "antigravity",
    "gemini-cli",
    "bespoke",
  ]
  const unmatched = ["cursor", "unmapped-agent"]
  const tasks = [...matched, ...unmatched, undefined, "broken-icon"].map((agent, index) => ({
    id: String(index),
    title: `Row ${index}`,
    state: "idle",
    host: "local",
    agent,
  }))
  dashboard.update({ state: "live", snapshot: { tasks }, ownerChangedIds: [] })
  const screen = app.screen()
  const fallbackRow = screen.find(line => line.includes("Row 10 "))
  const agentX = fallbackRow.indexOf("⁕")
  const hostX = fallbackRow.lastIndexOf("local")
  assert.equal(agentX, 2)
  assert.equal(app.cell(0, 2).text, " ")
  assert.equal(app.cell(1, 2).text, " ")
  assert.equal(app.cell(agentX, 2).bg, 7)
  assert.equal(app.cell(agentX + 1, 2).bg, 7)
  assert.equal(app.cell(agentX + 3, 2).bg, 7)
  assert.equal(app.cell(agentX, 2).inverse, false)
  assert.equal(app.cell(agentX, 3).bg, "default")
  assert.match(fallbackRow, /^ {2}⁕ {2}◌ idle/)
  for (let index = 0; index < matched.length + unmatched.length; index++) {
    const y = screen.findIndex(line => line.includes(`Row ${index} `))
    const row = screen[y]
    const marker = index < matched.length ? "\u{10eeee}" : "⁕"
    assert.equal(row.indexOf(marker), agentX, `Row ${index}`)
    assert.match(row, / local$/)
    assert.equal(app.cell(agentX + 2, y).text, " ")
    assert.equal(app.cell(agentX + 3, y).text, "◌")
    assert.equal(app.cell(hostX, y).text, "l")
  }
  for (const [index, prefix] of [
    [12, "   ◌"],
    [13, "b… ◌"],
  ]) {
    const row = screen.find(line => line.includes(`Row ${index} `))
    assert.equal(row.slice(agentX, agentX + 4), prefix)
    assert.equal(row.lastIndexOf("local"), hostX)
  }
  const selectedForeground = app.cell(agentX, 2).fg
  const normalForeground = app.cell(agentX, 3).fg
  assert.notEqual(selectedForeground, normalForeground)
  assert.equal(app.graphics().split("\x1b_Ga=t,f=32,").length - 1, 8)
  app.press("down")
  assert.equal(app.cell(agentX, 2).bg, "default")
  assert.equal(app.cell(agentX, 3).bg, 7)
  assert.equal(app.cell(agentX, 2).fg, normalForeground)
  assert.equal(app.cell(agentX, 3).fg, selectedForeground)
  assert.ok(!app.graphics().includes("\x1b_Ga=t"))
})

test("backs selected white PNGs with a circle at their original size", () => {
  const lookup = agentIconLookup({})
  const original = lookup("codex", true).image
  const selected = lookup("codex", true, true).image
  assert.notEqual(selected, original)
  assert.equal(lookup("codex", true, true).image, selected)
  assert.equal(lookup("codex", true).image, original)
  assert.equal(lookup("claude", true, true).image, lookup("claude", true).image)
  assert.equal(selected.width, original.width)
  assert.equal(selected.height, original.height)
  for (let offset = 0; offset < original.pixels.length; offset += 4) {
    if (original.pixels[offset + 3] !== 255) continue
    assert.deepEqual(selected.pixels.subarray(offset, offset + 4), original.pixels.subarray(offset, offset + 4))
  }
  const center = (Math.floor(original.height / 2) * original.width + Math.floor(original.width / 2)) * 4
  assert.equal(original.pixels[center + 3], 0)
  assert.deepEqual(Array.from(selected.pixels.subarray(center, center + 4)), [32, 36, 46, 255])
  assert.equal(selected.pixels[3], 0)
  assert.equal(selected.pixels.at(-1), 0)
})

test("uses the configured selection background under the PNG", () => {
  const dashboard = createDashboard({
    config: { ...defaultConfig, selectedStyle: { foreground: "#eeeeee", background: "#234567" } },
    async open() {},
    redraw: () => app.frame.redraw(),
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 80, rows: 10, graphics: true })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  app.settle()
  assert.match(app.cell(2, 2).text, /^\u{10eeee}/u)
  assert.equal(app.cell(2, 2).bg, "#234567")
  assert.equal(app.cell(2, 2).inverse, false)
  assert.equal(app.cell(5, 2).bg, "#234567")
  assert.equal(app.cell(5, 2).fg, "#eeeeee")
})

test("opens the selected task's More pane on the right and closes it with m or Escape", () => {
  let quits = 0
  const dashboard = createDashboard({
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {
      quits++
    },
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 110, rows: 15 })
  const data = snapshot("working", "idle")
  const session = data.sessions[0]
  session.host = "test-builder-longname-remote"
  const [first, second] = session.windows[0].panes
  first.owner = "client:alpha"
  second.owner = "client:beta"
  second.programs[0].app = "claude-code"
  dashboard.update({ state: "live", snapshot: data, changes: [] })
  let screen = app.screen().join("\n")
  assert.doesNotMatch(screen, /test-builder-longname-remote|Agent:|Owner:/)
  assert.match(screen, /codex {2}○ working\s+first\s+test-builde…$/m)
  assert.match(screen, /claude ◌ idle\s+second\s+test-builde…$/m)

  app.press("m")
  screen = app.screen().join("\n")
  assert.match(app.screen()[2], /first.*╭ More ─+╮/)
  assert.match(screen, /╰─+╯/)
  assert.match(screen, /│ Source: test-builder-longname-remote/)
  assert.match(screen, /│ Agent: codex/)
  assert.match(screen, /│ Owner: client:alpha/)
  assert.match(screen, /│ Rex: Project \/ Agent \/ first/)

  app.press("down")
  assert.match(app.screen().join("\n"), /│ Agent: claude-code[^\n]*\n[^\n]*│ Owner: client:beta/)
  app.press("m")
  assert.doesNotMatch(app.screen().join("\n"), /│|client:beta/)
  app.press("m")
  app.press("escape")
  assert.doesNotMatch(app.screen().join("\n"), /│|client:beta/)
  assert.match(app.screen().join("\n"), /^ {2}claude ◌ idle\s+second/m)
  assert.equal(quits, 0)
})

test("q opens a quit dialog with Quit selected and requires explicit confirmation", () => {
  let quits = 0
  const opened = []
  const dashboard = createDashboard({
    async open(target) {
      opened.push(target)
    },
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {
      quits++
    },
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  assert.match(app.screen().at(-1), /q Quit/)
  app.press("escape")
  assert.equal(quits, 0)
  app.press("q")
  assert.match(app.screen().join("\n"), /╭ Quit Agent Board\? ─+╮/)
  assert.match(app.screen().join("\n"), /Cancel\s+\[Quit\]/)
  app.press("q")
  app.press("down")
  assert.match(app.screen().join("\n"), /Cancel\s+\[Quit\]/)
  app.press("tab")
  assert.match(app.screen().join("\n"), /\[Cancel\]\s+Quit/)
  app.press("enter")
  assert.equal(quits, 0)
  assert.deepEqual(opened, [])
  assert.doesNotMatch(app.screen().join("\n"), /Quit Agent Board\?/)
  assert.match(app.screen().join("\n"), /^ {2}codex {2}○ working\s+first/m)

  app.press("q")
  app.press("right")
  assert.match(app.screen().join("\n"), /Cancel\s+\[Quit\]/)
  app.press("h")
  assert.match(app.screen().join("\n"), /\[Cancel\]\s+Quit/)
  app.press("l")
  assert.match(app.screen().join("\n"), /Cancel\s+\[Quit\]/)
  assert.equal(quits, 0)
  app.press("escape")
  assert.doesNotMatch(app.screen().join("\n"), /Quit Agent Board\?/)
  app.press("q")
  assert.match(app.screen().join("\n"), /Cancel\s+\[Quit\]/)
  app.press("enter")
  assert.equal(quits, 1)
})

test("Vim keys move through rows and filters and type normally during search", () => {
  const dashboard = createDashboard({
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 120, rows: 15 })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  app.press("j")
  assert.match(app.screen()[3], /^ {2}codex {2}◌ idle\s+second/)
  assert.equal(app.cell(9, 3).inverse, true)
  app.press("k")
  assert.match(app.screen()[2], /^ {2}codex {2}○ working\s+first/)
  assert.equal(app.cell(9, 2).inverse, true)
  app.press("l")
  assert.match(app.screen()[0], /\[idle\(1\)\]/)
  app.press("h")
  assert.match(app.screen()[0], /^inbox\(0\) {2}\| {2}\[all\(2\)\]/)
  app.press("/")
  app.input("hjkl")
  assert.equal(app.screen().at(-1), "/hjkl")
  app.press("escape")
  assert.match(app.screen()[0], /^inbox\(0\) {2}\| {2}\[all\(2\)\]/)
})

test("accepts Korean jamo for More and quit without binding function keys", () => {
  let quits = 0
  const dashboard = createDashboard({
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {
      quits++
    },
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  app.input("\x1b[200~ㅡㅂ\x1b[201~")
  assert.doesNotMatch(app.screen().join("\n"), /╭ More/)
  assert.equal(quits, 0)
  app.input("ㅡ")
  assert.match(app.screen().join("\n"), /╭ More/)
  app.input("\x1b[109;1;12641u")
  assert.doesNotMatch(app.screen().join("\n"), /╭ More/)
  app.press("f2")
  assert.doesNotMatch(app.screen().join("\n"), /╭ More/)
  app.input("ᅳ")
  assert.match(app.screen().join("\n"), /╭ More/)
  app.press("f10")
  assert.equal(quits, 0)
  app.input("ㅂ")
  assert.match(app.screen().join("\n"), /Quit Agent Board\?/)
  assert.equal(quits, 0)
  app.press("escape")
  assert.match(app.screen().join("\n"), /╭ More/)
  app.input("ㅂ")
  app.press("enter")
  assert.equal(quits, 1)
})

test("animates the working icon in the table and details, and stops when no working task is visible", () => {
  const dashboard = createDashboard({
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 144, rows: 15 })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  app.press("m")
  for (const icon of ["○", "◎", "◉", "●", "○"]) {
    const screen = app.screen()
    assert.ok(screen[2].includes(`${icon} working`))
    assert.ok(screen[4].includes(`Status: ${icon} working`))
    assert.ok(screen[3].includes("◌ idle"))
    app.advance(250)
  }
  app.press("right")
  assert.match(app.screen()[2], /◌ idle/)
  assert.equal(app.frame.animating, false)
})

test("shows reported tasks and hides plain shell panes", () => {
  const dashboard = createDashboard({
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 80, rows: 12 })
  const data = snapshot("working", "idle")
  data.sessions[0].windows[0].panes[1].programs = []
  const shell = {
    id: "session:shells",
    label: "Shells",
    windows: [
      {
        id: "window:shell",
        label: "Plain tab",
        panes: [{ id: "block:shell", label: "shell", programs: [] }],
      },
    ],
  }
  data.sessions.push(shell)
  dashboard.update({ state: "live", snapshot: data, changes: [] })
  const screen = app.screen().join("\n")
  assert.match(screen, /1 task/)
  assert.match(screen, /working\s+first/)
  assert.doesNotMatch(screen, /unreported|Plain tab|second/)
  data.sessions[0].windows[0].panes[0].programs = []
  dashboard.update({ state: "live", snapshot: data, changes: [] })
  assert.match(app.screen().join("\n"), /No tasks reported/)
})

test("keeps every column in view and truncates long task names without moving any column", async () => {
  const opened = []
  const dashboard = createDashboard({
    async open(target) {
      opened.push(target)
    },
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 240, rows: 16 })
  const data = snapshot("working", "idle")
  const [first, second] = data.sessions[0].windows[0].panes
  const [root] = first.programs
  const [review] = second.programs
  root.title = "Root plan"
  root.app = "claude-code"
  root.message = "Root message"
  review.title = "Verify build"
  review.message = "Review waits for approval"
  dashboard.update({ state: "live", snapshot: data, changes: [] })
  let screen = app.screen()
  const taskColumn = screen[2].indexOf("Root plan")
  const messageColumn = screen[2].indexOf("Root message")
  const sourceColumn = screen[2].lastIndexOf("local")
  assert.equal(taskColumn, 20)
  assert.equal(messageColumn - taskColumn - defaultConfig.columnGap, 44)
  assert.equal(sourceColumn, 240 - 2 - widthOf("local"))
  assert.match(screen[2], /^ {2}claude ○ working {2}Root plan\s+Root message\s+local$/)
  assert.match(screen[3], /codex {2}◌ idle\s+Verify build\s+Review waits for approval\s+local$/)
  assert.equal(screen[4], "")
  const longTitle = structuredClone(data)
  longTitle.sessions[0].windows[0].panes[0].programs[0].title = `東京 ${"/tmp/build/scratchpad ".repeat(30)}`
  dashboard.update({ state: "live", snapshot: longTitle, changes: [] })
  screen = app.screen()
  assert.match(
    screen[2],
    /claude ○ working\s+東京 \/tmp\/build\/scratchpad \/tmp\/build\/scrat…\s+Root message\s+local$/,
  )
  assert.equal(widthOf(screen[3].slice(0, screen[3].indexOf("Review waits"))), messageColumn)
  assert.equal(widthOf(screen[3].slice(0, screen[3].lastIndexOf("local"))), sourceColumn)

  app.press("down")
  assert.match(app.screen()[3], /^ {2}codex {2}◌ idle\s+Verify build\s+Review waits/)
  const blocked = structuredClone(longTitle)
  const blockedPane = blocked.sessions[0].windows[0].panes[1]
  Object.assign(blockedPane.programs[0], { state: "blocked", kind: "permission", progress: 0 })
  blockedPane.owner = "client:owner"
  dashboard.update({
    state: "live",
    snapshot: blocked,
    changes: [{ blockId: blockedPane.id, statusChanged: true, ownerChanged: false }],
  })
  screen = app.screen()
  assert.match(
    screen[2],
    /^ {2}codex {2}◕ blocked\s+Verify build\s+Review waits for approval · permission · 0%\s+local$/,
  )
  assert.match(screen[3], /^\s+claude ○ working\s+東京/)
  app.press("enter")
  assert.deepEqual(opened, [JSON.stringify([undefined, "block:beta", ""])])
  await new Promise(resolve => setImmediate(resolve))

  assert.match(app.screen()[0], /^inbox\(0\) {2}\| {2}\[all\(2\)\].*working\(1\).*blocked\(1\).*2 tasks$/)
  app.press("b")
  assert.match(app.screen()[0], /\[blocked\(1\)\]/)
  assert.doesNotMatch(app.screen().join("\n"), /Root message/)
  app.resize(65, 14)
  screen = app.screen()
  assert.match(screen.join("\n"), /^ {2}codex {2}◕ blocked {2}Verify build\s+Review waits for ap…\s+local/m)
  dashboard.update({ state: "live", snapshot: data, changes: [] })
  assert.match(app.screen().join("\n"), /\[blocked\(0\)\]/)
  assert.match(app.screen().join("\n"), /No tasks in this filter/)
})

test("keeps the message column wider than the task column on narrow screens", () => {
  const dashboard = createView({
    async open() {},
    redraw: () => app.frame.redraw(),
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 100, rows: 10 })
  const task = { id: "t1", title: "T".repeat(200), state: "working", host: "This Mac", message: "M".repeat(200) }
  dashboard.update({ state: "live", snapshot: { tasks: [{ ...task, reconnecting: false }] }, ownerChangedIds: [] })
  const row = app.screen()[2]
  const taskText = row.match(/T+…/)?.[0] ?? ""
  const messageText = row.match(/M+…/)?.[0] ?? ""
  assert.ok(widthOf(messageText) > widthOf(taskText))
  assert.ok(widthOf(taskText) < 44)
})

test("keeps the cached remote task marked until its server returns an empty snapshot", () => {
  const dashboard = createDashboard({
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 125, rows: 16 })
  const data = snapshot("working", "idle")
  data.sessions[0].windows[0].panes.pop()
  data.sessions[0].host = "Local host"
  const remote = structuredClone(data.sessions[0])
  remote.host = "Remote host"
  remote.server = "builder"
  remote.windows[0].panes[0].programs[0].title = "Remote task"
  data.sessions.push(remote)
  data.hosts = [
    { label: "Local host", state: "live" },
    { server: "builder", label: "Remote host", state: "reconnecting", error: "disconnected" },
  ]
  dashboard.update({ state: "live", snapshot: data, changes: [] })
  let screen = app.screen()
  assert.match(screen[2], /^ {2}codex {2}○ working\s+first.*Local host/)
  assert.match(screen[3], /^\s+codex {2}◉ working\s+Remote task\s+Reconnecting\s+Remote host/)
  app.press("down")
  assert.match(app.screen()[3], /^ {2}codex {2}◉ working\s+Remote task\s+Reconnecting/)
  const recovered = { sessions: [data.sessions[0]], hosts: data.hosts.map(host => ({ ...host, state: "live" })) }
  dashboard.update({ state: "live", snapshot: recovered, changes: [] })
  screen = app.screen()
  assert.match(screen[2], /^ {2}codex {2}○ working\s+first.*Local host/)
  assert.doesNotMatch(screen.join("\n"), /Remote task|Reconnecting/)
})

test("shows recent replies and preserves the last message across empty updates", () => {
  const dashboard = createDashboard({
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 120, rows: 15 })
  function update(state, message, recentReply) {
    const data = snapshot(state, "idle")
    const [first, second] = data.sessions[0].windows[0].panes
    if (state === undefined) first.programs = []
    else if (message !== undefined) first.programs[0].message = message
    first.recentReply = recentReply
    second.programs[0].message = "other pane"
    dashboard.update({ state: "live", snapshot: data, changes: [] })
  }

  update("working", "Starting checks", "Previous answer")
  assert.match(app.screen()[2], /working\s+first\s+Previous answer/)
  update("working", "Starting checks", "  ")
  assert.match(app.screen()[2], /working\s+first\s+Previous answer/)
  update("done", "Run complete", "Final answer")
  assert.match(app.screen()[2], /done\s+first\s+Final answer/)
  update("done", "Run complete")
  assert.match(app.screen()[2], /done\s+first\s+Final answer/)
  update("done", "Build completed without a reply")
  assert.match(app.screen()[2], /done\s+first\s+Build completed/)
  update("working", "Checks finished")
  for (const state of ["done", "idle", "blocked", "error"]) {
    update(state, "  ")
    assert.match(app.screen()[2], new RegExp(`${state}\\s+first\\s+Checks finished`))
    assert.match(app.screen()[3], /idle\s+second\s+other pane/)
  }
  app.press("m")
  const details = app.screen().join("\n")
  assert.match(details, /Source: local/)
  assert.match(details, /Message: Checks finished/)
  app.press("escape")
  update(undefined)
  update("working")
  assert.match(app.screen()[2], /codex {2}○ working\s+first\s+local$/)
  assert.doesNotMatch(app.screen().join("\n"), /Checks finished/)
})

test("uses verbatim Rex states and matching counts in filters and rows, including new states", () => {
  const dashboard = createDashboard({
    config: { ...defaultConfig, statusIcons: { ...defaultConfig.statusIcons, "waiting-review": "⚙️" } },
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 130, rows: 14 })
  const data = snapshot("idle", "blocked")
  data.sessions[0].windows[0].panes.push(
    agentPane("block:work-a", "working", "Work A"),
    agentPane("block:work-b", "working", "Work B"),
    agentPane("block:completed", "done", "Completed task"),
    agentPane("block:failed", "error", "Failed task"),
    agentPane("block:future", "waiting-review", "Future task"),
  )
  dashboard.update({ state: "live", snapshot: data, changes: [] })
  assert.match(
    app.screen()[0],
    /^inbox\(0\) {2}\| {2}\[all\(7\)\].*idle\(1\).*working\(2\).*blocked\(1\).*done\(1\).*error\(1\).*waiting-review\(1\).*7 tasks$/,
  )
  for (const [label, shortcut, titles] of [
    ["idle", "i", ["first"]],
    ["working", "w", ["Work A", "Work B"]],
    ["blocked", "b", ["second"]],
    ["done", "d", ["Completed task"]],
    ["error", "e", ["Failed task"]],
    ["waiting-review", "tab", ["Future task"]],
  ]) {
    app.press(shortcut)
    assert.ok(app.screen()[0].includes(`[${label}(${titles.length})]`))
    const rowStatus = label === "waiting-review" ? "⚙️ waiting-review" : label
    titles.forEach((title, index) => {
      assert.match(app.screen()[2 + index], new RegExp(`${rowStatus}\\s+${title}\\s`))
      const taskX = 9 + widthOf("⚙️ waiting-review") + 2
      assert.equal(app.cell(taskX, 2 + index).text, title[0])
    })
    assert.equal(app.screen()[2 + titles.length], "")
  }
  app.resize(46, 14)
  assert.match(app.screen().join("\n"), /\[waiting-review\(1\)\]/)
  assert.match(app.screen().join("\n"), /^ {2}codex {2}⚙️ wai… {2}Future …/m)
  app.press("a")
  assert.match(app.screen()[0], /^inbox\(0\) \| \[all\(7\)\]/)
})

test("fuzzy search edits the bottom prompt and combines with status shortcuts", () => {
  let quits = 0
  const dashboard = createDashboard({
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {
      quits++
    },
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 120, rows: 15 })
  const data = snapshot("working", "done")
  const [first, second] = data.sessions[0].windows[0].panes
  first.programs[0].title = "Root build"
  first.programs[0].message = "빌드 확인"
  second.programs[0].title = "Write docs"
  dashboard.update({ state: "live", snapshot: data, changes: [] })

  app.press("/")
  assert.equal(app.screen().at(-1), "/")
  app.input("RBD")
  assert.equal(app.screen().at(-1), "/RBD")
  assert.match(app.screen()[0], /\[all\(1\)\]/)
  assert.match(app.screen().join("\n"), /Root build/)
  assert.doesNotMatch(app.screen().join("\n"), /Write docs/)
  app.press("q")
  assert.equal(quits, 0)
  assert.match(app.screen().join("\n"), /No matching tasks/)
  app.press("backspace")
  app.press("enter")
  assert.match(app.screen().at(-1), /^Search \/RBD\s+/)

  app.press("d")
  assert.match(app.screen()[0], /\[done\(0\)\]/)
  assert.match(app.screen().join("\n"), /No matching tasks/)
  app.press("a")
  app.press("/")
  app.input("x")
  app.press("escape")
  assert.match(app.screen().at(-1), /^Search \/RBD\s+/)
  assert.match(app.screen().join("\n"), /Root build/)
  app.press("/")
  app.press("ctrl+u")
  app.input("빌확")
  assert.match(app.screen().at(-1), /^\/빌확$/)
  assert.match(app.screen().join("\n"), /Root build/)
  assert.doesNotMatch(app.screen().join("\n"), /Write docs/)
})

test("each fuzzy search term must match within one task field", () => {
  const dashboard = createView({
    async open() {},
    redraw: () => app.frame.redraw(),
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 120, rows: 15 })
  dashboard.update({
    state: "live",
    snapshot: {
      tasks: [
        { id: "split", title: "Forecast", state: "idle", message: "Manual update" },
        { id: "title", title: "Foreman", state: "working", message: "Waiting on approvals" },
        { id: "message", title: "Review docs", state: "done", message: "Foreman reported success" },
      ],
    },
    ownerChangedIds: [],
  })

  app.press("/")
  app.input("frmn")
  assert.match(app.screen()[0], /\[all\(2\)\]/)
  const matches = app.screen().slice(2, 4).join("\n")
  assert.match(matches, /working\s+Foreman/)
  assert.match(matches, /done\s+Review docs/)
  assert.doesNotMatch(app.screen().join("\n"), /Forecast/)

  app.press("ctrl+u")
  app.input("wrkng apprv")
  assert.match(app.screen()[0], /\[all\(1\)\]/)
  assert.match(app.screen()[2], /working\s+Foreman/)
})

test("search keeps Kitty keys split between terminal reads and accepts a standalone Escape", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const dashboard = createDashboard({
    async open() {},
    redraw: () => app.frame.redraw(),
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 120, rows: 15 })
  const data = snapshot("working", "done")
  data.sessions[0].windows[0].panes[0].programs[0].title = "foreman"
  dashboard.update({ state: "live", snapshot: data, changes: [] })

  const stream = new PassThrough()
  const input = layoutKeyInput(stream)
  const write = chunk => app.input(chunk.toString("utf8"))
  input.on("data", write)
  t.after(() => input.off("data", write))
  stream.write("/")
  for (const char of "foreman") {
    const code = char.codePointAt(0)
    stream.write("\x1b")
    stream.write(`[${code};1;${code}u`)
  }
  assert.equal(app.screen().at(-1), "/foreman")
  assert.match(app.screen()[0], /\[all\(1\)\]/)
  assert.match(app.screen()[2], /foreman/)
  stream.write("\x1b")
  t.mock.timers.runAll()
  assert.match(app.screen().at(-1), /^Search \/\s+/)
  assert.match(app.screen()[0], /\[all\(2\)\]/)
})

test("uses base-layout status keys while preserving typed characters during search", () => {
  const dashboard = createDashboard({
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 120, rows: 15 })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  const { decode } = createLayoutKeyDecoder()
  for (const [key, status, unicode] of [
    ["i", "idle", "ш"],
    ["w", "working", "ς"],
    ["b", "blocked", "ㅠ"],
    ["d", "done", "в"],
    ["e", "error", "ק"],
    ["a", "all", "ф"],
  ]) {
    const event = `\x1b[${unicode.codePointAt(0)}::${key.charCodeAt(0)};1;${unicode.codePointAt(0)}u`
    app.input(decode(Buffer.from(event.slice(0, 8))))
    app.input(decode(Buffer.from(event.slice(8))))
    assert.ok(app.screen().join("\n").includes(`[${status}(`))
  }
  const alternate = "\x1b[1092::97;1;1092u"
  const pasted = `\x1b[200~${alternate}\x1b[201~`
  assert.equal(decode(Buffer.from(pasted)), pasted)
  app.press("/")
  app.input(decode(Buffer.from(alternate)))
  assert.equal(app.screen().at(-1), "/ф")
})

test("pinned tasks stay above the filtered and scrolling rows until unpinned", () => {
  const dashboard = createDashboard({
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 120, rows: 9 })
  const data = snapshot("working", "idle")
  const publish = () => dashboard.update({ state: "live", snapshot: data, changes: [] })
  publish()
  app.press("down")
  app.press("p")
  assert.match(app.screen()[2], /^\* codex {2}◌ idle\s+second/)
  assert.equal(app.cell(0, 2).inverse, true)

  const { panes } = data.sessions[0].windows[0]
  for (let index = 0; index < 6; index++) {
    panes.push(agentPane(`block:extra-${index}`, "working", `extra ${index}`))
  }
  publish()
  app.press("w")
  assert.match(app.screen()[2], /^\* codex {2}◌ idle\s+second/)
  for (let step = 0; step < 7; step++) app.press("down")
  assert.match(app.screen()[2], /^\* codex {2}◌ idle\s+second/)
  assert.equal(app.cell(0, 2).inverse, false)
  assert.match(app.screen().join("\n"), /^ {2}codex {2}○ working\s+extra 5/m)

  app.press("/")
  app.input("zzzz")
  app.press("enter")
  assert.match(app.screen()[2], /^\* codex {2}◌ idle\s+second/)
  app.press("p")
  assert.match(app.screen()[2], /No matching tasks/)
})

test("loads user settings and applies margins, spacing, style, case and status icons", t => {
  const directory = mkdtempSync(join(tmpdir(), "rb-config-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const env = { XDG_CONFIG_HOME: directory }
  const target = join(directory, "agent-board")
  assert.deepEqual(loadConfig(env), defaultConfig)
  mkdirSync(target)
  const path = join(target, "config.json")
  writeFileSync(
    path,
    JSON.stringify({
      $schema: import.meta.resolve("@agent-board/sdk/config.schema.json"),
      board: { refreshIntervalMs: 2000 },
      layout: {
        marginX: 2,
        marginY: 1,
        rowGap: 1,
        columnGap: 5,
        labelCase: "upper",
        showIcons: true,
        headingStyle: "underline",
        rowStyle: "italic",
        selectedStyle: { font: "bold-italic", foreground: "#ff0000", background: 4 },
        columns: [{ id: "task", width: 8 }, { id: "message", hidden: true }, { id: "status" }],
        agentIcons: { codex: "icons/codex.png" },
        hostAliases: { "test-builder": "builder" },
        statusIcons: { working: "⚙️" },
      },
    }),
  )
  const config = loadConfig(env)
  assert.equal(readBoardSettings(env).settings.refreshIntervalMs, 2000)
  assert.equal(config.agentIcons.codex, join(target, "icons/codex.png"))
  assert.equal(config.hostAliases["test-builder"], "builder")
  const dashboard = createDashboard({
    config,
    async open() {},
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 130, rows: 15 })
  dashboard.update({ state: "live", snapshot: snapshot("working", "idle"), changes: [] })
  const screen = app.screen()
  assert.equal(screen[0], "")
  assert.match(
    screen[1],
    /^ {2}INBOX\(0\) {2}\| {2}\[ALL\(2\)\].*IDLE\(1\).*WORKING\(1\).*BLOCKED\(0\).*DONE\(0\).*ERROR\(0\)\s+2 tasks$/,
  )
  assert.match(screen[3], /^ {4}codex {2}first {8}⚙️ WORKING\s+local$/)
  assert.equal(screen[4], "")
  assert.match(screen[5], /codex {2}second\s+◌ IDLE\s+local/)
  assert.equal(app.frame.animating, false)
  app.advance(500)
  assert.match(app.screen()[3], /⚙️ WORKING/)
  const allStart = screen[1].indexOf("[ALL(2)]") + 1
  assert.ok(app.cell(allStart, 1).underline && app.cell(allStart, 1).bold)
  assert.ok(app.cell(allStart + 1, 1).underline && !app.cell(allStart + 1, 1).bold)
  assert.ok(app.cell(11, 3).bold && app.cell(11, 3).italic)
  assert.equal(app.cell(11, 3).fg, "#ff0000")
  assert.equal(app.cell(11, 3).bg, 4)
  assert.equal(app.cell(11, 3).inverse, false)
  assert.ok(app.cell(11, 5).italic && !app.cell(11, 5).bold)
  assert.equal(app.cell(11, 5).fg, "default")
})

test("Agent Board prefers the new config and environment names with legacy fallbacks", t => {
  const directory = mkdtempSync(join(tmpdir(), "agent-board-config-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const env = { XDG_CONFIG_HOME: directory }
  for (const [name, marginX] of [
    ["rex-board", 1],
    ["terminal-board", 2],
    ["agent-board", 3],
  ]) {
    const root = join(directory, name)
    mkdirSync(root)
    const path = join(root, "config.json")
    writeFileSync(path, JSON.stringify({ layout: { marginX } }))
    assert.deepEqual(readBoardSettings(env), { path, settings: { marginX } })
    assert.equal(loadConfig(env).marginX, marginX)
  }

  const legacy = { TERMINAL_BOARD_URL: "http://legacy.example", TERMINAL_BOARD_HERDR_SOCKET: "/tmp/old.sock" }
  assert.equal(readBoardEnv("URL", legacy), "http://legacy.example")
  assert.equal(detectBoardSource(legacy), "herdr")
  const current = { ...legacy, AGENT_BOARD_URL: "http://current.example", AGENT_BOARD_HERDR_SOCKET: "" }
  assert.equal(readBoardEnv("URL", current), "http://current.example")
  assert.equal(detectBoardSource(current), undefined)
})

test("rejects invalid settings and keeps omitted settings at defaults", t => {
  const directory = mkdtempSync(join(tmpdir(), "rb-invalid-config-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const env = { XDG_CONFIG_HOME: directory }
  const target = join(directory, "agent-board")
  mkdirSync(target)
  const path = join(target, "config.json")
  for (const [input, message] of [
    ["{", /config\.json:/],
    ["[]", /JSON object/],
    ['{"layout":[]}', /layout must be an object/],
    ['{"board":false}', /board must be an object/],
    ['{"$schema":""}', /\$schema must be a nonempty string/],
    ['{"rowGap":-1}', /rowGap must be an integer/],
    ['{"selectedStyle":"red"}', /selectedStyle must be one of/],
    ['{"selectedStyle":{"foreground":"red"}}', /selectedStyle.foreground must be/],
    ['{"selectedStyle":{"background":256}}', /selectedStyle.background must be/],
    ['{"showIcons":null}', /showIcons must be true or false/],
    ['{"columns":{}}', /columns must be an array/],
    ['{"columns":[{"id":"owner"}]}', /columns\[0\].id must be one of/],
    ['{"columns":[{"id":"task"},{"id":"task"}]}', /Duplicate column task/],
    ['{"columns":[{"id":"task","width":0}]}', /width must be a positive integer/],
    ['{"columns":[{"id":"task","hidden":"yes"}]}', /hidden must be true or false/],
    ['{"statusIcons":{"idle":"abc"}}', /statusIcons.idle must be empty or occupy/],
    ['{"statusIcons":{"idle":"\\n"}}', /statusIcons.idle must be empty or occupy/],
    ['{"agentIcons":{"codex":48}}', /agentIcons.codex must be a PNG path/],
    ['{"hostAliases":{"server":"1234567890123"}}', /up to 12 terminal cells/],
    ['{"hostAliases":{"first":"build","second":"Build"}}', /Duplicate host alias/],
    ['{"margin":2}', /Unknown setting margin/],
  ]) {
    writeFileSync(path, input)
    assert.throws(() => loadConfig(env), message)
  }
  writeFileSync(path, '{"labelCase":"lower"}')
  assert.deepEqual(loadConfig(env), { ...defaultConfig, labelCase: "lower" })
  writeFileSync(path, '{"columns":[{"id":"location","width":17}]}')
  assert.deepEqual(
    loadConfig(env).columns.find(column => column.id === "source"),
    {
      id: "source",
      width: 17,
      hidden: undefined,
    },
  )
  writeFileSync(path, '{"columns":[{"id":"location","width":17},{"id":"source","width":24}]}')
  assert.deepEqual(
    loadConfig(env)
      .columns.filter(column => column.id === "source")
      .map(column => column.width),
    [24],
  )
  writeFileSync(path, '{"selectedStyle":"italic"}')
  assert.equal(loadConfig(env).selectedStyle, "italic")
  writeFileSync(path, '{"notifications":{"minPriority":"normal","terminal":"none","bell":false}}')
  assert.deepEqual(loadConfig(env).notifications, { minPriority: "normal", terminal: "none", bell: false })
  writeFileSync(path, '{"notifications":{"minPriority":"loud"}}')
  assert.throws(() => loadConfig(env), /notifications.minPriority must be one of/)
  writeFileSync(path, '{"notifications":{"bell":"yes"}}')
  assert.throws(() => loadConfig(env), /notifications.bell must be true or false/)
})

test("inbox integrates naturally with tab navigation, switches with x, and filters inline by session", async t => {
  const base = Date.parse("2026-12-11T06:00:00Z")
  t.mock.timers.enable({ apis: ["Date"], now: base })
  const opened = []
  const marked = []
  const dismissed = []
  const notified = []
  const dashboard = createView({
    async open(taskId) {
      opened.push(taskId)
    },
    async markInboxRead(input) {
      marked.push(input)
    },
    async dismissInbox(input) {
      dismissed.push(input)
    },
    notify(entry) {
      notified.push(entry)
    },
    redraw: () => {
      app.frame.redraw()
      app.settle()
    },
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 140, rows: 20 })
  const tasks = [
    {
      id: "t1",
      title: "Auth fix",
      state: "blocked",
      agent: "claude",
      session: "local",
      host: "This Mac",
      reconnecting: false,
    },
    {
      id: "t2",
      title: "Docs",
      state: "done",
      agent: "codex",
      session: "local",
      host: "This Mac",
      reconnecting: false,
    },
  ]
  const initialInbox = [
    {
      id: "m1",
      taskId: "t1",
      source: "rex",
      priority: "low",
      reason: "message",
      title: "Auth fix",
      agent: "claude",
      state: "working",
      message: "Reading middleware",
      host: "This Mac",
      session: "local",
      createdAt: new Date(base - 60_000).toISOString(),
      read: true,
    },
  ]
  dashboard.setCurrentSession("dev")
  dashboard.update({ state: "live", snapshot: { tasks, inbox: initialInbox }, ownerChangedIds: [] })
  // Seeded historical inbox entries should not trigger startup notifications.
  assert.equal(notified.length, 0)
  assert.match(app.screen()[0], /^inbox\(0\) {2}\| {2}\[all\(2\)\].*error\(0\)/)

  // Tab / Left / Right cycle naturally with inbox first before |.
  app.press("left")
  assert.match(app.screen()[0], /^\[inbox\(0\)\] {2}\| {2}all\(2\)/)
  app.press("right")
  assert.match(app.screen()[0], /^inbox\(0\) {2}\| {2}\[all\(2\)\]/)
  for (let step = 0; step < 6; step++) app.press("tab")
  assert.match(app.screen()[0], /^\[inbox\(0\)\] {2}\| {2}all\(2\)/)
  app.press("tab")
  assert.match(app.screen()[0], /^inbox\(0\) {2}\| {2}\[all\(2\)\]/)

  // New live entries arrive: high priority triggers toast + terminal notify callback.
  const liveInbox = [
    {
      id: "m3",
      taskId: "t1",
      source: "rex",
      priority: "high",
      reason: "blocked",
      title: "Auth fix",
      agent: "claude",
      state: "blocked",
      previousState: "working",
      message: "Allow running npm test?",
      host: "This Mac",
      session: "local",
      createdAt: new Date(base + 20_000).toISOString(),
      read: false,
    },
    {
      id: "m2",
      taskId: "t2",
      source: "rex",
      priority: "normal",
      reason: "done",
      title: "Docs",
      agent: "codex",
      state: "done",
      previousState: "working",
      message: "README updated",
      host: "This Mac",
      session: "local",
      createdAt: new Date(base + 10_000).toISOString(),
      read: false,
    },
    ...initialInbox,
  ]
  t.mock.timers.setTime(base + 20_000)
  dashboard.update({ state: "live", snapshot: { tasks, inbox: liveInbox }, ownerChangedIds: [] })
  assert.equal(notified.length, 1)
  assert.equal(notified[0].id, "m3")
  assert.match(app.screen()[0], /^inbox\(2!\) {2}\|/)
  assert.match(app.screen().at(-2), /! \[blocked\] Auth fix · Allow running npm test\? \(x Inbox\)/)

  // Cooldown prevents duplicate notifications for same task within 10s.
  t.mock.timers.setTime(base + 25_000)
  dashboard.update({
    state: "live",
    snapshot: {
      tasks,
      inbox: [
        { ...liveInbox[0], id: "m4", message: "Still waiting", createdAt: new Date(base + 25_000).toISOString() },
        ...liveInbox,
      ],
    },
    ownerChangedIds: [],
  })
  assert.equal(notified.length, 1)

  // Record task view column coordinates so Inbox matches them identically.
  const tasksRow = app.screen()[2]
  const taskAgentCol = tasksRow.indexOf("claude")
  const taskStatusCol = tasksRow.indexOf("blocked")
  const taskTitleCol = tasksRow.indexOf("Auth fix")

  // Press x to switch entire list to Inbox (newest-first, exact same column positions as Tasks, HH:MM:SS on right).
  app.press("x")
  assert.match(app.screen()[0], /^\[inbox\(3!\)\] {2}\|.*all sessions · 4 msgs$/)
  assert.match(app.screen()[2], /^! claude ◕ blocked {2}Auth fix\s+Still waiting\s+local \d{2}:\d{2}:\d{2}$/)
  assert.match(app.screen()[4], /^● codex {2}⬤ done {5}Docs\s+README updated\s+local \d{2}:\d{2}:\d{2}$/)
  assert.match(app.screen()[5], /^ {2}claude ◉ working {2}Auth fix\s+Reading middleware\s+local \d{2}:\d{2}:\d{2}$/)
  assert.equal(app.screen()[2].indexOf("claude"), taskAgentCol)
  assert.equal(app.screen()[2].indexOf("blocked"), taskStatusCol)
  assert.equal(app.screen()[2].indexOf("Auth fix"), taskTitleCol)
  assert.equal(app.screen()[2].indexOf("Auth fix"), app.screen()[4].indexOf("Docs"))

  // s cycles individual agent sessions inline even when they share the same Rex session ("local").
  app.press("s")
  assert.doesNotMatch(app.screen().join("\n"), /Session filter/)
  assert.doesNotMatch(app.screen().join("\n"), /local · local/)
  assert.match(app.screen()[0], /Auth fix · 3 msgs$/)
  assert.doesNotMatch(app.screen().join("\n"), /README updated/)
  app.press("s")
  assert.match(app.screen()[0], /Docs · 1 msg$/)
  assert.match(app.screen()[2], /Docs.*README updated/)
  assert.doesNotMatch(app.screen().join("\n"), /Still waiting/)
  app.press("s")
  assert.match(app.screen()[0], /all sessions · 4 msgs$/)

  // f toggles focus on the selected entry's agent session without mixing sibling tasks, and Esc clears the filter.
  app.press("f")
  assert.match(app.screen()[0], /Docs · 1 msg$/)
  assert.doesNotMatch(app.screen().join("\n"), /Still waiting/)
  app.press("escape")
  assert.match(app.screen()[0], /^\[inbox\(3!\)\] {2}\|.*all sessions · 4 msgs$/)
  app.press("s")
  assert.match(app.screen()[0], /Auth fix · 3 msgs$/)
  app.press("escape")
  assert.match(app.screen()[0], /^\[inbox\(3!\)\] {2}\|.*all sessions · 4 msgs$/)
  app.press("f")
  assert.match(app.screen()[0], /Auth fix · 3 msgs$/)
  app.press("f")
  assert.match(app.screen()[0], /all sessions · 4 msgs$/)

  // More panel (m) displays message details and same-task Flow timeline with seconds.
  app.press("up")
  app.press("up")
  app.press("m")
  const more = app.screen().join("\n")
  assert.match(more, /Priority: high · blocked/)
  assert.match(more, /Status: working → blocked/)
  assert.match(more, /Session: local/)
  assert.match(more, /Flow:/)
  assert.match(more, /\d{2}:\d{2}:\d{2} .*Reading middleware/)
  app.press("m")

  // Read toggle (u), visibility filter (v), Enter opens + marks read, Backspace dismisses.
  app.press("u")
  assert.deepEqual(marked[0], { ids: ["m4"], read: true })
  app.press("v")
  assert.match(app.screen()[0], /important · 3 msgs$/)
  app.press("v")
  assert.match(app.screen()[0], /unread · 2 msgs$/)
  app.press("enter")
  assert.deepEqual(opened, ["t1"])
  assert.deepEqual(marked[1], { ids: ["m3"], read: true })
  app.press("v")
  app.press("backspace")
  assert.equal(dismissed.length, 1)
  app.press("shift+backspace")
  assert.deepEqual(dismissed[1], { all: true })
  assert.match(app.screen()[0], /^\[inbox\(0\)\] {2}\|.*all sessions · 0 msgs$/)
  assert.match(app.screen()[2], /No inbox messages yet/)

  // Right moves from Inbox to all, Left wraps to the last task tab (error).
  app.press("right")
  assert.match(app.screen()[0], /^inbox\(0\) {2}\| {2}\[all\(2\)\].*2 tasks$/)
  app.press("left")
  assert.match(app.screen()[0], /^\[inbox\(0\)\] {2}\|/)
  app.press("left")
  assert.match(app.screen()[0], /^inbox\(0\) {2}\|.*\[error\(0\)\].*2 tasks$/)

  // Korean jamo ㅌ toggles into Inbox, status shortcut jumps directly back to that tab.
  app.input("ㅌ")
  assert.match(app.screen()[0], /^\[inbox\(0\)\] {2}\|/)
  app.press("w")
  assert.match(app.screen()[0], /^inbox\(0\) {2}\|.*\[working\(0\)\].*2 tasks$/)
  app.input("ㅌ")
  assert.match(app.screen()[0], /^\[inbox\(0\)\] {2}\|/)
  app.press("escape")
  assert.match(app.screen()[0], /^inbox\(0\) {2}\|.*\[working\(0\)\].*2 tasks$/)
})

test("Shift+Enter opens the selected session's inbox and keeps a filter with no messages", () => {
  const base = Date.parse("2026-12-12T06:00:00Z")
  const dashboard = createView({
    async open() {},
    redraw: () => app.frame.redraw(),
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 140, rows: 20 })
  const tasks = [
    {
      id: "t1",
      title: "Auth fix",
      state: "working",
      agent: "claude",
      session: "local",
      host: "This Mac",
      reconnecting: false,
    },
    { id: "t2", title: "Docs", state: "idle", agent: "codex", session: "local", host: "This Mac", reconnecting: false },
    {
      id: "t3",
      title: "Research",
      state: "paused",
      agent: "claude",
      session: "local",
      host: "This Mac",
      reconnecting: false,
    },
  ]
  const first = { id: "m1", taskId: "t1", source: "rex", priority: "low", reason: "message", title: "Auth fix" }
  const inbox = [
    {
      ...first,
      state: "working",
      message: "Reading middleware",
      host: "This Mac",
      session: "local",
      createdAt: new Date(base).toISOString(),
      read: true,
    },
    {
      ...first,
      id: "m2",
      priority: "high",
      reason: "blocked",
      state: "blocked",
      message: "Waiting for approval",
      createdAt: new Date(base + 1_000).toISOString(),
      read: true,
    },
    {
      ...first,
      id: "m3",
      taskId: "t2",
      priority: "normal",
      reason: "done",
      title: "Docs",
      state: "done",
      message: "README updated",
      createdAt: new Date(base + 2_000).toISOString(),
      read: true,
    },
  ]
  const snapshot = { tasks, inbox }
  dashboard.update({ state: "live", snapshot, ownerChangedIds: [] })
  assert.match(app.screen()[0], /^inbox\(0\) {2}\| {2}\[all\(3\)\]/)

  // Shift+Enter on the selected task opens the inbox filtered to that task.
  app.press("shift+enter")
  assert.match(app.screen()[0], /^\[inbox\(0\)\] {2}\|.*Auth fix · 2 msgs$/)
  const filtered = app.screen().join("\n")
  assert.match(filtered, /Reading middleware/)
  assert.match(filtered, /Waiting for approval/)
  assert.doesNotMatch(filtered, /README updated/)

  // A second Shift+Enter in the inbox does nothing.
  app.press("shift+enter")
  assert.match(app.screen()[0], /Auth fix · 2 msgs$/)

  // Esc clears the session filter, then leaves the inbox.
  app.press("escape")
  assert.match(app.screen()[0], /all sessions · 3 msgs$/)
  app.press("escape")
  assert.match(app.screen()[0], /^inbox\(0\) {2}\| {2}\[all\(3\)\]/)

  // A session with no messages still opens a filtered, empty inbox and keeps the filter on the next update.
  app.press("down")
  app.press("down")
  app.press("shift+enter")
  assert.match(app.screen()[0], /Research · 0 msgs$/)
  assert.match(app.screen().join("\n"), /No messages for Research/)
  dashboard.update({ state: "live", snapshot, ownerChangedIds: [] })
  assert.match(app.screen()[0], /Research · 0 msgs$/)

  // The Kitty encoding for Shift+Enter works as well, but a bare newline does not.
  app.press("escape")
  app.press("escape")
  app.press("up")
  app.press("up")
  app.input("\x1b[13;2u")
  assert.match(app.screen()[0], /Auth fix · 2 msgs$/)
  app.press("escape")
  app.press("escape")
  app.input("\n")
  assert.match(app.screen()[0], /^inbox\(0\) {2}\| {2}\[all\(3\)\]/)
})

test("Shift+Enter matches prefixed task IDs in the combined source view", () => {
  const dashboard = createView({
    async open() {},
    redraw: () => app.frame.redraw(),
    quit() {},
  })
  const app = createTestApp({ view: dashboard.view, keys: dashboard.keys, columns: 140, rows: 14 })
  dashboard.update({
    state: "live",
    snapshot: {
      tasks: [
        {
          id: "rex:t1",
          source: "rex",
          title: "Auth fix",
          state: "working",
          session: "alpha",
          host: "This Mac",
          reconnecting: false,
        },
      ],
      sources: [{ id: "rex", label: "Rex", states: [{ id: "working", shortcut: "w" }], state: "live" }],
      inbox: [
        {
          id: "m1",
          taskId: "rex:t1",
          source: "rex",
          priority: "low",
          reason: "message",
          title: "Auth fix",
          state: "working",
          message: "Reading middleware",
          host: "This Mac",
          session: "alpha",
          createdAt: "2026-12-12T06:00:00Z",
          read: true,
        },
      ],
    },
    ownerChangedIds: [],
  })
  app.press("shift+enter")
  assert.match(app.screen()[0], /^\[inbox\(0\)\] {2}\|.*Auth fix · 1 msg$/)
  assert.match(app.screen().join("\n"), /Reading middleware/)
})

test("formats OSC 9 and BEL terminal notifications while stripping control sequences", () => {
  const entry = {
    id: "1",
    priority: "high",
    reason: "blocked",
    title: "Auth\x1b[31mFix",
    state: "blocked",
    message: "Need\napproval\x07now",
    createdAt: "2026-12-11T06:00:00Z",
    read: false,
  }
  assert.equal(
    formatTerminalNotification(entry, { minPriority: "high", terminal: "osc9", bell: true }),
    "\x1b]9;[blocked] Auth [31mFix: Need approval now\x1b\\\x07",
  )
  assert.equal(formatTerminalNotification(entry, { minPriority: "high", terminal: "none", bell: true }), "\x07")
  assert.equal(formatTerminalNotification(entry, { minPriority: "high", terminal: "none", bell: false }), "")
})
