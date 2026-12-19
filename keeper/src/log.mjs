// log.mjs — structured JSON logs, one object per line (Railway-friendly).
//
// HARD RULE: never pass secrets to the logger — no mnemonic, no chain key,
// no unrevealed (or revealed) chain links. Commitments are public on-chain
// and may be logged truncated. Callers are responsible; this module also
// scrubs obviously-named secret fields as a second line of defence.

// Substring match for unmistakable secret names, plus exact-name match
// for short ones ('reveal', 'seed', 'token') so safe counters like
// revealsLeft / revealIndex / nextReveals stay visible in logs.
const SECRET_FIELD = /mnemonic|secret|private|chain_?key|reveal_?value|player_?seed|api_?key/i;
const SECRET_FIELD_EXACT = /^(reveal|seed|token|password|auth)$/i;

function scrub(fields) {
  if (Array.isArray(fields)) return fields.map((v) => scrub(v));
  if (!fields || typeof fields !== 'object') return fields;
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] =
      SECRET_FIELD.test(k) || SECRET_FIELD_EXACT.test(k)
        ? '[redacted]'
        : scrub(v);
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
