import assert from "node:assert/strict"
import test from "node:test"
import { RexBoard } from "@rex-board/sdk"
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
  const missing = new RexBoard({ env: fake.env, rexPath: "rex-board-missing-cli-for-test" })
  await assert.rejects(missing.snapshot(), /Rex CLI not found/)
})

test("watch converges after a delayed snapshot and stops the Rex process on abort", { timeout: 8_000 }, async t => {
  const fake = fixture(t)
  fake.write("snapshot", fixtureSnapshot("working"))
  fake.touch("hold")
  const controller = new AbortController()
  const board = new RexBoard({ env: fake.env })
  const iterator = board.watch(controller.signal)
  t.after(async () => {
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
  t.after(async () => {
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
  assert.deepEqual(calls.map(call => call.kind), ["inspect", "focus"])
  assert.deepEqual(calls[1].args.slice(-5), [
    "call", "-s", paneTarget.sessionId, "session.focus_block", JSON.stringify({ block_id: paneTarget.blockId }),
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
    "-C", "client:one", "do", "session.select", "session_id=session:alpha", "window_id=window:tab", "--json",
  ])
  await new RexBoard({ env: fake.env, client: "client:explicit" }).open(paneTarget)
  call = fake.calls().findLast(entry => entry.kind === "open")
  assert.equal(call.args.at(-6), "client:explicit")
  fake.touch("denied")
  await assert.rejects(board.open(paneTarget), /Remote Control is disabled/)
})
