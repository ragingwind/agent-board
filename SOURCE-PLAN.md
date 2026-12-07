# Agent Board 소스 어댑터 작업 계획

검토한 구현 계획과 실행 결과를 기록합니다.

## 범위와 입력

`agent-board rex`, `agent-board vercel`, `agent-board herdr`로 초기 소스를 선택하고, TUI의 `s`로 전환합니다. 인자 없이 실행하면 Rex를 엽니다. 기존 Rex 수집과 탭 이동은 유지하며, Vercel과 Herdr는 목록·갱신·열기에 필요한 읽기 중심 기능을 추가합니다.

- 기준 커밋 `efcff27`의 TUI, HTTP/SSE SDK, 서버, Rex 변환 및 테스트
- [Vercel SDK](https://vercel.com/docs/board/sdk#tasks)와 공개 패키지 `@vercel/board@0.64.0`. 로컬 Board의 작업 생성·claim·완료를 앞선 조사에서 실행했습니다.
- [Herdr 소켓 API](https://herdr.dev/tui/docs/socket-api/#event-subscriptions) 및 로컬 `herdr 0.9.5`의 `api schema --json`에 있는 snapshot, subscribe, focus 메서드
- Node.js 24.19.0과 npm. 저장소 추적 파일에 CI 정의가 없어 루트 npm 검사와 Rex 통합 테스트를 검증 기준으로 사용합니다.

## 구현 DAG

```mermaid
flowchart TD
  P[계획과 시나리오 작성] --> R[독립 적대적 리뷰와 수정]
  R --> A[공통 계약과 소스별 HTTP 라우팅]
  A --> B[Rex 어댑터 이관과 회귀 검사]
  A --> C[Vercel 작업 조회와 이벤트 구독]
  A --> D[Herdr 스냅샷과 이벤트 및 포커스]
  A --> E[CLI 초기 선택과 TUI 소스 전환]
  B --> F[세 소스 통합 시나리오]
  C --> F
  D --> F
  E --> F
  F --> V[독립 재실행과 검증]
```

## 구현 단계와 완료 조건

| 단계 | 변경 | 완료 조건 |
| --- | --- | --- |
| A | `packages/sdk`에 소스 ID, 카탈로그, 상태 정의, 열기 결과를 정의합니다. `apps/server`는 소스별 단일 watcher와 캐시를 두고, `GET /v1/sources`와 기존 task, events, open 경로의 `source` 검색 매개변수를 처리합니다. | 생략한 소스는 Rex입니다. 미설정 소스는 오류를 반환하고 빈 목록은 정상 응답입니다. 서로 같은 ID를 가진 작업은 해당 소스의 데이터와 동작을 사용합니다. |
| B | Rex 스냅샷 투영, 마지막 메시지 캐시, 호출 pane 확인을 Rex 어댑터에 둡니다. | 기존 SDK 사용 예제와 Rex PTY의 로컬·원격 목록, 상태, 메시지와 Enter 이동이 통과합니다. |
| C | 서버에서만 공식 Vercel SDK를 로드합니다. `BOARD_URL` 또는 `AGENT_BOARD_VERCEL=1`로 활성화합니다. 작업 전체 상태의 페이지를 읽고 이벤트와 재연결에서 갱신합니다. 작업 행은 스레드 단위이며, HTTP(S) 스레드 링크를 얻을 수 있는 경우에만 열기 동작을 노출합니다. | 로컬 Vercel 보드에서 `ready → claimed → completed`가 원문으로 표시되고, 답글이나 결과가 Message에 도달합니다. |
| D | `AGENT_BOARD_HERDR_SOCKET`에 지정한 Unix 소켓에서 `session.snapshot`과 `events.subscribe`를 읽습니다. 이벤트를 캐시 무효화 신호로 쓰고 재연결 시 새 스냅샷을 읽습니다. 선택한 agent/pane을 해당 서버에 포커스 요청합니다. | 테스트 소켓의 스냅샷, 상태 갱신, 끊김 복구, 포커스 대상을 검증합니다. 격리 Herdr 서버의 원본 응답 형식도 확인합니다. |
| E | TUI의 위치 인자와 `s` 선택창이 HTTP 클라이언트의 소스를 고릅니다. 전환하면 이전 구독을 중단하고 행·필터·선택을 새 소스로 설정합니다. 상태는 원문과 소스별 카탈로그를 사용합니다. | 세 이름이 초기 소스로 파싱됩니다. 잘못된 이름은 사용법 오류를 냅니다. 바뀐 소스에서 0건 탭이 보이고 이전 소스의 늦은 갱신이 화면을 바꾸지 않습니다. |
| F | 공유 watcher, 연결 오류, 고유 ID 범위, 탭 이동, 설정한 소스 격리 시나리오를 실행합니다. | 정적 검사, SDK·서버·TUI 테스트 및 Rex 통합 테스트가 종료 코드 0입니다. |

### 경계와 실패 시나리오

- **A의 인계.** 서버 어댑터는 소스 메타데이터와 `watch(signal)`, 선택적 `open(id, origin, signal)`을 제공합니다. A의 통합 테스트는 동일 ID를 제공하는 두 가짜 소스로 조회·SSE·열기를 확인합니다. 알 수 없는 소스는 SSE 헤더를 보내거나 열기 동작을 실행하기 전에 거절합니다. 소스를 생략하는 기존 SDK의 경로, Rex 열기 204, `BoardClient.open(): Promise<void>`를 유지합니다. URL 열기 결과는 새 `openAction()`으로 제공합니다. Rex 전용 origin과 `--current-server` 범위는 Rex에만 적용합니다.
- **C의 수집.** 전체 상태를 조회하고 페이지 커서가 멈추거나 페이지가 소진되면 종료합니다. 이벤트 기준점은 조회 전 `poll({ last: 1, all: true })`로 확보합니다. 페이지 커서는 이벤트 기준점을 대신하지 않습니다. `events()`의 `onState`로 재시도 상태와 마지막 목록을 전달하고, 연결이 돌아오면 재조회합니다. 제공자가 명시한 스레드 웹 링크 또는 관리자가 지정한 스레드 URL 패턴이 있을 때만 열기 동작을 표시합니다. S4는 임시 로컬 서버의 50개 초과 페이지, 초기 조회 중 변경, 이벤트 연결 오류와 복구를 확인합니다. 응답이 멈춰도 다른 소스와 서버 종료는 계속 동작해야 하며, 진단에 인증 정보나 접속 URL을 보내지 않습니다.
- **D의 수집.** Herdr 0.9.5의 `pane.agent_status_changed` 구독에는 pane ID가 필요합니다. 전역 토폴로지 이벤트와 pane별 상태 구독을 사용하고, 처음에 pane이 없거나 새 pane이 생겨도 목록을 동기화합니다. `events_lost`와 연결 끊김 뒤에는 구독을 다시 연결하고 현재 스냅샷으로 복구합니다. 주기적 스냅샷으로 누락을 보정합니다. 행 ID에는 터미널 정체성을 사용하고, 열기 직전 현재 스냅샷에서 terminal과 pane을 확인한 뒤 pane ID를 `agent.focus`의 target에 전달합니다. 테스트 소켓은 빈 상태 → pane 추가 → 상태 변경 → 제거 → 재연결을 검사합니다.
- **E의 전환.** 인자를 TTY 검사보다 먼저 파싱합니다. 정해진 이름의 미설정 소스는 담당 서버의 설정이 필요하다고 표시합니다. 전환마다 이전 구독과 열린 요청을 취소하고, 이전 화면과 지연 결과는 버립니다. A → B → A 순서로 되돌아와도 예전 갱신·오류를 배제합니다. 검색과 선택·핀은 소스 전환 시 초기화합니다. 상태 목록에는 선택한 소스의 0건 탭이 포함되며 다른 소스의 기본 탭이 섞이지 않습니다.

## 시나리오

| ID | 실행 | 기대 결과 | 검증자 | 사용자 |
| --- | --- | --- | --- | --- |
| S1 | `npm run build && npm exec -- agent-board --help` | 사용법에 `rex\|vercel\|herdr`가 표시됩니다. | `Usage: agent-board [rex\|vercel\|herdr] [--current-server]` | |
| S2 | `npm test` | 공유 watcher, 소스별 ID, 알 수 없는 소스 오류, 빈 목록, CLI의 초기 HTTP 소스와 전환 중 취소를 확인합니다. 기존 Rex SDK 타입과 명시적 pane 열기도 검증합니다. | `✔ source scope isolates identical task IDs across snapshots, SSE and open requests`<br>`✔ source menu cancels stale events and opens across Rex → Vercel → Rex`<br>`ℹ pass 39` | |
| S3 | `npm run test:rex` | Rex CLI를 사용할 수 없는 TUI에서 로컬·원격 행을 표시하고 Enter로 선택한 pane을 엽니다. | `ℹ Rex PTY opened the selected tab and closed the dashboard after confirming Quit`<br>`ℹ pass 2` | |
| S4 | `AGENT_BOARD_TEST_NATIVE_HERDR=1 npm run test:sources` | 로컬 Vercel의 작업 전환과 중단된 인증 연결 종료, 실제 Herdr의 포커스와 끊김 뒤 복구를 검증합니다. | `✔ isolated native Herdr publishes lifecycle and focuses the selected pane`<br>`✔ Vercel lists all pages, replays the initial read race, and recovers after a local Board outage`<br>`✔ stalled Vercel credential discovery leaves Rex available and closes on server shutdown`<br>`ℹ pass 7` | |

## 검사와 증거

루트에서 `npm run check`, `npm test`, `npm run test:rex`, `npm run test:sources`, `git diff --check`를 실행합니다.

### 계획 리뷰

- 1차에서 기존 Rex SDK의 반환 계약, 미설정 소스의 실패 경로, 전환 중 늦은 탭 열기, Herdr의 pane별 구독과 pane 재사용을 보완했습니다.
- 기준 구현 재현에서 `source=bogus`로 보낸 조회와 열기가 각각 HTTP 200, 204를 반환하며 Rex pane을 열었습니다. 알 수 없는 CLI 위치 인자는 TTY 검사 오류만 출력했습니다.
- 2차에서 구현을 막는 추가 누락은 발견되지 않았습니다. 첫 SSE 요청 검증과 Vercel 조회 중 서버 종료 조건을 보강했습니다.

### 실행 결과

```text
$ npm run check
Checked 45 files in 46ms. No fixes applied.
> tsc -b packages/sdk apps/server apps/tui

$ npm run test:sdk-types
> tsc --noEmit --strict --module nodenext --target es2023 test/sdk-types.ts

$ npm test
ℹ tests 39
ℹ pass 39
ℹ fail 0

$ npm run test:rex
ℹ tests 2
ℹ pass 2
ℹ fail 0

$ AGENT_BOARD_TEST_NATIVE_HERDR=1 npm run test:sources
ℹ tests 7
ℹ pass 7
ℹ fail 0
ℹ skipped 0

$ npm audit
found 0 vulnerabilities

$ git diff --check
```

Vercel 이벤트 스트림이 재시도를 알리면 새 SDK 연결을 생성하고 스냅샷을 다시 읽습니다. 로컬 `vb`를 재시작하면 인증 정보가 바뀌는 경우를 이 경로로 복구했습니다. 공식 SDK의 작업 응답에 스레드 URL이 없어서 열기는 명시적으로 설정한 URL 패턴을 사용합니다.

### 독립 구현 검증과 수정

- 기본 Rex SDK 타입 검사에서 기존 호출의 필수 `host`, `session`, `window`, `pane` 필드가 선택 필드로 바뀐 문제를 재현했습니다. 기본 Rex 타입을 복원하고 다른 소스는 공통 작업 타입으로 읽습니다. `npm run test:sdk-types`가 두 계약을 검사합니다.
- 자신의 pane을 목록 조회에서 숨긴 기존 클라이언트가 알고 있는 ID로 그 pane을 열면 HTTP 404가 반환됐습니다. 열기에는 기존의 기본 서버 범위만 적용하고 목록에는 호출자 pane 제외를 유지했습니다. `npm test`에 회귀 시나리오를 추가했습니다.
- 응답하지 않는 Vercel 인증 조회에서 `Timed out waiting for Agent Board exit and Vercel socket close`를 재현했습니다. 공식 SDK를 연결별 worker에서 실행해 종료와 재시도에서 취소 신호를 받지 않는 소켓도 닫습니다. 실제 Agent Board 프로세스 테스트로 Rex 응답, SIGTERM 종료와 Vercel 소켓 종료를 확인했습니다.
- README에 소스 전환 시 고정이 해제되는 동작을 명시했습니다.

별도 HTTP 스모크에서 Agent Board 서버와 로컬 `vb`를 띄워 실제 worker를 통과하는 SSE와 열기 응답을 확인했습니다.

```text
Agent Board process → Vercel worker → local vb: SSE ready → completed, completion message and open URL passed
```

Vercel SDK의 간접 의존성 `@vercel/cli-config`는 Zod 보안 수정이 포함된 `0.3.6`으로 고정했습니다. `npm ci --ignore-scripts`와 `npm audit`에서 취약점 0건을 확인했습니다. npm 11.17의 `npm ls`는 워크스페이스에서 덮어쓴 `0.3.6`을 상위 패키지의 기존 고정값 `0.3.1`과 비교해 `ELSPROBLEMS`를 반환합니다. 독립 재실행은 저장소의 CI 정의 없이 로컬 명령으로 확인합니다.

수정 뒤 별도 검증자가 S1–S4를 재실행했습니다. `npm test` 39건, `npm run test:rex` 2건, 실제 Herdr를 포함한 `npm run test:sources` 7건을 통과했습니다. 실제 Vercel worker가 연결된 HTTP 서버에서 `ready → claimed → completed`, 메시지와 열기 URL, 중단 중 마지막 행 유지, 재시작 후 복구, SIGTERM 종료를 추가로 확인했습니다.
