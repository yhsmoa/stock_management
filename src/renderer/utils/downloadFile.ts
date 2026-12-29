// ============================================================
// 파일 내려받기 — 브라우저에서 만든 내용(Blob)을 정해진 이름으로 저장
//
// <a download> 로 서버 주소를 바로 여는 대신, 받은 내용을 확인한 뒤 이 함수로 저장한다
// (로그인이 끊긴 401 응답 같은 것이 그 이름으로 저장되지 않게).
// 같은 이름의 파일이 이미 있으면 브라우저가 "이름 (1).확장자" 로 바꿔 저장한다 — 막을 수 없다.
// ============================================================

/** 주소를 풀어 줄 때까지의 여유 — 클릭 직후 바로 풀면 일부 브라우저가 저장을 취소한다 */
const REVOKE_DELAY_MS = 3000;

export function downloadBlob(fileName: string, blob: Blob): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), REVOKE_DELAY_MS);
}
