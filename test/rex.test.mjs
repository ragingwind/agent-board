import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { accessSync, constants, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { RexBoard } from "@rex-board/sdk"
import { until } from "./fixture.mjs"

const bundledRex = "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex"
const project = fileURLToPath(new URL("../", import.meta.url))

function findRex() {
  if (process.env.REX_BIN) return process.env.REX_BIN
  for (const candidate of process.env.PATH.split(":").map(dir => join(dir, "rex")).concat(bundledRex)) {
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {}
  }
  throw new Error("Rex integration requires rex on PATH or REX_BIN")
}

function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  const exited = once(child, "exit")
  child.kill()
  return exited
}

function startServer(t) {
  const rex = findRex()
  const dir = mkdtempSync(join(tmpdir(), "rb-"))
  const socket = join(dir, "s")
  const endpoint = "unix://" + socket
  const config = join(dir, "init.lua")
  writeFileSync(config, "")
  const server = spawn(rex, [
    "server", "run", "--listen", endpoint, "--state-dir", join(dir, "state"), "--restore=false", "--config", config,
  ], { stdio: ["ignore", "ignore", "pipe"] })
  let log = ""
  server.stderr.on("data", chunk => { log = (log + chunk).slice(-4096) })
  const spawned = once(server, "spawn")
  t.after(async () => {
    await stop(server)
    rmSync(dir, { recursive: true, force: true })
  })
  const base = ["-S", endpoint, "--autostart=false", "--timeout", "2s"]
  const cli = (...args) => execFileSync(rex, [...base, ...args], { encoding: "utf8", timeout: 4_000 })
  return {
    rex, dir, endpoint,
    async ready() {
      await spawned
      await until(() => {
        if (server.exitCode !== null) throw new Error(log)
        return existsSync(socket)
      }, "isolated Rex socket")
    },
    cli,
    json: (...args) => JSON.parse(cli(...args)),
    spawn: (...args) => spawn(rex, [...base, ...args], { stdio: "ignore" }),
  }
}

function firstBlock(created) {
  return created.initial_windows[0].block_ids[0]
}

function findPane(snapshot, id) {
  return snapshot.sessions.flatMap(session => session.windows.flatMap(window => window.panes))
    .find(pane => pane.id === id)
}

