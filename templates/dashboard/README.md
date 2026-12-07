# Custom Rex dashboard

Copy this template and install the SDK archive built by the Agent Board project. Run `npm start` inside a Rex terminal. Use `npm start -- --snapshot` to print the current server and saved hosts and exit. Add `--current-server` to limit the dashboard or snapshot to its current server.

Edit `columns` to choose the fields. Use `list()` to filter the Tasks produced by `projectTasks()`. Edit `keys()` to change navigation and shortcuts. To customize the theme, pass `theme` to `runApp()`.

See the [project README](../../README.md) for the archive and install commands.
