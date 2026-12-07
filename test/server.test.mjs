import assert from "node:assert/strict"
import test from "node:test"
import { BoardClient } from "@agent-board/sdk"
import { RexBoard } from "../apps/server/dist/rex/index.js"
import { startBoardServer } from "../apps/server/dist/server.js"
import { fixture, fixtureSnapshot, paneTarget, statusEvent } from "./fixture.mjs"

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
  const service = await startBoardServer(new RexBoard({ env: fake.env }), 0)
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
  const service = await startBoardServer(new RexBoard({ env: fake.env, hosts: "saved" }), 0)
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
  let service = await startBoardServer(new RexBoard({ env: fake.env }), 0)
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
    service = await startBoardServer(new RexBoard({ env: fake.env }), port)
    const recovered = (await watch.next()).value
    assert.equal(recovered.state, "live")
    assert.equal(recovered.snapshot.tasks[0].state, "done")
  } finally {
    controller.abort()
    await watch.return()
  }
})
