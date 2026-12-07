import assert from "node:assert/strict"
import test from "node:test"
import { RexBoard, projectTasks } from "../packages/server/dist/rex/index.js"
import { fixture, fixtureSnapshot, paneTarget, statusEvent, until } from "./fixture.mjs"

const app = id => ({ client_id: "client:" + id, info: { kind: "app" } })
const pane = update => update.snapshot.sessions[0].windows[0].panes[0]

test("snapshot normalizes empty Rex arrays and reports missing binaries", async t => {
  const fake = fixture(t)
  const board = new RexBoard({ env: fake.env })
  fake.write("snapshot", { sessions: {} })
  assert.deepEqual(await board.snapshot(), { sessions: [] })
  fake.write("snapshot", { invalid: true })
  await assert.rejects(board.snapshot(), /Invalid Rex snapshot/)
  const missing = new RexBoard({ env: fake.env, rexPath: "agent-board-missing-cli-for-test" })
  await assert.rejects(missing.snapshot(), /Rex CLI not found/)
})

test("uses the local device label and prefers Rex's saved host label for a remote endpoint", async t => {
  const fake = fixture(t)
  const local = new RexBoard({ env: fake.env })
  const localName = process.platform === "darwin" ? "This Mac" : "Local"
  assert.equal((await local.snapshot()).sessions[0].host, localName)

  const endpoint = "build.example"
  fake.write(`${endpoint}.snapshot`, fixtureSnapshot("working"))
  const direct = new RexBoard({ server: endpoint, env: fake.env })
  assert.equal((await direct.snapshot()).sessions[0].host, endpoint)
  fake.write("hosts", { hosts: [{ host: { label: "Build host", endpoints: [endpoint] } }] })
  const remote = new RexBoard({ hosts: "saved", server: endpoint, env: fake.env })
  const snapshot = await remote.snapshot()
  assert.deepEqual(
    snapshot.hosts.map(host => host.label),
    ["Build host"],
  )
  assert.equal(snapshot.sessions[0].host, "Build host")
})

test("watch converges after a delayed snapshot and stops the Rex process on abort", { timeout: 8_000 }, async t => {
  const fake = fixture(t)
  fake.write("snapshot", fixtureSnapshot("working"))
  fake.touch("hold")
  const controller = new AbortController()
  const board = new RexBoard({ env: fake.env })
  const iterator = board.watch(controller.signal)
  fake.stopBeforeCleanup(async () => {
    controller.abort()
    await iterator.return()
  })
  const initial = iterator.next()
  const subscription = await until(() => fake.calls().find(call => call.kind === "subscribed"), "fixture subscription")
  await until(() => fake.calls().find(call => call.kind === "snapshot"), "delayed snapshot capture")
  fake.write("snapshot", fixtureSnapshot("blocked"))
  fake.event("malformed")
  fake.event(statusEvent())
  fake.remove("hold")
  assert.equal(pane((await initial).value).programs[0].state, "working")
  const latest = (await iterator.next()).value
  assert.equal(pane(latest).programs[0].state, "blocked")
  assert.deepEqual(latest.changes, [{ blockId: paneTarget.blockId, statusChanged: true, ownerChanged: false }])
  controller.abort()
  await iterator.return()
  await until(() => {
    try {
      process.kill(subscription.pid, 0)
      return false
    } catch (error) {
      return error.code === "ESRCH"
    }
  }, "Rex event subprocess to stop")
})

test("watch retains stale data and refreshes when Rex reconnects", { timeout: 10_000 }, async t => {
  const fake = fixture(t)
  fake.write("snapshot", fixtureSnapshot("blocked", "client:before"))
  const controller = new AbortController()
  const iterator = new RexBoard({ env: fake.env }).watch(controller.signal)
  fake.stopBeforeCleanup(async () => {
    controller.abort()
    await iterator.return()
  })
  assert.equal(pane((await iterator.next()).value).programs[0].state, "blocked")
  await until(() => fake.calls().find(call => call.kind === "subscribed"), "fixture subscription")
  const reconnecting = iterator.next()
  fake.event("disconnect")
  const stale = (await reconnecting).value
  assert.equal(stale.state, "reconnecting")
  assert.equal(pane(stale).owner, "client:before")
  assert.match(stale.error, /fixture disconnected/)
  fake.write("snapshot", fixtureSnapshot(undefined, "client:after"))
  const fresh = (await iterator.next()).value
  assert.equal(fresh.state, "live")
  assert.deepEqual(pane(fresh).programs, [])
  assert.equal(pane(fresh).owner, "client:after")
  assert.deepEqual(fresh.changes, [{ blockId: paneTarget.blockId, statusChanged: true, ownerChanged: true }])
})

