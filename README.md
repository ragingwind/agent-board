# Rex Board

Rex 터미널에서 실행 중인 에이전트의 상태를 보고, 선택한 탭으로 이동하는 TypeScript SDK와 TUI입니다.

## 실행

Node.js 24 이상과 Rex가 필요합니다. Rex 1.0.1(API revision 31)에서 검증했습니다. Rex 터미널에서 프로젝트 디렉터리를 열고 실행합니다.

```sh
npm ci
npm start
```

방향키로 선택하고 Enter로 엽니다. S는 프로그램 상태 변경, C는 Rex pane owner 변경입니다. q로 종료합니다. 상태 보고가 없는 pane은 `unreported`로 표시됩니다.

Rex 터미널은 보통 `rex`를 PATH에 추가합니다. 다른 경로의 바이너리를 쓰려면 `REX_BIN`을 지정합니다. 현재 Rex 터미널에서 받은 `REX_SERVER`를 사용합니다. 다른 세션을 앱에서 열려면 Mac의 Settings → General → Client Info에서 Remote Control을 켭니다. 앱이 여러 개 연결돼 있으면 `rex client ls --short=false`에서 ID를 확인해 `REX_CLIENT`로 지정합니다.

## SDK와 템플릿

```ts
import { RexBoard } from "@rex-board/sdk"

const board = new RexBoard()
const snapshot = await board.snapshot()
console.log(snapshot.sessions.map(session => session.label))
```

`watch(signal)`은 snapshot과 변경 행을 스트리밍합니다. 구독을 끝내려면 `AbortSignal`을 중단합니다. `open(target)`은 전체 세션·탭·pane ID를 받습니다.

저장소 루트에서 아래 명령으로 편집 가능한 대시보드를 만듭니다. `mktemp`가 새 디렉터리를 만들고 마지막 명령이 그 위치를 출력합니다.

```sh
npm run build
destination=$(mktemp -d)
cp -R templates/dashboard/. "$destination"
npm pack --workspace @rex-board/sdk --pack-destination "$destination"
(cd "$destination" && npm install ./rex-board-sdk-0.1.0.tgz)
printf '%s\n' "$destination"
```

복사한 디렉터리에서 `npm start`로 TUI를 실행합니다. `npm start -- --snapshot`으로 한 번 조회합니다. `dashboard.mjs`에서 열, 필터, 키 바인딩을 변경할 수 있습니다.

## 검증

```sh
npm test
npm run test:rex
```

`npm test`는 SDK, TUI, 패키지 설치를 검사합니다. Rex 통합 테스트는 임시 소켓과 상태 디렉터리에 별도 서버를 시작합니다. 기능별 실행 명령과 검증 상태는 [작업 이슈](docs/issues.md)에 있습니다.
