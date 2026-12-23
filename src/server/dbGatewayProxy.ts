/* ================================================================
   Vite Plugin: 로그인 · DB 게이트웨이 (개발 서버용 껍데기)
   - 실제 로직은 auth/dbGateway.js (운영 prodServer.js 와 공용) — 라우트 · 규칙은 그 파일만 고친다
   - 개발 서버는 .env 의 SESSION_SECRET / SUPABASE_SECRET_KEY / ORDER_SUPABASE_SECRET_KEY 를 읽는다
     (VITE_ 접두어 없음 → 브라우저로 안 나감)
   - vite.config.ts 의 plugins 에서 다른 /api 플러그인(쿠팡 · QZ · AI)보다 **앞에** 둔다
     — 이 미들웨어가 로그인을 확인한 뒤에야 뒤의 플러그인으로 넘어간다
   ================================================================ */

import type { Plugin } from 'vite'
import { loadEnv } from 'vite'
import { createDbGateway, readGatewayConfig, type DbGatewayMiddleware } from './auth/dbGateway'

export function dbGatewayProxyPlugin(): Plugin {
  let gateway: DbGatewayMiddleware | null = null

  return {
    name: 'db-gateway-proxy',

    configResolved(config) {
      const env = loadEnv(config.mode, config.envDir || process.cwd(), '')
      gateway = createDbGateway(readGatewayConfig(env))
    },

    configureServer(server) {
      server.middlewares.use((req: any, res: any, next: (err?: unknown) => void) => {
        if (!gateway) return next()
        gateway(req, res, next)
      })
    },
  }
}
