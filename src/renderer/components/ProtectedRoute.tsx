import React, { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { checkSession } from '../services/authService'
import { LOGIN_PATH, USER_STORAGE_KEY } from '../services/dbGateway'

interface ProtectedRouteProps {
  children: React.ReactNode
}

type AuthState = 'checking' | 'authenticated' | 'unauthenticated' | 'unreachable'

/** localStorage 의 로그인 정보 — 승인된 계정이면 id, 아니면 null */
function readStoredUserId(): string | null {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY)
    if (!raw) return null
    const user = JSON.parse(raw) as { id?: string; account_approval?: string }
    if (user.account_approval !== 'true' || !user.id) return null
    return user.id
  } catch (error) {
    console.error('User data parse error:', error)
    return null
  }
}

// ══════════════════════════════════════════════════════════════════
// 로그인한 사람만 통과
//   ① localStorage 에 승인된 계정 정보가 있고
//   ② 서버 세션(쿠키)이 같은 계정으로 살아 있어야 한다.
//   실제 데이터 보호는 서버가 한다 — 여기는 화면 진입을 막고 로그인 화면으로 보내는 역할.
// ══════════════════════════════════════════════════════════════════

const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ children }) => {
  const [state, setState] = useState<AuthState>('checking')

  useEffect(() => {
    let cancelled = false

    const checkAuth = async () => {
      const userId = readStoredUserId()
      if (!userId) {
        setState('unauthenticated')
        return
      }
      const session = await checkSession(userId)
      if (cancelled) return
      if (session === 'valid') {
        setState('authenticated')
      } else if (session === 'unreachable') {
        setState('unreachable')
      } else {
        // 세션 만료 · 다른 계정 → 저장된 정보도 지우고 다시 로그인
        localStorage.removeItem(USER_STORAGE_KEY)
        setState('unauthenticated')
      }
    }

    checkAuth()
    return () => { cancelled = true }
  }, [])

  if (state === 'checking') {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh' }}>
        <p>로딩 중...</p>
      </div>
    )
  }

  if (state === 'unreachable') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, justifyContent: 'center', alignItems: 'center', height: '100vh' }}>
        <p>서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.</p>
        <button type="button" onClick={() => window.location.reload()}>다시 시도</button>
      </div>
    )
  }

  if (state === 'unauthenticated') {
    return <Navigate to={LOGIN_PATH} replace />
  }

  return <>{children}</>
}

export default ProtectedRoute
