// ═══════════════════════════════════════════════════════════════════
// 판매데이터 (/sales-data) — 쿠팡관리 › 판매데이터
//   쿠팡 윙 '상품별 판매' 를 하루씩 받아 쌓아 둔 자료(si_coupang_sales_*)를 기간 · 검색어로 본다.
//   - 화면 틀은 쿠팡관리 하위 화면과 같은 purchase-* 스타일 (PurchaseManagement.css),
//     여기에만 필요한 규칙은 SalesData.css (.sd-)
//   - 상태 · 조회는 useSalesData, 표는 SalesDataTable, 줄을 누르면 SalesDetailPanel
//   조회만 한다 — 자료는 scripts/coupang-daily-sales/ 로 넣는다.
// ═══════════════════════════════════════════════════════════════════

import React from 'react'
import './PurchaseManagement.css'
import './SalesData.css'
import SalesDataTable from '../components/sales-data/SalesDataTable'
import SalesDetailPanel from '../components/sales-data/SalesDetailPanel'
import { useSalesData } from './useSalesData'
import { SALES_RANGE_PRESETS, formatCancelRate, formatNumber } from '../services/salesDataRules'
import type { SalesChannelFilter, SalesGroup } from '../types/salesData'

// ── 툴바 선택지 ───────────────────────────────────────────────────
const GROUP_OPTIONS: { value: SalesGroup; label: string; title: string }[] = [
  { value: 'product', label: '상품별', title: '등록상품 단위로 옵션을 모두 더해서 본다' },
  { value: 'option',  label: '옵션별', title: '옵션 하나하나를 따로 본다' },
]

const CHANNEL_OPTIONS: { value: SalesChannelFilter; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'RG',  label: '로켓그로스' },
  { value: 'MP',  label: '판매자배송' },
]

const GROUP_UNIT_LABELS: Record<SalesGroup, string> = { product: '상품', option: '옵션' }

