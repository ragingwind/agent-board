import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createConnection, createServer } from "node:net"
import { join } from "node:path"
import { createInterface } from "node:readline"
import test from "node:test"
import { BoardClient } from "@terminal-board/sdk"
import { createHerdrSource } from "../apps/server/dist/sources/herdr.js"
import { startTerminalBoard } from "./fixture.mjs"

async function socketDirectory(t) {
  const directory = await mkdtemp("/tmp/terminal-board-herdr-")
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

function snapshot(agents = []) {
  return {
    type: "session_snapshot",
    snapshot: {
      version: "0.9.5",
      protocol: 22,
      workspaces: [{ workspace_id: "w1", label: "Repo" }],
      tabs: [{ tab_id: "w1:t1", label: "Build" }],
      panes: agents.map(({ pane_id, terminal_id }) => ({ pane_id, terminal_id })),
      layouts: [],
      agents,
    },
  }
}

async function socketFixture(t) {
  const path = join(await socketDirectory(t), "herdr.sock")
  const subscriptions = new Map()
  const requests = []
  const connections = new Set()
  let current = snapshot()
  const respond = (socket, response) => socket.write(`${JSON.stringify(response)}\n`)
  const server = createServer(socket => {
    connections.add(socket)
    socket.on("error", () => undefined)
    socket.once("close", () => {
      connections.delete(socket)
      subscriptions.delete(socket)
    })
    createInterface({ input: socket }).once("line", line => {
      const request = JSON.parse(line)
      requests.push(request)
      if (request.method === "events.subscribe") {
        subscriptions.set(socket, request)
        respond(socket, { id: request.id, result: { type: "subscription_started" } })
      } else if (request.method === "session.snapshot") {
        respond(socket, { id: request.id, result: current })
      } else if (request.method === "agent.focus") {
        const agent = current.snapshot.agents.find(item => item.pane_id === request.params.target)
        respond(socket, { id: request.id, result: { type: "agent_info", agent } })
      } else {
        respond(socket, { id: request.id, error: { code: "unknown_method" } })
      }
    })
  })
  server.listen(path)
  await once(server, "listening")
  t.after(async () => {
    for (const socket of connections) socket.destroy()
    await new Promise(resolve => server.close(resolve))
  })
  return {
    path,
    requests,
    set(agents) {
      current = snapshot(agents)
    },
    event(type, paneId) {
      for (const [socket, request] of subscriptions) {
        const matches = request.params.subscriptions.some(
          item => item.type === type && (item.pane_id === undefined || item.pane_id === paneId),
        )
        if (matches) respond(socket, { event: type.replace(".", "_"), data: { pane_id: paneId } })
      }
    },
    loseEvents() {
      for (const [socket, request] of subscriptions) {
        respond(socket, { id: request.id, error: { code: "events_lost" } })
      }
    },
    disconnect() {
      for (const socket of connections) socket.destroy()
    },
  }
}

test("Herdr tracks topology and pane status, then resolves the current pane before opening", {
  timeout: 6_000,
}, async t => {
  const fake = await socketFixture(t)
  const source = createHerdrSource(fake.path, 60_000)
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, t.signal])
  const watch = source.watch(signal)
  try {
    assert.deepEqual((await watch.next()).value.snapshot.tasks, [])
    const agent = {
      terminal_id: "term_terminal1",
      pane_id: "w1:p1",
      workspace_id: "w1",
      tab_id: "w1:t1",
      agent: "codex",
      title: "Update the board",
      agent_status: "idle",
      agent_session: { source: "herdr:codex", agent: "codex", kind: "path", value: "/private/session.jsonl" },
    }
    fake.set([agent])
    fake.event("pane.created", agent.pane_id)
    const idle = (await watch.next()).value.snapshot.tasks[0]
    assert.equal(idle.state, "idle")
    assert.equal(idle.title, "Update the board")
    assert.equal(idle.session, "Repo")
    assert.equal(idle.window, "Build")
    assert.equal(idle.message, undefined)
    assert.doesNotMatch(idle.id, /private/)
    assert.ok(
      fake.requests.some(
        request =>
          request.method === "events.subscribe" &&
          request.params.subscriptions.some(
            item => item.type === "pane.agent_status_changed" && item.pane_id === agent.pane_id,
          ),
      ),
    )

    const working = { ...agent, agent_status: "working", tokens: { summary: "Updating state" } }
    fake.set([working])
    fake.event("pane.agent_status_changed", agent.pane_id)
    const updated = (await watch.next()).value.snapshot.tasks[0]
    assert.equal(updated.id, idle.id)
    assert.equal(updated.state, "working")
    assert.equal(updated.message, "Updating state")

    await source.open(idle.id, undefined, {}, signal)
    assert.deepEqual(fake.requests.at(-1).params, { target: "w1:p1" })
    const moved = { ...working, pane_id: "w2:p1" }
    fake.set([moved])
    fake.event("pane.moved", moved.pane_id)
    assert.equal((await watch.next()).value.snapshot.tasks[0].id, idle.id)
    await source.open(idle.id, undefined, {}, signal)
    assert.deepEqual(fake.requests.at(-1).params, { target: "w2:p1" })

    fake.set([{ ...moved, agent_session: { ...moved.agent_session, value: "/private/replacement.jsonl" } }])
    const earlierFocuses = fake.requests.filter(request => request.method === "agent.focus").length
    await assert.rejects(source.open(idle.id, undefined, {}, signal), /Task is no longer available/)
    assert.equal(fake.requests.filter(request => request.method === "agent.focus").length, earlierFocuses)

    fake.set([])
    fake.event("pane.closed", moved.pane_id)
    assert.deepEqual((await watch.next()).value.snapshot.tasks, [])
  } finally {
    controller.abort()
    await watch.return()
  }
})

