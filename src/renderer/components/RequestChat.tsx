import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

/* ================================================================
   RequestChat — 개선 요청 챗봇 버튼
   - 버튼과 채팅창 틀은 public/reqbot-loader.js 가 만든다 (세 사이트 공용 파일 — 원본은 request-chatbot 저장소)
   - 채팅창은 별도 서비스의 화면을 iframe 으로 띄우므로 이 사이트의 localStorage(쿠팡 키 포함)에 접근하지 못한다
   - Layout 안에 둔다 → 로그인한 화면에만 생기고, /mobile(아래쪽이 작업 버튼 자리) · 로그인 화면에는 없다
   - 서버에 REQBOT_URL / REQBOT_SECRET 이 없으면 토큰을 못 받아 버튼이 생기지 않는다
   ================================================================ */

const LOADER_SRC = '/reqbot-loader.js'
const LOADER_ID = 'reqbot-loader'
const TOKEN_URL = '/api/reqbot/token'

interface ReqBotApi {
  init: (options: { tokenUrl: string }) => void
  update: () => void
  shutdown: () => void
}

declare global {
  interface Window {
    ReqBot?: ReqBotApi
  }
}

const RequestChat = (): null => {
  const location = useLocation()

  // ── 로그인한 화면에 들어올 때 켜고, 나갈 때(로그아웃 · /mobile) 끈다 ──
  useEffect(() => {
    let active = true
    const start = () => {
      if (active) window.ReqBot?.init({ tokenUrl: TOKEN_URL })
    }

    if (window.ReqBot) {
      start()
    } else {
      let script = document.getElementById(LOADER_ID) as HTMLScriptElement | null
      if (!script) {
        script = document.createElement('script')
        script.id = LOADER_ID
        script.src = LOADER_SRC
        document.head.appendChild(script)
      }
      script.addEventListener('load', start)
    }

    return () => {
      active = false
      window.ReqBot?.shutdown()
    }
  }, [])

  // ── 화면을 옮기면 지금 보고 있는 주소를 채팅창에 알린다 ──
  useEffect(() => {
    window.ReqBot?.update()
  }, [location.pathname])

  return null
}

export default RequestChat
