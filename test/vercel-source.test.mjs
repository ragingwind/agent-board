import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import { BoardClient } from "@agent-board/sdk"
import { createVercelSource } from "../apps/server/dist/sources/vercel.js"
import { fixture, fixtureSnapshot, startAgentBoard, until } from "./fixture.mjs"

const require = createRequire(new URL("../apps/server/package.json", import.meta.url))
const vb = join(dirname(require.resolve("@vercel/board/package.json")), "dist", "cli.mjs")

test("stalled Vercel credential discovery leaves Rex available and closes on server shutdown", {
  timeout: 10_000,
}, async t => {
  const fake = fixture(t)
  fake.write("snapshot", fixtureSnapshot("idle"))
  let discovery
  let connectionClosed = false
  const upstream = createServer((request, response) => {
    discovery = [request.method, request.url]
    response.once("close", () => {
      connectionClosed = true
    })
  })
  upstream.listen(0, "127.0.0.1")
  await once(upstream, "listening")
  t.after(async () => {
    const closed = new Promise(resolve => upstream.close(resolve))
    upstream.closeAllConnections()
    await closed
  })
  const entry = fileURLToPath(new URL("../apps/server/dist/index.js", import.meta.url))
  const child = spawn(process.execPath, [entry], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...fake.env,
      AGENT_BOARD_PORT: "0",
      BOARD_URL: `http://127.0.0.1:${upstream.address().port}`,
      BOARD_TOKEN: "",
      BOARD_PROFILE: "",
      XDG_CONFIG_HOME: fake.env.REX_BOARD_FIXTURE,
    },
  })
  const exited = once(child, "close")
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    await exited
  })
  const [address] = await once(child.stdout, "data", { signal: t.signal })
  const client = new BoardClient({ url: address.toString().trim() })
  assert.deepEqual(await until(() => discovery, "Vercel credential discovery"), ["GET", "/"])
  const snapshot = await until(() => client.snapshot(t.signal).catch(() => undefined), "Rex snapshot")
  assert.equal(snapshot.tasks[0].state, "idle")
  child.kill("SIGTERM")
  await until(() => child.exitCode !== null && connectionClosed, "Agent Board exit and Vercel socket close", 1_500)
  assert.deepEqual(await exited, [0, null])
})

async function startVercelBoard(t, directory, env, port = "0") {
  const child = spawn(
    process.execPath,
    [vb, "serve", "--port", port, "--dir", directory, "--no-inspect", "--no-open"],
    {
      cwd: directory,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  const closed = once(child, "close")
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
  t.after(close)
  let stderr = ""
  child.stderr.setEncoding("utf8").on("data", chunk => {
    stderr += chunk
  })
  const url = await Promise.race([
    (async () => {
      let stdout = ""
      for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
        stdout += chunk
        const match = stdout.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+\/api\/board/)
        if (match) {
          child.stdout.resume()
          return match[0]
        }
      }
      throw new Error(`Local Vercel Board did not start: ${stderr}`)
    })(),
    closed.then(() => {
      throw new Error(`Local Vercel Board exited before startup: ${stderr}`)
    }),
  ])
  return { url, close }
}

async function nextUpdate(updates, predicate = () => true) {
  for (;;) {
    const { value, done } = await updates.next()
    assert.equal(done, false, "expected another Vercel Board update")
    if (predicate(value)) return value
  }
}

