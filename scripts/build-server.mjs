/* ================================================================
   서버 묶음 빌드 — src/server/autoOrder (TS) → dist-server/autoOrder.cjs
   - 운영 서버 prodServer.js 는 CommonJS 라 TS 를 바로 못 읽는다. 자동 주문은 규칙을
     화면과 같은 코드(src/shared/*.ts)로 써야 해서, 그 부분만 esbuild 로 묶어 준다.
   - `npm run build` 가 화면 빌드(vite build) 뒤에 이 스크립트를 부른다 (Railway 도 같은 명령).
   - node_modules 의 패키지(@supabase/supabase-js 등)는 묶지 않는다 — 실행 때 그대로 require 한다.
   ================================================================ */

import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

await build({
  absWorkingDir: root,
  entryPoints: ['src/server/autoOrder/index.ts'],
  outfile: 'dist-server/autoOrder.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  packages: 'external',
  logLevel: 'info',
})
