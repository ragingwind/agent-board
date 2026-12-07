import assert from "node:assert/strict"
import test from "node:test"
import { BoardClient } from "@agent-board/sdk"
import { RexBoard } from "../apps/server/dist/rex/index.js"
import { startBoardServer } from "../apps/server/dist/server.js"
import { createRexSource } from "../apps/server/dist/sources/rex.js"
import { fixture, fixtureSnapshot, paneTarget, startAgentBoard, statusEvent } from "./fixture.mjs"

test("server startup enables optional sources from server configuration", { timeout: 10_000 }, async t => {
  const fake = fixture(t)
  fake.write("snapshot", fixtureSnapshot("idle"))
  const env = {
    ...fake.env,
    XDG_CONFIG_HOME: fake.env.REX_BOARD_FIXTURE,
    BOARD_URL: "",
    BOARD_TOKEN: "",
    AGENT_BOARD_VERCEL: "",
    AGENT_BOARD_HERDR_SOCKET: "",
    HERDR_ENV: "",
    HERDR_SOCKET_PATH: `${fake.env.REX_BOARD_FIXTURE}/missing.sock`,
  }
  const plain = await startAgentBoard(t, env)
  const defaultBoard = new BoardClient({ url: plain })
  assert.deepEqual(
    (await defaultBoard.sources()).map(source => source.id),
    ["rex"],
  )
  await assert.rejects(new BoardClient({ url: plain, source: "herdr" }).snapshot(), /not configured/)

  const configured = await startAgentBoard(t, { ...env, BOARD_URL: "http://127.0.0.1:1", HERDR_ENV: "1" })
  const board = new BoardClient({ url: configured })
  assert.deepEqual(
    (await board.sources()).map(source => source.id),
    ["rex", "vercel", "herdr"],
  )
  const watch = board.watch(t.signal)
  try {
    const { value } = await watch.next()
    assert.equal(value.snapshot.source.id, "rex")
    assert.equal(value.snapshot.tasks[0].state, "idle")
  } finally {
    await watch.return()
  }
})

test("the HTTP server shares a Rex watch and opens exact tasks with the caller's pane", {
  timeout: 10_000,
}, async t => {
  const fake = fixture(t)
  const origin = { blockId: "block:caller" }
  function snapshot(state) {
    const data = fixtureSnapshot(state)
    data.sessions[0].windows[0].panes.push({ id: origin.blockId, label: "Caller", programs: [] })
    return data
  }
  fake.write("snapshot", snapshot("idle"))
  const service = await startBoardServer([createRexSource(new RexBoard({ env: fake.env }))], 0)
  fake.stopBeforeCleanup(() => service.close())
  const first = new BoardClient({ url: service.url, origin })
  const second = new BoardClient({ url: service.url })
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, t.signal])
  const watches = [first.watch(signal), second.watch(signal)]
  try {
    const updates = await Promise.all(watches.map(watch => watch.next()))
    const task = updates[0].value.snapshot.tasks[0]
    assert.equal(task.title, "Build tab")
    assert.equal(task.state, "idle")
    assert.equal(task.target, undefined)
    assert.deepEqual(updates[1].value.snapshot, await first.snapshot())
    assert.equal(fake.calls().filter(call => call.kind === "subscribed").length, 1)

    fake.write("snapshot", snapshot("working"))
    fake.event(statusEvent())
    for (const { value } of await Promise.all(watches.map(watch => watch.next()))) {
      assert.equal(value.snapshot.tasks[0].state, "working")
    }

    await first.open(task.id)
    const inspected = fake.calls().find(call => call.kind === "inspect")
    const focused = fake.calls().find(call => call.kind === "focus")
    assert.ok(inspected.args.includes(origin.blockId))
    assert.ok(focused.args.includes(JSON.stringify({ block_id: paneTarget.blockId })))
    await assert.rejects(first.open("missing-task"), /Task is no longer available/)

    const ownPane = new BoardClient({ url: service.url, origin: { blockId: paneTarget.blockId } })
    assert.deepEqual((await ownPane.snapshot()).tasks, [])
    await ownPane.open(task.id)
    assert.equal(fake.calls().filter(call => call.kind === "focus").length, 2)

    const malformed = await fetch(new URL("/v1/open", service.url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    })
    assert.equal(malformed.status, 400)
    assert.match((await malformed.json()).error, /task ID/)
  } finally {
    controller.abort()
    await Promise.all(watches.map(watch => watch.return()))
  }
})

