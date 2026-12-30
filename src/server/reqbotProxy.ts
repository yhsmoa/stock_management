/* ================================================================
   Vite Plugin: 개선 요청 챗봇 토큰 (개발 서버용 껍데기)
   - 실제 로직은 reqbot/reqbotToken.js (운영 prodServer.js 와 공용)
   - 개발 서버는 .env 의 REQBOT_URL / REQBOT_SECRET 을 읽는다 (VITE_ 접두어 없음 → 브라우저로 안 나감)
   - vite.config.ts 에서 dbGatewayProxyPlugin 뒤에 둔다 (로그인 확인이 먼저)
   ================================================================ */

import type { Plugin } from 'vite'
import { loadEnv } from 'vite'
import { TOKEN_PATH, createReqbotTokenHandler, readReqbotConfig, type ReqbotTokenHandler } from './reqbot/reqbotToken'

export function reqbotProxyPlugin(): Plugin {
  let handler: ReqbotTokenHandler | null = null

  return {
    name: 'reqbot-proxy',

    configResolved(config) {
      const env = loadEnv(config.mode, config.envDir || process.cwd(), '')
      handler = createReqbotTokenHandler(readReqbotConfig(env))
    },

    configureServer(server) {
      server.middlewares.use((req: any, res: any, next: (err?: unknown) => void) => {
        const pathname = String(req.url ?? '').split('?')[0]
        if (pathname !== TOKEN_PATH || !handler) return next()
        handler(req, res)
      })
    },
  }
}
