import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fixture, fixtureSnapshot, startAgentBoard, until } from "./fixture.mjs"

test("a customized template uses the packed HTTP SDK outside the workspace", async t => {
  const fake = fixture(t)
  fake.write("snapshot", fixtureSnapshot("blocked"))
  const url = await startAgentBoard(t, fake.env, ["--current-server"])
  await until(async () => {
    const response = await fetch(new URL("/v1/tasks", url))
    await response.body?.cancel()
    return response.ok
  }, "a snapshot from the Agent Board server")
  const dir = mkdtempSync(join(tmpdir(), "agent-board-template-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(new URL("../templates/dashboard", import.meta.url), dir, { recursive: true })
  const [packed] = JSON.parse(
    execFileSync("npm", ["pack", "--workspace", "@agent-board/sdk", "--pack-destination", dir, "--json"], {
      encoding: "utf8",
    }),
  )
  assert.ok(packed.files.every(file => !/(?:cli|events|hosts|snapshot)\.js$/.test(file.path)))
  const source = join(dir, "dashboard.mjs")
  writeFileSync(source, readFileSync(source, "utf8").replace('name: "Project"', 'name: "Team project"'))
  execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "./" + packed.filename], {
    cwd: dir,
  })
  const output = execFileSync(process.execPath, ["dashboard.mjs", "--snapshot"], {
    cwd: dir,
    env: { ...process.env, AGENT_BOARD_URL: url, REX_BIN: "missing-rex-for-client-test", REX_BLOCK: "" },
    encoding: "utf8",
  })
  assert.match(output, /^Host {2}Team project {2}Task {2}Program {2}State/m)
  const localHost = process.platform === "darwin" ? "This Mac" : "Local"
  assert.match(output, new RegExp(`^${localHost}  Build project  Build tab  codex  blocked`, "m"))
})
