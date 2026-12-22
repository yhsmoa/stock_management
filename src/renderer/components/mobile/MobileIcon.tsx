/* ================================================================
   모바일 화면 라인 아이콘 (stroke = currentColor)
   ================================================================ */

import React from 'react'

const PATHS = {
  box: ['M21 8l-9-5-9 5 9 5 9-5z', 'M3 8v8l9 5 9-5V8', 'M12 13v8'],
  check: ['M5 12l5 5L20 7'],
  arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
  chevronLeft: ['M15 6l-6 6 6 6'],
  chevronRight: ['M9 6l6 6-6 6'],
  refresh: ['M20 12a8 8 0 1 1-2.3-5.7', 'M20 4v5h-5'],
  home: ['M3 11l9-8 9 8', 'M5 10v10h5v-6h4v6h5V10'],
  image: [
    'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
    'M7 10a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0',
    'M21 15l-5-5-8 8',
  ],
  search: ['M4 11a7 7 0 1 0 14 0a7 7 0 1 0-14 0', 'M21 21l-4.3-4.3'],
  truck: [
    'M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2',
    'M15 18H9',
    'M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14',
    'M15 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    'M5 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  ],
  pin: ['M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z', 'M9 10a3 3 0 1 0 6 0a3 3 0 1 0-6 0'],
} as const

interface Props {
  name: keyof typeof PATHS
  size: number
  strokeWidth?: number
}

const MobileIcon: React.FC<Props> = ({ name, size, strokeWidth = 2 }) => (
  <svg
    width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
  >
    {PATHS[name].map((d) => <path key={d} d={d} />)}
  </svg>
)

export default MobileIcon
