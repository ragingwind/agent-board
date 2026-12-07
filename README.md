# Agent Board

Agent Board는 Rex와 Herdr에서 실행 중인 코딩 에이전트를 한눈에 보는 대시보드입니다. 서버가 실행 환경을 감지해 에이전트의 상태와 메시지를 수집하고, TUI와 TypeScript SDK는 같은 HTTP API로 세션을 조회하고 엽니다.

## 설치 및 실행

Node.js 24 이상이 필요합니다. npm 배포 후 터미널 클라이언트를 설치하면 서버도 함께 설치됩니다.

```sh
npm install -g @agent-board/terminal-board
terminal-board
```

Rex CLI를 사용할 수 있는 터미널이나 Herdr pane에서 실행합니다. `terminal-board`는 현재 환경을 지원하는 로컬 서버가 실행 중이면 재사용합니다. 서버가 필요하면 루프백의 임시 포트에서 시작하고, 터미널을 닫을 때 함께 종료합니다. `AGENT_BOARD_URL`을 지정하면 해당 서버에 연결합니다.

서버를 따로 운영하려면 `npm install -g @agent-board/server`로 설치하고 `agent-board`로 실행합니다. 저장소에서 개발할 때는 루트에서 아래 명령을 실행합니다.

```sh
npm ci
npm run build
npm exec -- terminal-board
```

서버를 별도로 실행하려면 저장소에서 `npm exec -- agent-board`를 사용합니다.

## 소스 감지

