import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { BoardClient } from "@agent-board/sdk"
import { RexBoard } from "../packages/server/dist/rex/index.js"
import { startAgentBoard, until } from "./fixture.mjs"

const bundledRex = "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex"
const project = fileURLToPath(new URL("../", import.meta.url))
const boardBin = join(project, "node_modules", ".bin", "agent-board")

function findRex() {
  if (process.env.REX_BIN) return process.env.REX_BIN
  for (const candidate of process.env.PATH.split(":")
    .map(dir => join(dir, "rex"))
    .concat(bundledRex)) {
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
  const server = spawn(
    rex,
    ["server", "run", "--listen", endpoint, "--state-dir", join(dir, "state"), "--restore=false", "--config", config],
    { stdio: ["ignore", "ignore", "pipe"] },
  )
  let log = ""
  server.stderr.on("data", chunk => {
    log = (log + chunk).slice(-4096)
  })
  const spawned = once(server, "spawn")
  t.after(async () => {
    await stop(server)
    rmSync(dir, { recursive: true, force: true })
  })
  const base = ["-S", endpoint, "--autostart=false", "--timeout", "2s"]
  const cli = (...args) => execFileSync(rex, [...base, ...args], { encoding: "utf8", timeout: 4_000 })
  return {
    rex,
    dir,
    endpoint,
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
  return snapshot.sessions
    .flatMap(session => session.windows.flatMap(window => window.panes))
    .find(pane => pane.id === id)
}

test("Rex uses the Codex terminal title for an unnamed tab without a reported task title", {
  timeout: 15_000,
}, async t => {
  const server = startServer(t)
  await server.ready()
  const script = `
    process.stdout.write(${JSON.stringify("\u001b]2;⠇ 모든 세션 표시 확인 | rex-board\u0007\u001b]7501;state=working:app=codex\u001b\\")})
    setInterval(() => {}, 1000)
  `
  const command = ["--json", "--shell=none", "--", process.execPath, "-e", script]
  const unnamed = server.json("new", "Project", ...command)
  const named = server.json("new", "Named project", "--window", "Custom tab", ...command)
  const url = await startAgentBoard(t, { REX_BIN: server.rex, REX_SERVER: server.endpoint }, ["--current-server"])
  const board = new BoardClient({ url })
  const watch = board.watch(t.signal)
  try {
    for await (const update of watch) {
      const tasks = update.snapshot?.tasks
      if (tasks?.length !== 2) continue
      assert.equal(tasks.find(task => task.id.includes(firstBlock(unnamed))).title, "모든 세션 표시 확인 | rex-board")
      assert.equal(tasks.find(task => task.id.includes(firstBlock(named))).title, "Custom tab")
      return
    }
    assert.fail("Rex did not report both Codex tasks")
  } finally {
    await watch.return()
  }
})

test("isolated Rex shows only the agent session while its child record exists and opens a real tab", {
  timeout: 30_000,
}, async t => {
  const server = startServer(t)
  await server.ready()
  const { rex, dir, endpoint, cli, json } = server
  const board = new RexBoard({ rexPath: rex, server: endpoint, env: { ...process.env, REX_BLOCK: "" } })
  assert.deepEqual(await board.snapshot(), { sessions: [] })

  const trigger = join(dir, "status")
  const agent = join(dir, "agent.mjs")
  const node = process.execPath
  writeFileSync(
    agent,
    `
    import { readFileSync } from "node:fs"
    let previous
    setInterval(() => {
      const state = readFileSync(process.argv[2], "utf8")
      if (state === previous) return
      const send = report => process.stdout.write(String.fromCharCode(27) + "]7501;" + report + String.fromCharCode(27, 92))
      const encode = text => Buffer.from(text).toString("base64")
      if (state === "reported") {
        send("state=working:app=claude-code:title=" + encode("Root build") + ":msg=" + encode("Building"))
        send("state=blocked:id=verify:app=unmapped:kind=permission:title=" + encode("Verify build"))
        process.stdout.write("⏺ First reply\\n")
      } else if (state === "conversation") {
        process.stdout.write("⏺ Latest reply\\n")
      } else if (state === "clear-child") {
        send("state=clear:id=verify")
      } else if (state === "finished") {
        send("state=done:app=claude-code:title=" + encode("Root build") + ":msg=" + encode("Run complete"))
      } else if (state === "final-reply") {
        process.stdout.write("● Final reply\\n")
      }
      previous = state
    }, 35)
  `,
  )
  writeFileSync(trigger, "idle")
  const worker = json("new", "Project", "--window", "Agent tab", "--json", "--shell=none", "--", node, agent, trigger)
  const consoleSession = json(
    "new",
    "Board",
    "--window",
    "Local tab",
    "--json",
    "--shell=none",
    "--",
    "sh",
    "-c",
    String.raw`printf '\033]7501;state=idle:app=codex\033\\'; sleep 80`,
  )
  const workerBlock = firstBlock(worker)
  const config = join(dir, "config")
  mkdirSync(join(config, "agent-board"), { recursive: true })
  writeFileSync(join(config, "agent-board", "config.json"), '{"refreshIntervalMs":150}')
  const boardUrl = await startAgentBoard(t, { REX_BIN: rex, REX_SERVER: endpoint, XDG_CONFIG_HOME: config }, [
    "--current-server",
  ])
  const boardTab = json(
    "window",
    "new",
    "Dashboard",
    "-s",
    consoleSession.session_id,
    "--focus=false",
    "--json",
    "--cwd",
    project,
    "--env",
    "REX_BIN=missing-rex-for-client-test",
    "--env",
    "AGENT_BOARD_URL=" + boardUrl,
    "--env",
    "NO_COLOR=",
    "--env",
    "XDG_CONFIG_HOME=" + config,
    "--shell=none",
    "--",
    boardBin,
    "--current-server",
  )
  const dashboardBlock = boardTab.block_ids[0]
  const populated = await board.snapshot()
  assert.deepEqual(
    populated.sessions.map(session => session.label),
    ["Project", "Board"],
  )
  assert.deepEqual(findPane(populated, workerBlock).programs, [])

  const focus = new RexBoard({
    rexPath: rex,
    server: endpoint,
    env: { ...process.env, REX_BLOCK: firstBlock(consoleSession) },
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
  await observed(/◌ idle\s+Local tab[^\n]*\blocal(?:\s+\d+s)?$/m, "initial reported TUI row with its local host label")
  await observed(
    /\u{10eeee}[^\n]*◌ idle\s+Local tab[^\n]* local(?:\s+\d+s)?$/mu,
    "the OpenAI PNG before Status and the host at the right of the Rex row",
  )
  assert.doesNotMatch(capture(), /Root build|Verify bu/)
  writeFileSync(trigger, "reported")
  await observed(/\[all\(2\)\][^\n]*blocked\(0\)/, "one board row for the reporting agent and one for the idle agent")
  assert.doesNotMatch(capture(), /Verify bu/)
  await observed(
    /\u{10eeee}[^\n]*working\s+Root build[^\n]* local(?:\s+\d+s)?$/mu,
    "the Claude Code PNG before Status and the host at the right of the Rex row",
  )
  await observed(
    /working\s+Root build\s+First reply/,
    "working to show the latest assistant reply even with a status msg",
  )
  writeFileSync(trigger, "conversation")
  await observed(
    /working\s+Root build\s+Latest reply/,
    "the latest assistant reply after a periodic refresh without a status report",
  )
  const reported = await board.snapshot()
  assert.deepEqual(
    findPane(reported, workerBlock).programs.map(program => [program.id, program.state]),
    [
      ["", "working"],
      ["verify", "blocked"],
    ],
  )
  t.diagnostic("Rex PTY showed one agent row even though the pane reported a separate child record")
  const workingIcons = new Set()
  await until(() => {
    const icon = capture().match(/([○◎◉●]) working\s+Root build/)?.[1]
    if (icon) workingIcons.add(icon)
    return workingIcons.size > 1
  }, "the Rex PTY to animate a working Task without a new report")

  const owner = server.spawn(
    "do",
    "-s",
    worker.session_id,
    "-e",
    "assert(rex.session.own_block({block_ids = {rex.args.block}})); rex.sleep(20)",
    "block=" + workerBlock,
  )
  try {
    await observed(/working\s+Root build[^\n]*Owner changed/, "live Rex block owner change in the TUI")
    assert.ok(findPane(await board.snapshot(), workerBlock).owner?.startsWith("client:"))
    t.diagnostic("Rex PTY rendered the live owner change")
  } finally {
    await stop(owner)
  }
  writeFileSync(trigger, "clear-child")
  await until(async () => {
    const { programs } = findPane(await board.snapshot(), workerBlock)
    return programs.length === 1 && programs[0].id === ""
  }, "the raw child record to clear while the root remains")
  assert.deepEqual(
    findPane(await board.snapshot(), workerBlock).programs.map(program => program.id),
    [""],
  )
  const processInfo = json("block", "call", "-b", workerBlock, "process")
  assert.equal(processInfo.last_exit ?? null, null)
  assert.ok(processInfo.foreground?.pid > 0)
  assert.match(capture(), /working[^\n]*Root build/)
  t.diagnostic("Rex PTY preserved the agent row when the child record cleared")
  writeFileSync(trigger, "finished")
  await observed(/⬤ done\s+Root build\s+Latest reply/, "done to show the latest assistant reply even with a status msg")
  writeFileSync(trigger, "final-reply")
  await observed(
    /⬤ done\s+Root build\s+Final reply/,
    "done to pick up an assistant reply printed after the status report",
  )

  cli("send", "-b", dashboardBlock, "/")
  await observed(/^\/$/m, "the bottom search prompt")
  cli("send", "-b", dashboardBlock, "rbd")
  await observed(/^(?![\s\S]*Local tab)[\s\S]*Root build[\s\S]*^\/rbd$/m, "fuzzy title search")
  cli("send-key", "-b", dashboardBlock, "enter")
  cli("send", "-b", dashboardBlock, "\x1b[1074::100;1;1074u")
  await observed(/\[done\(1\)\]/, "the done shortcut after confirming the search")
  cli("send", "-b", dashboardBlock, "/")
  await observed(/^\/rbd$/m, "editing the applied search")
  cli("send-key", "-b", dashboardBlock, "ctrl+u", "enter")
  await observed(/Tab\/hl Filter/, "confirming the empty search")
  cli("send", "-b", dashboardBlock, "\x1b[1092::97;1;1092u")
  await observed(/\[all\(2\)\]/, "clearing search and returning to all tasks")

  cli("block", "close", workerBlock)
  await until(() => !/Root build|Verify bu/.test(capture()), "the closed pane's Tasks to leave the Rex PTY list")
  await observed(/^ {2}\u{10eeee}[^\n]*◌ idle\s+Local tab/mu, "same-session Task without a selection marker")
  const selectedRow = cli("capture", "-b", dashboardBlock, "--format=vt", "--trim")
    .split("\n")
    .find(line => line.includes("Local tab"))
  assert.ok(selectedRow)
  const selectedRuns = selectedRow.split("\x1b[0m")
  assert.ok(selectedRuns.find(run => run.includes("\u{10eeee}"))?.includes("\x1b[48;5;7m"))
  assert.ok(selectedRuns.find(run => run.includes("Local tab"))?.includes("\x1b[48;5;7m"))
  cli("send-key", "-b", dashboardBlock, "enter")
  const firstTab = consoleSession.initial_windows[0]
  await until(() => {
    const view = json("session", "inspect", consoleSession.session_id, "--json")
    const selected = view.windows.find(window => window.window_id === firstTab.window_id)
    return view.active_window_id === firstTab.window_id && selected?.focused_block_id === firstBlock(consoleSession)
  }, "opening the selected tab with Enter")
  cli("send-key", "-b", dashboardBlock, "q")
  await observed(/Quit Agent Board\?[^\n]*\n[^\n]*\[Quit\]/, "q to open the quit dialog with Quit selected")
  cli("send-key", "-b", dashboardBlock, "escape")
  await observed(/q Quit/, "Escape to cancel quitting and return to the board")
  cli("send-key", "-b", dashboardBlock, "q")
  await observed(/Quit Agent Board\?/, "q to reopen the quit dialog")
  cli("send-key", "-b", dashboardBlock, "enter")
  await until(() => {
    const view = json("session", "inspect", consoleSession.session_id, "--json")
    return !view.windows.some(window => window.window_id === boardTab.window_id)
  }, "closing the TUI after confirming Quit")
  t.diagnostic("Rex PTY opened the selected tab and closed the dashboard after confirming Quit")
})

test("the dashboard reads its config file and shows a saved host backed by a second Rex server", {
  timeout: 30_000,
}, async t => {
  const local = startServer(t)
  const remote = startServer(t)
  await Promise.all([local.ready(), remote.ready()])
  const wrapper = join(local.dir, "rex-with-saved-host")
  const config = join(local.dir, "config")
  mkdirSync(join(config, "agent-board"), { recursive: true })
  writeFileSync(
    join(config, "agent-board", "config.json"),
    JSON.stringify({
      labelCase: "upper",
      showIcons: true,
      marginX: 2,
      columnGap: 2,
      refreshIntervalMs: 180,
      columns: [
        { id: "task", width: 14 },
        { id: "status" },
        { id: "agent", hidden: true },
        { id: "location" },
        { id: "message", hidden: true },
      ],
      statusIcons: { working: "◎" },
    }),
  )
  writeFileSync(
    wrapper,
    `#!/usr/bin/env node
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
  `.replace(/\n {4}/g, "\n"),
    { mode: 0o755 },
  )

  const remoteStatusMessage = Buffer.from("Checking remote host").toString("base64")
  remote.json(
    "new",
    "Remote project",
    "--window",
    "Remote tab",
    "--json",
    "--shell=none",
    "--",
    "sh",
    "-c",
    String.raw`printf '\033]7501;state=working:app=codex:msg=${remoteStatusMessage}\033\\'; printf '%s\n' '• Remote reply'; sleep 60`,
  )
  const boardUrl = await startAgentBoard(t, {
    REX_BIN: wrapper,
    REX_SERVER: local.endpoint,
    XDG_CONFIG_HOME: config,
  })
  const created = local.json(
    "new",
    "Local project",
    "--window",
    "Dashboard",
    "--json",
    "--cwd",
    project,
    "--env",
    "REX_BIN=missing-rex-for-client-test",
    "--env",
    "AGENT_BOARD_URL=" + boardUrl,
    "--env",
    "XDG_CONFIG_HOME=" + config,
    "--shell=none",
    "--",
    boardBin,
  )
  const pane = firstBlock(created)
  const capture = () => local.cli("capture", "-b", pane, "--trim")
  try {
    await until(
      () => {
        const output = capture()
        return (
          /^ {2}\[ALL\(1\)\] +IDLE\(0\) +WORKING\(1\).*1 task · 2\/2 hosts/m.test(output) &&
          /ERROR\(0\)/.test(output) &&
          /Search \//.test(output) &&
          !/^ {4}TASK\s+STATUS/m.test(output) &&
          /Remote tab\s+◎ WORKING\s+test-builder(?=.{5}$) +\d+s$/.test(
            output.split("\n").find(line => line.includes("Remote tab")) ?? "",
          ) &&
          !/codex/.test(output)
        )
      },
      "the configured Task table to show an actual remote Rex record",
      8_000,
    )
  } catch (cause) {
    throw new Error(`${cause.message}\n${capture()}`, { cause })
  }
  local.cli("send-key", "-b", pane, "l")
  await until(() => /\[IDLE\(0\)\]/.test(capture()), "Vim l to select the next filter")
  local.cli("send-key", "-b", pane, "h")
  await until(() => /\[ALL\(1\)\]/.test(capture()), "Vim h to select the previous filter")
  local.cli("send-key", "-b", pane, "m")
  await until(() => {
    const output = capture()
    return (
      /╭ MORE ─+╮/.test(output) &&
      /SOURCE: test-builder/.test(output) &&
      /AGENT: codex/.test(output) &&
      /OWNER: —/.test(output) &&
      /MESSAGE: Remote reply/.test(output)
    )
  }, "m to display the remote Task details in the Rex PTY")
  local.cli("send-key", "-b", pane, "escape")
  await until(() => {
    const output = capture()
    return /m More/.test(output) && !/╭ MORE|AGENT: codex/.test(output)
  }, "Escape to close Task details and leave the main board open")
  local.cli("send", "-b", pane, "ㅡ")
  await until(() => /╭ MORE/.test(capture()), "Korean ㅡ to open More")
  local.cli("send", "-b", pane, "ㅂ")
  await until(() => /Quit Agent Board\?/.test(capture()), "Korean ㅂ to show the quit dialog")
  local.cli("send-key", "-b", pane, "h")
  await until(() => /\[Cancel\]/.test(capture()), "Vim h to select Cancel")
  local.cli("send-key", "-b", pane, "l", "enter")
  await until(() => {
    const view = local.json("session", "inspect", created.session_id, "--json")
    return (
      !view.windows?.some(window => window.window_id === created.initial_windows[0].window_id) ||
      !/Quit Agent Board\?|q Quit/.test(capture())
    )
  }, "the confirmed quit dialog to leave the TUI screen")
  t.diagnostic("Rex PTY rendered configured columns and icon and opened and closed the remote Task details")
})
