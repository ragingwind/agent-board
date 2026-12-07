# Rex 상태 레코드로 실시간 Task 화면 구성

Rex Board는 Rex 프로그램 상태 레코드 하나를 Task 하나로 표시한다. 현재 상태는 Rex에서 읽고, 서버·pane·레코드의 식별자를 조합해 상태가 갱신되거나 탭이 이동해도 같은 행을 유지한다. Rex가 레코드를 지우거나 pane을 닫으면 행을 제거한다. 연결이 끊긴 동안에는 마지막 상태를 표시한다.

Rex 프로그램은 다음 작업에 같은 레코드 ID를 사용할 수 있다. 필요한 화면은 지금 실행 중인 작업을 확인하고 탭을 여는 것이므로, 독립 작업 ID 발급과 영속 이력 저장소 없이 현재 레코드를 사용한다.

근거 [Rex 상태 레코드와 ID](https://www.superlogical.com/rex/docs/build/program-status#records-and-ids) · [상태와 수명](https://www.superlogical.com/rex/docs/build/program-status#states)
