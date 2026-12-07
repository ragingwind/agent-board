# Agent Board

Agent Board 서버가 Rex, Vercel Board, Herdr의 상태와 메시지를 수집합니다. TUI와 TypeScript SDK는 같은 HTTP API로 목록·갱신·열기를 요청합니다.

## 실행

Node.js 24 이상이 필요합니다. 서버를 시작합니다. Rex 소스를 쓰려면 서버에서 Rex CLI를 사용할 수 있어야 합니다.

```sh
npm ci
npm run build
npm run start:server
```

다른 터미널에서 `npm exec -- agent-board`로 등록된 소스를 한 화면에서 봅니다. `npm exec -- agent-board vercel`처럼 소스를 지정하면 해당 소스로 필터링해서 시작합니다. 실행 중 `s`로 출처를 필터링합니다.

## 보드 소스 설정

기본 소스는 Rex입니다. `agent-browser board` 명령은 `~/.config/agent-board/config.json`의 `boardSources`를 관리합니다. `XDG_CONFIG_HOME`으로 경로를 바꿀 수 있습니다. 추가하거나 제거한 뒤 Agent Board 서버를 다시 시작합니다.

```sh
npm exec -- agent-browser board list
npm exec -- agent-browser board add rex
npm exec -- agent-browser board add herdr
npm exec -- agent-browser board add vercel --url=''
npm exec -- agent-browser board remove herdr
```

