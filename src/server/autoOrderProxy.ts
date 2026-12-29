/* ================================================================
   Vite Plugin: 개인주문 자동 주문 (개발 서버용 — 안내만)
   - 자동 주문은 운영 서버(prodServer.js → src/server/autoOrder)에서만 돈다.
       · 쿠팡은 등록된 주소(Railway)만 받는다 — 개발 PC 에서는 첫 단계(주문 업데이트)부터 403
       · 개발 PC 가 운영 DB 에 대고 주문확인 · 장바구니를 만들면 안 된다
   - 그래서 개발 서버는 정해 둔 시각을 지켜보지 않고, [지금 실행] 에는 안내만 돌려준다.
   - 설정 · 실행 기록 화면은 개발 서버에서도 그대로 된다 (화면이 DB 를 직접 읽고 쓴다).
   - vite.config.ts 에서 dbGatewayProxyPlugin 뒤에 둔다 (로그인 확인이 먼저).
   ================================================================ */

import type { Plugin } from 'vite'

/** 운영 서버 prodServer.js 의 라우트와 같은 주소 */
const RUN_PATH = '/api/auto-order/run'

export function autoOrderProxyPlugin(): Plugin {
  return {
    name: 'auto-order-proxy',

    configureServer(server) {
      server.middlewares.use((req: any, res: any, next: (err?: unknown) => void) => {
        const pathname = String(req.url ?? '').split('?')[0]
        if (pathname !== RUN_PATH) return next()

        res.statusCode = req.method === 'POST' ? 501 : 405
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify({
          success: false,
          code: 'DEV_SERVER',
          message: '자동 주문은 배포된 서버에서만 실행됩니다. (개발 서버에서는 실행하지 않습니다)',
        }))
      })
    },
  }
}
