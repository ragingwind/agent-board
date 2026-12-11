import {
  BoardClient,
  type BoardClientOptions,
  type BoardSourceId,
  type BoardTask,
  type InboxEntry,
  type InboxResponse,
  type Task,
} from "@agent-board/sdk"

function expectType<T>(_value: T) {}

const defaultOptions: BoardClientOptions = { primaryOnly: true }
const defaultClient = new BoardClient(defaultOptions)
const legacyTask = (await defaultClient.snapshot()).tasks[0]
expectType<Task>(legacyTask)
expectType<string>(legacyTask.host)
expectType<string>(legacyTask.session)
expectType<string>(legacyTask.window)
expectType<string>(legacyTask.pane)
expectType<Promise<void>>(defaultClient.open(legacyTask.id))

const explicitRex = new BoardClient({ source: "rex" })
expectType<Task>((await explicitRex.snapshot()).tasks[0])
for await (const update of explicitRex.watch()) {
  if (update.state === "live") expectType<Task>(update.snapshot.tasks[0])
}

const herdr = new BoardClient({ source: "herdr" })
const herdrTask = (await herdr.snapshot()).tasks[0]
expectType<BoardTask>(herdrTask)
// @ts-expect-error Only Rex tasks guarantee all Rex fields.
expectType<Task>(herdrTask)

const combined = new BoardClient({ source: "all" })
expectType<BoardSourceId>((await combined.snapshot()).tasks[0].source)
expectType<InboxResponse>(await combined.inbox())
expectType<InboxEntry>(await combined.pushInbox({ title: "Deploy", message: "Done", priority: "normal" }))
expectType<Promise<void>>(combined.markInboxRead({ all: true }))
expectType<Promise<void>>(combined.dismissInbox({ readOnly: true }))
