// ═══════════════════════════════════════════════════════════════════
// SalesDetailPanel — 판매데이터 상세 창 (오른쪽에서 열린다)
//   목록의 한 줄(상품 또는 옵션)을 목록과 같은 기간 · 판매방식으로 풀어 보여 준다.
//     · 기간 합계 4칸 — 총 판매수 · 취소 · 판매량 · 매출
//     · 막대그래프(총 판매수) + 같은 값의 표 — 일 · 주 · 월로 묶어 본다
//     · 상품이면 옵션별 판매 표 — 판매방식별로 묶고 옵션 이름 순. 옵션을 누르면 그 옵션만 본다
//       ([‹ 상품 전체] 로 돌아온다)
//     · 머리: 미니 사진(올리면 크게) · 등록상품명(누르면 쿠팡 상품 페이지) · 별점 — useSalesProductMeta
//   조회는 useSalesDetail, 묶는 규칙은 services/salesDataRules.ts.
// ═══════════════════════════════════════════════════════════════════

import React, { useEffect, useMemo, useState } from 'react'
import SalesBarChart from './SalesBarChart'
import SalesProductThumb from './SalesProductThumb'
import { useSalesProductMeta } from './useSalesProductMeta'
import { compareOptionNames } from '../coupang/optionSort'
import { useSalesDetail, type SalesDetailTarget } from './useSalesDetail'
import {
  BUCKET_UNITS, CHANNEL_LABELS, bucketLabel, bucketSeries, coupangProductUrl, dayCountBetween, defaultBucketUnit,
  formatCancelRate, formatNumber, groupOptionsByChannel, isUnitAllowed, optionLabelOf, productNameOf, sumSeries,
} from '../../services/salesDataRules'
import type {
  SalesBucketUnit, SalesChannelFilter, SalesGroup, SalesRow,
} from '../../types/salesData'

interface SalesDetailPanelProps {
  /** 목록에서 누른 줄 */
  row: SalesRow
  /** 그 줄이 상품인지 옵션인지 (목록의 묶는 기준) */
  group: SalesGroup
  from: string
  to: string
  channel: SalesChannelFilter
  onClose: () => void
}

