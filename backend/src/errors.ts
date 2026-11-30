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

/** 外部の AI（埋め込み・LLM）の失敗。message は MSG-E41・E42 の文。original はもとのエラー（処理のログにだけ出す） */
export class AiError extends Error {
  constructor(public kind: 'llm' | 'embedding', message: string, public original?: unknown) {
    super(message);
  }
}

/** 処理のログに書く前に、API キーを伏せ字にする（BR-16）。外部の AI のエラーの文は、キーの一部を含むことがあるため */
export function maskSecrets(text: string): string {
  let out = text;
  const keys = [process.env.ANTHROPIC_API_KEY, process.env.OPENAI_API_KEY, process.env.AZURE_OPENAI_API_KEY, process.env.ANTHROPIC_FOUNDRY_API_KEY];
  for (const k of keys) if (k && k.length >= 8) out = out.split(k).join('sk-****');
  return out.replace(/sk-[A-Za-z0-9_*-]{6,}/g, 'sk-****');
}

/** 処理（jobs）の中で、文を変えずにそのまま記録するエラー */
export class JobError extends Error {}
