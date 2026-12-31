/* ================================================================
   Sidebar — 다크 네이비 패널 · Rail + Hover 확장
   - 화면 좌측 끝에 붙은 전체 높이 패널 (여백/라운드 없음)
   - 기본: 좁은 rail (RAIL_WIDTH) 에 라인 아이콘만
   - 마우스 호버: SIDEBAR_WIDTH 로 확장 + 로고/라벨/섹션 표시
     (오버레이 확장 — 본문을 밀지 않으므로 테이블 폭을 잃지 않는다)
   - 로고(🚀 Stock Management) 클릭 시 홈(/) 이동
   - 활성 항목은 파란 좌측 인디케이터 + 밝은 배경으로 강조
   - 하위 그룹은 확장 상태에서 부모 클릭으로 접이식, 현재 라우트 그룹 자동 펼침
   ================================================================ */

import React, { useState, useEffect, useMemo } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import type { AuthUser } from '../types/auth'
import { logout } from '../services/authService'

// ── 레이아웃 상수 ──────────────────────────────────────────────────
export const SIDEBAR_WIDTH = 248            // 확장 폭
export const RAIL_WIDTH = 56                // 기본(rail) 폭
/** 본문(main)이 확보해야 할 좌측 오프셋 — rail 기준(확장은 오버레이) */
export const CONTENT_OFFSET = RAIL_WIDTH

// ── 다크 네이비 팔레트 ─────────────────────────────────────────────
const C = {
  panelBg:      '#151C2C',
  panelBorder:  'rgba(255, 255, 255, 0.06)',
  textStrong:   '#FFFFFF',
  text:         '#C5CBD8',
  muted:        '#828B9E',
  sectionLabel: '#66708A',
  activeBg:     'rgba(255, 255, 255, 0.08)',
  hoverBg:      'rgba(255, 255, 255, 0.05)',
  accent:       '#3B82F6',
  badgeBg:      'rgba(59, 130, 246, 0.18)',
  badgeText:    '#93B4FA',
}