test("Herdr retains rows during event loss and reconnection and periodically reconciles", {
  timeout: 6_000,
}, async t => {
  const fake = await socketFixture(t)
  const source = createHerdrSource(fake.path, 80)
  const controller = new AbortController()
  const watch = source.watch(AbortSignal.any([controller.signal, t.signal]))
  const agent = { terminal_id: "term_1", pane_id: "w1:p1", agent: "codex", agent_status: "working" }
  fake.set([agent])
  try {
    assert.equal((await watch.next()).value.snapshot.tasks[0].state, "working")
    fake.set([{ ...agent, agent_status: "blocked", state_labels: { blocked: "Waiting for review" } }])
    fake.loseEvents()
    const lost = (await watch.next()).value
    assert.equal(lost.state, "reconnecting")
    assert.equal(lost.error, "Herdr event history expired")
    assert.equal(lost.snapshot.tasks[0].state, "working")
    const recovered = (await watch.next()).value
    assert.equal(recovered.state, "live")
    assert.equal(recovered.snapshot.tasks[0].state, "blocked")
    assert.equal(recovered.snapshot.tasks[0].message, "Waiting for review")

    fake.disconnect()
    const disconnected = (await watch.next()).value
    assert.equal(disconnected.state, "reconnecting")
    assert.equal(disconnected.snapshot.tasks[0].state, "blocked")
    assert.equal((await watch.next()).value.state, "live")

    fake.set([{ ...agent, agent_status: "done" }])
    assert.equal((await watch.next()).value.snapshot.tasks[0].state, "done")
    const waiting = watch.next()
    controller.abort()
    assert.equal((await waiting).done, true)
  } finally {
    controller.abort()
    await watch.return()
  }
})

async function nativeRequest(path, method, params, signal) {
  const socket = createConnection({ path, signal })
  const lines = createInterface({ input: socket })
  try {
    await once(socket, "connect", { signal })
    const answer = Promise.race([once(lines, "line", { signal }), once(socket, "close", { signal }).then(() => [])])
    socket.write(`${JSON.stringify({ id: "fixture", method, params })}\n`)
    const [line] = await answer
    const response = line && JSON.parse(line)
    assert.ok(response?.result, `${method}: ${line}`)
    return response.result
  } finally {
    lines.close()
    socket.destroy()
  }
}

test("isolated native Herdr publishes lifecycle and focuses the selected pane", {
  skip: process.env.TERMINAL_BOARD_TEST_NATIVE_HERDR !== "1",
  timeout: 10_000,
}, async t => {
  const directory = await mkdtemp("/tmp/terminal-board-herdr-")
  const path = join(directory, "herdr.sock")
  const config = join(directory, "config.toml")
  await writeFile(config, "")
  const server = spawn("herdr", ["server"], {
    cwd: directory,
    env: { ...process.env, HERDR_CONFIG_PATH: config, HERDR_SOCKET_PATH: path, XDG_CONFIG_HOME: directory },
    stdio: "ignore",
  })
  const exited = once(server, "exit")
  t.after(async () => {
    server.kill()
    try {
      await exited
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, t.signal])
  const request = (method, params = {}) => nativeRequest(path, method, params, signal)
  const url = await startTerminalBoard(t, {
    XDG_CONFIG_HOME: directory,
    HERDR_ENV: "1",
    HERDR_SOCKET_PATH: path,
    TERMINAL_BOARD_HERDR_SOCKET: "",
    TERMINAL_BOARD_REFRESH_INTERVAL_MS: "60000",
  })
  const board = new BoardClient({ url, source: "herdr" })
  assert.deepEqual(
    (await board.sources()).map(source => source.id),
    ["herdr"],
  )
  const watch = board.watch(signal)

  async function live(predicate) {
    while (true) {
      const { value: update, done } = await watch.next()
      if (done) assert.fail("Herdr watch stopped before the expected snapshot")
      if (update.state === "live" && predicate(update.snapshot.tasks)) return update.snapshot.tasks
    }
  }

  try {
    assert.deepEqual(await live(tasks => tasks.length === 0), [])
    const created = await request("workspace.create", { cwd: directory, label: "Terminal Board test" })
    const pane_id = created.root_pane.pane_id
    const source = "custom:terminal-board-fixture"
    await request("pane.report_agent", { pane_id, source, agent: "codex", state: "working" })
    await request("pane.report_metadata", {
      pane_id,
      source,
      title: "Build the fixture",
      tokens: { summary: "Checking the native socket" },
    })
    const [agent] = await live(tasks => tasks.some(task => task.message === "Checking the native socket"))
    assert.equal(agent.state, "working")
    assert.equal(agent.title, "Build the fixture")
    const second = await request("workspace.create", { cwd: directory, label: "Other workspace", focus: true })
    assert.equal((await request("session.snapshot")).snapshot.focused_pane_id, second.root_pane.pane_id)
    await board.open(agent.id, signal)
    assert.equal((await request("session.snapshot")).snapshot.focused_pane_id, pane_id)
    await request("pane.report_agent", { pane_id, source, agent: "codex", state: "idle" })
    const [idle] = await live(tasks => tasks.some(task => task.state === "idle"))
    assert.equal(idle.id, agent.id)
  } finally {
    controller.abort()
    await watch.return()
  }
})
