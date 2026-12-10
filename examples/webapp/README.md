# Agent Board web dashboard

This example adapts the v0 terminal-style dashboard to the browser. It uses the Agent Board SDK to stream Rex or Herdr tasks and runs on Node.js 24 or later.

## Run

Run these commands from the repository root in a Rex terminal or Herdr pane. Open the printed address (default `http://127.0.0.1:4180`).

```sh
npm ci
npm run build
npm --prefix examples/webapp start
```

The web dashboard reuses a compatible local Agent Board server or starts one for the current Rex or Herdr environment. Set `AGENT_BOARD_URL` to connect to a specific Agent Board server. Set `AGENT_BOARD_WEB_PORT` if port 4180 is in use.

Use the status tabs or Left and Right to filter tasks. Click a row, or select it with Up and Down and press Enter, to open its details. The panel opens on the right on wide screens and fills the viewport on phones. Close it with Escape or the close button. A `~` marks a cached task while its source reconnects.

[Original v0 artifact](https://v0.app/jimmymoon/chat/tui-sjlBKJYVFnm/artifact/ypJ9mR6dRlDIWpXvdlahFz1M)