// ── 라인 아이콘 (Heroicons outline, stroke=currentColor) ───────────
const ICON_PATHS: Record<string, string> = {
  home:  'M2.25 12l8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75',
  star:  'M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z',
  chat:  'M7.5 8.25h9m-9 3H12m8.25.75c0 3.728-3.694 6.75-8.25 6.75a9.75 9.75 0 01-2.555-.337A5.972 5.972 0 015.41 20.97a5.969 5.969 0 01-.474-.065 4.48 4.48 0 00.978-2.025c.09-.457-.133-.901-.467-1.226C3.93 16.178 3 14.189 3 12c0-3.728 3.694-6.75 8.25-6.75s9 3.022 9 6.75z',
  cart:  'M2.25 3h1.386c.51 0 .955.343 1.087.835l.383 1.437M7.5 14.25a3 3 0 00-3 3h15.75m-12.75-3h11.218c1.121-2.3 2.1-4.684 2.924-7.138a60.114 60.114 0 00-16.536-1.84M7.5 14.25L5.106 5.272M6 20.25a.75.75 0 11-1.5 0 .75.75 0 011.5 0zm12.75 0a.75.75 0 11-1.5 0 .75.75 0 011.5 0z',
  grid:  'M3.75 6A2.25 2.25 0 016 3.75h2.25A2.25 2.25 0 0110.5 6v2.25a2.25 2.25 0 01-2.25 2.25H6a2.25 2.25 0 01-2.25-2.25V6zM3.75 15.75A2.25 2.25 0 016 13.5h2.25a2.25 2.25 0 012.25 2.25V18a2.25 2.25 0 01-2.25 2.25H6A2.25 2.25 0 013.75 18v-2.25zM13.5 6a2.25 2.25 0 012.25-2.25H18A2.25 2.25 0 0120.25 6v2.25A2.25 2.25 0 0118 10.5h-2.25a2.25 2.25 0 01-2.25-2.25V6zM13.5 15.75a2.25 2.25 0 012.25-2.25H18a2.25 2.25 0 012.25 2.25V18A2.25 2.25 0 0118 20.25h-2.25A2.25 2.25 0 0113.5 18v-2.25z',
  cube:  'M21 7.5l-9-5.25L3 7.5m18 0l-9 5.25m9-5.25v9l-9 5.25M3 7.5l9 5.25M3 7.5v9l9 5.25m0-9v9',
  inbox: 'M9 8.25H7.5a2.25 2.25 0 00-2.25 2.25v9a2.25 2.25 0 002.25 2.25h9a2.25 2.25 0 002.25-2.25v-9a2.25 2.25 0 00-2.25-2.25H15M9 12l3 3m0 0l3-3m-3 3V2.25',
  truck: 'M8.25 18.75a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m3 0h6m-9 0H3.375a1.125 1.125 0 01-1.125-1.125V14.25m17.25 4.5a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m3 0h1.125c.621 0 1.129-.504 1.09-1.124a17.902 17.902 0 00-3.213-9.193 2.056 2.056 0 00-1.58-.86H14.25M16.5 18.75h-6m6 0V7.5m0 11.25H3.75V6a1.5 1.5 0 011.5-1.5h9a1.5 1.5 0 011.5 1.5v1.5',
  chart: 'M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z',
  chevron: 'm19.5 8.25-7.5 7.5-7.5-7.5',
  tag:   'M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3zM6 6h.008v.008H6V6z',
  printer: 'M6.72 13.829c-.24.03-.48.062-.72.096m.72-.096a42.415 42.415 0 0110.56 0m-10.56 0L6.34 18m10.94-4.171c.24.03.48.062.72.096m-.72-.096L17.66 18m0 0l.229 2.523a1.125 1.125 0 01-1.12 1.227H7.231c-.662 0-1.18-.568-1.12-1.227L6.34 18m11.318 0h1.091A2.25 2.25 0 0021 15.75V9.456c0-1.081-.768-2.015-1.837-2.175a48.055 48.055 0 00-1.913-.247M6.34 18H5.25A2.25 2.25 0 013 15.75V9.456c0-1.081.768-2.015 1.837-2.175a48.041 48.041 0 011.913-.247m10.5 0a48.536 48.536 0 00-10.5 0m10.5 0V3.375c0-.621-.504-1.125-1.125-1.125h-8.25c-.621 0-1.125.504-1.125 1.125v3.659M18 10.5h.008v.008H18V10.5zm-3 0h.008v.008H15V10.5z',
  phone: 'M10.5 1.5H8.25A2.25 2.25 0 0 0 6 3.75v16.5a2.25 2.25 0 0 0 2.25 2.25h7.5A2.25 2.25 0 0 0 18 20.25V3.75a2.25 2.25 0 0 0-2.25-2.25H13.5m-3 0V3h3V1.5m-3 0h3m-3 18.75h3',
  logout: 'M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9',
}

const Icon: React.FC<{ name: string; size?: number }> = ({ name, size = 17 }) => (
  <svg
    width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"
    style={{ flexShrink: 0 }}
  >
    <path d={ICON_PATHS[name] ?? ''} />
  </svg>
)

// ── 메뉴 데이터 (섹션 → 항목) ──────────────────────────────────────
//   count 는 선택 필드 — 실제 집계값이 연결될 때만 배지가 렌더된다.
//   (임의의 숫자를 하드코딩하지 않는다)
type Leaf = { path: string; label: string; count?: number }
type MenuItem =
  | { type: 'link'; path: string; icon: string; label: string; count?: number }
  | { type: 'group'; icon: string; label: string; children: Leaf[] }

type Section = { label: string; items: MenuItem[] }

