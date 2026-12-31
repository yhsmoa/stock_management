// ═══════════════════════════════════════════════════════════════════
// SalesBarChart — 기간별 총 판매수 막대그래프 (상세 창)
//   - 값 하나(총 판매수)만 그린다. 취소 · 판매량 · 매출은 막대에 올렸을 때의 말풍선과
//     아래 표(SalesDetailPanel)가 보여 준다.
//   - 막대: 최대 24px · 위쪽만 둥글게 · 바닥에서 자란다. 눈금선은 옅은 실선.
//   - 마우스는 막대가 아니라 칸 전체(세로 띠)가 받는다 — 낮은 막대도 쉽게 고른다.
//   그림 좌표는 고정 크기(viewBox)이고 화면 폭에 맞춰 늘어난다.
// ═══════════════════════════════════════════════════════════════════

import React, { useMemo, useState } from 'react'
import { bucketLabel, formatNumber } from '../../services/salesDataRules'
import type { SalesBucket, SalesBucketUnit } from '../../types/salesData'

// ── 그림 크기 (viewBox 좌표) ──────────────────────────────────────
const VIEW_WIDTH = 560
const VIEW_HEIGHT = 210
const MARGIN = { top: 12, right: 10, bottom: 24, left: 40 }
const PLOT_WIDTH = VIEW_WIDTH - MARGIN.left - MARGIN.right
const PLOT_HEIGHT = VIEW_HEIGHT - MARGIN.top - MARGIN.bottom

// ── 막대 ──────────────────────────────────────────────────────────
const BAR_MAX_WIDTH = 24
const BAR_GAP = 2
const BAR_RADIUS = 4

/** 가로축 이름을 이 개수까지만 적는다 (넘으면 건너뛰며 적는다) */
const MAX_X_LABELS = 8
/** 세로축 눈금 칸 수의 목표 */
const Y_TICK_TARGET = 4

// ── 세로축 눈금 — 1 · 2 · 5 × 10ⁿ 간격 ────────────────────────────
function yTicksOf(maxValue: number): number[] {
  if (maxValue <= 0) return [0]
  const rough = maxValue / Y_TICK_TARGET
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const step = Math.max(1, [1, 2, 5, 10].map(m => m * magnitude).find(s => s >= rough) ?? 10 * magnitude)
  const ticks: number[] = []
  for (let value = 0; value < maxValue + step; value += step) ticks.push(value)
  return ticks
}

/** 가로축에 적는 짧은 이름 — 일 · 주는 '11-30', 월은 '26-11' */
const xLabelOf = (bucket: SalesBucket, unit: SalesBucketUnit): string =>
  unit === 'month' ? bucket.start.slice(2, 7) : bucket.start.slice(5)

/** 위쪽만 둥근 막대 (바닥은 각지게) */
function barPath(x: number, y: number, width: number, height: number): string {
  const r = Math.min(BAR_RADIUS, width / 2, height)
  const bottom = y + height
  return [
    `M${x},${bottom}`,
    `V${y + r}`,
    `Q${x},${y} ${x + r},${y}`,
    `H${x + width - r}`,
    `Q${x + width},${y} ${x + width},${y + r}`,
    `V${bottom}`,
    'Z',
  ].join(' ')
}

interface SalesBarChartProps {
  buckets: SalesBucket[]
  unit: SalesBucketUnit
}

