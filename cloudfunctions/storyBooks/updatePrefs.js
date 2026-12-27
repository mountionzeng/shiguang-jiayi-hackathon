/*
 * One decision for the whole update flow: the sender's push choice times the
 * receiver's receive choice. Both publishFriendLetters (sending a block-level
 * update) and listFriendLetters (showing 好友来信) call decisionFor here, so the
 * client never has to repeat the six-combination rule.
 *
 * push:'ask' is the stored default (路线 A shows 「推送我的更新」 as off). It
 * reserves per-sentence asking for the next version without silently turning
 * on automatic pushes for an existing relationship. receive defaults to true.
 */
const PUSH_VALUES = ['ask', 'auto', 'off'];
const DEFAULT_PUSH = 'ask';
const FRIEND_LETTER_INBOX = 'story_friend_letter_inboxes';

function prefs(value) {
  const raw = value && typeof value === 'object' ? value : {};
  return { push: PUSH_VALUES.includes(raw.push) ? raw.push : DEFAULT_PUSH,
    receive: raw.receive !== false };
}

/** Never let one side write, replace or even see a malformed version of the other side. */
function relationshipPrefs(inv) {
  return { ownerPrefs: prefs(inv && inv.ownerPrefs), recipientPrefs: prefs(inv && inv.recipientPrefs) };
}

/** Strict whitelist: only push and receive, no chapterIds or permissions. */
function sanitizePrefsPatch(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (!keys.length || keys.some(key => !['push', 'receive'].includes(key))) return null;
  if (value.push !== undefined && !PUSH_VALUES.includes(value.push)) return null;
  if (value.receive !== undefined && typeof value.receive !== 'boolean') return null;
  return keys.reduce((patch, key) => ({ ...patch, [key]: value[key] }), {});
}

/** The single six-combination decision: sender push × receiver receive. */
function updateDecision(senderPush, receiverReceive) {
  if (receiverReceive === false) return { deliver: false, reason: 'receiver-muted' };
  const push = PUSH_VALUES.includes(senderPush) ? senderPush : DEFAULT_PUSH;
  if (push === 'auto') return { deliver: true, reason: 'auto' };
  return { deliver: false, reason: push === 'off' ? 'sender-off' : 'sender-ask' };
}

function decisionFor(inv, senderIsOwner) {
  const { ownerPrefs, recipientPrefs } = relationshipPrefs(inv);
  const sender = senderIsOwner ? ownerPrefs : recipientPrefs;
  const receiver = senderIsOwner ? recipientPrefs : ownerPrefs;
  return updateDecision(sender.push, receiver.receive);
}

module.exports = { prefs, relationshipPrefs, sanitizePrefsPatch, updateDecision, decisionFor, PUSH_VALUES, DEFAULT_PUSH, FRIEND_LETTER_INBOX };