빈 Vercel URL은 팀 보드를 뜻합니다. 로컬 보드를 쓰려면 `vb serve`가 출력한 주소를 `--url`에 넣습니다. 동일한 `add vercel --url=...` 명령으로 주소를 바꿀 수 있습니다. 팀 보드 로그인이나 `BOARD_TOKEN`은 공식 SDK가 사용합니다. 스레드 열기 주소는 `{id}`가 들어간 `AGENT_BOARD_VERCEL_THREAD_URL`로 지정합니다. [Vercel Board SDK](https://vercel.com/docs/board/sdk#authentication)

Herdr는 기본 소켓 `~/.config/herdr/herdr.sock`을 사용합니다. `AGENT_BOARD_HERDR_SOCKET`으로 다른 소켓을 지정할 수 있고, Herdr pane에서 실행하면 상속된 `HERDR_SOCKET_PATH`를 쓸 수 있습니다. [Herdr 소켓 경로](https://herdr.dev/tui/docs/socket-api/#socket-paths)

`boardSources`를 저장하기 전에는 `BOARD_URL`, `AGENT_BOARD_VERCEL=1`, Herdr 소켓 환경변수로 추가 소스를 켤 수 있습니다. 기본 서버 주소는 `http://127.0.0.1:4177`입니다. 서버 포트는 `AGENT_BOARD_PORT`, 클라이언트 주소는 `AGENT_BOARD_URL`로 지정합니다.

## 대시보드

행과 필터는 같은 상태 그룹을 사용합니다. Vercel의 `claimed`는 `working`, `completed`는 `done`, `failed`는 `error`로 표시합니다. 원문은 More에서 확인할 수 있습니다. 같은 이슈가 여러 소스에 있어도 각각의 행에서 열 수 있습니다. 작업이 0건인 필터도 표시하고, 검색 중에는 일치하는 작업을 집계합니다. 한 소스가 끊기면 해당 소스의 마지막 행을 표시하면서 연결된 소스의 갱신을 계속 받습니다.

상태 옆 단축키, Tab, 왼쪽·오른쪽 방향키 또는 Vim의 `h`·`l`로 필터를 고릅니다. 터미널이 물리 키 정보를 보내면 상태 단축키에는 입력 언어와 관계없이 같은 물리 키를 사용할 수 있습니다. `/`를 누르면 하단 검색줄에서 제목, 상태, 메시지, 에이전트, 호스트를 입력한 글자 순서대로 찾습니다. Enter로 검색을 유지하고 Esc로 입력을 취소합니다. 다시 `/`를 누른 뒤 Ctrl+U와 Enter를 누르면 검색을 지웁니다.

위·아래 방향키나 Vim의 `k`·`j`로 행을 선택하고 Enter로 연결된 탭, pane 또는 스레드를 엽니다. `m` 또는 `ㅡ`로 오른쪽 More를 열고 닫습니다. Esc로도 닫을 수 있습니다. `q` 또는 `ㅂ`으로 종료 확인창을 열면 Quit이 기본 선택됩니다. Enter로 보드를 닫고 Esc로 취소합니다. 방향키, `h`·`l`, Tab으로 선택을 바꿀 수 있습니다.

`p`로 선택한 작업을 목록 상단에 고정하거나 해제합니다. 고정한 작업은 `*`로 표시하며 상태 필터와 검색을 바꿔도 표시합니다. 출처 필터를 고르면 해당 소스의 고정 작업을 표시합니다. 고정은 대시보드를 종료할 때까지 유지됩니다.

입력 언어와 상관없이 M과 Q의 물리 키를 쓰려면 Rex의 `init.lua`에 아래처럼 1회용 키 모드를 설정할 수 있습니다. 대시보드 pane에서 Cmd+Shift+B를 누른 뒤 물리 M 또는 Q를 누르면 Rex가 `m` 또는 `q`를 보냅니다. [Rex 물리 키](https://www.superlogical.com/rex/docs/customize/keyboard-shortcuts#writing-keys) · [Rex 키 모드](https://www.superlogical.com/rex/docs/customize/key-modes#entering-and-leaving-a-mode)

```lua
rex.bind("cmd+shift+b", "client.mode.enter", { name = "board", once = true })
rex.bind("board/[KeyM]", "pane.send_key", { key = "m" })
rex.bind("board/[KeyQ]", "pane.send_key", { key = "q" })
```

상태 탭 아래에는 Status, Task, Message, Agent, Source 순서로 행이 나옵니다. 각 열은 왼쪽으로 정렬됩니다. Source에는 `This Mac (rex)`, `hostname (rex)`, `vercel (team)`, `vercel (local)`처럼 연결 출처를 표시합니다. 외부 URL로 연결한 Vercel 보드는 `vercel (remote)`로 표시합니다. More에서 전체 Source, Agent, Owner와 pane 경로를 볼 수 있습니다.

Vercel Agent는 작업을 claim하거나 배정받은 actor 및 수집한 완료·실패 이벤트의 프로필을 사용합니다. Vercel은 `--as`, `BOARD_PROFILE`, SDK의 `as()`에서 지정한 프로필을 기록합니다. Agent를 구분할 정보가 없으면 `미지정`을 표시합니다. [Vercel Board 프로필](https://vercel.com/docs/board/concepts/actors#profiles)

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
    { "id": "source", "hidden": false }
  ],
  "refreshIntervalMs": 10000
}
```

- `marginX`, `marginY`는 좌우 열과 위아래 줄의 여백입니다. `columnGap`, `rowGap`은 열 사이 공백 수와 행 사이 빈 줄 수입니다.
- 스타일은 `normal`, `bold`, `italic`, `bold-italic`, `underline`, `dim`을 지원합니다. 실제 글꼴과 크기는 Rex 설정에서 조정합니다.
- 선택 행의 색을 바꾸려면 `"selectedStyle": { "font": "bold", "foreground": "#ffffff", "background": "#294868" }`처럼 설정합니다. 색은 `#rrggbb`, 터미널 팔레트 번호 `0`–`255`, 또는 `"default"`를 사용할 수 있습니다. `"selectedStyle": "bold"`처럼 글꼴 효과만 지정할 수도 있습니다.
- `labelCase`는 필터, 상태, More의 항목 이름에 적용합니다. `preserve`, `upper`, `lower`를 지원합니다. `showIcons`는 상태 아이콘과 Agent 이미지를 켭니다.
- Kitty 그래픽을 지원하는 터미널에서 `codex`와 `chatgpt`는 OpenAI, `claude-code`는 Claude Code, `gemini`는 Gemini, `fx`는 Vercel, `grok`은 Grok Bot, `antigravity`는 Antigravity PNG를 표시합니다. `showIcons`가 켜져 있으면 매칭되지 않는 에이전트는 `⁕`로 표시합니다. 텍스트 이름은 최대 6터미널 셀로 표시하고, More에는 전체 이름을 표시합니다. `agentIcons`에 `{ "codex": "icons/codex.png" }`처럼 적어 PNG를 추가하거나 바꿀 수 있습니다. 상대 경로는 `config.json`이 있는 디렉터리를 기준으로 읽습니다. [번들 PNG 출처](apps/tui/assets/agents/SOURCES.md)
- `working` 아이콘은 기본적으로 `○ → ◎ → ◉ → ●` 순서로 250ms마다 바뀝니다. `statusIcons.working`에 문자를 지정하면 고정 아이콘을 사용합니다. `statusIcons`에서는 한두 터미널 셀을 차지하는 문자를 쓸 수 있으며, 특정 상태의 아이콘은 `""`로 숨길 수 있습니다.
- `columns` 배열 순서대로 열을 표시합니다. 기본 너비는 Status 11, Task 32, Message 56, Agent 8, Source 25터미널 셀입니다. 항목에 `"width": 24`를 지정해 너비를 바꾸거나 `"hidden": true`로 숨길 수 있습니다. 좁은 화면에서는 폭에 맞게 열을 줄이고 긴 값을 `…`로 표시합니다. 기존 `location` 설정은 `source`로 읽습니다. 둘 다 지정하면 `source`가 적용됩니다.
- `refreshIntervalMs`는 새 이벤트 없이도 서버가 상태와 메시지를 다시 읽는 간격입니다. 서버를 재실행하면 적용합니다. `AGENT_BOARD_REFRESH_INTERVAL_MS`로 우선 지정할 수 있으며 기본값은 10초입니다. Codex·Claude Code의 `working`과 `done` 작업은 같은 pane의 마지막 답변을 우선 사용합니다. 새 내용이 없으면 이전 메시지를 유지합니다.

## SDK와 템플릿

```ts
import { BoardClient } from "@agent-board/sdk"

const board = new BoardClient({ url: process.env.AGENT_BOARD_URL, source: "all" })
console.log((await board.sources()).map(source => source.id))
const snapshot = await board.snapshot()
console.log(snapshot.tasks.map(task => [task.title, task.state]))
```

`sources()`는 `GET /v1/sources`로 서버에 설정된 소스를 읽습니다. `source: "all"`을 쓰면 `snapshot()`과 `watch(signal)`이 합쳐진 목록과 소스별 연결 상태를 받습니다. 반환된 작업 ID를 그대로 `open(taskId)` 또는 `openAction(taskId)`에 넘깁니다. 단일 소스를 지정하면 해당 소스의 기존 작업 ID를 사용합니다. SDK에서 `source`를 생략하면 Rex입니다. Rex에서 이동할 앱을 찾도록 `origin: { blockId: process.env.REX_BLOCK, clientId: process.env.REX_CLIENT }`를 전달할 수 있습니다.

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
