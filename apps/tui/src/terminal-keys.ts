import type { TerminalInput, TerminalOutput } from "tui"

const csi = "\x1b["
// biome-ignore lint/suspicious/noControlCharactersInRegex: Terminal CSI sequences begin with ESC.
const incompleteParameters = /\x1b\[[0-9:;]*$/
// biome-ignore lint/suspicious/noControlCharactersInRegex: Terminal CSI sequences begin with ESC.
const pasteOrAlternateKey = /\x1b\[(200~|201~|(\d+):\d*:(\d+)(?:;(\d+(?::\d+)?))?(?:;([\d:]*))?u)/g

export function createLayoutKeyDecoder(): (chunk: Uint8Array) => string {
  const decoder = new TextDecoder()
  let pending = ""
  let pasting = false
  return chunk => {
    const data = pending + decoder.decode(chunk, { stream: true })
    const trailing = data.match(incompleteParameters)?.[0] ?? ""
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
}

export function layoutKeyInput(input: NodeJS.ReadStream): TerminalInput {
  const listeners = new Map<(chunk: Uint8Array) => void, (chunk: Uint8Array) => void>()
  return {
    get isTTY() {
      return input.isTTY
    },
    setRawMode: mode => input.setRawMode(mode),
    on: (event, listener) => {
      const decode = createLayoutKeyDecoder()
      const wrapped = (chunk: Uint8Array) => {
        const data = decode(chunk)
        if (data) listener(Buffer.from(data))
      }
      listeners.set(listener, wrapped)
      input.on(event, wrapped)
    },
    off: (event, listener) => {
      const wrapped = listeners.get(listener)
      if (wrapped) input.off(event, wrapped)
      listeners.delete(listener)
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
