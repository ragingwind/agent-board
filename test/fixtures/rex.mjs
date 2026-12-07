#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const directory = process.env.REX_BOARD_FIXTURE
const args = process.argv.slice(2)
const server = args.includes("-S") ? args[args.indexOf("-S") + 1] : undefined
const file = name => join(directory, server ? server + "." + name : name)
const log = entry => appendFileSync(join(directory, "calls"), JSON.stringify({ ...entry, server }) + "\n")
const reply = value => console.log(JSON.stringify(value))

const command = args.indexOf("events")
if (command >= 0) {
  if (!args.includes("--all") || !args.includes("--json")) process.exit(2)
  let offset = readFileSync(file("events"), "utf8").length
  log({ kind: "subscribed", pid: process.pid })
  if (!existsSync(file("quiet"))) reply({ type: "client_joined" })
  while (true) {
    await delay(15)
    const events = readFileSync(file("events"), "utf8")
    const end = events.lastIndexOf("\n") + 1
    if (end <= offset) continue
    const lines = events.slice(offset, end).trim().split("\n")
    for (const line of lines) {
      if (line === "disconnect") {
        process.stderr.write("fixture disconnected")
        process.exit(1)
      }
      console.log(line)
    }
    offset = end
  }
} else if (args.includes("hosts")) {
  log({ kind: "hosts" })
  process.stdout.write(readFileSync(join(directory, "hosts"), "utf8"))
} else if (args.includes("-e")) {
  if (existsSync(file("offline"))) {
    process.stderr.write("fixture host offline")
    process.exit(1)
  }
  const snapshot = readFileSync(file("snapshot"), "utf8")
  log({ kind: "snapshot" })
  while (existsSync(file("hold"))) await delay(15)
  process.stdout.write(snapshot)
} else if (args.includes("session.select")) {
  log({ kind: "open", args })
  if (existsSync(file("denied"))) {
    process.stderr.write("Remote Control is disabled")
    process.exit(1)
  }
} else if (args.includes("inspect")) {
  log({ kind: "inspect", args })
  if (existsSync(file("origin"))) process.stdout.write(readFileSync(file("origin"), "utf8"))
  else reply({ session_id: "session:alpha" })
} else if (args.includes("session.focus_block")) {
  log({ kind: "focus", args })
  if (existsSync(file("denied"))) {
    process.stderr.write("target block not found")
    process.exit(1)
  }
  reply({ revision: 1 })
} else if (args.includes("client")) {
  log({ kind: "clients", args })
  process.stdout.write(readFileSync(file("clients"), "utf8"))
} else {
  process.stderr.write("Unexpected Rex CLI arguments: " + args.join(" "))
  process.exit(2)
}