const SECTIONS: Section[] = [
  {
    label: '운영',
    items: [
      { type: 'link', path: '/', icon: 'home', label: '홈' },
      { type: 'link', path: '/ranking', icon: 'star', label: '상품 랭킹' },
      {
        type: 'group', icon: 'chat', label: 'CS관리',
        children: [
          { path: '/cs/customer-inquiry', label: '고객문의' },
          { path: '/cs/coupang-inquiry',  label: '쿠팡문의' },
        ],
      },
    ],
  },
  {
    label: '채널',
    items: [
      {
        type: 'group', icon: 'cart', label: '쿠팡관리',
        children: [
          { path: '/personal-order',      label: '개인주문' },
          { path: '/coupang',             label: '일반판매자 상품' },
          { path: '/purchase-management', label: '로켓그로스 사입' },
          // 쿠팡 윙 '상품별 판매' 를 하루씩 받아 쌓아 둔 자료를 기간 · 검색어로 본다
          { path: '/sales-data',          label: '판매데이터' },
          { path: '/outbound-management', label: '반출관리' },
        ],
      },
    ],
  },
  {
    label: '물류',
    items: [
      {
        type: 'group', icon: 'grid', label: '아이템관리',
        children: [
          { path: '/item-info', label: '상품정보' },
        ],
      },
      {
        type: 'group', icon: 'cube', label: '재고관리',
        children: [
          { path: '/inventory',   label: '전체재고' },
          // 위치 + 바코드 스캔 목록을 재고에 더한다
          { path: '/stock-input', label: '재고입력' },
          // 한 위치의 재고를 다른 위치로 옮긴다
          { path: '/stock-move',  label: '재고 이동' },
        ],
      },
      {
        type: 'group', icon: 'inbox', label: '입고관리',
        children: [
          { path: '/in-management',  label: '입고작업' },
          { path: '/coupang-return', label: 'Q반품' },
        ],
      },
      {
        type: 'group', icon: 'truck', label: '출고관리',
        children: [
          { path: '/shipment-list',   label: '출고리스트' },
          { path: '/rocket-shipment', label: '로켓그로스 출고' },
          // 쿠팡윙 로켓그로스 입고 단계별 자동화 콘솔 스크립트 생성
          { path: '/rocket-console',  label: '로켓그로스 콘솔' },
        ],
      },
      {
        type: 'group', icon: 'printer', label: '라벨 출력',
        children: [
          // 바코드(또는 주문번호)를 스캔해 상품 라벨을 바로 인쇄
          { path: '/label-print', label: '상품라벨' },
          // 위치 + 바코드 라벨 (박스에 붙인다 — 재고입력 · 재고 이동이 이 바코드를 위치로 읽는다)
          { path: '/label-box',   label: '박스라벨' },
        ],
      },
      // 라벨 양식 편집 · PC별 프린터 지정 (상품관리 [라벨출력] 이 이 템플릿으로 인쇄)
      { type: 'link', path: '/label-settings', icon: 'tag', label: '라벨 설정' },
    ],
  },
  {
    label: '인사이트',
    items: [
      { type: 'link', path: '/analysis-management', icon: 'chart', label: '분석관리' },
    ],
  },
  {
    label: '모바일',
    items: [
      // 폰용 전체 화면 (사이드바 없음) — 출고리스트를 위치별 카드로 찾는다
      { type: 'link', path: '/mobile', icon: 'phone', label: '모바일' },
    ],
  },
]

// ── 현재 path 가 속한 그룹 label 찾기 (자동 펼침용) ────────────────
function findParentGroupLabel(currentPath: string): string | null {
  for (const section of SECTIONS) {
    for (const item of section.items) {
      if (item.type === 'group' && item.children.some((c) => c.path === currentPath)) {
        return item.label
      }
    }
  }
  return null
}

// ══════════════════════════════════════════════════════════════════
// 컴포넌트
// ══════════════════════════════════════════════════════════════════