const SalesData: React.FC = () => {
  const sd = useSalesData()
  // query = 고른 조건(버튼 표시) · shownQuery = 지금 보이는 결과를 낸 조건(표 · 합계 · 상세 창)
  const { query, result, shownQuery, coverage } = sd

  const onEnterSearch = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) sd.search()
  }

  return (
    <div className="purchase-container sd-page">
      {/* ── 상단: 타이틀 · 받은 기간 | 새로고침 ─────────────── */}
      <div className="purchase-top-actions">
        <div className="purchase-toolbar-left">
          <h1 className="purchase-title">판매데이터</h1>
          {coverage && (
            <span className="sd-coverage" title="쿠팡 윙 '상품별 판매' 를 하루씩 받아 둔 기간">
              받은 기간 {coverage.firstDate} ~ {coverage.lastDate} · {formatNumber(coverage.days)}일
            </span>
          )}
        </div>
        <div className="purchase-toolbar-right">
          <button className="purchase-btn" onClick={sd.reload} disabled={sd.isLoading || sd.coverageState === 'loading'}>
            새로고침
          </button>
        </div>
      </div>

      {sd.error && <div className="sd-error-banner">{sd.error}</div>}

      {sd.coverageState === 'loading' && <div className="purchase-loading">받은 기간을 확인하는 중...</div>}
      {sd.coverageState === 'empty' && (
        <div className="purchase-loading">이 계정에는 아직 받은 판매 자료가 없습니다.</div>
      )}

      {query && (
        <>
          {/* ── 검색: 상품명 · 옵션명 · ID ─────────────────── */}
          <div className="purchase-search-row">
            <div className="purchase-search-bar">
              <input
                className="purchase-search-input"
                type="text"
                placeholder="등록상품명 · 노출상품명 · 옵션(여러 낱말은 띄어서) 또는 옵션 ID · 등록상품 ID 로 검색 (Enter)"
                value={sd.searchInput}
                onChange={e => sd.setSearchInput(e.target.value)}
                onKeyDown={onEnterSearch}
              />
            </div>
            <button className="purchase-btn" onClick={sd.search} disabled={sd.isLoading}>검색</button>
            {query.search && (
              <button className="purchase-btn" onClick={sd.clearSearch} disabled={sd.isLoading}>검색 지우기</button>
            )}
          </div>

          <div className="purchase-table-area">
            {/* ── 툴바: 기간 · 묶는 기준 · 판매방식 ─────────── */}
            <div className="purchase-table-toolbar sd-toolbar">
              <div className="purchase-toolbar-left sd-toolbar-group">
                <input
                  className="sd-date-input"
                  type="date"
                  aria-label="시작일"
                  value={sd.rangeInput.from}
                  onChange={e => sd.setRangeDate('from', e.target.value)}
                />
                <span className="sd-date-sep">~</span>
                <input
                  className="sd-date-input"
                  type="date"
                  aria-label="종료일"
                  value={sd.rangeInput.to}
                  onChange={e => sd.setRangeDate('to', e.target.value)}
                />
                {SALES_RANGE_PRESETS.map(preset => (
                  <button
                    key={preset.key}
                    className={`purchase-filter-btn${sd.activePresetKey === preset.key ? ' active' : ''}`}
                    onClick={() => sd.applyPreset(preset)}
                    title={preset.days == null
                      ? '받은 기간 전체'
                      : `마지막으로 받은 날(${coverage?.lastDate ?? ''})까지 ${preset.days}일`}
                  >
                    {preset.label}
                  </button>
                ))}

                <span className="purchase-separator">|</span>
                {GROUP_OPTIONS.map(option => (
                  <button
                    key={option.value}
                    className={`purchase-filter-btn${query.group === option.value ? ' active' : ''}`}
                    onClick={() => sd.setGroup(option.value)}
                    title={option.title}
                  >
                    {option.label}
                  </button>
                ))}

                <span className="purchase-separator">|</span>
                {CHANNEL_OPTIONS.map(option => (
                  <button
                    key={option.value}
                    className={`purchase-filter-btn${query.channel === option.value ? ' active' : ''}`}
                    onClick={() => sd.setChannel(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            {sd.rangeError && <div className="sd-notice">{sd.rangeError}</div>}

            {/* ── 조건에 맞는 전체의 합 ───────────────────── */}
            {result && shownQuery && (
              <div className={`sd-summary${sd.isLoading ? ' sd-refreshing' : ''}`}>
                <span className="sd-summary-item">
                  {GROUP_UNIT_LABELS[shownQuery.group]} <strong>{formatNumber(result.total)}</strong>개
                  {shownQuery.group === 'product' && <> (옵션 {formatNumber(result.totals.option_count)}개)</>}
                </span>
                <span className="sd-summary-item">총 판매수 <strong>{formatNumber(result.totals.gross_qty)}</strong></span>
                <span className="sd-summary-item">
                  취소 <strong>{formatNumber(result.totals.cancel_qty)}</strong>
                  {' '}({formatCancelRate(result.totals.gross_qty, result.totals.cancel_qty)})
                </span>
                <span className="sd-summary-item">판매량 <strong>{formatNumber(result.totals.net_qty)}</strong></span>
                <span className="sd-summary-item">매출 <strong>{formatNumber(result.totals.net_revenue)}</strong>원</span>
                {sd.missingDays > 0 && (
                  <span className="sd-summary-warn">
                    이 기간 중 {formatNumber(sd.missingDays)}일은 아직 받은 자료가 없습니다
                  </span>
                )}
              </div>
            )}

            {/* ── 표 · 페이지 ─────────────────────────────── */}
            <div className="purchase-table-section">
              {!result || !shownQuery ? (
                <div className="purchase-loading">
                  {sd.isLoading ? '데이터를 불러오는 중...' : '데이터를 불러오지 못했습니다.'}
                </div>
              ) : (
                <>
                  <div className={`sd-table-holder${sd.isLoading ? ' sd-refreshing' : ''}`}>
                    <SalesDataTable
                      rows={result.rows}
                      group={shownQuery.group}
                      sort={shownQuery.sort}
                      sortDir={shownQuery.sortDir}
                      firstRowNumber={sd.firstRowNumber}
                      selectedKey={sd.selected?.key ?? null}
                      onSort={sd.toggleSort}
                      onOpen={sd.openDetail}
                    />
                  </div>
                  {sd.totalPages > 1 && (
                    <div className="purchase-pagination">
                      <div className="purchase-pagination-controls">
                        <button
                          className="purchase-pagination-btn"
                          disabled={sd.currentPage === 1}
                          onClick={() => sd.goToPage(sd.currentPage - 1)}
                        >
                          이전
                        </button>
                        {sd.pageNumbers.map((p, i) =>
                          p === 'ellipsis' ? (
                            <span key={`e-${i}`} className="purchase-pagination-ellipsis">…</span>
                          ) : (
                            <button
                              key={p}
                              className={`purchase-pagination-btn${sd.currentPage === p ? ' active' : ''}`}
                              onClick={() => sd.goToPage(p)}
                            >
                              {p}
                            </button>
                          ),
                        )}
                        <button
                          className="purchase-pagination-btn"
                          disabled={sd.currentPage === sd.totalPages}
                          onClick={() => sd.goToPage(sd.currentPage + 1)}
                        >
                          다음
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {sd.selected && shownQuery && (
            <SalesDetailPanel
              key={`${shownQuery.group}:${sd.selected.key}`}
              row={sd.selected}
              group={shownQuery.group}
              from={shownQuery.from}
              to={shownQuery.to}
              channel={shownQuery.channel}
              onClose={sd.closeDetail}
            />
          )}
        </>
      )}
    </div>
  )
}

export default SalesData
