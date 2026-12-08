# Custom Agent Board dashboard

This example uses `@agent-board/sdk` to show Rex or Herdr tasks. It needs Node.js 24 or later and a running Agent Board server.

Install and build from the repository root.

```sh
npm ci && npm run build
```

If you need a server, run this from the repository root in a Rex terminal or Herdr pane. [Agent Board quick start](../../README.md#quick-start)

```sh
npm exec -- agent-board
```

In a second terminal, run these commands from the repository root to copy the example, install the local SDK, and print a snapshot.

```sh
example_dir=$(mktemp -d)
cp examples/tui/dashboard.mjs examples/tui/package.json examples/tui/package-lock.json "$example_dir/"
sdk_archive=$(npm pack --silent --workspace @agent-board/sdk --pack-destination "$example_dir")
cd "$example_dir"
npm install "./$sdk_archive" && npm start -- --snapshot
```

Run `npm start` in that directory to watch live updates. The example connects to `http://127.0.0.1:4177` by default. Set `AGENT_BOARD_URL` if your server uses a different address.

Edit `columns` to choose what each row displays and `keys()` to change navigation in [dashboard.mjs](dashboard.mjs). The example uses `BoardClient.snapshot()` for the one-shot view, `watch()` for live updates, and `open(taskId)` when you press Enter.