test("open focuses a same-session pane and surfaces a closed-target error", async t => {
  const fake = fixture(t)
  const board = new RexBoard({ env: { ...fake.env, REX_BLOCK: "block:board" } })
  await board.open(paneTarget)
  const calls = fake.calls()
  assert.deepEqual(
    calls.map(call => call.kind),
    ["inspect", "focus"],
  )
  assert.deepEqual(calls[1].args.slice(-5), [
    "call",
    "-s",
    paneTarget.sessionId,
    "session.focus_block",
    JSON.stringify({ block_id: paneTarget.blockId }),
  ])
  fake.touch("denied")
  await assert.rejects(board.open(paneTarget), /target block not found/)
  await assert.rejects(board.open({ ...paneTarget, blockId: "ambiguous-name" }), /full Rex/)
})

test("open resolves an app, refuses to guess and passes exact session and tab IDs", async t => {
  const fake = fixture(t)
  const board = new RexBoard({ env: fake.env })
  await assert.rejects(board.open(paneTarget), /No Rex app/)
  fake.write("clients", { clients: [app("one"), app("two")] })
  await assert.rejects(board.open(paneTarget), /Multiple Rex apps/)
  assert.equal(fake.calls().filter(call => call.kind === "open").length, 0)
  fake.write("clients", { clients: [app("one"), { ...app("two"), connection_state: "lost" }] })
  await board.open(paneTarget)
  let call = fake.calls().findLast(entry => entry.kind === "open")
  assert.deepEqual(call.args.slice(-7), [
    "-C",
    "client:one",
    "do",
    "session.select",
    "session_id=session:alpha",
    "window_id=window:tab",
    "--json",
  ])
  await new RexBoard({ env: fake.env, client: "client:explicit" }).open(paneTarget)
  call = fake.calls().findLast(entry => entry.kind === "open")
  assert.equal(call.args.at(-6), "client:explicit")
  fake.touch("denied")
  await assert.rejects(board.open(paneTarget), /Remote Control is disabled/)
})

test("saved hosts merge their sessions and open on the selected host", async t => {
  const fake = fixture(t)
  fake.write("hosts", {
    hosts: [
      { host: { label: "builder", endpoints: ["ssh://builder"] } },
      { host: { label: "offline", endpoints: ["ssh://offline"] } },
    ],
  })
  const remote = fixtureSnapshot("blocked")
  remote.sessions[0].label = "Remote project"
  const tab = remote.sessions[0].windows[0]
  tab.id = "window:remote"
  tab.panes[0].id = "block:remote"
  fake.write("builder.snapshot", remote)
  fake.touch("offline.offline")
  fake.write("builder.clients", { clients: [app("remote")] })
  const board = new RexBoard({ hosts: "saved", env: { ...fake.env, REX_BLOCK: "block:board" } })
  const result = await board.snapshot()
  assert.deepEqual(
    result.sessions.map(session => session.label),
    ["Build project", "Remote project"],
  )
  assert.equal(result.sessions[1].server, "builder")
  assert.equal(result.sessions[1].host, "builder")
  assert.match(result.hosts.find(host => host.label === "offline").error, /fixture host offline/)
  await board.open({ sessionId: remote.sessions[0].id, windowId: tab.id, blockId: tab.panes[0].id, server: "builder" })
  assert.deepEqual(
    fake
      .calls()
      .filter(call => ["inspect", "clients", "open"].includes(call.kind))
      .map(call => [call.kind, call.server]),
    [
      ["clients", "builder"],
      ["open", "builder"],
    ],
  )
  assert.ok(
    fake
      .calls()
      .findLast(call => call.kind === "open")
      .args.includes("window_id=window:remote"),
  )
})

test("host watchers publish independently and update remote program status", { timeout: 12_000 }, async t => {
  const fake = fixture(t)
  fake.write("hosts", {
    hosts: [
      { host: { label: "builder", endpoints: ["ssh://builder"] } },
      { host: { label: "slow", endpoints: ["ssh://slow"] } },
    ],
  })
  const remote = fixtureSnapshot("working")
  remote.sessions[0].id = "session:remote"
  remote.sessions[0].windows[0].panes[0].id = "block:remote"
  fake.write("builder.snapshot", remote)
  fake.touch("builder.events")
  fake.write("slow.snapshot", { sessions: [] })
  fake.touch("slow.events")
  fake.touch("slow.hold")
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
  const iterator = new RexBoard({ hosts: "saved", env: fake.env }).watch(signal)
  fake.stopBeforeCleanup(async () => {
    controller.abort()
    await iterator.return()
  })
  const local = (await iterator.next()).value
  assert.equal(local.state, "live")
  assert.equal(local.snapshot.hosts.find(host => host.label === "slow").state, "connecting")
  await until(
    () => fake.calls().some(call => call.kind === "subscribed" && call.server === "builder"),
    "builder subscription",
  )
  let update = local
  while (update.snapshot.sessions.length < 2) update = (await iterator.next()).value
  assert.equal(update.snapshot.sessions.at(-1).server, "builder")
  remote.sessions[0].windows[0].panes[0].programs[0].state = "blocked"
  fake.write("builder.snapshot", remote)
  fake.event(statusEvent(), "builder")
  do {
    const next = await iterator.next()
    assert.equal(next.done, false, "watch stopped before receiving the remote status")
    update = next.value
  } while (
    update.snapshot.sessions.find(session => session.server === "builder")?.windows[0].panes[0].programs[0].state !==
    "blocked"
  )
  assert.ok(
    update.changes.some(
      change => change.server === "builder" && change.blockId === "block:remote" && change.statusChanged,
    ),
  )
  assert.equal(update.snapshot.sessions.at(-1).windows[0].panes[0].programs[0].state, "blocked")
  assert.equal(update.snapshot.hosts.find(host => host.label === "slow").state, "connecting")
})

