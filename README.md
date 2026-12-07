# Agent Board

Agent Board 서버가 Rex, Vercel Board, Herdr의 상태와 메시지를 수집합니다. TUI와 TypeScript SDK는 같은 HTTP API로 목록·갱신·열기를 요청합니다.

## 실행

Node.js 24 이상이 필요합니다. 서버를 시작합니다. Rex 소스를 쓰려면 서버에서 Rex CLI를 사용할 수 있어야 합니다.

```sh
npm ci
npm run start:server
```

다른 터미널에서 `npm run build`를 실행한 뒤 소스를 골라 시작합니다. 소스를 생략하면 Rex가 열립니다. 실행 중 `s`를 누르면 서버에 설정된 소스로 전환합니다.

```sh
npm exec -- agent-board rex
npm exec -- agent-board vercel
npm exec -- agent-board herdr
```

기본 서버 주소는 `http://127.0.0.1:4177`입니다. 서버 포트는 `AGENT_BOARD_PORT`, 클라이언트가 접속할 주소는 `AGENT_BOARD_URL`로 지정합니다. Vercel과 Herdr 연결은 서버를 시작할 때 설정합니다.

- Vercel Board는 `BOARD_URL`로 연결할 보드 URL을 지정합니다. Vercel 팀 보드를 쓰려면 `AGENT_BOARD_VERCEL=1`을 지정합니다. 로컬 Vercel 로그인이나 `BOARD_TOKEN`은 공식 SDK가 읽습니다. Enter로 스레드를 열려면 `AGENT_BOARD_VERCEL_THREAD_URL`에 `{id}`가 들어간 HTTP(S) URL 패턴을 지정합니다. [Vercel Board SDK 인증과 로컬 보드](https://vercel.com/docs/board/sdk)
- Herdr는 `AGENT_BOARD_HERDR_SOCKET`에 연결할 서버의 소켓 경로를 지정합니다. Herdr pane에서 Agent Board 서버를 시작하면 상속된 `HERDR_SOCKET_PATH`도 사용할 수 있습니다. Enter는 선택한 에이전트의 pane으로 이동합니다. [Herdr 소켓 경로](https://herdr.dev/tui/docs/socket-api/#socket-paths)

필터와 행은 연결한 소스가 보고한 상태를 사용합니다. 각 필터 옆에 상태별 작업 수를 표시하며 작업이 0건인 상태도 표시합니다. 검색 중에는 검색에 일치하는 작업을 집계합니다. 오른쪽에는 전체 작업 수와 호스트 연결 상태가 표시됩니다.

상태 옆 단축키, Tab, 왼쪽·오른쪽 방향키 또는 Vim의 `h`·`l`로 필터를 고릅니다. 터미널이 물리 키 정보를 보내면 상태 단축키에는 입력 언어와 관계없이 같은 물리 키를 사용할 수 있습니다. `/`를 누르면 하단 검색줄에서 제목, 상태, 메시지, 에이전트, 호스트를 입력한 글자 순서대로 찾습니다. Enter로 검색을 유지하고 Esc로 입력을 취소합니다. 다시 `/`를 누른 뒤 Ctrl+U와 Enter를 누르면 검색을 지웁니다.

위·아래 방향키나 Vim의 `k`·`j`로 행을 선택하고 Enter로 연결된 탭, pane 또는 스레드를 엽니다. `m` 또는 `ㅡ`로 오른쪽 More를 열고 닫습니다. Esc로도 닫을 수 있습니다. `q` 또는 `ㅂ`으로 종료 확인창을 열면 Quit이 기본 선택됩니다. Enter로 보드를 닫고 Esc로 취소합니다. 방향키, `h`·`l`, Tab으로 선택을 바꿀 수 있습니다.

`p`로 선택한 작업을 목록 상단에 고정하거나 해제합니다. 고정한 작업은 `*`로 표시하며 필터와 검색을 바꿔도 표시합니다. 소스를 전환하거나 대시보드를 종료하면 고정이 해제됩니다.

입력 언어와 상관없이 M과 Q의 물리 키를 쓰려면 Rex의 `init.lua`에 아래처럼 1회용 키 모드를 설정할 수 있습니다. 대시보드 pane에서 Cmd+Shift+B를 누른 뒤 물리 M 또는 Q를 누르면 Rex가 `m` 또는 `q`를 보냅니다. [Rex 물리 키](https://www.superlogical.com/rex/docs/customize/keyboard-shortcuts#writing-keys) · [Rex 키 모드](https://www.superlogical.com/rex/docs/customize/key-modes#entering-and-leaving-a-mode)

```lua
rex.bind("cmd+shift+b", "client.mode.enter", { name = "board", once = true })
rex.bind("board/[KeyM]", "pane.send_key", { key = "m" })
rex.bind("board/[KeyQ]", "pane.send_key", { key = "q" })
```

기본 열 순서는 Status, Task, Message, Agent, Host입니다. Status에는 `◉ working`처럼 아이콘과 상태를 표시합니다. Message에는 원문과 진행률, 소유자 변경·재연결 정보를 왼쪽에 정렬합니다. Agent는 `claude`, `codex` 같은 짧은 이름을 표시합니다. 갱신된 행은 그 행을 선택할 때까지 글자색으로 표시합니다. Host는 호스트 이름을 최대 20터미널 셀에 오른쪽 정렬합니다. macOS의 로컬 서버는 `This Mac`, 저장된 원격 호스트는 Rex의 이름으로 표시합니다. More에서 전체 호스트 이름과 Rex 경로, 원래 프로그램 이름, Owner를 확인할 수 있습니다. Rex가 레코드를 지우거나 pane을 닫으면 Task가 목록에서 사라집니다.

하위 작업 행은 Rex가 보고한 상태를 표시합니다. Task에는 같은 pane의 상위 작업 제목을, Message에는 하위 작업 제목과 상태 메시지를 표시합니다. 상위 작업 제목이 없으면 Rex 탭 이름을 사용합니다.

서버가 사용할 Rex CLI 경로와 기본 Rex 서버는 서버 프로세스의 `REX_BIN`과 `REX_SERVER`로 지정합니다. 기본 Rex 서버와 `rex hosts`에 저장된 원격 서버를 함께 표시합니다. Mac 앱 화면에서 다른 탭을 열려면 Settings → General → Client Info에서 **Remote Control**을 켭니다.

대상 호스트에 Rex 앱이 여러 개 연결돼 있으면 `rex -S HOST client ls --short=false`에서 대상 앱을 확인하고 `REX_CLIENT`로 지정합니다. 여러 호스트에 공통으로 지정할 때는 앱의 라벨을 사용합니다. 클라이언트에 `--current-server`를 지정하면 기본 Rex 서버만 표시합니다. `npm run start:server -- --current-server`로 실행하면 서버가 기본 Rex 서버만 수집합니다. [Rex 호스트와 CLI](https://www.superlogical.com/rex/docs/reference/cli#rex-hosts) · [Mac Remote Control 설정](https://www.superlogical.com/rex/docs/reference/mac-settings#client-info)

## 화면 설정

`~/.config/agent-board/config.json`에 바꿀 항목을 적습니다. 절대 경로의 `XDG_CONFIG_HOME`을 쓰면 그 아래의 `agent-board/config.json`을 읽습니다. 새 파일이 없으면 기존 `rex-board/config.json`을 읽습니다. 화면 설정은 클라이언트를 다시 실행하면 적용됩니다. 생략한 항목은 아래 기본값을 사용합니다.

```json
{
  "marginX": 0,
  "marginY": 0,
  "columnGap": 3,
  "rowGap": 0,
  "headingStyle": "bold",
  "rowStyle": "normal",
  "selectedStyle": "bold",
  "labelCase": "preserve",
  "showIcons": true,
  "agentIcons": {},
  "statusIcons": { "done": "⬤", "idle": "◌", "blocked": "◕", "error": "⊘" },
  "columns": [
    { "id": "status", "hidden": false },
    { "id": "task", "hidden": false },
    { "id": "message", "hidden": false },
    { "id": "agent", "hidden": false },
    { "id": "location", "hidden": false }
  ],
  "refreshIntervalMs": 10000
}
```

- `marginX`, `marginY`는 좌우 열과 위아래 줄의 여백입니다. `columnGap`, `rowGap`은 열 사이 공백 수와 행 사이 빈 줄 수입니다.
- 스타일은 `normal`, `bold`, `italic`, `bold-italic`, `underline`, `dim`을 지원합니다. 실제 글꼴과 크기는 Rex 설정에서 조정합니다.
- 선택 행의 색을 바꾸려면 `"selectedStyle": { "font": "bold", "foreground": "#ffffff", "background": "#294868" }`처럼 설정합니다. 색은 `#rrggbb`, 터미널 팔레트 번호 `0`–`255`, 또는 `"default"`를 사용할 수 있습니다. `"selectedStyle": "bold"`처럼 글꼴 효과만 지정할 수도 있습니다.
- `labelCase`는 헤더, 필터, 상태 라벨에 적용합니다. `preserve`, `upper`, `lower`를 지원합니다. `showIcons`는 상태 아이콘과 Agent 이미지를 켭니다.
- Kitty 그래픽을 지원하는 터미널에서 `codex`와 `chatgpt`는 OpenAI, `claude-code`는 Claude Code, `gemini`는 Gemini, `fx`는 Vercel, `grok`은 Grok Bot, `antigravity`는 Antigravity PNG를 표시합니다. `showIcons`가 켜져 있으면 매칭되지 않는 에이전트는 `⁕`로 표시합니다. 텍스트 이름은 최대 6터미널 셀로 표시하고, More에는 전체 이름을 표시합니다. `agentIcons`에 `{ "codex": "icons/codex.png" }`처럼 적어 PNG를 추가하거나 바꿀 수 있습니다. 상대 경로는 `config.json`이 있는 디렉터리를 기준으로 읽습니다. [번들 PNG 출처](apps/tui/assets/agents/SOURCES.md)
- `working` 아이콘은 기본적으로 `○ → ◎ → ◉ → ●` 순서로 250ms마다 바뀝니다. `statusIcons.working`에 문자를 지정하면 고정 아이콘을 사용합니다. `statusIcons`에서는 한두 터미널 셀을 차지하는 문자를 쓸 수 있으며, 특정 상태의 아이콘은 `""`로 숨길 수 있습니다.
- `columns` 배열 순서대로 열을 표시합니다. 항목에 `"width": 24`처럼 터미널 셀 수를 지정하거나 `"hidden": true`로 열을 숨깁니다. Host 열의 설정 ID는 `location`입니다. 기존 배열에 `location`만 지정했다면 생략된 `agent`는 그 앞에 들어갑니다. 그 외 생략된 열은 기본 순서대로 뒤에 표시합니다. 너비를 생략하면 Status는 아이콘과 상태에 맞추고 Host는 최대 20셀을 사용합니다. Task와 Message는 남은 폭을 약 2:3으로 나눈 뒤 Task에서 최대 20셀을 Message로 옮깁니다. 긴 값은 `…`로 줄입니다.
- `refreshIntervalMs`는 새 이벤트 없이도 서버가 상태와 메시지를 다시 읽는 간격입니다. 서버를 재실행하면 적용합니다. `AGENT_BOARD_REFRESH_INTERVAL_MS`로 우선 지정할 수 있으며 기본값은 10초입니다. Codex·Claude Code의 `working`과 `done` 작업은 같은 pane의 마지막 답변을 우선 사용합니다. 새 내용이 없으면 이전 메시지를 유지합니다.

## SDK와 템플릿

```ts
import { BoardClient } from "@agent-board/sdk"

const board = new BoardClient({ url: process.env.AGENT_BOARD_URL })
console.log((await board.sources()).map(source => source.id))
const snapshot = await board.snapshot()
console.log(snapshot.tasks.map(task => [task.title, task.state]))
```

`sources()`는 `GET /v1/sources`로 서버에 설정된 소스와 상태를 읽습니다. `new BoardClient({ source: "vercel" })`처럼 소스를 지정하면 작업·이벤트·열기 요청에 `?source=vercel`이 붙습니다. 생략하면 Rex입니다. `snapshot()`은 `GET /v1/tasks`를 사용하며 `watch(signal)`은 `GET /v1/events`에서 SSE로 갱신을 받습니다. `open(taskId)`는 `POST /v1/open`으로 이동을 요청합니다. 웹 링크가 필요한 클라이언트는 `openAction(taskId)`에서 URL을 받아 직접 엽니다. Rex 안에서 이동을 요청하려면 클라이언트 생성 시 `origin: { blockId: process.env.REX_BLOCK, clientId: process.env.REX_CLIENT }`를 넘길 수 있습니다.

저장소 루트에서 아래 명령으로 편집 가능한 대시보드를 만듭니다. `mktemp`가 새 디렉터리를 만들고 마지막 명령이 그 위치를 출력합니다.

```sh
npm run build
destination=$(mktemp -d)
cp -R templates/dashboard/. "$destination"
npm pack --workspace @agent-board/sdk --pack-destination "$destination"
(cd "$destination" && npm install ./agent-board-sdk-0.1.0.tgz)
printf '%s\n' "$destination"
```

복사한 디렉터리에서 `npm start`로 TUI를 실행합니다. `npm start -- --snapshot`으로 한 번 조회합니다. `dashboard.mjs`에서 열, 필터, 키 바인딩을 변경할 수 있습니다.

## 검증

```sh
npm run check
npm test
npm run test:rex
npm run test:sources
```

`npm run check`는 Biome으로 lint와 포맷을 검사하고 TypeScript를 빌드합니다. `npm run lint`로 lint만 검사하거나 `npm run format`으로 포맷을 적용할 수 있습니다. `npm run format:check`는 파일을 수정하지 않고 포맷을 검사합니다.

`npm test`는 SDK, Agent Board API, TUI, 패키지 설치를 검사합니다. Rex 통합 테스트는 격리된 Rex 서버와 별도 Agent Board 서버를 시작합니다. `npm run test:sources`는 로컬 Vercel Board 서버와 Herdr 소켓 테스트를 실행합니다. `AGENT_BOARD_TEST_NATIVE_HERDR=1 npm run test:sources`는 `herdr` 바이너리로 격리한 실제 Herdr 서버도 검사합니다.
