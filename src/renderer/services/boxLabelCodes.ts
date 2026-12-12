// ═══════════════════════════════════════════════════════════════════
// 박스라벨 — 위치 값 다루기 (순수 함수: 입력 풀기 · 묶기 · 다음 번호)
//   주문 관리(1688-invoice) [재고] › [위치라벨] 의 규칙을 이 앱의 위치에 맞춰 옮겼다.
//
//   이 앱의 위치는 si_stocks.location 에 적힌 자유 글자다 (H13 · BO 3-7 · 리누아 BOX2 …).
//   따로 등록하는 표가 없어서 '있는 위치' = 지금 재고에 적힌 위치다.
//   여기서 아는 규칙은 하나뿐이다:
//     위치 = 앞부분 + 끝 숫자   (H13 → "H" + "13",  BO 3-7 → "BO 3-" + "7",  로불 → 끝 숫자 없음)
//   끝 숫자가 있으면 "이어진 번호"(H61~H70)와 "다음 번호"(H60 다음 → H61)를 만들 수 있다.
//   자릿수는 시작 번호를 따른다 (H01 → 두 자리. 넘치면 자연히 늘어난다: H99 → H100)
//
//   글자는 바꾸지 않는다 (앞뒤 공백만 뗀다) — 재고입력 · 재고 이동이 위치를 적힌 그대로 비교하기 때문.
//   라벨에 찍을 수 있는 글자인지(바코드는 한글을 못 찍는다)는 템플릿이 정한다 → boxLabelService.
// ═══════════════════════════════════════════════════════════════════

// ── 상수 ──────────────────────────────────────────────────────────

/** 한 번에 담아 인쇄할 수 있는 위치 수 — 잘못 넣은 범위(H1~H99999)로 프린터가 계속 도는 일을 막는다 */
export const BOX_LABEL_LIMIT = 200

/** 위치마다 뽑는 장수의 최대 */
export const BOX_LABEL_COPIES_MAX = 10

/** 이어진 번호 표시 (H61~H70). 전각 물결표도 같은 뜻으로 받는다 */
const RANGE_MARK = '~'
const RANGE_MARK_ALIASES = /[～〜]/g

/** 여러 위치를 나누는 글자 — 쉼표(전각 포함) · 줄바꿈. 띄어쓰기는 위치 안에 들어갈 수 있어 나누지 않는다 (BO 3-7) */
const TOKEN_SPLIT = /[,，、\r\n]+/

// ── 위치 = 앞부분 + 끝 숫자 ───────────────────────────────────────

/** 스캔 · 입력한 위치 — 앞뒤 공백만 뗀다 */
export const normalizeBoxLocation = (raw: string): string => raw.trim()

export interface BoxLocationParts {
  prefix: string
  /** 끝 숫자 (글자 그대로 — 자릿수를 알아야 한다). 없으면 빈 문자열 */
  digits: string
}

export function splitBoxLocation(code: string): BoxLocationParts {
  const m = /^(.*?)(\d*)$/.exec(code)
  return { prefix: m?.[1] ?? code, digits: m?.[2] ?? '' }
}

const joinCode = (prefix: string, n: number, width: number) => `${prefix}${String(n).padStart(width, '0')}`

/** 보기 좋은 순서 — 앞부분 → 끝 숫자(수로) → 글자 */
export function compareBoxLocations(a: string, b: string): number {
  const pa = splitBoxLocation(a)
  const pb = splitBoxLocation(b)
  return pa.prefix.localeCompare(pb.prefix, 'ko')
    || Number(pa.digits || -1) - Number(pb.digits || -1)
    || a.localeCompare(b, 'ko')
}

// ── 입력 풀기 — "H61~H70, Z01, BO 3-1~7" → 위치 목록 ──────────────

export interface BoxLocationInputResult {
  /** 다듬은 위치 (넣은 순서, 겹침 없음) */
  codes: string[]
  /** 읽지 못한 이어진 번호 (끝이 숫자가 아님 · 앞부분이 다름 · 끝이 시작보다 작음) */
  badRanges: string[]
  /** 이어진 번호 하나가 BOX_LABEL_LIMIT 를 넘음 */
  tooLong: string[]
}

/** 이어진 번호 하나 → 위치 목록. 읽지 못하면 null, 너무 길면 'tooLong' */
function expandRange(token: string): string[] | 'tooLong' | null {
  const parts = token.split(RANGE_MARK)
  if (parts.length !== 2) return null
  const start = normalizeBoxLocation(parts[0])
  const endRaw = normalizeBoxLocation(parts[1])
  const from = splitBoxLocation(start)
  if (!start || !endRaw || !from.digits) return null

  // 끝은 온전한 위치(H70)나 숫자만(70) 둘 다 된다
  const to = /^\d+$/.test(endRaw) ? { prefix: from.prefix, digits: endRaw } : splitBoxLocation(endRaw)
  if (!to.digits || to.prefix !== from.prefix) return null

  const first = Number(from.digits)
  const last = Number(to.digits)
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last < first) return null
  if (last - first + 1 > BOX_LABEL_LIMIT) return 'tooLong'

  const out: string[] = []
  for (let n = first; n <= last; n += 1) out.push(joinCode(from.prefix, n, from.digits.length))
  return out
}

