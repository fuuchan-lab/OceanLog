import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isNetworkError, needsUserGesture } from './errors.ts'

test('ポップアップを開けない・Google が操作を求めた失敗は、次のタップで取り直す（ログアウトしない）', () => {
  for (const m of ['popup_failed_to_open', 'popup_closed', 'login_timeout', 'interaction_required', 'login_required', 'consent_required']) {
    assert.equal(needsUserGesture(new Error(m)), true, m)
  }
})

test('拒否・権限不足・サーバーのエラーは、操作を待っても直らないのでログアウトする', () => {
  assert.equal(needsUserGesture(new Error('access_denied')), false)
  assert.equal(needsUserGesture(new Error('drive_scope_not_granted')), false)
  assert.equal(needsUserGesture(new Error('drive-request-failed-403')), false)
  assert.equal(needsUserGesture(new TypeError('Failed to fetch')), false)
  assert.equal(needsUserGesture('popup_closed'), false)
})

test('通信できない時の失敗は通信エラー、ログインの中止は通信エラーではない', () => {
  assert.equal(isNetworkError(new TypeError('Failed to fetch')), true)
  assert.equal(isNetworkError(new Error('popup_closed')), false)
})
