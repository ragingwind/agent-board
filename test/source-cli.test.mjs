import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"
import { fixture, startAgentBoard, until } from "./fixture.mjs"

const entry = fileURLToPath(new URL("../apps/tui/bin/agent-board.mjs", import.meta.url))
const configEntry = fileURLToPath(new URL("../node_modules/.bin/agent-browser", import.meta.url))
const virtualTerminal = `
  Object.assign(process.stdin, { isTTY: true, setRawMode() { return this } });
  Object.assign(process.stdout, { isTTY: true, columns: 160, rows: 28 });
`
const catalog = [
  { id: "rex", label: "Rex", state: "live", states: [{ id: "working" }] },
  { id: "vercel", label: "Vercel", state: "live", states: [{ id: "claimed" }, { id: "completed" }] },
  { id: "herdr", label: "Herdr", state: "live", states: [{ id: "idle" }] },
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
      const view = {
        query: url.searchParams,
        send(rexTitle = "Rex fixture") {
          const tasks = catalog.map(info => ({
            id: `${info.id}:shared`,
            source: info.id,
            title: info.id === "rex" ? rexTitle : `${info.label} fixture`,
            state: info.states[0].id,
            openable: true,
          }))
          const snapshot = { sources: catalog, tasks }
          response.write(`data: ${JSON.stringify({ state: "live", snapshot, ownerChangedIds: [] })}\n\n`)
        },
        closed: false,
      }
      views.push(view)
      response.once("close", () => {
        view.closed = true
      })
      view.send()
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
  const see = (text, start = 0) =>
    until(() => stripVTControlCharacters(output).slice(start).includes(text), `${text} in ${output.slice(-1_500)}`)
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

test("Agent Board executable applies its initial source filter to the combined stream", {
  timeout: 15_000,
}, async t => {
  const board = await fakeBoard(t)
  const invalid = launch(t, board.url, ["bogus"], false)
  assert.deepEqual(await invalid.exit, [2, null])
  assert.match(invalid.output(), /Unknown board source or option: bogus/)
  assert.equal(board.views.length, 0)
  for (const [index, info] of catalog.entries()) {
    const app = launch(t, board.url, [info.id, "--current-server"])
    await app.see(`${info.label} fixture`)
    const query = board.views[index].query
    assert.equal(query.get("source"), "all")
    assert.equal(query.get("scope"), "primary")
    assert.equal(query.get("originBlock"), "block:client")
    for (const other of catalog.filter(item => item.id !== info.id)) {
      assert.ok(!app.output().includes(`${other.label} fixture`))
    }
    await app.stop()
  }
})

test("source menu filters one live stream and opens qualified task IDs", { timeout: 15_000 }, async t => {
  const board = await fakeBoard(t)
  const app = launch(t, board.url, [])
  await app.see("Rex fixture")
  await app.see("Vercel fixture")
  await app.see("Herdr fixture")
  await app.see("done(d) 0")
  await app.see("claimed")
  app.send("\r")
  const rex = await until(() => board.opens[0], "initial Rex open")
  assert.deepEqual(rex, { source: "all", taskId: "rex:shared" })
  app.send("s")
  await app.see("Board Source")
  app.send("\x1b[B\x1b[B\r")
  await app.see("Vercel · 1 task")
  app.send("\r")
  const vercel = await until(() => board.opens[1], "Vercel open")
  assert.deepEqual(vercel, { source: "all", taskId: "vercel:shared" })
  assert.equal(board.views.length, 1)
  assert.equal(board.views[0].closed, false)
  board.views[0].send("Rex refreshed")
  const afterVercel = app.output().length
  app.send("s")
  await app.see("› Vercel", afterVercel)
  app.send("j")
  await app.see("› Herdr")
  const onHerdr = app.output().length
  app.send("\r")
  await app.see("Tab/hl Filter", onHerdr)
  app.send("\r")
  assert.deepEqual(await until(() => board.opens[2], "Herdr open"), { source: "all", taskId: "herdr:shared" })
  const afterHerdr = app.output().length
  app.send("s")
  await app.see("› Herdr", afterHerdr)
  app.send("kkk")
  await app.see("› All sources", afterHerdr)
  app.send("\r")
  await app.see("Rex refreshed")
  assert.equal(board.views.length, 1)
  await app.stop()
})

test("agent-browser board commands update only source settings and drive server startup", {
  timeout: 15_000,
}, async t => {
  const config = fixture(t)
  const env = {
    ...config.env,
    XDG_CONFIG_HOME: config.env.REX_BOARD_FIXTURE,
    BOARD_URL: "http://127.0.0.1:1",
    BOARD_TOKEN: "",
    HERDR_ENV: "",
    AGENT_BOARD_HERDR_SOCKET: `${config.env.REX_BOARD_FIXTURE}/missing.sock`,
  }
  const cmd = (...args) =>
    execFileSync(process.execPath, [configEntry, "board", ...args], { env, encoding: "utf8", stdio: "pipe" })
  assert.equal(cmd("list"), "rex\n")
  const directory = join(env.XDG_CONFIG_HOME, "agent-board")
  const path = join(directory, "config.json")
  mkdirSync(directory)
  writeFileSync(path, '{"marginX":2}')
  assert.match(cmd("add", "rex"), /Saved board sources/)
  cmd("add", "herdr")
  cmd("add", "vercel", "--url=http://localhost:4178/api/board")
  assert.equal(cmd("list"), "rex\nherdr\nvercel\thttp://localhost:4178/api/board\n")
  cmd("add", "vercel", "--url=")
  assert.equal(cmd("list"), "rex\nherdr\nvercel\tteam board\n")
  assert.throws(() => cmd("add", "vercel", "--url=file:///tmp/board"), /must be empty for the team board/)
  assert.throws(() => cmd("enable", "vercel"), /Usage: agent-browser board list/)
  cmd("remove", "vercel")
  const url = await startAgentBoard(t, env)
  const { sources } = await (await fetch(new URL("/v1/sources", url), { signal: t.signal })).json()
  assert.deepEqual(
    sources.map(source => source.id),
    ["rex", "herdr"],
  )
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
    marginX: 2,
    boardSources: [{ id: "rex" }, { id: "herdr" }],
  })
  assert.equal(cmd("list"), "rex\nherdr\n")
})
