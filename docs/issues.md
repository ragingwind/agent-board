# Rex Board v0 작업 이슈

이 문서의 실행 순서는 runbook 스킬의 Step 5다. 구현 후 독립 검증과 수정은 Step 6과 7에서 진행한다. PR을 열면 Step 8에서 그 PR의 체크를 확인한다.

## 입력과 범위

- Rex에서 실행 중인 에이전트의 프로그램 상태와 pane owner 변경을 모니터링한다. 사용자는 선택한 행에서 Rex 탭을 연다.
- 연구에 사용한 환경은 Rex 1.0.1(API revision 31), Node 24, `tui@0.2.1`이다. 설치 시 SDK와 앱을 빌드해서 같은 공개 SDK를 통합 테스트와 템플릿에서 사용한다.
- 기반 커밋 `7d8c565`에 비어 있는 README만 있다. CI 설정, Git remote, PR은 없다. `gh repo view ragingwind/rex-board`에서 저장소를 확인할 수 없어 이 파일에 기능별 이슈를 기록한다.
- [Rex API](https://www.superlogical.com/rex/docs/reference/api), [이벤트](https://www.superlogical.com/rex/docs/reference/events), [Mac 클라이언트 액션](https://www.superlogical.com/rex/docs/reference/mac-actions#session), [Vercel Board](https://vercel.com/blog/introducing-vercel-board)를 근거로 삼는다.

## 실행 순서

### RB-01 · SDK로 Rex 세션과 상태 읽기

- `packages/sdk`에서 CLI의 JSON을 읽는 `snapshot()`과 NDJSON 이벤트를 구독하는 `watch()`를 제공한다. 현재 서버에서 전체 ID로 세션, 탭, pane을 식별한다.
- snapshot은 Lua 한 번으로 세션과 pane을 읽는다. `program_status_changed`, `program_status_removed`, `block_owner_changed`, 세션·탭·pane의 구조 변경을 반영한다. 이벤트 스트림부터 시작한다. 조회 중 관련 이벤트가 도착하면 다시 조회해 최신 상태로 맞춘다. SDK 구독은 현재 상태를 제공한다. 짧은 간격의 모든 중간 전이를 재생할 수 있는 인터페이스는 Rex CLI에서 제공하지 않는다. 데이터가 없으면 빈 목록을 반환한다. 연결이 끊기면 기존 상태를 유지하면서 연결 상태를 알리고 새 snapshot으로 복구한다.
- 통과 조건은 `npm run test:sdk`와 `npm run test:rex`다. 전체 ID, 빈 상태, 상태 제거, owner 변경을 검사한다. 첫 snapshot 응답이 지연되는 동안 이벤트를 보내 최신 상태가 반영되는지 확인한다. 연결이 멈춘 동안 바뀐 상태는 재연결 snapshot으로 확인한다.

### RB-02 · 선택한 Rex 탭 열기

- 같은 탭의 pane이나 앱에 연결되지 않은 세션에서는 `session.focus_block`을 사용한다. 앱에서 다른 탭을 열 때는 선택된 앱 클라이언트에 세션과 탭의 전체 ID를 보낸다. 앱 클라이언트를 결정하거나 서버 요청을 수행할 수 없으면 원인과 대상을 화면에 남긴다.
- 통과 조건은 `npm run test:sdk`와 `npm run test:rex`다. 인자와 대상을 검사하고, 연결된 앱이 여러 개일 때 임의로 고르지 않는지 확인한다. 격리 서버에서는 실제 TUI에 Enter를 보내 활성 탭과 pane을 확인한다. 이동 실패가 늦게 돌아와 다른 행을 보고 있어도 오류에 원래 대상 경로를 표시한다. Mac GUI는 아래 사람 검증에서 확인한다.

### RB-03 · Rex pane에서 대시보드 실행

- `apps/tui`에 상태를 표시하고 상태 또는 pane owner가 바뀐 행을 강조한다. 위·아래로 이동한다. 목록의 순서가 바뀌어도 선택한 행은 전체 ID로 유지되며 Enter를 눌렀을 때 해당 대상을 연다.
- 통과 조건은 `npm run test:tui`와 `npm run test:rex`다. 화면 테스트에서 목록과 오류를 읽고, 재정렬 뒤 Enter 이전에는 열기 0회, Enter 이후에는 원래 ID로 열기 1회를 확인한다. 격리 Rex PTY에서 최초 화면을 캡처한 뒤, 다른 세션에 살아 있는 프로세스가 OSC 7501로 상태를 보고하고 지우게 한다. 두 변경을 TUI의 같은 PTY에서 확인한다.

### RB-04 · SDK 패키지와 커스텀 대시보드 템플릿 제공

- `templates/dashboard`에 공개 SDK를 가져오는 실행 예제와 수정 지점을 제공한다. 템플릿은 SDK의 패키지 파일에서 설치할 수 있다.
- 통과 조건은 `npm run test:template`이다. SDK를 pack하고 워크스페이스 밖의 임시 디렉터리에 복사한 템플릿에 tarball을 설치한다. 열을 하나 바꾼 뒤 snapshot 명령과 패키지의 공개 export가 동작하는지 확인한다. 결과에는 바꾼 열 이름과 fixture의 실제 값이 들어 있어야 한다.

### RB-05 · 외부 작업 claim 연결

- Vercel Board 같은 외부 작업 시스템의 claim을 Rex 대상과 연결하는 작업이다. Rex의 pane owner를 RB-01에서 직접 표시한다. 외부 작업 claim의 키와 소스를 확정한 뒤 어댑터를 구현한다.
- 통과 조건은 샌드박스에서 작업 claim과 release를 실행해 같은 작업 ID가 연결된 Rex 행에서 생기고 사라지는 것이다. 이슈 상태는 대기다.

### RB-06 · 선택한 pane 옆에 읽기 전용 미리보기 추가

- 선택한 터미널의 출력을 제한된 크기로 표시한다. 실행 중인 프로그램을 두 곳에서 상호작용하며 쓰는 방식은 별도 검증이 필요하다.
- 통과 조건은 격리 Rex에서 선택을 바꿨을 때 미리보기의 고유 출력도 바뀌고, 원래 pane의 위치와 프로세스가 그대로인 것이다. 이슈 상태는 선택 기능이다.

### RB-07 · 저장된 원격 호스트도 대시보드에 표시

- 기본 TUI는 `rex hosts --json`의 각 호스트를 독립적으로 구독한다. 한 호스트가 느리거나 오프라인이어도 조회된 행을 표시한다. 사용자가 원격 행을 열면 해당 서버의 Rex 앱에 요청을 전달한다.
- `npm test`에서 다중 호스트 snapshot, 느린 호스트와 분리된 구독, 호스트가 담긴 탭 이동을 확인한다. `npm run test:rex`에서 두 격리 서버를 띄워 기본 TUI에 원격 프로그램이 표시되는지 확인한다.
- 실제 저장된 원격 호스트 3곳 중 2곳에서 세션을 읽었다. 실제 앱에 원격 선택 요청을 보냈고, 앱은 Remote Control이 꺼져 있어 거절했다.

### RB-08 · 방향키와 묶여 전달된 Enter로 탭 열기

- 터미널이 방향키와 Enter를 한 번에 전달할 때 방향키로 바뀐 행을 연다. 붙여넣기나 Enter 키 반복은 탭 열기로 해석하지 않는다.
- `npm run test:tui`에서 수정 전 해당 키 입력의 열린 탭 수가 0인 것을 재현했다. 수정 후 새로 선택된 행의 ID로 1회 열고, `npm run test:rex`에서 Enter 입력으로 실제 같은 세션의 탭과 pane이 바뀌는 것을 확인한다.

### RB-09 · Current 탭의 Mac 앱 선택 반영

- 실제 Mac 앱에서 Enter 뒤 서버의 활성 탭이 바뀌어도 화면의 선택이 그대로인 것을 재현했다. 이제 붙어 있는 앱에 `session.select`로 탭 선택을 요청한다. 앱이 여러 개면 대시보드 pane의 앱 owner를 우선한다.
- `npm run test:sdk`에서 같은 세션 내 다른 탭이 올바른 앱에 전달되는지, 앱 거절 시 서버 포커스로 성공을 보고하지 않는지 확인한다.

### RB-10 · 에이전트 상태가 없는 pane 숨기기

- 기본 화면과 템플릿에서 프로그램 상태를 보고한 pane만 표시한다. 상태가 지워지면 pane이 목록에서 사라진다.
- `npm run test:tui`에서 빈 셸과 상태 레코드 제거를 확인한다. `npm run test:rex`에서 실제 OSC 7501 보고가 목록에 행을 추가하고, clear가 그 행을 지우는지 확인한다.

### RB-11 · Rex 상태 레코드를 기준으로 실시간 Task 화면 구성

이 절의 실행 순서와 테스트는 런북 스킬의 구현 단계다. 구현 뒤에는 별도 검증과 수정이 이어진다. 기반 커밋에는 CI 설정이 없다.

1. SDK는 현재 snapshot에서 상태 레코드마다 Task를 구성한다. 서버·pane·레코드로 식별하며, 상태가 바뀌거나 같은 pane이 이동해도 ID가 그대로인지 검사한다. Rex가 보고하는 상태 값과 이동에 필요한 Rex 대상을 유지한다. 빈 레코드 ID는 root로 취급한다. 제목이 보고되지 않은 경우 하위 레코드는 자신의 ID를, root는 Rex 탭이나 pane 이름을 표시한다.
2. TUI는 상태 탭과 열 헤더가 있는 한 줄 Task 테이블을 보여준다. 필터와 행에는 Rex의 상태 값을 쓴다. 기본 필터는 All이며, Rex의 기본 상태는 0건일 때도 해당 개수와 함께 표시한다. 필터 오른쪽에 전체 Task 수와 호스트 연결 상태를 표시한다. 상태 및 변경 표시, 제목, Rex 위치, 에이전트 아이콘, 메시지와 pane owner를 고정 비율의 열에 표시하고 긴 값은 `…`로 줄인다. 탭은 Tab이나 좌우 방향키로, 행은 상하 방향키로 고른다. Enter로 선택한 Rex 탭을 연다.
3. 실시간 업데이트에서 레코드가 없어지거나 pane이 닫히면 해당 행을 제거한다. 원격 연결이 끊기면 마지막 상태와 연결 끊김을 보여준다. 연결 상태는 서버별로 표시하며, 재연결 후 갱신된 snapshot에 없는 행을 지운다. 기본 TUI와 복사한 템플릿은 같은 SDK의 Task 변환을 사용한다.

| 시나리오 | 명령 | 기대 결과 | 에이전트 | 사람 |
|---|---|---|---|---|
| SDK | `npm run test:sdk` | 같은 pane의 root와 child가 서로 다른 Task다. 같은 상태 레코드 ID를 다른 호스트에서 보내도 충돌하지 않는다. ID는 상태 변경과 탭 이동에도 유지되며, 이동 후에는 새 세션 ID와 탭 ID를 반환한다. | `pass 10` | |
| TUI | `npm run test:tui` | 각 필터의 이름과 개수가 행의 상태와 일치한다. 기본 상태의 Task가 0개여도 필터와 선택을 유지한다. 긴 명령과 좁은 화면에서도 열 위치를 유지하면서 값을 줄인다. 같은 pane의 하위 레코드만 바뀌면 그 행에 변경을 표시하고, 재정렬에도 레코드 선택을 유지한다. 로컬이 연결된 동안 원격 행에만 연결 끊김을 표시하고, 원격의 다음 snapshot이 비어 있으면 해당 행을 제거한다. Enter, 묶음 키 입력, pane owner 변경과 빈 상태를 확인한다. | `pass 10` | |
| Rex PTY | `npm run test:rex` | 두 상태 레코드를 실제 pane에서 보고하면 두 행이 생긴다. child만 지우면 같은 캡처에서 child가 빠지고 root가 남는다. 이어서 pane을 닫으면 그 pane의 행이 모두 사라진다. 두 호스트의 화면과 실제 탭 이동도 확인한다. | `pass 2` | |
| 커스텀 화면 | `npm run test:template` | 저장소 밖에서 SDK tarball로 설치한 템플릿이 Task 값으로 변경한 열을 출력한다. | `pass 1` | |
| 로컬 게이트 | `npm test` | SDK, TUI, 템플릿을 빌드하고 모든 단위 테스트를 통과한다. | `pass 21` | |

SDK 단독 실행 중 Rex fixture 프로세스보다 임시 디렉터리를 먼저 정리하는 경합이 한 번 발생했다. 테스트 종료 시 구독을 먼저 정리하도록 수정했다.

### RB-12 · 사용자 설정에서 Task 테이블 레이아웃과 갱신 주기 불러오기

- 시작할 때 `~/.config/rex-board/config.json`을 읽는다. 절대 경로 `XDG_CONFIG_HOME`이 있으면 그 아래를 사용한다. 여백, 열·행 간격, 헤더·행·선택 스타일, 라벨 대소문자, 상태 아이콘과 갱신 간격을 설정한다.
- `npm run test:tui`는 임시 설정에서 레이아웃과 글꼴 속성이 반영되는지, 없는 설정은 기본값을 쓰고 잘못된 값은 오류가 되는지 확인한다.
- `npm run test:sdk`는 이벤트가 없는 동안 지정한 간격으로 같은 서버를 다시 조회하는지 확인한다. `npm run test:rex`에서 격리 Rex를 실행하고 설정 파일의 여백, 라벨 대소문자, 아이콘이 실제 원격 Task 행에 반영되는지 확인한다.

### RB-13 · Task 테이블 열과 상태 아이콘 편집 및 상세 화면 열기

- `npm run test:tui`에서 열 순서와 너비, 숨김 설정, 사용자 상태 아이콘과 잘못된 설정을 검사한다. 기본 열에는 짧은 상태와 최대 15셀의 호스트 이름을 표시한다.
- `npm run test:rex`에서 실제 원격 작업에 열·아이콘 설정을 적용하고, `d`로 오른쪽 상세의 호스트·Agent·Owner를 확인한 뒤 Esc로 닫는다.

### RB-14 · 갱신된 행의 글자색을 선택할 때 지우기

- `npm run test:tui`에서 선택하지 않은 행이 갱신되면 글자색이 바뀌고, 후속 snapshot에도 색을 유지하는지 검사한다. 직접 이동하거나 필터를 통해 해당 행을 선택하면 기본 글자색으로 돌아간다.

### RB-15 · working 아이콘 애니메이션

- `npm run test:tui`에서 표와 상세의 아이콘이 `○ → ◎ → ◉ → ●` 순서로 바뀌고 고정 아이콘 설정을 유지하는지 검사한다.
- `npm run test:rex`에서 새 상태 보고 없이도 실제 Rex PTY의 working 아이콘이 바뀌는지 확인한다.

### RB-16 · d로 상세를 열고 Esc로 닫으며 q로 종료하기

- `npm run test:tui`에서 `d`와 Esc로 상세를 닫고, 메인 보드에서는 `q`로 종료하는지 확인한다.
- `npm run test:rex`에서 Esc가 열린 상세만 닫고 `q`가 실제 대시보드 탭을 닫는지 확인한다.

### RB-17 · Rex의 호스트 이름 표시

- `npm run test:sdk`에서 로컬 호스트 이름과 저장된 원격 호스트 이름이 snapshot에 적용되는지 확인한다.
- `npm run test:rex`에서 로컬 Rex PTY에 `This Mac`, 원격 작업의 표와 상세에 저장한 호스트 이름이 표시되는지 확인한다. [Rex의 Host 설정](https://www.superlogical.com/rex/docs/reference/mac-settings#quick-terminal)

### RB-18 · 한글 입력 상태에서 상세와 종료 단축키 사용

- `npm run test:tui`에서 `ㅡ`가 More를 열고, `ㅂ`이 종료하는지 검사한다. 붙여넣은 자모는 단축키 동작을 호출하지 않는다.
- `npm run test:rex`에서 Rex PTY에 `ㅡ`와 `ㅂ`을 보내 More 열기와 화면 종료를 확인한다.

### RB-19 · 상태 레코드의 마지막 메시지와 답변 줄 표시

- `npm run test:tui`에서 working, done, idle, blocked, error로 상태를 바꿔도 같은 레코드의 마지막 메시지를 유지하는지 확인한다. 레코드를 제거한 뒤 다시 만들면 이전 메시지는 사라진다.
- `npm run test:rex`에서 Rex 상태 보고 없이 Codex 또는 Claude Code 형식의 답변 줄이 바뀌면 설정된 갱신 주기에 반영되는지 확인한다.

### RB-20 · 상태 키와 하단 검색으로 Task 찾기

- `npm run test:tui`에서 상단 상태 키, 하단 `Search /`의 실시간 결과, 입력 확정과 취소, 상태 필터와의 조합을 검사한다. More는 `m`으로 연다.
- `npm run test:rex`에서 `/`로 검색하고 `d`로 done을 선택한 뒤, 검색을 지우고 `a`로 모든 작업을 표시하는지 확인한다.

### RB-21 · 선택 행 색상과 고정 표시 및 열 폭 조정

- `npm run test:tui`에서 선택 행의 글자색과 배경색, `p` 고정 행의 필터·검색·스크롤 동작, Task 열의 자동 폭과 Agent 짧은 이름을 검사한다.

### RB-22 · 물리 키로 상태 필터 선택과 Agent PNG 표시

- `npm run test:tui`에서 다른 언어의 키 이벤트가 물리 상태 단축키로 동작하고 검색어의 문자는 그대로 입력되는지 확인한다.
- `npm run test:tui`에서 번들 PNG와 설정으로 지정한 PNG를 Kitty 그래픽으로 출력하고, 매칭되지 않는 에이전트는 `⁕`로 표시하는지 확인한다.
- `npm run test:rex`에서 격리된 Rex PTY에 물리 키 이벤트를 보내고 `codex`와 `claude-code`에 PNG, 매칭되지 않는 에이전트에 `⁕`가 출력되는지 확인한다.

### RB-23 · 종료 확인창

- `npm run test:tui`에서 `q`와 `ㅂ`으로 확인창을 열고 기본 Quit, Esc와 Cancel 취소, Enter 확인을 검사한다. 확인창이 열린 동안 보드의 행 이동과 탭 열기 키는 동작하지 않는다.
- `npm run test:rex`에서 Esc로 확인창만 닫고, Quit을 선택하고 Enter를 눌렀을 때 대시보드 탭이 닫히는지 확인한다.

### RB-24 · Vim 탐색 키

- `npm run test:tui`에서 `h`·`l`로 필터와 종료 확인창의 버튼을 고르고, `j`·`k`로 행을 이동한다. 검색 입력 중에는 네 글자가 그대로 들어간다.
- `npm run test:rex`에서 Rex PTY에 `h`와 `l`을 보내 필터와 종료 확인창에서 동작하는지 확인한다.

### RB-25 · working과 done 작업의 마지막 답변 표시

- `npm run test:tui`에서 `working`과 `done`의 마지막 답변을 우선 표시하고, 새 답변이나 새 `msg`가 없으면 이전 내용을 유지하는지 확인한다.
- `npm run test:rex`에서 `msg`가 있는 `working`과 `done` 레코드도 답변을 우선하고, `done` 보고 뒤에 출력된 답변이 다음 갱신에서 표시되는지 확인한다.

### RB-26 · 하위 작업 제목을 Message에 표시

- `npm run test:tui`에서 한 pane의 상위 작업과 하위 작업이 Task 제목을 공유하고, 하위 작업의 제목과 `msg`가 Message에 표시되는지 확인한다.
- `npm run test:rex`에서 하위 작업의 자체 상태와 Message 제목을 확인하고, 해당 레코드를 제거하면 그 행만 사라지는지 확인한다.

## 실행과 검증

저장소 루트에서 Node 24와 npm으로 `npm ci`를 실행한다.

| 시나리오 | 명령 | 기대 결과 | 에이전트 | 사람 |
|---|---|---|---|---|
| 초기 실행 | `npm run build` | SDK 타입 선언과 실행할 TUI를 생성하고 종료 코드 0을 반환한다. | `tsc -b packages/sdk apps/tui` 종료 0 | |
| SDK와 연결 실패 | `npm run test:sdk` | snapshot, 이벤트 후 갱신과 재연결, 닫힌 대상·모호한 클라이언트 테스트가 통과한다. | `tests 8`, `pass 8`, `fail 0` | |
| 화면과 키 입력 | `npm run test:tui` | 상태가 화면에 나타나고, 재정렬 뒤 Enter가 선택된 pane ID를 넘긴다. | `tests 5`, `pass 5`, `fail 0` | |
| 실제 격리 Rex | `npm run test:rex` | 실제 서버의 snapshot, focus와 실제 PTY의 상태 변경·제거를 확인한다. 번들 경로 또는 PATH에서 Rex를 찾지 못하면 실패한다. | `session.focus_block selected the requested window and block`, `Rex PTY rendered the live blocked event`, `Rex PTY rendered the live owner change`, `Rex PTY cleared the status while the agent process remained running`, `Rex PTY accepted Enter to open the selected tab and q to close the dashboard`, `default Rex PTY rendered program state from a second server discovered through the saved-host list` | |
| 패키지 사용 | `npm run test:template` | 복사한 템플릿이 pack한 SDK를 설치해 자신의 열로 snapshot을 출력한다. | `a customized template runs with the packed SDK outside the workspace`, `pass 1` | |

Mac 앱에서 사람 검증을 할 때 서로 다른 Rex 세션 두 개를 사용한다. 대상 세션에서 다음 명령으로 검증할 탭을 연다. 대시보드를 띄울 세션의 프로젝트 디렉터리에서 `npm start`를 실행한다.

```sh
rex window new rex-board-check -- sh -c 'printf "\033]7501;state=blocked:app=rex-board-check\033\\"; sleep 300'
```

`rex-board-check` 행을 선택해 Enter를 누르고 해당 탭이 열리는지 확인한다. Remote Control을 끄면 다른 세션으로 이동하는 요청의 오류가 표시되고 현재 탭을 유지해야 한다.

## 확인 기록

`npm test`는 SDK, 화면, 템플릿 테스트의 로컬 게이트다. `npm run test:rex`는 실제 Rex 바이너리가 필요하다. 기본 커밋에는 실행할 CI가 없다.

```text
npm test
ℹ tests 14
ℹ pass 14
ℹ fail 0
```

독립 검증에서 열기 실패 후 오류에 대상 경로가 빠진 사례를 재현했다. 요청 당시의 경로를 표시하도록 고쳐 화면 테스트에 추가했다. 격리 서버에서 TUI의 Enter와 q도 확인했다. 수정 후 독립 검증에서 위 시나리오와 `npm test`를 다시 실행해 모두 통과했다. 실제 Mac 앱의 대시보드에서 Return을 눌렀고 접근성 트리에서 같은 세션의 `builder-plan`이 선택됐음을 확인했다. 원격 세션 전환은 이 확인의 범위에 포함하지 않았다.
