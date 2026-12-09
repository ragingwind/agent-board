# agent-board

> A terminal dashboard for coding agents running in Rex and Herdr.

Agent Board shows task status and opens the Rex tab or Herdr pane for a selected task. Requires Node.js 24 or later.

## Install

After the `agent-board` package is published to npm, install it globally. For a checkout, see [Run from source](#run-from-source).

```sh
npm install --global agent-board
```

## Usage

In a Rex terminal with the `rex` CLI available, or in a Herdr pane, run the dashboard.

```sh
terminal-board
```

The dashboard reuses a compatible local server. If it starts a server, it stops that server when you quit.

- Use ↑/↓ or `j`/`k` to select a task, then press Enter to open its tab or pane.
- Press `/` to search. Press the underlined letter in a status tab to change filters.
- Press `m` for details, `p` to pin a task, or `q` to confirm quitting.

To keep the HTTP server running independently of the dashboard, run this in a Rex terminal or Herdr pane.

```sh
agent-board
```

The server prints its address (default `http://127.0.0.1:4177`). To connect the dashboard to a specific server, set `AGENT_BOARD_URL` to its printed address before running `terminal-board`.

## Packages

The server detects Rex or Herdr from the environment. It reads events and state through the Rex CLI or the Herdr socket, builds the task list, and sends it to clients.

```mermaid
flowchart LR
    subgraph Source["Source selected from the environment"]
        Rex["Rex CLI"]
        Herdr["Herdr socket"]
    end
    Rex --> Server["agent-board server"]
    Herdr --> Server
    subgraph Client["Client"]
        SDK["BoardClient"] --> Terminal["terminal-board or a custom UI"]
    end
    Server -->|"HTTP snapshot and SSE updates"| SDK
```

The SDK reads the current task list with `snapshot()` and receives SSE updates through `watch()`. Pressing Enter calls `open(taskId)`. The server then focuses the corresponding Rex tab or Herdr pane.

- The server package provides the `agent-board` command and the HTTP API. [Server package](packages/server)
- The SDK package exports `BoardClient` from `@agent-board/sdk`. [SDK package](packages/sdk)
- The terminal package provides the `terminal-board` command. [Terminal package](apps/terminal-board)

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

Run `npm run start:server` to start just the HTTP server. To use it from a custom client, see the [SDK dashboard example](examples/tui/README.md).

## Release status

The root manifest currently has `"private": true`. Before publishing `agent-board`, prepare a publishable package that exposes both `terminal-board` and `agent-board`. [Root manifest](package.json) · [Terminal manifest](apps/terminal-board/package.json) · [Server manifest](packages/server/package.json)