const SalesDetailPanel: React.FC<SalesDetailPanelProps> = ({ row, group, from, to, channel, onClose }) => {
  // ── 상품 안에서 고른 옵션 (null = 목록에서 누른 줄 그대로) ──
  //    다른 줄을 누르면 부모가 key 로 이 창을 새로 만들어 처음 상태로 돌아간다
  const [focusOption, setFocusOption] = useState<SalesRow | null>(null)

  const shown = focusOption ?? row
  const shownGroup: SalesGroup = focusOption ? 'option' : group

  const target: SalesDetailTarget = { group: shownGroup, id: shown.key, from, to, channel }
  const { data, isLoading, error } = useSalesDetail(target)

  // ── 묶는 단위 — 대상 · 기간이 바뀌면 다시 자동으로 고른다 ──
  const [pickedUnit, setPickedUnit] = useState<SalesBucketUnit | null>(null)
  useEffect(() => setPickedUnit(null), [shown.key, from, to])

  const series = data?.series
  const unit = useMemo<SalesBucketUnit>(() => {
    if (!series) return 'day'
    return pickedUnit && isUnitAllowed(series, pickedUnit) ? pickedUnit : defaultBucketUnit(series)
  }, [series, pickedUnit])
  const buckets = useMemo(() => (series ? bucketSeries(series, unit) : []), [series, unit])
  const totals = useMemo(() => (series ? sumSeries(series) : null), [series])

  // ── Esc 로 닫기 ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const rangeDays = dayCountBetween(from, to)
  const missingDays = series ? Math.max(0, rangeDays - series.length) : 0
  const optionLabel = shownGroup === 'option' ? optionLabelOf(shown) : ''
  const options = focusOption ? null : data?.options ?? null
  // 판매방식별 묶음 — 묶음 안은 상품관리와 같은 옵션 순서 (색상끼리 · S → M → L)
  const optionGroups = useMemo(
    () => (options ? groupOptionsByChannel(options.rows, compareOptionNames) : []),
    [options],
  )

  // ── 이미지 · 쿠팡 링크 · 별점 (등록상품 ID 로 상품관리 · 사입관리에서) ──
  const meta = useSalesProductMeta(shown.seller_product_id)
  const isOptionShown = shownGroup === 'option'
  const imageUrl = (isOptionShown ? meta?.imageByOption.get(shown.key) : null) ?? meta?.imageUrl ?? null
  const exposedProductId =
    (isOptionShown ? meta?.exposedByOption.get(shown.key) : null) ?? meta?.exposedProductId ?? null
  const productName = productNameOf(shown)
  const rating = meta?.rating ?? null

  return (
    <>
      <div className="sd-overlay" onClick={onClose} />
      <aside className="sd-panel" role="dialog" aria-label="날짜별 판매">
        {/* ── 머리 ─────────────────────────────────────── */}
        <div className="sd-panel-header">
          <span className="sd-panel-title">날짜별 판매</span>
          <button type="button" className="sd-panel-close" onClick={onClose} aria-label="닫기">✕</button>
        </div>

        <div className="sd-panel-body">
          {/* ── 대상 ───────────────────────────────────── */}
          {focusOption && (
            <button type="button" className="sd-back-btn" onClick={() => setFocusOption(null)}>
              ‹ 상품 전체
            </button>
          )}
          <div className="sd-target">
            <SalesProductThumb imageUrl={imageUrl} alt={productName} />
            <div className="sd-target-text">
              <div className="sd-target-name">
                {exposedProductId ? (
                  <a
                    className="sd-target-link"
                    href={coupangProductUrl(exposedProductId, isOptionShown ? shown.key : null)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="쿠팡 상품 페이지를 새 탭으로 열기"
                  >
                    {productName}
                  </a>
                ) : productName}
                {rating && (
                  <span
                    className="sd-rating"
                    title={`쿠팡 별점 ${rating.rating.toFixed(1)}`
                      + (rating.reviewCount > 0 ? ` · 리뷰 ${formatNumber(rating.reviewCount)}개` : '')}
                  >
                    ⭐ <strong>{rating.rating.toFixed(1)}</strong>
                    {rating.reviewCount > 0 && <> ({formatNumber(rating.reviewCount)})</>}
                  </span>
                )}
              </div>
              {shown.seller_product_name && <div className="sd-target-display">노출상품명 {shown.item_name}</div>}
              {optionLabel && <div className="sd-target-option">{optionLabel}</div>}
              <div className="sd-target-meta">
                <span>등록상품 ID {shown.seller_product_id}</span>
                {isOptionShown && <span>옵션 ID {shown.key}</span>}
                <span>{CHANNEL_LABELS[shown.channel]}</span>
                <span>{from} ~ {to} ({formatNumber(rangeDays)}일)</span>
              </div>
            </div>
          </div>

          {error && <div className="sd-error-banner">{error}</div>}
          {isLoading && !data && <div className="purchase-loading">날짜별 판매를 불러오는 중...</div>}

          {totals && series && (
            <div className={isLoading ? 'sd-refreshing' : undefined}>
              {/* ── 기간 합계 ─────────────────────────── */}
              <div className="sd-tiles">
                <div className="sd-tile">
                  <span className="sd-tile-label">총 판매수</span>
                  <span className="sd-tile-value">{formatNumber(totals.gross_qty)}</span>
                </div>
                <div className="sd-tile">
                  <span className="sd-tile-label">취소</span>
                  <span className="sd-tile-value">{formatNumber(totals.cancel_qty)}</span>
                  <span className="sd-tile-sub">취소율 {formatCancelRate(totals.gross_qty, totals.cancel_qty)}</span>
                </div>
                <div className="sd-tile">
                  <span className="sd-tile-label">판매량</span>
                  <span className="sd-tile-value">{formatNumber(totals.net_qty)}</span>
                </div>
                <div className="sd-tile">
                  <span className="sd-tile-label">매출</span>
                  <span className="sd-tile-value">{formatNumber(totals.net_revenue)}</span>
                  <span className="sd-tile-sub">원</span>
                </div>
              </div>

              {missingDays > 0 && (
                <div className="sd-notice">
                  이 기간 중 {formatNumber(missingDays)}일은 아직 받은 자료가 없어 빠져 있습니다.
                </div>
              )}

              {/* ── 그래프 ───────────────────────────── */}
              <div className="sd-section-head">
                <span className="sd-section-title">총 판매수</span>
                <div className="sd-unit-toggle" role="group" aria-label="묶는 단위">
                  {BUCKET_UNITS.map(u => {
                    const allowed = isUnitAllowed(series, u.unit)
                    return (
                      <button
                        key={u.unit}
                        type="button"
                        className={`purchase-filter-btn${unit === u.unit ? ' active' : ''}`}
                        disabled={!allowed}
                        title={allowed ? undefined : '기간이 길어 이 단위로는 그릴 수 없습니다'}
                        onClick={() => setPickedUnit(u.unit)}
                      >
                        {u.label}
                      </button>
                    )
                  })}
                </div>
              </div>
              {totals.gross_qty === 0 && totals.cancel_qty === 0 ? (
                <div className="sd-empty">이 기간에는 판매 · 취소가 없습니다.</div>
              ) : (
                <SalesBarChart buckets={buckets} unit={unit} />
              )}

              {/* ── 같은 값의 표 ─────────────────────── */}
              <table className="sd-mini-table">
                <thead>
                  <tr>
                    <th className="sd-mini-text">기간</th>
                    <th>총 판매수</th>
                    <th>취소</th>
                    <th>취소율</th>
                    <th>판매량</th>
                    <th>매출</th>
                    <th>조회</th>
                  </tr>
                </thead>
                <tbody>
                  {buckets.map(bucket => (
                    <tr key={bucket.start}>
                      <td className="sd-mini-text">{bucketLabel(bucket, unit)}</td>
                      <td>{formatNumber(bucket.gross_qty)}</td>
                      <td>{formatNumber(bucket.cancel_qty)}</td>
                      <td>{formatCancelRate(bucket.gross_qty, bucket.cancel_qty)}</td>
                      <td>{formatNumber(bucket.net_qty)}</td>
                      <td>{formatNumber(bucket.net_revenue)}</td>
                      <td>{formatNumber(bucket.view_count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* ── 옵션별 판매 (상품일 때) ───────────── */}
              {options && (
                <>
                  <div className="sd-section-head">
                    <span className="sd-section-title">
                      옵션별 판매 <span className="sd-section-count">{formatNumber(options.total)}개</span>
                    </span>
                  </div>
                  {options.total > options.rows.length && (
                    <div className="sd-notice">
                      옵션이 많아 판매가 많은 {formatNumber(options.rows.length)}개만 보입니다.
                    </div>
                  )}
                  <table className="sd-mini-table sd-option-table">
                    <thead>
                      <tr>
                        <th className="sd-mini-text">옵션</th>
                        <th>총 판매수</th>
                        <th>취소</th>
                        <th>판매량</th>
                        <th>매출</th>
                      </tr>
                    </thead>
                    {/* 판매방식마다 한 묶음 — 머리 줄에 그 방식의 합 */}
                    {optionGroups.map(group => (
                      <tbody key={group.channel}>
                        <tr className={`sd-option-group sd-option-group-${group.channel.toLowerCase()}`}>
                          <td className="sd-mini-text">
                            {CHANNEL_LABELS[group.channel]}
                            <span className="sd-option-group-count">{formatNumber(group.rows.length)}개</span>
                          </td>
                          <td>{formatNumber(group.totals.gross_qty)}</td>
                          <td>{formatNumber(group.totals.cancel_qty)}</td>
                          <td>{formatNumber(group.totals.net_qty)}</td>
                          <td>{formatNumber(group.totals.net_revenue)}</td>
                        </tr>
                        {group.rows.map(option => (
                          <tr
                            key={option.key}
                            className="sd-option-row"
                            onClick={() => setFocusOption(option)}
                            title="눌러서 이 옵션만 보기"
                          >
                            <td className="sd-mini-text">{optionLabelOf(option) || option.key}</td>
                            <td>{formatNumber(option.gross_qty)}</td>
                            <td>{formatNumber(option.cancel_qty)}</td>
                            <td>{formatNumber(option.net_qty)}</td>
                            <td>{formatNumber(option.net_revenue)}</td>
                          </tr>
                        ))}
                      </tbody>
                    ))}
                  </table>
                </>
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  )
}

export default SalesDetailPanel
