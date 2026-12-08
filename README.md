# Agent Board

> A terminal dashboard for coding agents running in Rex and Herdr.

## Quick start

Requires Node.js 24 or later. Open a Rex terminal with the `rex` CLI available, or open a Herdr pane. Run this from the repository root.

```sh
npm ci && npm start
```

The dashboard reuses a running local server. When it starts a server of its own, it stops that server on exit. To connect to a separate server, set `AGENT_BOARD_URL`.

- Use ↑/↓ or `j`/`k` to select a task, then press Enter to open its tab or pane.
- Press `/` to search. Press the underlined letter in a status tab to change filters.
- Press `m` for details, `p` to pin a task, or `q` to confirm quitting.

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

To build your own dashboard, start by editing the columns and key bindings in the SDK example. [Custom TUI example](examples/tui/README.md)

## Packages and data flow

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