서버는 `HERDR_ENV=1` 또는 `AGENT_BOARD_HERDR_SOCKET`이 설정돼 있으면 Herdr를 사용합니다. 두 값이 모두 없으면 Rex를 사용합니다. Herdr 소켓은 `AGENT_BOARD_HERDR_SOCKET`, pane에서 상속한 `HERDR_SOCKET_PATH`, 기본 경로 `~/.config/herdr/herdr.sock` 순으로 확인합니다. [Herdr 소켓 경로](https://herdr.dev/tui/docs/socket-api/#socket-paths)

기존 설정 파일에 `boardSources`가 남아 있으면 해당 항목을 건너뛰고 화면과 갱신 설정을 읽습니다. 독립 서버의 기본 주소는 `http://127.0.0.1:4177`입니다. `terminal-board`도 이 주소에서 기존 서버를 찾습니다. `AGENT_BOARD_PORT`를 지정하면 독립 서버 포트와 클라이언트가 기존 서버를 찾는 포트가 바뀝니다.

## 대시보드

상태 탭과 작업 행에는 선택된 소스가 제공하는 상태를 표시합니다. `all(0)`처럼 괄호에 작업 수를 표시하며, 검색 중에는 일치하는 작업을 집계합니다.

필터 이름에서 밑줄 친 글자가 단축키입니다. Tab, 왼쪽·오른쪽 방향키 또는 Vim의 `h`·`l`로도 필터를 고를 수 있습니다. 터미널이 물리 키 정보를 보내면 상태 단축키에는 입력 언어와 관계없이 같은 물리 키를 사용할 수 있습니다. `/`를 누르면 하단 검색줄에서 제목, 상태, 메시지, 에이전트, 호스트를 검색합니다. 공백으로 나눈 각 검색어의 글자가 한 항목 안에 순서대로 나타나면 일치합니다. Enter로 검색을 유지하고 Esc로 입력을 취소합니다. 다시 `/`를 누른 뒤 Ctrl+U와 Enter를 누르면 검색을 지웁니다.

위·아래 방향키나 Vim의 `k`·`j`로 행을 선택하고 Enter로 연결된 Rex 탭 또는 Herdr pane을 엽니다. `m` 또는 `ㅡ`로 오른쪽 More를 열고 닫습니다. Esc로도 닫을 수 있습니다. `q` 또는 `ㅂ`으로 종료 확인창을 열면 Quit이 기본 선택됩니다. Enter로 보드를 닫고 Esc로 취소합니다. 방향키, `h`·`l`, Tab으로 선택을 바꿀 수 있습니다.

`p`로 선택한 작업을 목록 상단에 고정하거나 해제합니다. 고정한 작업은 `*`로 표시하며 상태 필터와 검색을 바꿔도 표시합니다. 고정은 대시보드를 종료할 때까지 유지됩니다.

입력 언어와 상관없이 M과 Q의 물리 키를 쓰려면 Rex의 `init.lua`에 아래처럼 1회용 키 모드를 설정할 수 있습니다. 대시보드 pane에서 Cmd+Shift+B를 누른 뒤 물리 M 또는 Q를 누르면 Rex가 `m` 또는 `q`를 보냅니다. [Rex 물리 키](https://www.superlogical.com/rex/docs/customize/keyboard-shortcuts#writing-keys) · [Rex 키 모드](https://www.superlogical.com/rex/docs/customize/key-modes#entering-and-leaving-a-mode)

```lua
rex.bind("cmd+shift+b", "client.mode.enter", { name = "board", once = true })
rex.bind("board/[KeyM]", "pane.send_key", { key = "m" })
rex.bind("board/[KeyQ]", "pane.send_key", { key = "q" })
```

상태 탭 아래에는 Status, Task, Message, Source, Age 순서로 행이 나옵니다. Source 안에서 에이전트 아이콘과 호스트는 각각 고정된 위치에 표시합니다. 호스트는 로컬 Rex에서 `local`, 원격 Rex에서 호스트 이름, Herdr에서 `herdr`입니다. Agent, Host, Age가 나란하면 사이에 각각 한 칸을 둡니다. Age는 기본 4칸에 오른쪽 정렬해 `5m`과 `100d`의 끝을 맞춥니다. Source와 Age의 텍스트는 터미널의 `dim` 스타일로 표시합니다. More에서 전체 Source, Agent, Owner와 pane 경로를 볼 수 있습니다.

Age는 Rex가 마지막으로 상태를 보고한 시각 또는 Agent Board가 Herdr 작업의 변경을 관측한 시각부터의 경과 시간입니다. 시각이 알려진 작업이 있으면 열을 표시합니다. More의 Elapsed는 서버가 관측한 작업 시작부터의 시간입니다. `blocked` 대기 시간이 포함되고, `idle`, `done`, `error`로 전환되면 값이 고정됩니다. 서버 시작 전이나 연결이 끊긴 동안 작업이 시작되어 시각을 확인할 수 없으면 Elapsed를 생략합니다.

Rex에서는 Codex, Claude Code 등 서버가 인식하는 에이전트가 최상위 상태를 보고한 pane마다 한 행을 표시합니다. 셸과 일반 빌드 도구의 상태, 에이전트가 보고한 백그라운드 하위 작업은 목록에서 제외합니다. Task는 에이전트가 보고한 제목을 사용하고 제목이 비어 있으면 Rex 탭 이름을 사용합니다. Herdr에서는 Herdr가 제공하는 에이전트 목록을 표시합니다.

서버가 사용할 Rex CLI 경로와 기본 Rex 서버는 서버 프로세스의 `REX_BIN`과 `REX_SERVER`로 지정합니다. 기본 Rex 서버와 `rex hosts`에 저장된 원격 서버를 함께 표시합니다. Mac 앱 화면에서 다른 탭을 열려면 Settings → General → Client Info에서 **Remote Control**을 켭니다.

대상 호스트에 Rex 앱이 여러 개 연결돼 있으면 `rex -S HOST client ls --short=false`에서 대상 앱을 확인하고 `REX_CLIENT`로 지정합니다. 여러 호스트에 공통으로 지정할 때는 앱의 라벨을 사용합니다. `terminal-board --current-server`는 기본 Rex 서버만 표시합니다. `agent-board --current-server`로 시작하면 서버가 기본 Rex 서버만 수집합니다. [Rex 호스트와 CLI](https://www.superlogical.com/rex/docs/reference/cli#rex-hosts) · [Mac Remote Control 설정](https://www.superlogical.com/rex/docs/reference/mac-settings#client-info)

## 화면 설정

`~/.config/agent-board/config.json`에 바꿀 항목을 적습니다. 절대 경로의 `XDG_CONFIG_HOME`을 쓰면 그 아래의 `agent-board/config.json`을 읽습니다. 이 파일이 없으면 `terminal-board/config.json`, `rex-board/config.json` 순서로 기존 설정을 찾습니다. `AGENT_BOARD_*` 환경 변수를 우선 사용하며, 해당 변수가 설정되지 않았으면 기존 `TERMINAL_BOARD_*` 값을 읽습니다. 화면 설정은 클라이언트를 다시 실행하면 적용됩니다.

SDK에서 제공하는 [설정 스키마](packages/sdk/config.schema.json)는 최상위의 `layout`과 `board` 구조를 정의합니다. 편집기에서 쓰려면 `$schema`에 체크아웃의 실제 파일 URI를 지정합니다. SDK 패키지에서는 `@agent-board/sdk/config.schema.json`으로도 참조할 수 있습니다.

```json
{
  "$schema": "file:///path/to/agent-board/packages/sdk/config.schema.json",
  "layout": {},
  "board": {}
}
```

기존 평면형 설정도 지원합니다. 아래는 현재 옵션을 보여주는 평면형 예시입니다. 생략한 항목은 기본값을 사용합니다.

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
  "hostAliases": {},
  "statusIcons": { "done": "⬤", "idle": "◌", "blocked": "◕", "error": "⊘" },
  "columns": [
    { "id": "status", "hidden": false },
    { "id": "task", "hidden": false },
    { "id": "message", "hidden": false },
    { "id": "source", "hidden": false },
    { "id": "age", "hidden": false }
  ],
  "refreshIntervalMs": 10000
}
```

- `marginX`, `marginY`는 좌우 열과 위아래 줄의 여백입니다. `columnGap`, `rowGap`은 열 사이 공백 수와 행 사이 빈 줄 수입니다.
- 스타일은 `normal`, `bold`, `italic`, `bold-italic`, `underline`, `dim`을 지원합니다. 실제 글꼴과 크기는 Rex 설정에서 조정합니다.
- 선택 행의 색을 바꾸려면 `"selectedStyle": { "font": "bold", "foreground": "#ffffff", "background": "#294868" }`처럼 설정합니다. 색은 `#rrggbb`, 터미널 팔레트 번호 `0`–`255`, 또는 `"default"`를 사용할 수 있습니다. `"selectedStyle": "bold"`처럼 글꼴 효과만 지정할 수도 있습니다.
- `labelCase`는 필터, 상태, More의 항목 이름에 적용합니다. `preserve`, `upper`, `lower`를 지원합니다. `showIcons`는 상태 아이콘과 Agent 이미지를 켭니다.
- Kitty 그래픽을 지원하는 터미널에서 `codex`와 `chatgpt`는 OpenAI, `claude-code`는 Claude Code, `gemini`는 Gemini, `fx`는 Vercel, `grok`은 Grok Bot, `antigravity`는 Antigravity PNG를 표시합니다. `showIcons`가 켜져 있으면 매칭되지 않는 에이전트는 `⁕`로 표시합니다. 텍스트 이름은 최대 6터미널 셀로 표시하고, More에는 전체 이름을 표시합니다. `agentIcons`에 `{ "codex": "icons/codex.png" }`처럼 적어 PNG를 추가하거나 바꿀 수 있습니다. 상대 경로는 `config.json`이 있는 디렉터리를 기준으로 읽습니다. [번들 PNG 출처](apps/terminal-board/assets/agents/SOURCES.md)
- `working` 아이콘은 기본적으로 `○ → ◎ → ◉ → ●` 순서로 250ms마다 바뀝니다. `statusIcons.working`에 문자를 지정하면 고정 아이콘을 사용합니다. `statusIcons`에서는 한두 터미널 셀을 차지하는 문자를 쓸 수 있으며, 특정 상태의 아이콘은 `""`로 숨길 수 있습니다.
- Host 표시는 최대 12터미널 셀입니다. `hostAliases`에 `{ "isla-hkm-dev-001": "dev-a" }`처럼 별칭을 지정할 수 있습니다. 전체 호스트 목록에서 반복되는 번호 패턴의 이름은 구분에 필요한 끝부분을 사용합니다. 긴 이름은 표시 폭에 맞추고, 이름이 겹치면 다른 조각을 남겨 구분합니다. 검색에서는 원래 이름과 별칭을 찾을 수 있고, More에서는 원래 이름을 표시합니다.
- `columns` 배열 순서대로 열을 표시합니다. Status의 기본 폭은 아이콘을 포함한 가장 긴 상태 표시에 맞추고, 다음 열과는 두 칸을 띄웁니다. Task, Message, Age의 기본 너비는 각각 22, 75, 4터미널 셀입니다. Source는 아이콘과 호스트 표시에 필요한 너비만 사용하고, Status와 Source에서 아낀 공간은 기본 Message 폭에 더합니다. 항목에 `"width": 24`를 지정해 너비를 바꾸거나 `"hidden": true`로 숨길 수 있습니다. 좁은 화면에서는 폭에 맞게 열을 줄이고 긴 값을 `…`로 표시합니다. 기존 `location` 설정은 `source`로 읽습니다. 둘 다 지정하면 `source`가 적용됩니다. 기존 `{ "id": "agent", "hidden": true }` 설정은 Source에서 호스트만 표시합니다.
- `refreshIntervalMs`는 새 이벤트 없이도 서버가 상태와 메시지를 다시 읽는 간격입니다. 서버를 재실행하면 적용합니다. `AGENT_BOARD_REFRESH_INTERVAL_MS`로 우선 지정할 수 있으며 기본값은 10초입니다. Codex·Claude Code의 `working`과 `done` 작업은 같은 pane의 마지막 답변을 우선 사용합니다. 새 내용이 없으면 이전 메시지를 유지합니다.

## SDK와 TUI 예제

```ts
import { BoardClient } from "@agent-board/sdk"

const board = new BoardClient({ url: process.env.AGENT_BOARD_URL, source: "all" })
console.log((await board.sources()).map(source => source.id))
const snapshot = await board.snapshot()
console.log(snapshot.tasks.map(task => [task.title, task.state]))
```

`sources()`는 `GET /v1/sources`로 서버가 선택한 소스를 읽습니다. `source: "all"`을 쓰면 `snapshot()`과 `watch(signal)`이 서버의 작업 목록과 소스 연결 상태를 받습니다. 반환된 작업 ID를 그대로 `open(taskId)`에 넘깁니다. SDK에서 `source`를 생략하면 Rex를 요청하고 `source: "herdr"`를 지정하면 Herdr를 요청합니다. Rex에서 이동할 앱을 찾도록 `origin: { blockId: process.env.REX_BLOCK, clientId: process.env.REX_CLIENT }`를 전달할 수 있습니다.

작업의 시간은 선택적 ISO 8601 필드 `updatedAt`, `startedAt`, `finishedAt`으로 전달됩니다. 현재 실행 중인 작업의 경과 시간은 현재 시각과 `startedAt`의 차이로, 끝난 작업은 `finishedAt`과 `startedAt`의 차이로 계산합니다.

Agent Board 서버를 실행한 상태에서, 저장소 루트에서 아래 명령으로 [독립 TUI 예제](examples/tui/README.md)를 설치하고 한 번 조회합니다.

```sh
npm run build
example_dir=$(mktemp -d)
cp examples/tui/dashboard.mjs examples/tui/package.json "$example_dir/"
sdk_archive=$(npm pack --silent --workspace @agent-board/sdk --pack-destination "$example_dir")
(cd "$example_dir" && npm install "./$sdk_archive" && npm start -- --snapshot)
printf '%s\n' "$example_dir"
```

출력된 디렉터리에서 `npm start`로 실시간 TUI를 엽니다. 예제는 Status, Task, Message, Source, Age를 표시합니다. `dashboard.mjs`의 `columns`와 `keys()`를 수정해 표시 항목과 탐색 키를 바꿀 수 있습니다.

## 검증

```sh
npm run check
npm test
npm run test:rex
npm run test:sources
```

`npm run check`는 Biome으로 lint와 포맷을 검사하고 TypeScript를 빌드합니다. `npm run lint`로 lint만 검사하거나 `npm run format`으로 포맷을 적용할 수 있습니다. `npm run format:check`는 파일을 수정하지 않고 포맷을 검사합니다.

`npm test`는 SDK, Agent Board API, TUI, 패키지 설치를 검사합니다. Rex 통합 테스트는 격리된 Rex 서버와 별도 Agent Board 서버를 시작합니다. `npm run test:sources`는 Herdr 소켓 테스트를 실행합니다. `AGENT_BOARD_TEST_NATIVE_HERDR=1 npm run test:sources`는 `herdr` 바이너리로 격리한 실제 Herdr 서버도 검사합니다.