const Sidebar: React.FC = () => {
  const location = useLocation()
  const navigate = useNavigate()
  const currentPath = location.pathname

  // ── 하단에 표시할 사업자 계정명 ───────────────────────────────
  //   si_users.name 은 '대표자' 이름이라 사업자 구분이 안 된다
  //   (한 대표자가 여러 사업자 계정을 가짐). 사업자 구분은 username 기준.
  const displayName = useMemo(() => {
    try {
      const raw = localStorage.getItem('user')
      if (!raw) return ''
      const u = JSON.parse(raw) as AuthUser
      return u.username || u.name || ''
    } catch {
      return ''
    }
  }, [])

  // 서버 세션 쿠키까지 지운 뒤 로그인 화면으로 (서버 호출이 실패해도 화면 쪽 정보는 지워진다)
  const handleLogout = async () => {
    await logout()
    navigate('/login')
  }

  // ── rail ↔ 확장 (hover) ───────────────────────────────────────
  const [expanded, setExpanded] = useState(false)

  // ── 펼쳐진 그룹 집합 (초기: 현재 path 의 부모 그룹) ────────────
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    const s = new Set<string>()
    const parent = findParentGroupLabel(currentPath)
    if (parent) s.add(parent)
    return s
  })

  useEffect(() => {
    const parent = findParentGroupLabel(currentPath)
    if (!parent) return
    setOpenGroups((prev) => (prev.has(parent) ? prev : new Set([...prev, parent])))
  }, [currentPath])

  const toggleGroup = (label: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev)
      if (next.has(label)) next.delete(label)
      else next.add(label)
      return next
    })
  }

  // ── 항목 렌더 ─────────────────────────────────────────────────
  const renderItem = (item: MenuItem) => {
    if (item.type === 'link') {
      const isActive = currentPath === item.path
      return (
        <Link
          key={item.path} to={item.path}
          style={rowStyle(isActive, expanded)}
          className="si-nav-row"
          title={!expanded ? item.label : undefined}
        >
          <ActiveBar show={isActive} />
          <span style={{ ...iconWrap, color: isActive ? C.textStrong : C.muted }}>
            <Icon name={item.icon} />
          </span>
          {expanded && <span style={{ flex: 1, ...labelStyle(isActive) }}>{item.label}</span>}
          {expanded && item.count != null && <Badge value={item.count} active={isActive} />}
        </Link>
      )
    }

    // ── 그룹 (확장 상태에서만 접이식) ──
    const isOpen = openGroups.has(item.label)
    const hasActiveChild = item.children.some((c) => c.path === currentPath)
    return (
      <div key={item.label}>
        <div
          onClick={() => expanded && toggleGroup(item.label)}
          style={{ ...rowStyle(false, expanded), cursor: expanded ? 'pointer' : 'default' }}
          className="si-nav-row"
          title={!expanded ? item.label : undefined}
        >
          {/* rail 상태에선 하위 활성 여부를 그룹 아이콘에 표시 */}
          <ActiveBar show={!expanded && hasActiveChild} />
          <span style={{ ...iconWrap, color: hasActiveChild ? C.textStrong : C.muted }}>
            <Icon name={item.icon} />
          </span>
          {expanded && (
            <span style={{ flex: 1, ...labelStyle(hasActiveChild) }}>{item.label}</span>
          )}
          {expanded && (
            <span
              style={{
                display: 'inline-flex',
                color: C.muted,
                transition: 'transform 0.18s ease',
                transform: isOpen ? 'none' : 'rotate(-90deg)',
              }}
            >
              <Icon name="chevron" size={13} />
            </span>
          )}
        </div>

        {expanded && isOpen && item.children.map((c) => {
          const isActive = currentPath === c.path
          return (
            <Link key={c.path} to={c.path} style={subRowStyle(isActive)} className="si-nav-row">
              <ActiveBar show={isActive} />
              <span style={{ flex: 1, ...labelStyle(isActive), fontSize: 13 }}>{c.label}</span>
              {c.count != null && <Badge value={c.count} active={isActive} />}
            </Link>
          )
        })}
      </div>
    )
  }

  return (
    <aside
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={() => setExpanded(false)}
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        height: '100vh',
        zIndex: 998,
        width: expanded ? SIDEBAR_WIDTH : RAIL_WIDTH,
        background: C.panelBg,
        borderRight: `1px solid ${C.panelBorder}`,
        display: 'flex',
        flexDirection: 'column',
        padding: expanded ? '16px 12px 12px' : '16px 8px 12px',
        boxSizing: 'border-box',
        overflow: 'hidden',
        transition: 'width 0.2s ease, padding 0.2s ease',
        boxShadow: expanded ? '6px 0 24px rgba(15, 23, 42, 0.18)' : 'none',
      }}
    >
      <style>{`
        .si-nav-row { position: relative; }
        .si-nav-row:hover { background: ${C.hoverBg} !important; }
        .si-scroll::-webkit-scrollbar { width: 6px; }
        .si-scroll::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.12); border-radius: 3px;
        }
        .si-scroll::-webkit-scrollbar-track { background: transparent; }
      `}</style>

      {/* ── 로고 (클릭 → 홈) ─────────────────────────────────── */}
      <Link
        to="/"
        className="si-nav-row"
        title={!expanded ? '홈' : undefined}
        style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: expanded ? '6px 6px' : '6px 0',
          justifyContent: expanded ? 'flex-start' : 'center',
          marginBottom: 12,
          borderRadius: 9,
          textDecoration: 'none',
          transition: 'background 0.15s',
        }}
      >
        <span
          style={{
            width: 30, height: 30, display: 'inline-flex',
            alignItems: 'center', justifyContent: 'center',
            flexShrink: 0, fontSize: 20, lineHeight: 1,
          }}
        >
          🚀
        </span>
        {expanded && (
          <span style={{ minWidth: 0 }}>
            <span
              style={{
                display: 'block', fontSize: 14, fontWeight: 700, color: C.textStrong,
                whiteSpace: 'nowrap', letterSpacing: '-0.01em',
              }}
            >
              Stock Management
            </span>
            <span style={{ display: 'block', fontSize: 11, color: C.muted, whiteSpace: 'nowrap' }}>
              재고관리 시스템
            </span>
          </span>
        )}
      </Link>

      {/* ── 네비게이션 ───────────────────────────────────────── */}
      <nav className="si-scroll" style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden' }}>
        {SECTIONS.map((section) => (
          <div key={section.label} style={{ marginBottom: expanded ? 16 : 10 }}>
            {expanded && (
              <div
                style={{
                  fontSize: 10.5, fontWeight: 600, color: C.sectionLabel,
                  letterSpacing: '0.04em', padding: '0 10px 7px', whiteSpace: 'nowrap',
                }}
              >
                {section.label}
              </div>
            )}
            {section.items.map(renderItem)}
          </div>
        ))}
      </nav>

      {/* ── 하단: 사용자 + 로그아웃 ──────────────────────────── */}
      <div style={{ borderTop: `1px solid ${C.panelBorder}`, paddingTop: 10, marginTop: 6 }}>
        <div
          style={{
            display: 'flex', alignItems: 'center', gap: 9,
            padding: expanded ? '4px 6px' : '4px 0',
            justifyContent: expanded ? 'flex-start' : 'center',
          }}
        >
          <span
            title={!expanded ? (displayName || '사용자') : undefined}
            style={{
              width: 30, height: 30, borderRadius: '50%', background: C.accent, color: '#fff',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 12, fontWeight: 600, flexShrink: 0,
            }}
          >
            {(displayName || '?').slice(0, 1).toUpperCase()}
          </span>
          {expanded && (
            <span
              style={{
                flex: 1, fontSize: 13, fontWeight: 500, color: C.textStrong,
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}
            >
              {displayName || '사용자'}
            </span>
          )}
          {expanded && (
            <button
              onClick={handleLogout}
              title="로그아웃"
              aria-label="로그아웃"
              className="si-nav-row"
              style={{
                border: 'none', background: 'transparent', cursor: 'pointer', color: C.muted,
                borderRadius: 8, padding: '6px', lineHeight: 0, display: 'inline-flex',
                flexShrink: 0,
              }}
            >
              <Icon name="logout" size={16} />
            </button>
          )}
        </div>
      </div>
    </aside>
  )
}

