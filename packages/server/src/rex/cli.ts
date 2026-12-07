import { execFile, spawn } from "node:child_process"
import { promisify } from "node:util"
import type { RexBoardOptions } from "./types.js"

const execute = promisify(execFile)
const requestTimeout = 12_000

export function rexCli(options: RexBoardOptions) {
  const env = options.env ?? process.env
  const executable = options.rexPath ?? env.REX_BIN ?? "rex"
  const server = options.server ?? env.REX_SERVER
  const base = ["--autostart=false", ...(server ? ["-S", server] : [])]

  async function run(args: string[], signal?: AbortSignal): Promise<string> {
    try {
      const { stdout } = await execute(executable, [...base, ...args], {
        env,
        signal,
        timeout: requestTimeout,
        maxBuffer: 16 * 1024 * 1024,
      })
      return stdout
    } catch (cause) {
      if (signal?.aborted) throw cause
      const error = cause as NodeJS.ErrnoException & { stderr?: string }
      if (error.code === "ENOENT") {
        throw new Error(`Rex CLI not found: ${executable}. Put rex on PATH or set REX_BIN.`, { cause })
      }
      throw new Error(error.stderr?.trim() || error.message, { cause })
    }
  }

  return {
    env,
    run,
    async json(args: string[], signal?: AbortSignal): Promise<unknown> {
      return JSON.parse(await run(args, signal))
    },
    events() {
      return spawn(executable, [...base, "events", "--all", "--json"], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      })
    },
  }
}

export type RexCli = ReturnType<typeof rexCli>