/**
 * 입력 글자 → 위치 목록.
 *   known: 재고에 있는 위치 — 대소문자만 다른 입력은 재고에 적힌 글자로 맞춘다
 *   (h13 → H13. 다른 글자로 라벨을 뽑으면 스캔했을 때 그 재고를 못 찾는다).
 *   입력 전체가 재고에 있는 위치 하나와 같으면 쉼표 · 물결표가 들어 있어도 그 위치로 본다.
 */
export function parseBoxLocationInput(text: string, known: readonly string[] = []): BoxLocationInputResult {
  const result: BoxLocationInputResult = { codes: [], badRanges: [], tooLong: [] }
  const knownByLower = new Map<string, string>()
  for (const code of known) {
    const key = code.toLowerCase()
    if (!knownByLower.has(key)) knownByLower.set(key, code)
  }
  const seen = new Set<string>()
  const push = (raw: string) => {
    const typed = normalizeBoxLocation(raw)
    if (!typed) return
    const code = knownByLower.get(typed.toLowerCase()) ?? typed
    if (seen.has(code)) return
    seen.add(code)
    result.codes.push(code)
  }

  const whole = normalizeBoxLocation(text.replace(RANGE_MARK_ALIASES, RANGE_MARK))
  if (whole && knownByLower.has(whole.toLowerCase())) {
    push(whole)
    return result
  }

  for (const raw of whole.split(TOKEN_SPLIT)) {
    const token = normalizeBoxLocation(raw)
    if (!token) continue
    if (!token.includes(RANGE_MARK) || knownByLower.has(token.toLowerCase())) {
      push(token)
      continue
    }
    const expanded = expandRange(token)
    if (expanded === null) result.badRanges.push(token)
    else if (expanded === 'tooLong') result.tooLong.push(token)
    else expanded.forEach(push)
  }
  return result
}

// ── 묶기 — 재고에 있는 위치를 앞부분이 같은 것끼리 (H01 ~ H60 …) ───
//   끝 숫자가 없거나(로불) 같은 앞부분이 하나뿐인 위치(리누아 BOX2)는 한 묶음(numbered = false)에 모은다 —
//   하나짜리 묶음이 수십 개 생기면 목록을 읽을 수 없다.

export interface BoxLocationGroup {
  /** 화면 key — 숫자 묶음은 앞부분, 그 밖은 OTHER_GROUP_KEY */
  key: string
  prefix: string
  numbered: boolean
  /** 보기 좋은 순서 */
  codes: string[]
}

/** 그 밖의 위치 묶음 key — 줄바꿈은 위치에 들어갈 수 없는 글자라 앞부분과 겹치지 않는다 */
export const OTHER_GROUP_KEY = '\n'

/** 숫자 묶음이 되는 최소 위치 수 */
const NUMBERED_GROUP_MIN = 2

export function groupBoxLocations(codes: readonly string[]): BoxLocationGroup[] {
  const byPrefix = new Map<string, string[]>()
  const others: string[] = []
  for (const code of codes) {
    const { prefix, digits } = splitBoxLocation(code)
    if (!digits) {
      others.push(code)
      continue
    }
    const list = byPrefix.get(prefix)
    if (list) list.push(code)
    else byPrefix.set(prefix, [code])
  }

  const groups: BoxLocationGroup[] = []
  for (const [prefix, list] of byPrefix) {
    if (list.length < NUMBERED_GROUP_MIN) others.push(...list)
    else groups.push({ key: prefix, prefix, numbered: true, codes: list.sort(compareBoxLocations) })
  }
  groups.sort((a, b) => a.prefix.localeCompare(b.prefix, 'ko'))
  if (others.length > 0) {
    groups.push({ key: OTHER_GROUP_KEY, prefix: '', numbered: false, codes: others.sort(compareBoxLocations) })
  }
  return groups
}

/** 그 묶음의 다음 번호 count 개 — 가장 큰 번호의 다음부터, 자릿수는 그 번호를 따른다 */
export function nextBoxLocations(group: BoxLocationGroup, count: number): string[] {
  if (!group.numbered || group.codes.length === 0 || !Number.isInteger(count) || count < 1) return []
  const last = splitBoxLocation(group.codes[group.codes.length - 1])
  const start = Number(last.digits) + 1
  if (!Number.isSafeInteger(start + count)) return []
  const out: string[] = []
  for (let i = 0; i < count; i += 1) out.push(joinCode(group.prefix, start + i, last.digits.length))
  return out
}
