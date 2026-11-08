import { MSG } from './messages.js';

/** API のエラー。status はそのまま HTTP のステータスになる */
export class AppError extends Error {
  constructor(public status: number, message: string, public details?: string[]) {
    super(message);
  }
}

export const badRequest = (message: string, details?: string[]) => new AppError(400, message, details);
export const notFound = () => new AppError(404, MSG.E06);
export const notReady = (message: string = MSG.E05) => new AppError(409, message);
export const ruleViolation = (message: string) => new AppError(422, message);

/** 外部の AI（埋め込み・LLM）の失敗。message は MSG-E41・E42 の文 */
export class AiError extends Error {
  constructor(public kind: 'llm' | 'embedding', message: string) {
    super(message);
  }
}

/** 処理（jobs）の中で、文を変えずにそのまま記録するエラー */
export class JobError extends Error {}
