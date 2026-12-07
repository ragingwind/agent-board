import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fixture, fixtureSnapshot, startAgentBoard, until } from "./fixture.mjs"

test("the customized TUI example uses the packed HTTP SDK outside the workspace", async t => {
  const fake = fixture(t)
  const snapshot = fixtureSnapshot("blocked")
  const [pane] = snapshot.sessions[0].windows[0].panes
  pane.programs.push({
    ...pane.programs[0],
    id: "review",
    title: "Review changes",
    message: "Waiting for\napproval",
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
  for (const file of ["dashboard.mjs", "package.json"]) {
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
    env: { ...process.env, AGENT_BOARD_URL: url, REX_BIN: "missing-rex-for-client-test", REX_BLOCK: "" },
    encoding: "utf8",
  })
  assert.match(output, /^Status {2}Team task {2}Message {2}Source {2}Age$/m)
  assert.match(output, /^blocked {2}Build tab {2}Review changes · Waiting for approval {2}codex local {2}2m$/m)
})
