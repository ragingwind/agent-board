# @ragingwind/agent-board

> A terminal dashboard for coding agents running in Rex and Herdr.

Agent Board shows task status and opens the Rex tab or Herdr pane for a selected task. Requires Node.js 24 or later.

<img width="2048" height="1127" alt="screenshot 2026-12-12 at 8 55 10 PM" src="https://github.com/user-attachments/assets/b4ef9b62-fa90-44aa-9716-829abe2a51c0" />

## Install

```sh
npm install --global @ragingwind/agent-board
```

## Usage

In a Rex terminal with the `rex` CLI available, or in a Herdr pane, run the dashboard.

```sh
agent-board
```

The dashboard reuses a compatible local server. If it starts a server, it stops that server when you quit.

To open tabs or switch sessions in Rex, turn on **Remote Control** in Rex.app (**Settings → General**).

- Use ↑/↓ or `j`/`k` to select a task, then press Enter to open its tab or pane.
- Press `/` to search. Press the underlined letter in a status tab to change filters, or `x` to open the real-time inbox.
- Press Shift+Enter on a task to open the inbox filtered to that session. `Esc` clears the filter. Terminals without the Kitty keyboard protocol send Shift+Enter as Enter.
- In the inbox, press `s` to cycle session filters, `f` to focus the selected session (`Esc` clears), `v` to filter by priority/unread, `u`/`U` to mark read, `Backspace` to dismiss, and `Shift+Backspace` to clear all.
- Press `m` for details, `p` to pin a task, or `q` to confirm quitting.

To keep the HTTP server running independently of the dashboard, run this in a Rex terminal or Herdr pane.

```sh
agent-board-server
```

The server prints its address (default `http://127.0.0.1:4177`). To connect the dashboard to a specific server, set `AGENT_BOARD_URL` to its printed address before running `agent-board`.

## Packages

The server detects Rex or Herdr from the environment. It reads events and state through the Rex CLI or the Herdr socket, builds the task list, and sends it to clients.

```mermaid
flowchart LR
    subgraph Source["Source selected from the environment"]
        Rex["Rex CLI"]
        Herdr["Herdr socket"]
    end
    Rex --> Server["agent-board-server"]
    Herdr --> Server
    subgraph Client["Client"]
        SDK["BoardClient"] --> Terminal["agent-board or a custom UI"]
    end
    Server -->|"HTTP snapshot and SSE updates"| SDK
```

The SDK reads the current task list with `snapshot()` and receives SSE updates through `watch()`. Pressing Enter calls `open(taskId)`. The server then focuses the corresponding Rex tab or Herdr pane.

- The server package provides the `agent-board-server` command and the HTTP API. [Server package](packages/server)
- The SDK package exports `BoardClient` from `@agent-board/sdk`. [SDK package](packages/sdk)
- The terminal package provides the `agent-board` command. [Terminal package](apps/terminal-board)

## Customization

Put your overrides in `~/.config/agent-board/config.json`. If `XDG_CONFIG_HOME` is an absolute path, the app reads `agent-board/config.json` there.

```json
{
  "layout": {
    "columns": [
      { "id": "status" },
      { "id": "task", "width": 28 },
      { "id": "age", "hidden": true }
    ]
  },
  "board": {
    "refreshIntervalMs": 5000
  }
}
```

This example sets Task to 28 terminal cells, hides Age, and refreshes the source every five seconds even when no events arrive. Omitted columns follow in their default order. Message fills the remaining width unless you set its `width`.

Restart the dashboard after changing layout settings. Restart a separately running server to apply a new refresh interval. [Configuration schema](packages/sdk/config.schema.json) · [Layout options](apps/terminal-board/src/config.ts)

## Run from source

From the repository root, install the dependencies and start the dashboard in a Rex terminal or Herdr pane.

```sh
npm ci
npm start
```

Run `npm run start:server` to start just the HTTP server. See the examples for a [custom terminal dashboard](examples/tui/README.md) and a [web dashboard](examples/webapp/README.md).

![Agent Board web dashboard showing live Rex tasks with English messages](examples/webapp/screenshot.png)

## Package for npm

Build the npm tarball from the repository root. It includes both CLI commands and their runtime dependencies.

```sh
npm run pack:release
```

The command prints the tarball path under `dist/`. Use that tarball for the npm release.