// ── 활성 좌측 인디케이터 (파란 막대) ───────────────────────────────
const ActiveBar: React.FC<{ show: boolean }> = ({ show }) =>
  show ? (
    <span
      style={{
        position: 'absolute', left: 0, top: '50%', transform: 'translateY(-50%)',
        width: 3, height: 17, borderRadius: 2, background: C.accent,
      }}
    />
  ) : null

// ── 카운트 배지 ────────────────────────────────────────────────────
const Badge: React.FC<{ value: number; active: boolean }> = ({ value, active }) => (
  <span
    style={{
      flexShrink: 0,
      fontSize: 11,
      fontWeight: 600,
      lineHeight: 1.4,
      padding: '1px 7px',
      borderRadius: 9999,
      background: active ? C.accent : C.badgeBg,
      color: active ? '#fff' : C.badgeText,
    }}
  >
    {value}
  </span>
)

// ── 스타일 헬퍼 ────────────────────────────────────────────────────
const iconWrap: React.CSSProperties = {
  width: 18,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
}

function labelStyle(active: boolean): React.CSSProperties {
  return {
    fontSize: 13,
    fontWeight: active ? 600 : 400,
    color: active ? C.textStrong : C.text,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  }
}

function rowStyle(active: boolean, expanded: boolean): React.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: expanded ? '8px 10px' : '8px 0',
    justifyContent: expanded ? 'flex-start' : 'center',
    borderRadius: 9,
    textDecoration: 'none',
    background: active ? C.activeBg : 'transparent',
    transition: 'background 0.15s',
    userSelect: 'none',
  }
}

function subRowStyle(active: boolean): React.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '7px 10px 7px 38px',
    borderRadius: 9,
    textDecoration: 'none',
    background: active ? C.activeBg : 'transparent',
    transition: 'background 0.15s',
    userSelect: 'none',
  }
}

export default Sidebar
