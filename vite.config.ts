import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { coupangProxyPlugin } from './src/server/coupangProxy'
import { qzSignProxyPlugin } from './src/server/qzSignProxy'
import { aiProxyPlugin } from './src/server/aiProxy'
import { dbGatewayProxyPlugin } from './src/server/dbGatewayProxy'
import { autoOrderProxyPlugin } from './src/server/autoOrderProxy'
import { reqbotProxyPlugin } from './src/server/reqbotProxy'

// React 애플리케이션용 설정
export default defineConfig({
  plugins: [
    react(),
    // 로그인 · DB 게이트웨이 — 다른 /api 플러그인보다 앞 (로그인 확인이 먼저)
    dbGatewayProxyPlugin(),
    coupangProxyPlugin(),
    qzSignProxyPlugin(),
    aiProxyPlugin(),
    // 개인주문 자동 주문 — 개발 서버는 안내만 (실행은 운영 서버)
    autoOrderProxyPlugin(),
    // 개선 요청 챗봇 토큰 (로그인 확인 뒤)
    reqbotProxyPlugin(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    }
  },
  base: '/'
})