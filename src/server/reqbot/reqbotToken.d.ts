/* ================================================================
   reqbotToken.js 타입 선언 — reqbotProxy.ts(Vite 플러그인)가 CJS 코어를 import 할 때 쓴다
   ================================================================ */

export interface ReqbotConfig {
  url: string
  secret: string
}

/** connect 핸들러 (Express · Vite 공용) */
export type ReqbotTokenHandler = (req: any, res: any) => void

export declare const TOKEN_PATH: string
export declare function readReqbotConfig(env: Record<string, string | undefined>): ReqbotConfig | null
export declare function createReqbotTokenHandler(config: ReqbotConfig | null): ReqbotTokenHandler
