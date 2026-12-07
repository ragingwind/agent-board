# Custom Agent Board dashboard

This SDK example displays Rex or Herdr tasks in a TUI. It requires Node.js 24 or later and a server started with `agent-board` from `@agent-board/server`.

Follow the [root README](../../README.md) to pack and install the SDK in a copy of the example. In that directory, run either command:

```sh
npm start -- --snapshot
npm start
```

The snapshot prints one task list and exits. The TUI listens for updates. Move with ↑/↓ or `j`/`k`, open the selected task with Enter, and quit with `q`. Add `--current-server` after `--` to show only the primary Rex host. Set `AGENT_BOARD_URL` to connect to another server address.

The columns show Status, Task, Message, Source, and Age. Message shows the reported activity, Source shows the agent and host, and Age shows the time since the last update. Edit `columns` and `keys()` in [`dashboard.mjs`](dashboard.mjs) to customize the layout and navigation.