test("Vercel lists all pages, replays the initial read race, and recovers after a local Board outage", {
  timeout: 30_000,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), "agent-board-vercel-"))
  const environment = {
    BOARD_URL: "",
    BOARD_TOKEN: "",
    BOARD_PROFILE: "",
    VERCEL_TOKEN: "",
    XDG_CONFIG_HOME: join(directory, "config"),
  }
  const originalEnvironment = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]))
  await t
    .test("runs against the published vb server", { timeout: 27_000 }, async t => {
      Object.assign(process.env, environment)
      t.after(() => {
        for (const [key, value] of Object.entries(originalEnvironment)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      })
      const server = await startVercelBoard(t, directory, process.env)
      process.env.BOARD_URL = server.url
      const { board } = await import(pathToFileURL(require.resolve("@vercel/board")).href)
      const driver = board()
      const { task: target } = await driver.tasks.create("compatibility", "Check pagination and live updates")
      const other = await driver.tasks.createMany(
        "compatibility",
        Array.from({ length: 53 }, (_, index) => ({ text: `Synthetic task ${index + 1}` })),
      )
      const worker = driver.as("build")
      const terminal = await worker.tasks.claim(other[0].id)
      await terminal.fail("Synthetic failure before the initial list")

      const calls = []
      let claim
      const source = createVercelSource({
        threadUrl: "http://localhost:3399/thread/{id}",
        createClient() {
          const reader = board()
          return {
            poll(query, signal) {
              calls.push({ cursor: query })
              return reader.poll(query, signal)
            },
            async request(path, options) {
              const query = new URL(path, "http://localhost").searchParams
              calls.push({ list: Object.fromEntries(query) })
              const page = await reader.request(path, options)
              if (!claim) {
                claim = await worker.tasks.claim(target.id)
                await driver.reply(target.id, "Synthetic reply while reading the first page")
              }
              return page
            },
            events: reader.events,
          }
        },
      })
      const signal = new AbortController()
      const updates = source.watch(AbortSignal.any([signal.signal, t.signal]))[Symbol.asyncIterator]()
      t.after(async () => {
        signal.abort()
        await updates.return()
      })
      const initial = await nextUpdate(updates)
      assert.equal(initial.state, "live")
      assert.equal(initial.snapshot.tasks.length, 54)
      assert.equal(initial.snapshot.tasks.find(task => task.id === target.id)?.state, "ready")
      assert.equal(initial.snapshot.tasks.find(task => task.id === other[0].id)?.state, "failed")
      assert.equal(initial.snapshot.tasks.find(task => task.id === other.at(-1).id)?.title, "Synthetic task 53")
      assert.equal(initial.snapshot.tasks.find(task => task.id === other[0].id)?.agent, "build")
      assert.equal(initial.snapshot.tasks[0].host, "Vercel local")
      assert.deepEqual(calls[0], { cursor: { all: true, last: 100 } })
      assert.deepEqual(calls[1], { list: { state: "all", limit: "50" } })
      assert.ok(calls[2].list.after)
      assert.deepEqual(
        source.info.states.map(state => state.id),
        ["waiting", "ready", "claimed", "blocked", "completed", "failed", "canceled"],
      )
      assert.deepEqual(await source.open(target.id, undefined, {}, signal.signal), {
        kind: "url",
        url: `http://localhost:3399/thread/${encodeURIComponent(target.id)}`,
      })
      const row = update => update.snapshot?.tasks.find(task => task.id === target.id)
      const claimed = await nextUpdate(updates, update => row(update)?.state === "claimed")
      assert.equal(row(claimed).message, "Synthetic reply while reading the first page")
      assert.equal(row(claimed).agent, "build")
      await claim.complete("Synthetic completion result")
      const completed = await nextUpdate(
        updates,
        update => row(update)?.state === "completed" && row(update)?.agent === "build",
      )
      assert.equal(row(completed).message, "Synthetic completion result")
      assert.equal(row(completed).agent, "build")
      assert.equal(completed.snapshot.tasks.length, 54)

      await server.close()
      const stale = await nextUpdate(updates, update => update.state === "reconnecting")
      assert.equal(stale.snapshot.tasks.length, 54)
      assert.equal(row(stale).state, "completed")
      assert.equal(row(stale).reconnecting, true)
      assert.doesNotMatch(stale.error, /localhost|127\.0\.0\.1/)

      const restarted = await startVercelBoard(t, directory, environment, new URL(server.url).port)
      assert.equal(restarted.url, server.url)
      const recovered = await nextUpdate(updates, update => update.state === "live")
      assert.equal(recovered.snapshot.tasks.length, 54)
      assert.equal(row(recovered).reconnecting, false)
      assert.equal(row(recovered).message, "Synthetic completion result")

      const defaultSource = createVercelSource()
      const defaultAbort = new AbortController()
      const defaultUpdates = defaultSource
        .watch(AbortSignal.any([defaultAbort.signal, t.signal]))
        [Symbol.asyncIterator]()
      try {
        const defaultUpdate = await nextUpdate(defaultUpdates)
        assert.equal(defaultUpdate.state, "live")
        assert.equal(row(defaultUpdate).agent, "build")
        assert.equal(row(defaultUpdate).openable, false)
        await assert.rejects(defaultSource.open(target.id, undefined, {}, signal.signal), /unavailable/)
      } finally {
        defaultAbort.abort()
        await defaultUpdates.return()
      }

      const boardConfig = join(environment.XDG_CONFIG_HOME, "agent-board")
      await mkdir(boardConfig, { recursive: true })
      await writeFile(
        join(boardConfig, "config.json"),
        JSON.stringify({ boardSources: [{ id: "vercel", url: restarted.url }] }),
      )
      const url = await startAgentBoard(t, { ...environment, BOARD_URL: "http://127.0.0.1:1" })
      const combined = new BoardClient({ url, source: "all" })
      const task = await until(async () => {
        const snapshot = await combined.snapshot(t.signal)
        return snapshot.tasks.find(task => task.id === `vercel:${target.id}`)
      }, "configured Vercel URL to override the environment")
      assert.equal(task.host, "Vercel local")
      assert.equal(task.agent, "build")
    })
    .finally(() => rm(directory, { recursive: true, force: true }))
})

test("Vercel aborts a pending page read without waiting for the SDK, and abort reaches the request", {
  timeout: 2_000,
}, async () => {
  const entered = Promise.withResolvers()
  let pageSignal
  const client = {
    async poll() {
      return { cursor: "cursor" }
    },
    request(_, { signal }) {
      pageSignal = signal
      entered.resolve()
      return new Promise(() => {})
    },
    async *events(_, { signal, onState }) {
      onState("live")
      await delay(2_000, undefined, { signal }).catch(() => undefined)
    },
  }
  const controller = new AbortController()
  const next = createVercelSource({ createClient: () => client })
    .watch(controller.signal)
    [Symbol.asyncIterator]()
    .next()
  await entered.promise
  controller.abort()
  assert.equal(pageSignal.aborted, true)
  assert.deepEqual(await next, { value: undefined, done: true })
})