test("the server resolves remote task IDs and applies the primary-only client scope", { timeout: 10_000 }, async t => {
  const fake = fixture(t)
  fake.write("snapshot", fixtureSnapshot("idle"))
  fake.write("builder.snapshot", fixtureSnapshot("blocked"))
  fake.write("builder.clients", { clients: [{ client_id: "client:remote", info: { kind: "app" } }] })
  fake.write("hosts", { hosts: [{ host: { label: "builder", endpoints: ["ssh://builder"] } }] })
  const service = await startBoardServer([createRexSource(new RexBoard({ env: fake.env, hosts: "saved" }))], 0)
  fake.stopBeforeCleanup(() => service.close())
  const client = new BoardClient({ url: service.url })
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, t.signal])
  const watch = client.watch(signal)
  try {
    let remote
    while (!remote) {
      const { value, done } = await watch.next()
      assert.ok(!done, "watch stopped before the remote task appeared")
      remote = value.snapshot?.tasks.find(task => task.host === "builder")
    }
    const scoped = new BoardClient({ url: service.url, primaryOnly: true })
    assert.ok((await scoped.snapshot()).tasks.every(task => task.host !== "builder"))
    await assert.rejects(scoped.open(remote.id), /Task is no longer available/)
    await client.open(remote.id)
    const opened = fake.calls().find(call => call.kind === "open")
    assert.equal(opened.server, "builder")
    assert.ok(opened.args.includes("client:remote"))
  } finally {
    controller.abort()
    await watch.return()
  }
})

test("the client retains its snapshot and reconnects when the Board server restarts", { timeout: 10_000 }, async t => {
  const fake = fixture(t)
  fake.write("snapshot", fixtureSnapshot("working"))
  let service = await startBoardServer([createRexSource(new RexBoard({ env: fake.env }))], 0)
  fake.stopBeforeCleanup(() => service.close())
  const client = new BoardClient({ url: service.url })
  const controller = new AbortController()
  const watch = client.watch(AbortSignal.any([controller.signal, t.signal]))
  try {
    assert.equal((await watch.next()).value.snapshot.tasks[0].state, "working")
    const port = Number(new URL(service.url).port)
    await service.close()
    const disconnected = (await watch.next()).value
    assert.equal(disconnected.state, "reconnecting")
    assert.equal(disconnected.snapshot.tasks[0].state, "working")

    fake.write("snapshot", fixtureSnapshot("done"))
    service = await startBoardServer([createRexSource(new RexBoard({ env: fake.env }))], port)
    const recovered = (await watch.next()).value
    assert.equal(recovered.state, "live")
    assert.equal(recovered.snapshot.tasks[0].state, "done")
  } finally {
    controller.abort()
    await watch.return()
  }
})

