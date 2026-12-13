#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs"

const manifest = new URL("../../../package.json", import.meta.url)
if (process.env.AGENT_BOARD_VERSION === undefined && existsSync(manifest)) {
  process.env.AGENT_BOARD_VERSION = JSON.parse(readFileSync(manifest, "utf8")).version
}
await import("../dist/index.js")
