/* ================================================================
   출고 카트 — 오류 종류 (다른 모듈을 불러오지 않는다)
   - outboundCartService.ts 가 던지고, 화면 · 규칙(순수 함수)이 종류로 가른다
   - 문구가 아니라 클래스로 가른다 — 문구는 바뀔 수 있다
     · OutboundCartChangedError        : 그사이 바뀌어 아무것도 고치지 못함 → 다시 읽기
     · OutboundCartUnknownResultError  : 담기 · 차감(DB 함수)의 응답을 못 받음 → 반영 여부를 확인 (다시 보내지 않는다)
     · OutboundCartNetworkError        : 조회 · 줄 고치기가 서버에 닿지 못함 → 같은 값으로 다시 보내도 된다
     · 그 밖의 Error                    : DB 가 거절 (바뀐 것 없음) — message 를 그대로 보여 준다
   ================================================================ */

/** 고치려던 줄 · 카트가 그사이 바뀌었다 (차감됨 · 지워짐 · 배정 수량이 달라짐) — 바뀐 것 없음 */
export class OutboundCartChangedError extends Error {
  constructor(message = '그사이 바뀌었습니다 (재고 차감 · 삭제 · 배정 수량 변경) — 목록을 다시 불러와 주세요.') {
    super(message)
    this.name = 'OutboundCartChangedError'
  }
}

/** 담기 · 차감 요청의 응답을 받지 못했다 — 반영됐을 수도 있으므로 그대로 다시 보내면 안 된다 */
export class OutboundCartUnknownResultError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OutboundCartUnknownResultError'
  }
}

/** 조회 · 줄 고치기 요청이 서버에 닿지 못했다 (연결 끊김 · 응답 없음) */
export class OutboundCartNetworkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OutboundCartNetworkError'
  }
}
