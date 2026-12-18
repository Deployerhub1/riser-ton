// log.mjs — structured JSON logs, one object per line (Railway-friendly).
//
// HARD RULE: never pass secrets to the logger — no mnemonic, no chain key,
// no unrevealed (or revealed) chain links. Commitments are public on-chain
// and may be logged truncated. Callers are responsible; this module also
// scrubs obviously-named secret fields as a second line of defence.

const SECRET_FIELD = /mnemonic|secret|private|chain_?key|reveal_?value|seed/i;

function scrub(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields ?? {})) {
    out[k] = SECRET_FIELD.test(k) ? '[redacted]' : v;
  }
  return out;
}

function emit(level, msg, fields) {
  const line = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...scrub(fields),
  };
  const text = JSON.stringify(line);
  if (level === 'error') console.error(text);
  else console.log(text);
}

export const log = {
  info: (msg, fields) => emit('info', msg, fields),
  warn: (msg, fields) => emit('warn', msg, fields),
  error: (msg, fields) => emit('error', msg, fields),
};

/** Truncate a public commitment hex for readable logs. */
export function shortHex(hex) {
  if (!hex) return null;
  return hex.length > 16 ? `${hex.slice(0, 8)}…${hex.slice(-8)}` : hex;
}
