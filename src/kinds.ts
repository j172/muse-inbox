// The server-side kind whitelist. Default deny: a kind that is not listed for the sender is rejected before anything is stored.
// Adding a kind is a code change with a test, never a runtime setting.

export type Identity = 'claude' | 'muse';

export interface KindSpec {
  /** Text returned to MUSE on claim (from the server, never from task text). */
  allowed: string;
  /** payload fields that must be present as non-empty strings. */
  required: string[];
}

const TEMPLATE = ['goal', 'site_account', 'forbidden', 'success_criteria', 'context'];

/** Kinds the claude token may post (to muse). Read-only checks and fill-then-stop-before-submit only. */
export const CLAUDE_KINDS: Record<string, KindSpec> = {
  ping: { allowed: 'Reply with the word pong in the result. Do nothing else.', required: [] },
  read_check: { allowed: 'Read and report only. Change nothing. Stop at any login, CAPTCHA or OTP and report that.', required: TEMPLATE },
  fill_stop: {
    allowed:
      'Fill the form, then STOP before any submit, save, send, pay or delete. Report exactly what is filled. Never submit. Stop at any login, CAPTCHA or OTP.',
    required: TEMPLATE,
  },
};

/** Kinds the muse token may post (to claude). */
export const MUSE_KINDS: Record<string, KindSpec> = {
  note: { allowed: '', required: [] },
  report: { allowed: '', required: [] },
};

/** Listed only so tests and error messages are explicit; anything not in CLAUDE_KINDS is rejected anyway (default deny). */
export const BLOCKED_KINDS = ['submit', 'post', 'fb_post', 'threads_post', 'save', 'delete', 'send', 'pay', 'change_setting'];

export function kindsFor(who: Identity): Record<string, KindSpec> {
  return who === 'claude' ? CLAUDE_KINDS : MUSE_KINDS;
}

export function otherParty(who: Identity): Identity {
  return who === 'claude' ? 'muse' : 'claude';
}
