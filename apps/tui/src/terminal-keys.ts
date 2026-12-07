import type { TerminalInput, TerminalOutput } from "tui"

const escapeByte = "\x1b"
const csi = `${escapeByte}[`
const escapeDelayMs = 30
// biome-ignore lint/suspicious/noControlCharactersInRegex: Terminal CSI sequences begin with ESC.
const incompleteKey = /\x1b(?:\[[0-9:;]*)?$/
// biome-ignore lint/suspicious/noControlCharactersInRegex: Terminal CSI sequences begin with ESC.
const pasteOrAlternateKey = /\x1b\[(200~|201~|(\d+):\d*:(\d+)(?:;(\d+(?::\d+)?))?(?:;([\d:]*))?u)/g

export function createLayoutKeyDecoder() {
  const decoder = new TextDecoder()
  let pending = ""
  let pasting = false
  function decode(chunk: Uint8Array): string {
    const data = pending + decoder.decode(chunk, { stream: true })
    const trailing = data.match(incompleteKey)?.[0] ?? ""
    pending = trailing.length <= 32 ? trailing : ""
    return data
      .slice(0, data.length - pending.length)
      .replace(
        pasteOrAlternateKey,
        (original, sequence: string, primary?: string, base?: string, modifiers?: string, typed?: string) => {
          if (sequence === "200~") pasting = true
          if (sequence === "201~") pasting = false
          if (pasting || !primary || !base) return original
          const baseCode = Number(base)
          return baseCode >= 97 && baseCode <= 122 ? `${csi}${base};${modifiers ?? "1"};${typed || primary}u` : original
        },
      )
  }
  return {
    decode,
    get pendingEscape() {
      return pending === escapeByte
    },
    flushEscape(): string {
      if (pending !== escapeByte) return ""
      pending = ""
      return escapeByte
    },
  }
}

export function layoutKeyInput(input: NodeJS.ReadStream): TerminalInput {
  const detach = new Map<(chunk: Uint8Array) => void, () => void>()
  return {
    get isTTY() {
      return input.isTTY
    },
    setRawMode: mode => input.setRawMode(mode),
    on: (event, listener) => {
      const decoder = createLayoutKeyDecoder()
      let escapeTimeout: ReturnType<typeof setTimeout> | undefined
      const send = (data: string) => {
        if (data) listener(Buffer.from(data))
      }
      const wrapped = (chunk: Uint8Array) => {
        clearTimeout(escapeTimeout)
        const data = decoder.decode(chunk)
        if (decoder.pendingEscape) escapeTimeout = setTimeout(() => send(decoder.flushEscape()), escapeDelayMs)
        send(data)
      }
      detach.set(listener, () => {
        clearTimeout(escapeTimeout)
        input.off(event, wrapped)
      })
      input.on(event, wrapped)
    },
    off: (_event, listener) => {
      detach.get(listener)?.()
      detach.delete(listener)
    },
    resume: () => input.resume(),
    pause: () => input.pause(),
  }
}

export function layoutKeyOutput(output: NodeJS.WriteStream): TerminalOutput {
  const reportAlternateKeys = 4
  const reportAllKeys = 8
  const reportAssociatedText = 16
  const disambiguate = 1
  const flags = disambiguate | reportAlternateKeys | reportAllKeys | reportAssociatedText
  return {
    get isTTY() {
      return output.isTTY
    },
    get columns() {
      return output.columns
    },
    get rows() {
      return output.rows
    },
    write: bytes => output.write(typeof bytes === "string" ? bytes.replace(`${csi}>1u`, `${csi}>${flags}u`) : bytes),
    on: (event, listener) => output.on(event, listener),
    off: (event, listener) => output.off(event, listener),
  }
}
