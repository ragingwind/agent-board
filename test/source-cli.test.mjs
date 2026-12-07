import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"
import { fixture, until } from "./fixture.mjs"

const entry = fileURLToPath(new URL("../apps/tui/bin/agent-board.mjs", import.meta.url))
const virtualTerminal = `
  Object.assign(process.stdin, { isTTY: true, setRawMode() { return this } });
  Object.assign(process.stdout, { isTTY: true, columns: 160, rows: 28 });
`
const catalog = [
  { id: "rex", label: "Rex", states: [{ id: "idle", shortcut: "i" }] },
  { id: "vercel", label: "Vercel", states: [{ id: "ready" }, { id: "completed" }] },
  { id: "herdr", label: "Herdr", states: [{ id: "working" }] },
]

async function fakeBoard(t) {
  const views = []
  const opens = []
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost")
    const source = catalog.find(info => info.id === url.searchParams.get("source"))
    if (url.pathname === "/v1/sources") {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ sources: catalog }))
    } else if (request.method === "POST" && url.pathname === "/v1/open") {
      request.resume()
      request.once("end", () => {
        const open = { source: source.id, response, closed: false }
        opens.push(open)
        response.once("close", () => {
          open.closed = true
        })
      })
    } else {
      response.writeHead(200, { "Content-Type": "text/event-stream" })
      const view = {
        query: url.searchParams,
        send(title) {
          const snapshot = { source, tasks: [{ id: "shared", title, state: source.states[0].id, openable: true }] }
          response.write(`data: ${JSON.stringify({ state: "live", snapshot, ownerChangedIds: [] })}\n\n`)
        },
        closed: false,
      }
      views.push(view)
      response.once("close", () => {
        view.closed = true
      })
      view.send(`${source.label} fixture ${views.length}`)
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

function launch(t, url, args, tty = true) {
  const config = fixture(t)
  const nodeArgs = tty ? ["--import", `data:text/javascript,${encodeURIComponent(virtualTerminal)}`] : []
  const child = spawn(process.execPath, [...nodeArgs, entry, ...args], {
    env: {
      ...config.env,
      XDG_CONFIG_HOME: config.env.REX_BOARD_FIXTURE,
      AGENT_BOARD_URL: url,
      REX_BIN: "/missing-rex",
      REX_BLOCK: "block:client",
      NO_COLOR: "1",
      TERM: "xterm-256color",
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
  const see = text => until(() => stripVTControlCharacters(output).includes(text), `${text} in ${output}`)
  return {
    send: keys => child.stdin.write(keys),
    stop: async () => {
      child.stdin.write("q")
      await see("Quit Agent Board?")
      child.stdin.end("\r")
      assert.deepEqual(await exit, [0, null])
    },
    exit,
    output: () => stripVTControlCharacters(output),
    see,
  }
}

test("Agent Board executable selects each HTTP source and rejects an invalid name before TTY setup", {
  timeout: 15_000,
}, async t => {
  const board = await fakeBoard(t)
  const invalid = launch(t, board.url, ["bogus"], false)
  assert.deepEqual(await invalid.exit, [2, null])
  assert.match(invalid.output(), /Unknown board source or option: bogus/)
  assert.equal(board.views.length, 0)
  for (const [index, info] of catalog.entries()) {
    const app = launch(t, board.url, [info.id, "--current-server"])
    await app.see(`${info.label} fixture ${index + 1}`)
    const query = board.views[index].query
    assert.equal(query.get("source"), info.id)
    assert.equal(query.get("scope"), info.id === "rex" ? "primary" : null)
    assert.equal(query.get("originBlock"), info.id === "rex" ? "block:client" : null)
    await app.stop()
  }
})

test("source menu cancels stale events and opens across Rex → Vercel → Rex", { timeout: 15_000 }, async t => {
  const board = await fakeBoard(t)
  const app = launch(t, board.url, [])
  await app.see("Rex fixture 1")
  app.send("\r")
  const pending = await until(() => board.opens[0], "initial Rex open")
  app.send("s")
  await app.see("Board Source")
  app.send("\x1b[B\r")
  await app.see("Vercel fixture 2")
  await app.see("completed 0")
  assert.doesNotMatch(app.output().split("Vercel fixture 2").at(-1), /idle\(i\)/)
  await until(() => pending.closed && board.views[0].closed, "previous HTTP requests to close")
  board.views[0].send("Stale Rex event")
  pending.response.writeHead(502).end("Stale open failure")
  app.send("s")
  await app.see("› Vercel")
  app.send("\x1b[A\r")
  await app.see("Rex fixture 3")
  app.send("\r")
  const next = await until(() => board.opens[1], "new Rex open")
  assert.equal(next.source, "rex")
  next.response.writeHead(204).end()
  await app.stop()
  assert.doesNotMatch(app.output(), /Stale Rex event|Stale open failure/)
})
