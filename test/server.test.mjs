import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import test from "node:test"
import { BoardClient } from "@agent-board/sdk"
import { RexBoard } from "../packages/server/dist/rex/index.js"
import { startBoardServer } from "../packages/server/dist/server.js"
import { createRexSource } from "../packages/server/dist/sources/rex.js"
import { fixture, fixtureSnapshot, paneTarget, startAgentBoard, statusEvent } from "./fixture.mjs"

test("server startup uses only the detected source, ignoring old registrations", { timeout: 10_000 }, async t => {
  const fake = fixture(t)
  fake.write("snapshot", fixtureSnapshot("idle"))
  const directory = join(fake.env.REX_BOARD_FIXTURE, "agent-board")
  mkdirSync(directory)
  writeFileSync(join(directory, "config.json"), '{"marginX":2,"boardSources":[{"id":"vercel"}]}')
  const missingSocket = join(fake.env.REX_BOARD_FIXTURE, "missing.sock")
  const env = {
    ...fake.env,
    XDG_CONFIG_HOME: fake.env.REX_BOARD_FIXTURE,
    BOARD_URL: "http://127.0.0.1:1",
    AGENT_BOARD_VERCEL: "1",
    AGENT_BOARD_HERDR_SOCKET: "",
    HERDR_ENV: "",
    HERDR_SOCKET_PATH: missingSocket,
  }
  const plain = await startAgentBoard(t, env)
  const defaultBoard = new BoardClient({ url: plain })
  assert.deepEqual(
    (await defaultBoard.sources()).map(source => source.id),
    ["rex"],
  )
  const rexWatch = defaultBoard.watch(t.signal)
  try {
    assert.equal((await rexWatch.next()).value.snapshot.tasks[0].state, "idle")
  } finally {
    await rexWatch.return()
  }
  const retired = await fetch(new URL("/v1/tasks?source=vercel", plain), { signal: t.signal })
  assert.equal(retired.status, 404)
  assert.match((await retired.json()).error, /not configured/)

  for (const runtime of [{ HERDR_ENV: "1", REX_BLOCK: "block:outer" }, { AGENT_BOARD_HERDR_SOCKET: missingSocket }]) {
    const url = await startAgentBoard(t, { ...env, ...runtime })
    const herdr = new BoardClient({ url, source: "herdr" })
    assert.deepEqual(
      (await herdr.sources()).map(source => source.id),
      ["herdr"],
    )
    await assert.rejects(new BoardClient({ url }).snapshot(), /not configured/)
    const herdrWatch = herdr.watch(t.signal)
    try {
      const { value } = await herdrWatch.next()
      assert.equal(value.state, "reconnecting")
      assert.equal(value.error, "Cannot connect to Herdr")
    } finally {
      await herdrWatch.return()
    }
  }
})

