import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"
import { fixture, until } from "./fixture.mjs"

const entry = fileURLToPath(new URL("../apps/tui/bin/terminal-board.mjs", import.meta.url))
const virtualTerminal = `
  Object.assign(process.stdin, { isTTY: true, setRawMode() { return this } });
  Object.assign(process.stdout, { isTTY: true, columns: 160, rows: 28 });
`
const catalog = [
  { id: "rex", label: "Rex", states: [{ id: "working", shortcut: "w" }] },
  { id: "herdr", label: "Herdr", states: [{ id: "idle", shortcut: "i" }] },
]

async function fakeBoard(t) {
  const views = []
  const opens = []
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost")
    if (request.method === "POST" && url.pathname === "/v1/open") {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      opens.push({ source: url.searchParams.get("source"), taskId: JSON.parse(Buffer.concat(chunks)).taskId })
      response.writeHead(204).end()
    } else if (url.pathname === "/v1/events") {
      response.writeHead(200, { "Content-Type": "text/event-stream" })
      views.push(url.searchParams)
      const all = url.searchParams.get("source") === "all"
      const source = catalog.find(info => info.id === url.searchParams.get("source")) ?? catalog[1]
      const task = { id: "shared", title: `${source.label} fixture`, state: source.states[0].id, openable: true }
      const snapshot = all
        ? {
            tasks: [{ ...task, id: `${source.id}:shared`, source: source.id }],
            sources: [{ ...source, state: "live" }],
          }
        : { tasks: [task], source }
      response.write(`data: ${JSON.stringify({ state: "live", snapshot, ownerChangedIds: [] })}\n\n`)
    } else {
      response.writeHead(404).end()
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve))
    server.closeAllConnections()
    await closed
  })
  return { url: `http://127.0.0.1:${server.address().port}`, views, opens }
}

function launch(t, url, args, { tty = true, env } = {}) {
  const config = fixture(t)
  const directory = join(config.env.REX_BOARD_FIXTURE, "terminal-board")
  mkdirSync(directory)
  writeFileSync(join(directory, "config.json"), '{"marginX":2,"boardSources":[{"id":"vercel"}]}')
  const nodeArgs = tty ? ["--import", `data:text/javascript,${encodeURIComponent(virtualTerminal)}`] : []
  const child = spawn(process.execPath, [...nodeArgs, entry, ...args], {
    env: {
      ...config.env,
      XDG_CONFIG_HOME: config.env.REX_BOARD_FIXTURE,
      TERMINAL_BOARD_URL: url,
      REX_BIN: "/missing-rex",
      HERDR_ENV: "",
      TERMINAL_BOARD_HERDR_SOCKET: "",
      NO_COLOR: "1",
      TERM: "xterm-256color",
      ...env,
    },
  })
  let output = ""
  child.stdout.on("data", chunk => {
    output += chunk
  })
  child.stderr.on("data", chunk => {
    output += chunk
  })
  const exit = once(child, "close")
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exit
  })
  const see = (text, start = 0) =>
    until(() => stripVTControlCharacters(output).slice(start).includes(text), `${text} in ${output.slice(-1_500)}`)
  return {
    send: keys => child.stdin.write(keys),
    stop: async () => {
      child.stdin.write("q")
      await see("Quit Terminal Board?")
      child.stdin.end("\r")
      assert.deepEqual(await exit, [0, null])
    },
    exit,
    output: () => stripVTControlCharacters(output),
    see,
  }
}

test("Terminal Board no longer accepts board management commands or positional sources", {
  timeout: 15_000,
}, async t => {
  const board = await fakeBoard(t)
  for (const args of [["board", "list"], ["vercel"], ["rex"], ["herdr"]]) {
    const invalid = launch(t, board.url, args, { tty: false })
    assert.deepEqual(await invalid.exit, [2, null])
    assert.ok(invalid.output().includes(`Unknown option: ${args[0]}`))
  }
  assert.equal(board.views.length, 0)
})

test("Terminal Board selects Rex and Herdr from the terminal environment and opens their tasks", {
  timeout: 15_000,
}, async t => {
  const board = await fakeBoard(t)
  for (const [index, { id, label }] of catalog.entries()) {
    const isRex = id === "rex"
    const env = { REX_BLOCK: "block:client", HERDR_ENV: isRex ? "" : "1" }
    const app = launch(t, board.url, ["--current-server"], { env })
    await app.see(`${label} fixture`)
    const query = board.views[index]
    assert.equal(query.get("source"), id)
    assert.equal(query.get("scope"), isRex ? "primary" : null)
    assert.equal(query.get("originBlock"), isRex ? "block:client" : null)
    assert.doesNotMatch(app.output(), /s Source/)
    app.send("\r")
    assert.deepEqual(await until(() => board.opens[index], `${label} open`), { source: id, taskId: "shared" })
    await app.stop()
  }
})

test("Terminal Board outside a managed terminal uses the connected server's source", { timeout: 15_000 }, async t => {
  const board = await fakeBoard(t)
  const app = launch(t, board.url, [])
  await app.see("Herdr fixture")
  assert.equal(board.views[0].get("source"), "all")
  app.send("\r")
  assert.deepEqual(await until(() => board.opens[0], "Herdr open"), { source: "all", taskId: "herdr:shared" })
  await app.stop()
})
