# Agent Board

> Rex와 Herdr에서 실행 중인 코딩 에이전트를 한눈에 보는 터미널 대시보드입니다.

## 빠른 시작

Node.js 24 이상이 필요합니다. Rex를 사용한다면 Rex를 실행하고 `rex` CLI를 쓸 수 있는 터미널을 엽니다. Herdr를 사용한다면 Herdr pane을 엽니다. 저장소 루트에서 실행합니다.

```sh
npm ci && npm start
```

대시보드는 기존 로컬 서버를 사용할 수 있으면 연결합니다. 서버가 필요하면 자동으로 시작하고 대시보드를 닫을 때 종료합니다. 별도 서버에 연결하려면 `AGENT_BOARD_URL`을 지정합니다.

- ↑/↓ 또는 `j`/`k`로 작업을 선택하고 Enter로 해당 탭이나 pane을 엽니다.
- `/`로 검색하고, 상태 탭의 밑줄 친 글자로 필터를 바꿉니다.
- `m`은 상세 보기, `p`는 고정, `q`는 종료 확인입니다.

## 커스터마이징

`~/.config/agent-board/config.json`에 바꿀 항목을 적습니다. `XDG_CONFIG_HOME`에 절대 경로를 지정한 경우 그 아래의 `agent-board/config.json`을 읽습니다.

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

이 예시는 Task 열의 너비를 28칸으로 바꾸고 Age 열을 숨깁니다. 생략한 열은 기본 순서대로 뒤에 붙습니다. 서버는 새 이벤트가 없어도 5초마다 소스를 다시 읽습니다. 화면 설정을 바꾼 뒤 TUI를 다시 실행하고, 별도로 실행 중인 서버에 갱신 주기를 적용하려면 서버도 다시 시작합니다. [설정 파일 구조](packages/sdk/config.schema.json) · [화면 옵션](apps/terminal-board/src/config.ts)

직접 화면을 만들려면 [SDK 기반 TUI 예제](examples/tui/README.md)에서 열과 키 바인딩을 수정해 시작할 수 있습니다.

## 패키지와 데이터 흐름

서버는 실행 환경에 맞춰 Rex 또는 Herdr 한 소스를 선택합니다. Rex CLI나 Herdr 소켓에서 이벤트와 상태를 읽어 작업 목록을 만들고, 클라이언트에 전달합니다.

```mermaid
flowchart LR
    subgraph Source["실행 환경에 따라 하나 선택"]
        Rex["Rex CLI"]
        Herdr["Herdr 소켓"]
    end
    Rex --> Server["agent-board 서버"]
    Herdr --> Server
    subgraph Client["클라이언트"]
        SDK["BoardClient"] --> Terminal["terminal-board · 커스텀 UI"]
    end
    Server -->|"HTTP 스냅샷 · SSE 업데이트"| SDK
```

SDK는 `snapshot()`으로 작업 목록을 한 번 읽고, `watch()`로 SSE 업데이트를 받습니다. Enter를 누르면 `open(taskId)`가 서버에 요청하고, 서버가 Rex 탭이나 Herdr pane으로 포커스를 옮깁니다.

- [서버](packages/server)는 `agent-board` 명령과 HTTP API를 제공합니다.
- [SDK](packages/sdk)는 `@agent-board/sdk`의 `BoardClient`를 제공합니다.
- [터미널](apps/terminal-board)은 `terminal-board` 명령으로 보드를 엽니다.