test("the HTTP server shares a Rex watch and opens exact tasks with the caller's pane", {
  timeout: 10_000,
}, async t => {
  const fake = fixture(t)
  const origin = { blockId: "block:caller" }
  function snapshot(state) {
    const data = fixtureSnapshot(state)
    const { panes } = data.sessions[0].windows[0]
    const [agent] = panes
    const [program] = agent.programs
    agent.programs.push({ ...program, id: "watch", title: "Watch background job" })
    panes.push(
      { id: origin.blockId, label: "Caller", programs: [] },
      { id: "block:shell", label: "Background shell", programs: [{ ...program, app: "bash" }] },
      { id: "block:build", label: "Cargo build", programs: [{ ...program, app: "cargo" }] },
      { id: "block:orphan", label: "Child only", programs: [{ ...program, id: "watch" }] },
    )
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
    assert.deepEqual(
      updates[0].value.snapshot.tasks.map(task => task.title),
      ["Build tab"],
    )
    const task = updates[0].value.snapshot.tasks[0]
    assert.equal(task.title, "Build tab")
    assert.equal(task.state, "idle")
    assert.equal(task.updatedAt, "2026-12-07T00:00:00Z")
    assert.equal(task.startedAt, undefined)
    assert.equal(task.target, undefined)
    assert.deepEqual(updates[1].value.snapshot, await first.snapshot())
    assert.equal(fake.calls().filter(call => call.kind === "subscribed").length, 1)

    fake.write("snapshot", snapshot("working"))
    fake.event(statusEvent())
    for (const { value } of await Promise.all(watches.map(watch => watch.next()))) {
      const running = value.snapshot.tasks[0]
      assert.equal(running.state, "working")
      assert.equal(running.updatedAt, task.updatedAt)
      assert.ok(Number.isFinite(Date.parse(running.startedAt)))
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

test("the HTTP stream measures observed runs and preserves completed durations", { timeout: 10_000 }, async t => {
  const base = Date.parse("2026-12-08T00:00:00Z")
  t.mock.timers.enable({ apis: ["Date"], now: base })
  const events = new PassThrough({ objectMode: true })
  const source = {
    info: { id: "herdr", label: "Herdr", states: [] },
    watch() {
      return events
    },
  }
  const service = await startBoardServer([source], 0)
  const board = new BoardClient({ url: service.url, source: "herdr" })
  const watch = board.watch(t.signal)
  const at = seconds => new Date(base + seconds * 1_000).toISOString()
  async function report(seconds, state, message) {
    t.mock.timers.setTime(base + seconds * 1_000)
    events.write({
      state: "live",
      snapshot: { tasks: [{ id: "task", title: "Build", state, message, reconnecting: false }] },
      ownerChangedIds: [],
    })
    return (await watch.next()).value.snapshot.tasks[0]
  }
  try {
    const initial = await report(0, "working")
    assert.equal(initial.updatedAt, undefined)
    assert.equal(initial.startedAt, undefined)
    assert.equal((await report(5, "idle")).finishedAt, undefined)

    const running = await report(10, "working")
    assert.equal(running.updatedAt, at(10))
    assert.equal(running.startedAt, at(10))
    assert.deepEqual(await report(12, "working"), running)
    assert.equal((await report(20, "blocked")).startedAt, at(10))
    const done = await report(35, "done")
    assert.equal(done.finishedAt, at(35))
    assert.equal(done.startedAt, at(10))
    const updated = await report(50, "done", "Final answer")
    assert.equal(updated.updatedAt, at(50))
    assert.equal(updated.finishedAt, at(35))
    assert.equal((await board.snapshot()).tasks[0].finishedAt, at(35))

    assert.equal((await report(60, "working")).startedAt, at(60))
    events.write({ state: "reconnecting", error: "Offline" })
    assert.equal((await watch.next()).value.state, "reconnecting")
    const afterGap = await report(90, "done")
    assert.equal(afterGap.startedAt, undefined)
    assert.equal(afterGap.finishedAt, undefined)
    assert.equal(afterGap.updatedAt, undefined)
  } finally {
    events.end()
    await watch.return()
    await service.close()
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
        return id === "herdr" ? { kind: "url", url: "https://example.test/thread" } : undefined
      },
    }
  }
  const service = await startBoardServer([source("rex", "working"), source("herdr", "idle")], 0)
  const controller = new AbortController()
  try {
    const rex = new BoardClient({ url: service.url })
    const herdr = new BoardClient({
      url: service.url,
      source: "herdr",
      primaryOnly: true,
      origin: { blockId: "block:rex" },
    })
    const combined = new BoardClient({ url: service.url, source: "all", origin: { blockId: "block:rex" } })
    assert.deepEqual(
      (await rex.sources()).map(item => item.id),
      ["rex", "herdr"],
    )
    assert.equal((await rex.snapshot()).tasks[0].state, "working")
    assert.equal((await herdr.snapshot()).tasks[0].state, "idle")
    const streams = [rex.watch(controller.signal), herdr.watch(controller.signal), combined.watch(controller.signal)]
    try {
      const updates = await Promise.all(streams.map(stream => stream.next()))
      assert.deepEqual(
        updates.slice(0, 2).map(update => update.value.snapshot.source.id),
        ["rex", "herdr"],
      )
      assert.deepEqual(updates[2].value.snapshot, await combined.snapshot())
      assert.deepEqual(
        updates[2].value.snapshot.tasks.map(task => [task.id, task.source]),
        [
          ["rex:same", "rex"],
          ["herdr:same", "herdr"],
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
    assert.deepEqual(await herdr.openAction("same"), { kind: "url", url: "https://example.test/thread" })
    assert.equal(await combined.openAction("rex:same"), undefined)
    assert.deepEqual(await combined.openAction("herdr:same"), { kind: "url", url: "https://example.test/thread" })
    assert.deepEqual(
      calls.map(call => [call.id, call.taskId, call.origin?.blockId]),
      [
        ["rex", "same", undefined],
        ["herdr", "same", undefined],
        ["rex", "same", "block:rex"],
        ["herdr", "same", undefined],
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
        if (id === "herdr") yield { state: "reconnecting", error: "Offline" }
        else yield update("working")
      },
    }
  }
  const service = await startBoardServer([source("rex", changed.promise), source("herdr", failed.promise)], 0)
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

test("inbox records real-time task changes by importance, persists to disk, and supports read/dismiss/push", {
  timeout: 10_000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "agent-board-inbox-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const inboxPath = join(dir, "inbox.jsonl")
  const base = Date.parse("2026-12-11T06:00:00Z")
  t.mock.timers.enable({ apis: ["Date"], now: base })

  const events = new PassThrough({ objectMode: true })
  const source = {
    info: { id: "rex", label: "Rex", states: [{ id: "idle" }, { id: "working" }, { id: "blocked" }, { id: "done" }] },
    watch() {
      return events
    },
    currentSession(scope) {
      return scope.originBlock === "block:caller" ? "dev" : undefined
    },
  }
  let service = await startBoardServer([source], 0, { inboxPath })
  const client = new BoardClient({ url: service.url, source: "rex", origin: { blockId: "block:caller" } })
  const watch = client.watch(t.signal)
  async function emit(seconds, tasks, ownerChangedIds = []) {
    t.mock.timers.setTime(base + seconds * 1_000)
    events.write({ state: "live", snapshot: { tasks }, ownerChangedIds })
    return (await watch.next()).value
  }
  try {
    // Initial snapshot seeds baseline without emitting inbox messages.
    const seeded = await emit(0, [
      { id: "t1", title: "Auth fix", state: "working", session: "dev", message: "Starting", reconnecting: false },
    ])
    assert.deepEqual(seeded.snapshot.inbox, [])

    // Low-priority working message update.
    const step1 = await emit(10, [
      {
        id: "t1",
        title: "Auth fix",
        state: "working",
        session: "dev",
        message: "Inspecting tokens",
        reconnecting: false,
      },
    ])
    assert.equal(step1.snapshot.inbox.length, 1)
    assert.equal(step1.snapshot.inbox[0].priority, "low")
    assert.equal(step1.snapshot.inbox[0].reason, "message")
    assert.equal(step1.snapshot.inbox[0].message, "Inspecting tokens")

    // Identical message with only progress ticking does not duplicate.
    const dup = await emit(15, [
      {
        id: "t1",
        title: "Auth fix",
        state: "working",
        session: "dev",
        message: "Inspecting tokens",
        progress: 50,
        reconnecting: false,
      },
    ])
    assert.equal(dup.snapshot.inbox.length, 1)

    // High-priority blocked transition enters at top (newest-first).
    const step2 = await emit(20, [
      {
        id: "t1",
        title: "Auth fix",
        state: "blocked",
        session: "dev",
        message: "Allow npm test?",
        reconnecting: false,
      },
    ])
    assert.equal(step2.snapshot.inbox.length, 2)
    assert.equal(step2.snapshot.inbox[0].priority, "high")
    assert.equal(step2.snapshot.inbox[0].reason, "blocked")
    assert.equal(step2.snapshot.inbox[0].previousState, "working")
    assert.equal(step2.snapshot.inbox[0].state, "blocked")

    // Normal-priority done transition on another session.
    const step3 = await emit(30, [
      {
        id: "t1",
        title: "Auth fix",
        state: "blocked",
        session: "dev",
        message: "Allow npm test?",
        reconnecting: false,
      },
      { id: "t2", title: "Docs", state: "done", session: "docs", message: "Updated README", reconnecting: false },
    ])
    assert.equal(step3.snapshot.inbox.length, 3)
    assert.equal(step3.snapshot.inbox[0].priority, "normal")
    assert.equal(step3.snapshot.inbox[0].reason, "done")
    assert.equal(step3.snapshot.inbox[0].session, "docs")

    // Push custom message and verify GET /v1/inbox includes currentSession.
    t.mock.timers.setTime(base + 40_000)
    const pushed = await client.pushInbox({ title: "CI", message: "Build failed", priority: "high", session: "dev" })
    assert.equal(pushed.reason, "custom")
    const afterPush = (await watch.next()).value
    assert.equal(afterPush.snapshot.inbox[0].id, pushed.id)
    const fetched = await client.inbox()
    assert.equal(fetched.currentSession, "dev")
    assert.equal(fetched.entries.length, 4)

    // Mark session "dev" read and dismiss one entry.
    await client.markInboxRead({ all: true, session: "dev", read: true })
    const afterRead = (await watch.next()).value
    assert.equal(afterRead.snapshot.inbox.find(item => item.session === "docs").read, false)
    assert.ok(afterRead.snapshot.inbox.filter(item => item.session === "dev").every(item => item.read))

    await client.dismissInbox({ ids: [pushed.id] })
    const afterDismiss = (await watch.next()).value
    assert.equal(afterDismiss.snapshot.inbox.length, 3)

    // Verify JSONL persisted on disk.
    const diskLines = readFileSync(inboxPath, "utf8").trim().split("\n")
    assert.equal(diskLines.length, 3)
  } finally {
    events.end()
    await watch.return()
    await service.close()
  }

  // Append a corrupted line and restart server to verify durable reload.
  writeFileSync(inboxPath, `${readFileSync(inboxPath, "utf8")}not-valid-json\n`, "utf8")
  const freshEvents = new PassThrough({ objectMode: true })
  const freshSource = {
    info: { id: "rex", label: "Rex", states: [] },
    watch() {
      return freshEvents
    },
  }
  service = await startBoardServer([freshSource], 0, { inboxPath })
  try {
    const restarted = new BoardClient({ url: service.url, source: "rex" })
    const { entries } = await restarted.inbox()
    assert.equal(entries.length, 3)
    assert.equal(entries[0].title, "Docs")
    assert.equal(entries[0].read, false)
    assert.equal(entries[1].title, "Auth fix")
    assert.equal(entries[1].read, true)
    await restarted.dismissInbox({ all: true })
    assert.deepEqual((await restarted.inbox()).entries, [])
    assert.equal(readFileSync(inboxPath, "utf8"), "")
  } finally {
    freshEvents.end()
    await service.close()
  }
})