test("a visible tab change in the same Rex session targets the app that owns the dashboard", async t => {
  const fake = fixture(t)
  fake.write("origin", {
    session_id: paneTarget.sessionId,
    windows: [
      {
        window_id: "window:dashboard",
        layers: [{ blocks: [{ block_id: "block:board", owner: "client:viewer" }] }],
      },
    ],
    clients: [app("other"), app("viewer")],
  })
  const board = new RexBoard({ env: { ...fake.env, REX_BLOCK: "block:board" } })
  await board.open(paneTarget)
  const calls = fake.calls()
  assert.deepEqual(
    calls.map(call => call.kind),
    ["inspect", "open"],
  )
  assert.deepEqual(calls[1].args.slice(-7), [
    "-C",
    "client:viewer",
    "do",
    "session.select",
    "session_id=session:alpha",
    "window_id=window:tab",
    "--json",
  ])
  fake.touch("denied")
  await assert.rejects(board.open(paneTarget), /Remote Control is disabled/)
  assert.equal(
    fake.calls().some(call => call.kind === "focus"),
    false,
  )
})

test("projects each Rex status record with its stable identity, original state and current target", () => {
  const snapshot = fixtureSnapshot("working", "client:owner")
  const session = snapshot.sessions[0]
  session.server = "local"
  session.host = "Local host"
  const window = session.windows[0]
  const pane = window.panes[0]
  pane.programs.push(
    { id: "approval", state: "blocked", kind: "permission", progress: 70 },
    { id: "tests", state: "error", title: "Run tests" },
    { id: "idle", state: "idle" },
    { id: "done", state: "done" },
    { id: "future", state: "paused-by-provider" },
  )
  const remote = structuredClone(session)
  remote.server = "remote"
  remote.host = "Remote host"
  snapshot.sessions.push(remote)
  snapshot.hosts = [
    { server: "local", label: "Local host", state: "live" },
    { server: "remote", label: "Remote host", state: "reconnecting" },
  ]

  const tasks = projectTasks(snapshot)
  assert.equal(tasks.length, 12)
  assert.equal(new Set(tasks.map(task => task.id)).size, 12)
  assert.deepEqual(
    tasks.slice(0, 6).map(task => task.state),
    ["working", "blocked", "error", "idle", "done", "paused-by-provider"],
  )
  assert.deepEqual(
    tasks.slice(0, 3).map(task => task.title),
    ["Build tab", "approval", "Run tests"],
  )
  assert.deepEqual(
    tasks.slice(0, 3).map(task => task.rootTitle),
    [undefined, "Build tab", "Build tab"],
  )
  assert.equal(tasks[0].program.id, "")
  assert.equal(tasks[1].program.kind, "permission")
  assert.equal(tasks[1].program.progress, 70)
  assert.equal(tasks[1].paneOwner, "client:owner")
  assert.ok(tasks.slice(0, 6).every(task => !task.reconnecting))
  assert.ok(tasks.slice(6).every(task => task.reconnecting))

  pane.programs[1].state = "done"
  window.id = "window:moved"
  session.id = "session:moved"
  const moved = projectTasks(snapshot)[1]
  assert.equal(moved.id, tasks[1].id)
  assert.equal(moved.state, "done")
  assert.deepEqual(moved.target, {
    server: "local",
    sessionId: "session:moved",
    windowId: "window:moved",
    blockId: pane.id,
  })

  pane.programs.splice(1, 1)
  assert.ok(!projectTasks(snapshot).some(task => task.id === moved.id))
  pane.programs.shift()
  assert.equal(projectTasks(snapshot)[0].rootTitle, "Build tab")
})

test("refreshes snapshots at the configured interval without a change event", { timeout: 5_000 }, async t => {
  const fake = fixture(t)
  fake.touch("quiet")
  fake.write("snapshot", fixtureSnapshot("working"))
  const controller = new AbortController()
  const board = new RexBoard({ env: fake.env, refreshIntervalMs: 50 })
  const iterator = board.watch(controller.signal)
  fake.stopBeforeCleanup(async () => {
    controller.abort()
    await iterator.return()
  })
  assert.equal(pane((await iterator.next()).value).programs[0].state, "working")
  fake.write("snapshot", fixtureSnapshot("done"))
  assert.equal(pane((await iterator.next()).value).programs[0].state, "done")
  assert.throws(() => new RexBoard({ refreshIntervalMs: 0 }), /refreshIntervalMs/)
})
