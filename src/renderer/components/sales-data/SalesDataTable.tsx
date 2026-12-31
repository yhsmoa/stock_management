// ═══════════════════════════════════════════════════════════════════
// SalesDataTable — 판매데이터 목록 표 (purchase-table 모양)
//   - 표시 전용: 정렬 · 페이지 · 선택은 useSalesData 가 가진다 (정렬은 DB 가 한다)
//   - 숫자 열 머리글을 누르면 그 열로 정렬, 줄을 누르면 상세 창
//   - 상품별 / 옵션별에 따라 앞쪽 열만 달라진다 (숫자 열은 같다)
// ═══════════════════════════════════════════════════════════════════

import React from 'react'
import {
  CHANNEL_LABELS, formatCancelRate, formatNumber, optionLabelOf, productNameOf,
} from '../../services/salesDataRules'
import type { SalesGroup, SalesRow, SalesSortDir, SalesSortKey } from '../../types/salesData'

// ── 숫자 열 ───────────────────────────────────────────────────────
interface MetricColumn {
  /** 정렬 키 — 없으면 정렬할 수 없는 열 (계산 값) */
  sortKey?: SalesSortKey
  id: string
  label: string
  width: string
  title: string
  text: (row: SalesRow) => string
}

const METRIC_COLUMNS: MetricColumn[] = [
  {
    id: 'gross_qty', sortKey: 'gross_qty', label: '총 판매수', width: '84px',
    title: '기간 안에 팔린 수량 (취소를 빼기 전)',
    text: row => formatNumber(row.gross_qty),
  },
  {
    id: 'cancel_qty', sortKey: 'cancel_qty', label: '취소', width: '70px',
    title: '기간 안에 취소된 수량 (취소한 날 기준)',
    text: row => formatNumber(row.cancel_qty),
  },
  {
    id: 'cancel_rate', label: '취소율', width: '64px',
    title: '취소 ÷ 총 판매수',
    text: row => formatCancelRate(row.gross_qty, row.cancel_qty),
  },
  {
    id: 'net_qty', sortKey: 'net_qty', label: '판매량', width: '76px',
    title: '총 판매수 − 취소 (쿠팡 화면의 판매량)',
    text: row => formatNumber(row.net_qty),
  },
  {
    id: 'net_revenue', sortKey: 'net_revenue', label: '매출', width: '112px',
    title: '취소 금액을 뺀 매출 (원)',
    text: row => formatNumber(row.net_revenue),
  },
  {
    id: 'visitors', sortKey: 'visitors', label: '방문자', width: '78px',
    title: '옵션 · 날짜별 방문자를 더한 값 (판매 · 취소가 있던 날만)',
    text: row => formatNumber(row.visitors),
  },
  {
    id: 'view_count', sortKey: 'view_count', label: '조회', width: '78px',
    title: '옵션 · 날짜별 조회수를 더한 값 (판매 · 취소가 있던 날만)',
    text: row => formatNumber(row.view_count),
  },
  {
    id: 'cart_count', sortKey: 'cart_count', label: '장바구니', width: '74px',
    title: '옵션 · 날짜별 장바구니 담기를 더한 값 (판매 · 취소가 있던 날만)',
    text: row => formatNumber(row.cart_count),
  },
]

// ── 앞쪽 열 (묶는 기준에 따라) ────────────────────────────────────
const ID_LABELS: Record<SalesGroup, string> = { product: '등록상품 ID', option: '옵션 ID' }

interface SalesDataTableProps {
  rows: SalesRow[]
  group: SalesGroup
  sort: SalesSortKey
  sortDir: SalesSortDir
  /** 첫 줄의 순번 (1부터) */
  firstRowNumber: number
  /** 상세 창에 띄운 줄의 key */
  selectedKey: string | null
  onSort: (key: SalesSortKey) => void
  onOpen: (row: SalesRow) => void
}

const SalesDataTable: React.FC<SalesDataTableProps> = ({
  rows, group, sort, sortDir, firstRowNumber, selectedKey, onSort, onOpen,
}) => {
  const isOption = group === 'option'
  const columnCount = (isOption ? 5 : 4) + METRIC_COLUMNS.length

  return (
    <div className="purchase-table-wrapper">
      <table className="purchase-table sd-table">
        {/* ── colgroup — 상품명 열만 폭을 비워 남는 폭을 갖는다 ── */}
        <colgroup>
          <col style={{ width: '46px' }} />
          <col />
          {isOption && <col style={{ width: '170px' }} />}
          <col style={{ width: '112px' }} />
          <col style={{ width: '96px' }} />
          {METRIC_COLUMNS.map(c => <col key={c.id} style={{ width: c.width }} />)}
        </colgroup>

        {/* ── thead ─────────────────────────────────────── */}
        <thead>
          <tr>
            <th>순번</th>
            <th className="col-product" title="상품관리 · 사입관리의 등록상품명 (찾지 못한 상품은 노출상품명)">등록상품명</th>
            {isOption && <th className="col-product">옵션</th>}
            <th>{ID_LABELS[group]}</th>
            <th>판매방식</th>
            {METRIC_COLUMNS.map(c => {
              const isSorted = c.sortKey != null && c.sortKey === sort
              return (
                <th
                  key={c.id}
                  className="sd-num"
                  title={c.title}
                  aria-sort={isSorted ? (sortDir === 'desc' ? 'descending' : 'ascending') : undefined}
                >
                  {c.sortKey ? (
                    <button
                      type="button"
                      className={`sd-sort-btn${isSorted ? ' active' : ''}`}
                      onClick={() => onSort(c.sortKey as SalesSortKey)}
                    >
                      {c.label}
                      <span className="sd-sort-mark" aria-hidden="true">
                        {isSorted ? (sortDir === 'desc' ? '▼' : '▲') : ''}
                      </span>
                    </button>
                  ) : c.label}
                </th>
              )
            })}
          </tr>
        </thead>

        {/* ── tbody ─────────────────────────────────────── */}
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columnCount} className="purchase-table-empty">
                이 조건에 맞는 판매가 없습니다
              </td>
            </tr>
          ) : (
            rows.map((row, index) => {
              const optionLabel = isOption ? optionLabelOf(row) : ''
              return (
                <tr
                  key={row.key}
                  className={`sd-row${row.key === selectedKey ? ' sd-row-selected' : ''}`}
                  onClick={() => onOpen(row)}
                  title="눌러서 날짜별 판매 보기"
                >
                  <td className="sd-rank">{firstRowNumber + index}</td>
                  <td
                    className="col-product"
                    title={row.seller_product_name
                      ? `등록상품명: ${row.seller_product_name}\n노출상품명: ${row.item_name}`
                      : `노출상품명: ${row.item_name}\n(등록상품명을 찾지 못했습니다)`}
                  >
                    {!row.seller_product_name && <span className="sd-display-mark">노출명</span>}
                    {productNameOf(row)}
                    {!isOption && row.option_count > 1 && (
                      <span className="sd-option-count">옵션 {row.option_count}</span>
                    )}
                  </td>
                  {isOption && <td className="col-product" title={optionLabel}>{optionLabel}</td>}
                  <td className="sd-id">{row.key}</td>
                  <td>{CHANNEL_LABELS[row.channel]}</td>
                  {METRIC_COLUMNS.map(c => (
                    <td key={c.id} className={`sd-num${c.sortKey === sort ? ' sd-num-sorted' : ''}`}>
                      {c.text(row)}
                    </td>
                  ))}
                </tr>
              )
            })
          )}
        </tbody>
      </table>
    </div>
  )
}

export default SalesDataTable