test("source scope isolates identical task IDs across snapshots, SSE and open requests", {
  timeout: 10_000,
}, async () => {
  const calls = []
  function source(id, state) {
    return {
      info: { id, label: id, states: [{ id: state }] },
      async *watch() {
        yield {
          state: "live",
          snapshot: { tasks: [{ id: "same", title: id, state, reconnecting: false }] },
          ownerChangedIds: [],
        }
      },
      async open(taskId, origin, scope) {
        calls.push({ id, taskId, origin, scope })
        return id === "vercel" ? { kind: "url", url: "https://example.test/thread" } : undefined
      },
    }
  }
  const service = await startBoardServer([source("rex", "working"), source("vercel", "claimed")], 0)
  const controller = new AbortController()
  try {
    const rex = new BoardClient({ url: service.url })
    const vercel = new BoardClient({
      url: service.url,
      source: "vercel",
      primaryOnly: true,
      origin: { blockId: "block:rex" },
    })
    const combined = new BoardClient({ url: service.url, source: "all", origin: { blockId: "block:rex" } })
    assert.deepEqual(
      (await rex.sources()).map(item => item.id),
      ["rex", "vercel"],
    )
    assert.equal((await rex.snapshot()).tasks[0].state, "working")
    assert.equal((await vercel.snapshot()).tasks[0].state, "claimed")
    const streams = [rex.watch(controller.signal), vercel.watch(controller.signal), combined.watch(controller.signal)]
    try {
      const updates = await Promise.all(streams.map(stream => stream.next()))
      assert.deepEqual(
        updates.slice(0, 2).map(update => update.value.snapshot.source.id),
        ["rex", "vercel"],
      )
      assert.deepEqual(updates[2].value.snapshot, await combined.snapshot())
      assert.deepEqual(
        updates[2].value.snapshot.tasks.map(task => [task.id, task.source]),
        [
          ["rex:same", "rex"],
          ["vercel:same", "vercel"],
        ],
      )
    } finally {
      controller.abort()
      await Promise.all(streams.map(stream => stream.return()))
    }

    const post = path =>
      fetch(new URL(path, service.url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: '{"taskId":"same"}',
      })
    for (const path of ["/v1/tasks?source=bogus", "/v1/events?source=bogus"]) {
      const response = await fetch(new URL(path, service.url))
      assert.equal(response.status, 404)
      assert.match((await response.json()).error, /not configured/)
    }
    const unknownOpen = await post("/v1/open?source=bogus")
    assert.equal(unknownOpen.status, 404)
    await unknownOpen.json()
    assert.equal(calls.length, 0)
    assert.equal((await post("/v1/open")).status, 204)
    assert.equal((await post("/v1/open?source=all")).status, 404)
    assert.deepEqual(await vercel.openAction("same"), { kind: "url", url: "https://example.test/thread" })
    assert.equal(await combined.openAction("rex:same"), undefined)
    assert.deepEqual(await combined.openAction("vercel:same"), { kind: "url", url: "https://example.test/thread" })
    assert.deepEqual(
      calls.map(call => [call.id, call.taskId, call.origin?.blockId]),
      [
        ["rex", "same", undefined],
        ["vercel", "same", undefined],
        ["rex", "same", "block:rex"],
        ["vercel", "same", undefined],
      ],
    )
    assert.equal(calls[1].origin, undefined)
    assert.deepEqual(calls[1].scope, {})
  } finally {
    controller.abort()
    await service.close()
  }
})

test("the combined stream retains stale rows while healthy sources keep updating", { timeout: 10_000 }, async t => {
  const failed = Promise.withResolvers()
  const changed = Promise.withResolvers()
  function source(id, gate) {
    const update = state => ({
      state: "live",
      snapshot: { tasks: [{ id: "same", title: id, state, reconnecting: false }] },
      ownerChangedIds: state === "working" ? ["same"] : [],
    })
    return {
      info: { id, label: id, states: [{ id: "idle" }, { id: "working" }] },
      async *watch() {
        yield update("idle")
        await gate
        if (id === "vercel") yield { state: "reconnecting", error: "Offline" }
        else yield update("working")
      },
    }
  }
  const service = await startBoardServer([source("rex", changed.promise), source("vercel", failed.promise)], 0)
  const client = new BoardClient({ url: service.url, source: "all" })
  const watch = client.watch(t.signal)
  try {
    assert.equal((await watch.next()).value.snapshot.tasks.length, 2)
    failed.resolve()
    const outage = (await watch.next()).value
    assert.equal(outage.state, "live")
    assert.deepEqual(
      outage.snapshot.tasks.map(task => task.reconnecting),
      [false, true],
    )
    assert.deepEqual(
      outage.snapshot.sources.map(source => source.state),
      ["live", "reconnecting"],
    )
    changed.resolve()
    const live = (await watch.next()).value
    assert.equal(live.snapshot.tasks[0].state, "working")
    assert.deepEqual(live.ownerChangedIds, ["rex:same"])
    assert.deepEqual(
      live.snapshot.tasks.map(task => task.reconnecting),
      [false, true],
    )
  } finally {
    failed.resolve()
    changed.resolve()
    await watch.return()
    await service.close()
  }
})