const SalesBarChart: React.FC<SalesBarChartProps> = ({ buckets, unit }) => {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)

  const { ticks, yMax, slot, barWidth, labelStep } = useMemo(() => {
    const maxValue = buckets.reduce((max, b) => Math.max(max, b.gross_qty), 0)
    const tickList = yTicksOf(maxValue)
    const slotWidth = buckets.length > 0 ? PLOT_WIDTH / buckets.length : PLOT_WIDTH
    return {
      ticks: tickList,
      yMax: tickList[tickList.length - 1] || 1,
      slot: slotWidth,
      barWidth: Math.max(1, Math.min(BAR_MAX_WIDTH, slotWidth - BAR_GAP)),
      labelStep: Math.max(1, Math.ceil(buckets.length / MAX_X_LABELS)),
    }
  }, [buckets])

  const yOf = (value: number) => MARGIN.top + PLOT_HEIGHT - (value / yMax) * PLOT_HEIGHT
  const baseline = MARGIN.top + PLOT_HEIGHT

  const hovered = hoverIndex != null ? buckets[hoverIndex] : null
  // 말풍선 위치 — 그림 좌표를 % 로 바꿔 화면 폭과 무관하게 맞춘다
  const hoverCenter = hoverIndex != null ? MARGIN.left + slot * (hoverIndex + 0.5) : 0
  const flipLeft = hoverCenter > VIEW_WIDTH * 0.6

  return (
    <div className="sd-chart">
      <svg
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        role="img"
        aria-label="기간별 총 판매수 막대그래프 — 같은 값이 아래 표에 있습니다"
        onMouseLeave={() => setHoverIndex(null)}
      >
        {/* ── 눈금선 · 세로축 값 ── */}
        {ticks.map(tick => (
          <g key={tick}>
            <line
              className={tick === 0 ? 'sd-chart-baseline' : 'sd-chart-grid'}
              x1={MARGIN.left} x2={VIEW_WIDTH - MARGIN.right} y1={yOf(tick)} y2={yOf(tick)}
            />
            <text className="sd-chart-tick" x={MARGIN.left - 6} y={yOf(tick)} textAnchor="end" dominantBaseline="middle">
              {formatNumber(tick)}
            </text>
          </g>
        ))}

        {/* ── 막대 ── */}
        {buckets.map((bucket, index) => {
          if (bucket.gross_qty <= 0) return null
          const x = MARGIN.left + slot * index + (slot - barWidth) / 2
          const y = yOf(bucket.gross_qty)
          return (
            <path
              key={bucket.start}
              className={`sd-chart-bar${index === hoverIndex ? ' hover' : ''}`}
              d={barPath(x, y, barWidth, baseline - y)}
            />
          )
        })}

        {/* ── 가로축 이름 (건너뛰며) ── */}
        {buckets.map((bucket, index) =>
          index % labelStep === 0 ? (
            <text
              key={bucket.start}
              className="sd-chart-tick"
              x={MARGIN.left + slot * (index + 0.5)}
              y={baseline + 15}
              textAnchor="middle"
            >
              {xLabelOf(bucket, unit)}
            </text>
          ) : null,
        )}

        {/* ── 마우스를 받는 띠 (칸 전체 높이) ── */}
        {buckets.map((bucket, index) => (
          <rect
            key={bucket.start}
            x={MARGIN.left + slot * index}
            y={MARGIN.top}
            width={slot}
            height={PLOT_HEIGHT}
            fill="transparent"
            onMouseEnter={() => setHoverIndex(index)}
          />
        ))}
      </svg>

      {/* ── 말풍선 — 값이 먼저, 이름은 뒤 ── */}
      {hovered && (
        <div
          className="sd-chart-tip"
          role="tooltip"
          style={{
            left: `${(hoverCenter / VIEW_WIDTH) * 100}%`,
            top: `${(Math.max(MARGIN.top, yOf(hovered.gross_qty) - 8) / VIEW_HEIGHT) * 100}%`,
            transform: flipLeft ? 'translate(calc(-100% - 10px), 0)' : 'translate(10px, 0)',
          }}
        >
          <div className="sd-chart-tip-title">
            {bucketLabel(hovered, unit)}
            {hovered.days > 1 ? ` · ${hovered.days}일` : ''}
          </div>
          <div className="sd-chart-tip-main">
            <strong>{formatNumber(hovered.gross_qty)}</strong> 총 판매수
          </div>
          <div className="sd-chart-tip-row"><strong>{formatNumber(hovered.cancel_qty)}</strong> 취소</div>
          <div className="sd-chart-tip-row"><strong>{formatNumber(hovered.net_qty)}</strong> 판매량</div>
          <div className="sd-chart-tip-row"><strong>{formatNumber(hovered.net_revenue)}</strong> 매출(원)</div>
        </div>
      )}
    </div>
  )
}

export default SalesBarChart
