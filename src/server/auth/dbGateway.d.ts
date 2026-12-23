/* ================================================================
   dbGateway.js 타입 선언 — dbGatewayProxy.ts(Vite 플러그인)가 CJS 코어를 import 할 때 쓴다
   ================================================================ */

export interface DbTargetConfig {
  url: string
  key: string
}

export interface DbGatewayConfig {
  sessionSecret: string
  main: DbTargetConfig
  order: DbTargetConfig
}

export interface GatewayLogger {
  error: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
}

/** connect 미들웨어 (Express · Vite 공용) */
export type DbGatewayMiddleware = (req: any, res: any, next: (err?: unknown) => void) => void

export declare function readGatewayConfig(env: Record<string, string | undefined>): DbGatewayConfig
export declare function createDbGateway(config: DbGatewayConfig, log?: GatewayLogger): DbGatewayMiddleware

export declare const SESSION_COOKIE: string
export declare function createSessionToken(user: { id: string; username: string }, secret: string): string
export declare function verifySessionToken(token: unknown, secret: string): { uid: string; un: string } | null