test("isolated Rex discovers two sessions, focuses a real tab and updates its TUI from OSC status", { timeout: 30_000 }, async t => {
  const server = startServer(t)
  await server.ready()
  const { rex, dir, endpoint, cli, json } = server
  const board = new RexBoard({ rexPath: rex, server: endpoint, env: { ...process.env, REX_BLOCK: "" } })
  assert.deepEqual(await board.snapshot(), { sessions: [] })

  const trigger = join(dir, "status")
  const agent = join(dir, "agent.mjs")
  const node = process.execPath
  writeFileSync(agent, `
    import { readFileSync } from "node:fs"
    let previous
    setInterval(() => {
      const state = readFileSync(process.argv[2], "utf8")
      if (state === previous) return
      if (state !== "idle") {
        const report = state === "clear" ? "state=clear" : "state=blocked:app=rex-board-agent"
        process.stdout.write(String.fromCharCode(27) + "]7501;" + report + String.fromCharCode(27, 92))
      }
      previous = state
    }, 35)
  `)
  writeFileSync(trigger, "idle")
  const worker = json("new", "Project", "--window", "Agent tab", "--json", "--shell=none", "--", node, agent, trigger)
  const consoleSession = json("new", "Board", "--window", "Local tab", "--json", "--shell=none", "--", "sh", "-c",
    String.raw`printf '\033]7501;state=idle:app=local-agent\033\\'; sleep 80`)
  const workerBlock = firstBlock(worker)
  const boardTab = json("window", "new", "Dashboard", "-s", consoleSession.session_id, "--focus=false", "--json",
    "--cwd", project, "--env", "REX_BIN=" + rex, "--env", "REX_SERVER=" + endpoint, "--shell=none", "--",
    "npm", "start", "--", "--current-server")
  const dashboardBlock = boardTab.block_ids[0]
  const populated = await board.snapshot()
  assert.deepEqual(populated.sessions.map(session => session.label), ["Project", "Board"])
  assert.deepEqual(findPane(populated, workerBlock).programs, [])

  const focus = new RexBoard({
    rexPath: rex, server: endpoint, env: { ...process.env, REX_BLOCK: firstBlock(consoleSession) },
  })
  const target = { sessionId: consoleSession.session_id, windowId: boardTab.window_id, blockId: dashboardBlock }
  await focus.open(target)
  const active = json("session", "inspect", consoleSession.session_id, "--json")
  assert.equal(active.active_window_id, target.windowId)
  assert.equal(active.windows.find(window => window.window_id === target.windowId).focused_block_id, target.blockId)
  t.diagnostic("session.focus_block selected the requested window and block")

  const capture = () => cli("capture", "-b", dashboardBlock, "--trim")
  async function observed(pattern, description) {
    try {
      await until(() => pattern.test(capture()), description, 4_000)
    } catch (cause) {
      throw new Error(`${cause.message}\n${capture()}`, { cause })
    }
  }
  await observed(/idle\s+Board \/ Local tab.*local-agent/, "initial reported TUI row")
  assert.doesNotMatch(capture(), /Project \/ Agent tab/)
  writeFileSync(trigger, "blocked")
  await observed(/blocked\s+Project \/ Agent tab.*rex-board-agent/, "live blocked state in the Rex PTY")
  const blocked = await board.snapshot()
  assert.equal(findPane(blocked, workerBlock).programs[0].state, "blocked")
  t.diagnostic("Rex PTY rendered the live blocked event")

  const owner = server.spawn("do", "-s", worker.session_id, "-e",
    'assert(rex.session.own_block({block_ids = {rex.args.block}})); rex.sleep(20)',
    "block=" + workerBlock)
  try {
    await observed(/C\s+blocked\s+Project \/ Agent tab/, "live Rex block owner change in the TUI")
    assert.ok(findPane(await board.snapshot(), workerBlock).owner?.startsWith("client:"))
    t.diagnostic("Rex PTY rendered the live owner change")
  } finally {
    await stop(owner)
  }
  writeFileSync(trigger, "clear")
  await until(() => !/Project \/ Agent tab/.test(capture()), "cleared program to leave the Rex PTY list")
  assert.deepEqual(findPane(await board.snapshot(), workerBlock).programs, [])
  const processInfo = json("block", "call", "-b", workerBlock, "process")
  assert.equal(processInfo.last_exit ?? null, null)
  assert.ok(processInfo.foreground?.pid > 0)
  t.diagnostic("Rex PTY cleared the status while the agent process remained running")

  await observed(/›\s+idle\s+Board \/ Local tab/, "same-session agent tab selected")
  cli("send-key", "-b", dashboardBlock, "enter")
  const firstTab = consoleSession.initial_windows[0]
  await until(() => {
    const view = json("session", "inspect", consoleSession.session_id, "--json")
    const selected = view.windows.find(window => window.window_id === firstTab.window_id)
    return view.active_window_id === firstTab.window_id && selected?.focused_block_id === firstBlock(consoleSession)
  }, "opening the selected tab with Enter")
  cli("send-key", "-b", dashboardBlock, "q")
  await until(() => {
    const view = json("session", "inspect", consoleSession.session_id, "--json")
    return !view.windows.some(window => window.window_id === boardTab.window_id)
  }, "closing the TUI with q")
  t.diagnostic("Rex PTY accepted Enter to open the selected tab and q to close the dashboard")
})

test("the default dashboard shows a saved host backed by a second Rex server", { timeout: 30_000 }, async t => {
  const local = startServer(t)
  const remote = startServer(t)
  await Promise.all([local.ready(), remote.ready()])
  const wrapper = join(local.dir, "rex-with-saved-host")
  writeFileSync(wrapper, `#!/usr/bin/env node
    import { spawn } from "node:child_process"
    const args = process.argv.slice(2)
    const serverFlag = args.indexOf("-S")
    if (args.includes("hosts")) {
      console.log(JSON.stringify({hosts:[{host:{label:"test-builder",endpoints:[${JSON.stringify(remote.endpoint)}]}}]}))
    } else {
      if (args[serverFlag + 1] === "test-builder") args[serverFlag + 1] = ${JSON.stringify(remote.endpoint)}
      const child = spawn(${JSON.stringify(local.rex)}, args, {stdio:"inherit"})
      process.once("SIGTERM", () => child.kill())
      child.once("exit", code => { process.exitCode = code ?? 0 })
    }
  `.replace(/\n    /g, "\n"), { mode: 0o755 })

  remote.json("new", "Remote project", "--window", "Remote tab", "--json", "--shell=none", "--", "sh", "-c",
    'printf "\\033]7501;state=working:app=remote-agent\\033\\\\"; sleep 60')
  const created = local.json("new", "Local project", "--window", "Dashboard", "--json", "--cwd", project,
    "--env", "REX_BIN=" + wrapper, "--env", "REX_SERVER=" + local.endpoint, "--shell=none", "--", "npm", "start")
  const pane = firstBlock(created)
  await until(() => /working\s+test-builder \/ Remote project \/ Remote tab.*remote-agent/.test(
    local.cli("capture", "-b", pane, "--trim"),
  ), "real remote Rex session to appear with its host in the TUI", 8_000)
  t.diagnostic("default Rex PTY rendered program state from a second server discovered through the saved-host list")
})
