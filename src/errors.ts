/** エラーを、原因の切り分けに使える短い文字列にする（画面に「詳細」として出す用） */
export function describeError(e: unknown): string {
  if (typeof e === 'object' && e !== null && 'code' in e && 'message' in e) {
    // GeolocationPositionError など
    return `${(e as { code: unknown }).code}: ${String((e as { message: unknown }).message)}`
  }
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e)
}

/**
 * アプリを開いた時の無言のトークンの取り直しが、ユーザーの操作がないために失敗したか。
 * ブラウザは操作から離れたポップアップを止める（popup_failed_to_open）。ポップアップが開いても、
 * Google が操作を求めて閉じた・止まった場合も同じ扱いにする。次のタップで取り直せば済むので、ログアウトしない。
 */
export function needsUserGesture(e: unknown): boolean {
  if (!(e instanceof Error)) return false
  return [
    'popup_failed_to_open',
    'popup_closed',
    'login_timeout',
    'interaction_required',
    'login_required',
    'consent_required',
  ].includes(e.message)
}

/**
 * 電波がない・通信できないことによる失敗か。
 * fetch は通信できないと TypeError になる。Google のログイン用スクリプトを読み込めない場合も同じ扱いにする。
 * 認証の失敗（401 など）やユーザーの操作による中止は含めない。
 */
export function isNetworkError(e: unknown): boolean {
  if (e instanceof TypeError) return true
  return e instanceof Error && e.message === 'google-identity-not-loaded'
}

/** Google 側の一時的な失敗（混雑・障害）か。待てば直るので、ログアウトしない */
export function isTemporaryError(e: unknown): boolean {
  return e instanceof Error && /^drive-request-failed-(429|5\d\d|403 (userR|r)ateLimitExceeded)/.test(e.message)
}
