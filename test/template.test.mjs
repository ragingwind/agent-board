import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fixture, fixtureSnapshot, startAgentBoard, until } from "./fixture.mjs"

test("the packed terminal installs its server dependency and the server remains independently installable", {
  timeout: 15_000,
}, async t => {
  const fake = fixture(t)
  fake.write("snapshot", fixtureSnapshot("working"))
  const dir = mkdtempSync(join(tmpdir(), "agent-board-packages-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const workspaces = ["@agent-board/sdk", "@agent-board/server", "@agent-board/terminal-board"]
  const packed = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--json", "--pack-destination", dir, ...workspaces.flatMap(workspace => ["--workspace", workspace])],
      { encoding: "utf8" },
    ),
  )
  const archives = new Map(packed.map(item => [item.name, join(dir, item.filename)]))

  for (const [workspace, command] of [
    ["@agent-board/server", "agent-board"],
    ["@agent-board/terminal-board", "terminal-board"],
  ]) {
    const cwd = join(dir, command)
    mkdirSync(cwd)
    const overrides = { "@agent-board/sdk": `file:${archives.get("@agent-board/sdk")}` }
    if (workspace === "@agent-board/terminal-board")
      overrides["@agent-board/server"] = `file:${archives.get("@agent-board/server")}`
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ private: true, overrides }))
    execFileSync(
      "npm",
      ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", archives.get(workspace)],
      { cwd },
    )
    assert.equal(
      existsSync(join(cwd, "node_modules", "@agent-board", "terminal-board")),
      workspace === "@agent-board/terminal-board",
    )
    assert.ok(existsSync(join(cwd, "node_modules", "@agent-board", "server", "bin", "agent-board.mjs")))
    const help = execFileSync("npm", ["exec", "--offline", "--", command, "--help"], { cwd, encoding: "utf8" })
    assert.ok(help.startsWith(`Usage: ${command} `), help)
  }

  const serverEntry = join(dir, "agent-board", "node_modules", "@agent-board", "server", "bin", "agent-board.mjs")
  const url = await startAgentBoard(t, fake.env, ["--current-server"], serverEntry)
  await until(async () => {
    const response = await fetch(new URL("/v1/tasks", url))
    if (!response.ok) {
      await response.body?.cancel()
      return false
    }
    const snapshot = await response.json()
    return snapshot.tasks.some(task => task.title === "Build tab" && task.state === "working")
  }, "a task from the installed Agent Board server")
})

test("the customized TUI example uses the packed HTTP SDK outside the workspace", async t => {
  const fake = fixture(t)
  const snapshot = fixtureSnapshot("blocked")
  const [pane] = snapshot.sessions[0].windows[0].panes
  Object.assign(pane.programs[0], {
    message: "Review changes · Waiting for\napproval",
    updatedAt: new Date(Date.now() - 150_000).toISOString(),
  })
  fake.write("snapshot", snapshot)
  const url = await startAgentBoard(t, fake.env, ["--current-server"])
  await until(async () => {
    const response = await fetch(new URL("/v1/tasks", url))
    await response.body?.cancel()
    return response.ok
  }, "a snapshot from the Agent Board server")
  const dir = mkdtempSync(join(tmpdir(), "agent-board-template-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const file of ["dashboard.mjs", "package.json", "package-lock.json"]) {
    cpSync(new URL(`../examples/tui/${file}`, import.meta.url), join(dir, file))
  }
  const [packed] = JSON.parse(
    execFileSync("npm", ["pack", "--workspace", "@agent-board/sdk", "--pack-destination", dir, "--json"], {
      encoding: "utf8",
    }),
  )
  assert.ok(packed.files.every(file => !/(?:cli|events|hosts|snapshot)\.js$/.test(file.path)))
  const source = join(dir, "dashboard.mjs")
  writeFileSync(source, readFileSync(source, "utf8").replace('name: "Task"', 'name: "Team task"'))
  execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "./" + packed.filename], {
    cwd: dir,
  })
  const output = execFileSync("npm", ["start", "--", "--snapshot", "--current-server"], {
    cwd: dir,
    env: {
      ...process.env,
      AGENT_BOARD_URL: url,
      HERDR_ENV: "1",
      REX_BIN: "missing-rex-for-client-test",
      REX_BLOCK: "",
    },
    encoding: "utf8",
  })
  assert.match(output, /^Status {2}Team task {2}Message {2}Source {2}Age$/m)
  assert.match(output, /^blocked {2}Build tab {2}Review changes · Waiting for approval {2}codex local {2}2m$/m)
})
