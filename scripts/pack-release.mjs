import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const {
  version,
  description,
  engines,
  workspaces: workspacePaths,
} = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
const name = "@ragingwind/agent-board"
const workspaces = ["@agent-board/sdk", "@agent-board/server", "@agent-board/terminal-board"]
const commands = {
  "agent-board": "@agent-board/terminal-board/dist/index.js",
  "agent-board-server": "@agent-board/server/cli",
}
const output = join(root, "dist")
const staging = mkdtempSync(join(tmpdir(), "agent-board-release-"))
const source = join(staging, "source")
const archives = join(staging, "workspaces")
const release = join(staging, "release")

function npm(args, cwd) {
  return execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, encoding: "utf8" })
}

function writeManifest(dependencies) {
  const manifest = {
    name,
    version,
    description,
    type: "module",
    engines,
    bin: Object.fromEntries(Object.keys(commands).map(command => [command, `bin/${command}.mjs`])),
    files: ["bin"],
    dependencies,
    bundleDependencies: workspaces,
  }
  writeFileSync(join(release, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`)
}

try {
  mkdirSync(archives)
  mkdirSync(join(release, "bin"), { recursive: true })
  mkdirSync(output, { recursive: true })
  mkdirSync(source)
  for (const file of ["package.json", "package-lock.json", "tsconfig.base.json"]) {
    cpSync(join(root, file), join(source, file))
  }
  for (const path of workspacePaths) {
    cpSync(join(root, path), join(source, path), {
      recursive: true,
      filter: entry => !["dist", "node_modules"].includes(basename(entry)) && !entry.endsWith(".tsbuildinfo"),
    })
  }
  npm(["ci", "--ignore-scripts", "--no-audit", "--no-fund"], source)
  npm(["run", "build"], source)

  const packed = JSON.parse(
    npm(
      [
        "pack",
        "--json",
        "--pack-destination",
        archives,
        ...workspaces.flatMap(workspace => ["--workspace", workspace]),
      ],
      source,
    ),
  )

  // npm installs the workspace tarballs locally before the final package bundles them.
  writeManifest(Object.fromEntries(packed.map(pkg => [pkg.name, `file:../workspaces/${pkg.filename}`])))
  npm(["install", "--ignore-scripts", "--package-lock=false", "--no-audit", "--no-fund"], release)
  writeManifest(Object.fromEntries(packed.map(pkg => [pkg.name, pkg.version])))

  for (const [command, entry] of Object.entries(commands)) {
    const body =
      command === "agent-board"
        ? `process.env.AGENT_BOARD_VERSION = ${JSON.stringify(version)}\nawait import(${JSON.stringify(entry)})\n`
        : `import ${JSON.stringify(entry)}\n`
    writeFileSync(join(release, "bin", `${command}.mjs`), `#!/usr/bin/env node\n${body}`, { mode: 0o755 })
  }
  const readme = readFileSync(join(root, "README.md"), "utf8")
  writeFileSync(join(release, "README.md"), `${readme.split("\n## Packages\n", 1)[0].trimEnd()}\n`)
  const [archive] = JSON.parse(npm(["pack", "--json", "--pack-destination", output], release))
  console.log(join(output, archive.filename))
} finally {
  rmSync(staging, { recursive: true, force: true })
}
