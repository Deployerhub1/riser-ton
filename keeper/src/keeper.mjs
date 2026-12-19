// keeper.mjs — the keeper loop.
//
// Each cycle:
//   1. Sync chain position from the on-chain commitment (restart-safe:
//      position is found by matching the commitment inside a stored chain,
//      never trusted from local counters when the getter exists).
//   2. Scan for pending entries (chainData + pendingOf; FIFO oldest
//      first). v4 entries share one queue tagged by kind — 0 single
//      round, 1 session step, 2 lottery draw — and are all settled by
//      the same Reveal, one link each. Kind drives logs/health and the
//      timeout consequence, never the reveal decision.
//   3. Chain supply: generate+persist the next chain before it is needed,
//      commit it when safe (see decide.mjs assumptions A1–A3).
//   4. Reveal for the oldest pending entry (attach >= 0.02 TON); advance
//      the local index ONLY after the on-chain commitment becomes the
//      reveal that was sent. A reveal that times out / hits an
//      already-settled entry does not consume the link — the same link
//      is reused for the next entry, whatever its kind. (On a 600s
//      timeout: single/session pay max payout, lottery reopens.)
//
// Secrets: reveal values, mnemonic and chain key are never logged.

import { Address } from '@ton/core';
import {
  generateChain,
  verifyChain,
  findNextIndex,
  chainToJSON,
  chainFromJSON,
} from './chain.mjs';
import { loadState, saveState } from './store.mjs';
import { decideChainSupply, decideReveal } from './decide.mjs';
import {
  buildCommitChainBody,
  buildRevealBody,
  getChainData,
  getChainCommitment,
  getRevealsLeft,
  getNonce,
  getPendingInfo,
  pendingKindName,
  pendingTimeoutConsequence,
  PENDING_KIND,
  getKeeperAddress,
  getKeeperBalanceTon,
  sendToHouse,
  friendlyAddress,
  warnIfKeeperMismatch,
} from './ton.mjs';
import { log, shortHex } from './log.mjs';

const ZERO32 = Buffer.alloc(32);
const MAX_SCAN_PER_CYCLE = 200;
const MAX_REVEALS_PER_CYCLE = 100;
const MAX_REVEAL_ATTEMPTS = 3;
const CONFIRM_POLL_MS = 1000;
// Warn when the head entry is this close to its 600s timeout (or past it).
const HEAD_TIMEOUT_WARN_SECONDS = 120;
// Enumeration span cap: queryIds walked per scan while collecting the
// pending set for pendingByKind (cache hits are cheap; RPC calls are
// separately capped by MAX_SCAN_PER_CYCLE).
const MAX_ENUM_SPAN = 100000;

function emptyPendingByKind() {
  return { single: 0, session: 0, lottery: 0, unknown: 0 };
}

function pendingKindBucket(kind) {
  if (kind === PENDING_KIND.Single) return 'single';
  if (kind === PENDING_KIND.Session) return 'session';
  if (kind === PENDING_KIND.Lottery) return 'lottery';
  return 'unknown';
}

/**
 * Cacheable subset of a pendingOf result. An entry's kind/deadline/
 * session fields never change, so this is safe to cache until the entry
 * leaves the queue. Player address and playerSeed are deliberately not
 * kept (not needed for logs/health, never logged).
 */
function pendingInfoSubset(info) {
  return {
    queryId: info.queryId,
    kind: info.kind,
    kindName: info.kindName,
    game: info.game,
    choice: info.choice,
    deadline: info.deadline,
    stake: info.stake,
    maxPayout: info.maxPayout,
    linkIndex: info.linkIndex,
    sessionId: info.sessionId,
    action: info.action,
    arg: info.arg,
  };
}

/** Kind-aware log fields for a pending entry (no player/seed, ever). */
function pendingLogFields(info, nonce) {
  const fields = { nonce: nonce.toString() };
  if (!info) return fields;
  fields.kind = info.kind;
  fields.kindName = info.kindName;
  fields.game = info.game;
  fields.deadline = Number(info.deadline);
  fields.secondsToTimeout = Number(info.deadline) - Math.floor(Date.now() / 1000);
  if (info.kind === PENDING_KIND.Session) {
    fields.sessionId = info.sessionId.toString();
    fields.action = info.action;
    fields.arg = info.arg;
  }
  return fields;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freshState() {
  return {
    version: 1,
    chains: [], // {id,status,createdAt,commitSentAt,nextIndex,commitmentHex,revealsHex,total}
    lastScannedNonce: '0',
    knownPending: [], // queryIds as strings
    nextUnsettledNonce: '1', // fallback FIFO tracking if pendingOf is absent
    pendingTotalSeen: 0,
    lastRevealAt: null,
  };
}

export class Keeper {
  /**
   * @param {object} config loadConfig() result
   * @param {object} deps { client, wallet|null } wallet null only in dry-run
   */
  constructor(config, { client, wallet }) {
    this.config = config;
    this.client = client;
    this.wallet = wallet;
    this.house = Address.parse(config.houseAddress);
    this.stopped = false;
    this.health = {
      ok: false,
      revealsLeft: null,
      lastRevealAt: null,
      pendingSeen: 0,
      pendingTotalSeen: 0,
      pendingByKind: emptyPendingByKind(),
      pendingByKindComplete: true,
      headNonce: null,
      headKind: null,
      headKindName: null,
      headDeadline: null,
      secondsToHeadTimeout: null,
      nextChainQueued: false,
      unknownNextChain: false,
      network: config.network,
      dryRun: config.dryRun,
      unknownChain: false,
      updatedAt: null,
    };
    this._dryRunAnnounced = new Set();
    this._warnedLocalMode = false;
    this._cycle = 0;
    // queryId string -> pendingInfoSubset | null (null = issued but not
    // pending, i.e. a settled gap; only cached for q <= nonce, since a
    // not-yet-issued queryId must never be cached as absent).
    this._pendingInfoCache = new Map();
    this._warnedUnknownKind = new Set();
    this._warnedEnumIncomplete = false;
    this._warnedHeadTimeoutFor = null;

    const loaded = loadState(config.chainFile, config.chainKey);
    this.state = loaded ?? freshState();
    if (loaded) this._validateLoadedState();
    // Parse chains into Buffers once; state.chains stays the persisted form.
    this.entries = this.state.chains.map((meta) => ({
      meta,
      chain: meta.revealsHex?.length ? chainFromJSON(meta) : null,
    }));
    log.info('keeper state loaded', {
      chainFile: config.chainFile,
      fresh: !loaded,
      chains: this.entries.map((e) => ({
        id: e.meta.id,
        status: e.meta.status,
        total: e.meta.total,
        commitment: shortHex(e.meta.commitmentHex),
      })),
      knownPending: this.state.knownPending.length,
      lastRevealAt: this.state.lastRevealAt,
    });
    this.health.lastRevealAt = this.state.lastRevealAt;
    this.health.pendingTotalSeen = this.state.pendingTotalSeen;
  }

  _validateLoadedState() {
    if (this.state.version !== 1 || !Array.isArray(this.state.chains)) {
      throw new Error('chain file state has unrecognised shape — refusing to start');
    }
    for (const meta of this.state.chains) {
      if (meta.status !== 'spent' && meta.revealsHex?.length) {
        if (!verifyChain(chainFromJSON(meta))) {
          throw new Error(`stored chain ${meta.id} fails hash-chain verification — refusing to start`);
        }
      }
    }
    // At most one prepared chain should exist; if a crash left extras,
    // keep the newest and prune the rest (they were never committed, or
    // sync would have promoted the committed one to active).
    const prepared = this.state.chains.filter((c) => c.status === 'prepared');
    if (prepared.length > 1) {
      prepared
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        .slice(0, -1)
        .forEach((c) => {
          c.status = 'spent';
          c.revealsHex = [];
        });
      log.warn('pruned duplicate prepared chains from state', { kept: 1 });
    }
  }

  _persist() {
    this.state.chains = this.entries.map((e) => e.meta);
    saveState(this.config.chainFile, this.state, this.config.chainKey);
  }

  // --- step 1: sync position from chain ------------------------------------

  async _syncChain() {
    const cd = await getChainData(this.client, this.house);
    let commitment;
    let revealsLeftOnChain;
    if (cd) {
      commitment = cd.active ? cd.commitment : ZERO32;
      revealsLeftOnChain = cd.revealsLeft;
    } else {
      commitment = await getChainCommitment(this.client, this.house);
      revealsLeftOnChain = await getRevealsLeft(this.client, this.house);
    }

    let active = null;
    let nextIndex = null;
    let unknownChain = false;
    let revealsLeft = revealsLeftOnChain;

    if (commitment !== null) {
      if (commitment.equals(ZERO32)) {
        revealsLeft = revealsLeftOnChain ?? 0;
      } else {
        for (const entry of this.entries) {
          if (!entry.chain) continue;
          const idx = findNextIndex(entry.chain, commitment);
          if (idx >= 0) {
            active = entry;
            nextIndex = idx;
            break;
          }
        }
        if (active) {
          revealsLeft = active.chain.total - nextIndex;
          if (revealsLeftOnChain !== null && revealsLeftOnChain !== revealsLeft) {
            log.warn('revealsLeft getter disagrees with commitment position; trusting commitment', {
              getter: revealsLeftOnChain,
              fromCommitment: revealsLeft,
            });
          }
        } else {
          unknownChain = true;
        }
      }
    } else {
      // Degraded fallback: contract has no chainData/chainCommitment
      // getter. Trust persisted status/nextIndex + revealsLeft getter.
      if (!this._warnedLocalMode) {
        this._warnedLocalMode = true;
        log.warn('chainData/chainCommitment getters unavailable — using local index tracking (degraded)');
      }
      active = this.entries.find((e) => e.meta.status === 'active' && e.chain) ?? null;
      if (active) {
        nextIndex = active.meta.nextIndex ?? 0;
        revealsLeft = revealsLeftOnChain ?? active.chain.total - nextIndex;
      }
    }

    // Queued next chain: ours (commit confirmed) or someone else's.
    let unknownNextChain = false;
    if (cd?.nextSet) {
      const ours = this.entries.find(
        (e) => e.chain && e.chain.commitment.equals(cd.nextCommitment),
      );
      if (ours) {
        if (!ours.meta.commitSentAt) {
          ours.meta.commitSentAt = new Date().toISOString();
          this._persist();
        }
      } else {
        unknownNextChain = true;
        log.error('a next chain we do not own is queued on-chain — will not commit over it (E_NEXT_CHAIN_SET); owner intervention may be needed', {
          nextCommitment: shortHex(cd.nextCommitment.toString('hex')),
          nextReveals: cd.nextReveals,
        });
      }
    }

    // Reflect statuses; prune reveals of a chain that just got replaced.
    let changed = false;
    for (const entry of this.entries) {
      if (entry === active) {
        if (entry.meta.status !== 'active') {
          entry.meta.status = 'active';
          changed = true;
        }
        if (nextIndex !== null && entry.meta.nextIndex !== nextIndex) {
          entry.meta.nextIndex = nextIndex;
          changed = true;
        }
      } else if (entry.meta.status === 'active' && active) {
        entry.meta.status = 'spent';
        entry.meta.revealsHex = []; // old links are public/useless now
        entry.chain = null;
        changed = true;
        log.info('previous chain spent and pruned', { id: entry.meta.id });
      }
    }
    if (changed) this._persist();

    if (unknownChain) {
      log.error('on-chain commitment matches no stored chain — cannot reveal; NOT overwriting it. Check chain file / KEEPER_CHAIN_KEY, or owner force-rotate when nothing is pending.', {
        commitment: shortHex(commitment.toString('hex')),
        revealsLeft: revealsLeftOnChain,
      });
    }

    return {
      commitment,
      active,
      nextIndex,
      unknownChain,
      unknownNextChain,
      // A next chain (ours or someone else's) is queued on-chain.
      nextChainQueued: !!cd?.nextSet,
      revealsLeft,
      chainData: cd,
    };
  }

  // --- step 2: pending scan --------------------------------------------------
  //
  // Returns { pendingCount, oldest, fallback, source?, nonce?,
  //           pendingByKind, pendingByKindComplete, headInfo }.
  // pendingCount/oldest are authoritative (chainData, or the fallback
  // scan); pendingByKind/headInfo come from pendingOf enumeration and
  // may be partial (pendingByKindComplete=false) if the RPC budget or
  // span cap is hit, or pendingOf is unavailable. Partial kind data
  // never blocks revealing: Reveal only needs the head queryId.

  _notePendingInfo(info) {
    if (!info) return;
    this._pendingInfoCache.set(info.queryId.toString(), info);
    if (
      pendingKindBucket(info.kind) === 'unknown' &&
      !this._warnedUnknownKind.has(info.queryId.toString())
    ) {
      if (this._warnedUnknownKind.size > 1000) this._warnedUnknownKind.clear();
      this._warnedUnknownKind.add(info.queryId.toString());
      log.warn('unknown pending kind — revealing it FIFO anyway (kind does not change Reveal)', {
        ...pendingLogFields(info, info.queryId),
        consequence: pendingTimeoutConsequence(info.kind),
      });
    }
  }

  /**
   * Enumerate pending entries from `head` upward until `pendingCount`
   * entries are collected, classifying each by kind. Entry fields are
   * immutable, so results are cached: a cached entry is trusted until
   * its deadline passes (after which TimeoutSettle may have removed it,
   * so it is re-verified), and a cached absence is only recorded for
   * queryIds <= nonce (issued and settled — never pending again). A
   * not-yet-issued queryId is never cached as absent.
   */
  async _enumeratePending(head, pendingCount) {
    // Prune cache below the head: those entries have left the queue.
    for (const key of this._pendingInfoCache.keys()) {
      if (BigInt(key) < head) this._pendingInfoCache.delete(key);
    }
    // nonce() is fetched lazily, only when an absent entry is hit: it
    // bounds the walk and makes absence-caching safe (see above). The
    // common drain path (all entries found/cached) costs no extra RPC.
    let nonce = null;
    let nonceFetched = false;
    const fetchNonce = async () => {
      if (nonceFetched) return nonce;
      nonceFetched = true;
      try {
        nonce = await getNonce(this.client, this.house);
      } catch (err) {
        // RPC failures (429/network) must abort the cycle; only a missing
        // nonce() getter degrades (enumeration then cannot cache absences).
        if (!/nonce\(\) getter unavailable/.test(err.message)) throw err;
      }
      return nonce;
    };

    const pendingByKind = emptyPendingByKind();
    const nowSec = Math.floor(Date.now() / 1000);
    let collected = 0;
    let headInfo = null;
    let rpcBudget = MAX_SCAN_PER_CYCLE;
    let getterDown = false;
    let q = head;
    let span = 0;
    while (collected < pendingCount && span < MAX_ENUM_SPAN) {
      if (nonce !== null && q > nonce) break; // nothing issued beyond here
      span += 1;
      const key = q.toString();
      let info = this._pendingInfoCache.get(key); // subset | null | undefined
      if (info && Number(info.deadline) <= nowSec) {
        info = undefined; // overdue: may have timeout-settled, re-verify
      }
      if (info === undefined) {
        if (rpcBudget <= 0) break;
        rpcBudget -= 1;
        const fetched = await getPendingInfo(this.client, this.house, q);
        if (fetched === null) {
          getterDown = true;
          break;
        }
        info = fetched.found ? pendingInfoSubset(fetched) : null;
        if (info) {
          this._notePendingInfo(info);
        } else {
          // Absent: only cache (and keep walking) if q was actually
          // issued. Beyond the nonce nothing exists yet — stop, and
          // never cache a not-yet-issued queryId as absent.
          const issued = await fetchNonce();
          if (issued !== null && q > issued) break;
          if (issued !== null) this._pendingInfoCache.set(key, null);
        }
      }
      if (info) {
        collected += 1;
        pendingByKind[pendingKindBucket(info.kind)] += 1;
        if (q === head) headInfo = info;
      }
      q += 1n;
    }

    const complete = collected >= pendingCount;
    if (!complete && !this._warnedEnumIncomplete) {
      this._warnedEnumIncomplete = true;
      log.warn('pending enumeration incomplete — pendingByKind is partial (reveals unaffected)', {
        headNonce: head.toString(),
        pendingCount,
        enumerated: collected,
        getterDown,
      });
    }
    if (complete) this._warnedEnumIncomplete = false;
    return { pendingByKind, pendingByKindComplete: complete, headInfo };
  }

  async _scanPending(sync) {
    if (sync?.chainData) {
      const cd = sync.chainData;
      const oldest = cd.headNonce > 0n ? cd.headNonce : null;
      if (cd.pendingCount === 0) {
        this._pendingInfoCache.clear();
        this._warnedEnumIncomplete = false;
        return {
          pendingCount: 0,
          oldest: null,
          fallback: false,
          source: 'chainData',
          pendingByKind: emptyPendingByKind(),
          pendingByKindComplete: true,
          headInfo: null,
        };
      }
      if (oldest === null) {
        // pendingCount > 0 but no head: inconsistent chainData; report
        // the count, kind data unknown, and let decideReveal hold off
        // (oldest is null, so there is nothing safe to reveal).
        log.warn('chainData reports pending entries but no headNonce', {
          pendingCount: cd.pendingCount,
        });
        return {
          pendingCount: cd.pendingCount,
          oldest: null,
          fallback: false,
          source: 'chainData',
          pendingByKind: emptyPendingByKind(),
          pendingByKindComplete: false,
          headInfo: null,
        };
      }
      const enumerated = await this._enumeratePending(oldest, cd.pendingCount);
      return {
        pendingCount: cd.pendingCount,
        oldest,
        fallback: false,
        source: 'chainData',
        ...enumerated,
      };
    }
    const nonce = await getNonce(this.client, this.house);
    const known = new Set(this.state.knownPending);
    let pendingGetterDown = false;
    let changed = false;

    // Recheck known pending (settled/timed-out entries drop out).
    for (const q of [...known]) {
      const info = await getPendingInfo(this.client, this.house, q);
      if (info === null) {
        pendingGetterDown = true;
        break;
      }
      if (!info.found) {
        known.delete(q);
        this._pendingInfoCache.delete(q);
        changed = true;
      } else {
        this._notePendingInfo(pendingInfoSubset(info));
      }
    }

    // Scan newly issued nonces.
    if (!pendingGetterDown) {
      let scanned = BigInt(this.state.lastScannedNonce);
      let budget = MAX_SCAN_PER_CYCLE;
      while (scanned < nonce && budget-- > 0) {
        const q = scanned + 1n;
        const info = await getPendingInfo(this.client, this.house, q);
        if (info === null) {
          pendingGetterDown = true;
          break;
        }
        if (info.found) {
          known.add(q.toString());
          this._notePendingInfo(pendingInfoSubset(info));
          this.state.pendingTotalSeen += 1;
          changed = true;
        }
        scanned = q;
      }
      if (scanned.toString() !== this.state.lastScannedNonce) {
        this.state.lastScannedNonce = scanned.toString();
        changed = true;
      }
      if (scanned < nonce) {
        log.warn('pending scan behind nonce (catching up)', {
          scanned: scanned.toString(),
          nonce: nonce.toString(),
        });
      }
    }

    this.state.knownPending = [...known].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
    if (changed) this._persist();

    if (pendingGetterDown) {
      // Fallback FIFO estimate from nonce vs settled tracking.
      const next = BigInt(this.state.nextUnsettledNonce);
      const count = nonce >= next ? Number(nonce - next + 1n) : 0;
      return {
        nonce,
        pendingCount: count,
        oldest: count > 0 ? next : null,
        fallback: true,
        pendingByKind: emptyPendingByKind(),
        pendingByKindComplete: false,
        headInfo: count > 0 ? this._pendingInfoCache.get(next.toString()) ?? null : null,
      };
    }

    const oldest = this.state.knownPending.length
      ? BigInt(this.state.knownPending[0])
      : null;
    const pendingByKind = emptyPendingByKind();
    let classified = 0;
    for (const q of this.state.knownPending) {
      const info = this._pendingInfoCache.get(q);
      if (info) {
        pendingByKind[pendingKindBucket(info.kind)] += 1;
        classified += 1;
      }
    }
    return {
      nonce,
      pendingCount: this.state.knownPending.length,
      oldest,
      fallback: false,
      pendingByKind,
      pendingByKindComplete: classified === this.state.knownPending.length,
      headInfo: oldest ? this._pendingInfoCache.get(oldest.toString()) ?? null : null,
    };
  }

  // --- step 3: chain supply --------------------------------------------------

  _preparedEntry() {
    return this.entries.find((e) => e.meta.status === 'prepared' && e.chain) ?? null;
  }

  _generatePrepared() {
    const chain = generateChain(this.config.chainLength);
    if (!verifyChain(chain)) throw new Error('generated chain failed verification (bug)');
    const meta = {
      id: chain.commitment.toString('hex').slice(0, 16),
      status: 'prepared',
      createdAt: new Date().toISOString(),
      commitSentAt: null,
      nextIndex: 0,
      ...chainToJSON(chain),
    };
    const entry = { meta, chain };
    this.entries.push(entry);
    // Persist BEFORE any CommitChain send — a crash after committing must
    // always be able to recover the reveals.
    this._persist();
    log.info('generated next hash chain (persisted encrypted, not yet committed)', {
      id: meta.id,
      reveals: meta.total,
      commitment: shortHex(meta.commitmentHex),
    });
    return entry;
  }

  async _commitPrepared(entry, sync) {
    const { dryRun } = this.config;
    if (dryRun) {
      const key = `commit:${entry.meta.id}`;
      if (!this._dryRunAnnounced.has(key)) {
        this._dryRunAnnounced.add(key);
        log.info('DRY_RUN would send CommitChain', {
          commitment: shortHex(entry.meta.commitmentHex),
          reveals: entry.meta.total,
        });
      }
      return;
    }

    // Throttle re-sends: a commit may be queued behind the active chain
    // (commitment won't change until exhaustion) or may have bounced.
    if (entry.meta.commitSentAt) {
      const age = Date.now() - Date.parse(entry.meta.commitSentAt);
      if (age < this.config.commitRetryMs) {
        log.info('commit already sent recently; waiting before any retry', {
          id: entry.meta.id,
          retryInMs: this.config.commitRetryMs - age,
        });
        return;
      }
    }

    entry.meta.commitSentAt = new Date().toISOString();
    this._persist(); // persist intent before sending
    try {
      await sendToHouse(
        this.client,
        this.wallet,
        this.config,
        buildCommitChainBody(entry.chain.commitment, entry.chain.total),
      );
    } catch (err) {
      // Send never left (e.g. toncenter 429 on getSeqno/sendBoc): clear the
      // intent so the next cycle retries instead of waiting out the full
      // commit cooldown for a message that was never sent.
      entry.meta.commitSentAt = null;
      this._persist();
      throw err;
    }
    log.info('CommitChain sent', {
      id: entry.meta.id,
      commitment: shortHex(entry.meta.commitmentHex),
      reveals: entry.meta.total,
    });

    // Confirm: chain becomes active, or is queued as next (queue semantics:
    // commitment only switches at exhaustion, nextCommitment shows ours).
    const deadline = Date.now() + this.config.confirmTimeoutMs;
    while (Date.now() < deadline) {
      await sleep(this.config.confirmPollMs ?? CONFIRM_POLL_MS);
      let cd;
      try {
        cd = await getChainData(this.client, this.house);
      } catch {
        continue; // RPC blip/429 during confirm: keep waiting, don't abort
      }
      if (cd) {
        if (cd.active && cd.commitment.equals(entry.chain.commitment)) {
          log.info('CommitChain confirmed: chain active', { id: entry.meta.id });
          return;
        }
        if (cd.nextSet && cd.nextCommitment.equals(entry.chain.commitment)) {
          log.info('CommitChain confirmed: chain queued as next', { id: entry.meta.id });
          return;
        }
        continue;
      }
      const c = await getChainCommitment(this.client, this.house);
      if (c && c.equals(entry.chain.commitment)) {
        log.info('CommitChain confirmed on-chain', { id: entry.meta.id });
        return;
      }
      if (c === null) {
        const rl = await getRevealsLeft(this.client, this.house);
        if (rl !== null && rl >= entry.chain.total && !sync.active) {
          log.info('CommitChain likely confirmed (revealsLeft)', { id: entry.meta.id, revealsLeft: rl });
          entry.meta.status = 'active';
          entry.meta.nextIndex = 0;
          this._persist();
          return;
        }
      }
    }
    log.warn('CommitChain not confirmed within timeout — will retry after cooldown. Check keeper is set on house (SetKeeper 0x5249530C) and wallet has TON.', {
      id: entry.meta.id,
    });
  }

  // --- step 4: reveal ----------------------------------------------------------

  /**
   * Reveal for the oldest pending entry (any kind: single round, session
   * step or lottery draw — same FIFO Reveal, one link). Returns
   * 'confirmed' | 'gone' | 'timeout' | 'dry-run'. Advances local index
   * only on confirmation.
   */
  async _revealOldest(sync, pending) {
    const entry = sync.active;
    const revealBuf = entry.chain.reveals[sync.nextIndex];
    const nonce = pending.oldest;
    const headFields = pendingLogFields(pending.headInfo, nonce);

    if (this.config.dryRun) {
      const key = `reveal:${entry.meta.id}:${nonce}`;
      if (!this._dryRunAnnounced.has(key)) {
        this._dryRunAnnounced.add(key);
        log.info('DRY_RUN would send Reveal (value withheld)', {
          ...headFields,
          revealIndex: sync.nextIndex,
        });
      }
      return 'dry-run';
    }

    const prevCommitment = sync.commitment; // may be null in local mode
    const beforeRevealsLeft = sync.revealsLeft;

    for (let attempt = 1; attempt <= MAX_REVEAL_ATTEMPTS; attempt++) {
      await sendToHouse(
        this.client,
        this.wallet,
        this.config,
        buildRevealBody(nonce, revealBuf),
      );
      log.info('Reveal sent (value withheld)', {
        ...headFields,
        revealIndex: sync.nextIndex,
        attempt,
      });

      const deadline = Date.now() + this.config.confirmTimeoutMs;
      while (Date.now() < deadline) {
        await sleep(this.config.confirmPollMs ?? CONFIRM_POLL_MS);
        let c;
        try {
          c = await getChainCommitment(this.client, this.house);
        } catch {
          continue; // RPC blip/429 during confirm: keep waiting
        }
        if (c && c.equals(revealBuf)) {
          return this._revealConfirmed(entry, sync, pending);
        }
        if (c && prevCommitment && !c.equals(prevCommitment) && !c.equals(revealBuf)) {
          // Exhaustion activation: revealing the last link with a queued
          // next chain activates that chain in the same transaction, so
          // the commitment jumps straight to the next chain's commitment
          // instead of landing on our reveal. That is a confirmation.
          const activated = this.entries.find(
            (e) => e !== entry && e.chain && e.chain.commitment.equals(c),
          );
          if (activated && sync.revealsLeft === 1) {
            log.info('Reveal confirmed; chain exhausted and queued next chain activated', {
              ...headFields,
              nextChainId: activated.meta.id,
            });
            return this._revealConfirmed(entry, sync, pending);
          }
          log.warn('commitment changed to unexpected value during reveal — resyncing', {
            commitment: shortHex(c.toString('hex')),
          });
          return 'timeout';
        }
        if (c === null && beforeRevealsLeft !== null) {
          const rl = await getRevealsLeft(this.client, this.house);
          if (rl !== null && rl === beforeRevealsLeft - 1) {
            return this._revealConfirmed(entry, sync, pending);
          }
        }
      }

      // Timed out: did the entry disappear without consuming our link?
      // (TimeoutSettle after 600s: single/session pay max payout, lottery
      // reopens — in every case the link is kept for the next entry.)
      let stillPending;
      const cd = await getChainData(this.client, this.house);
      if (cd) {
        stillPending = cd.headNonce === nonce;
      } else {
        const info = await getPendingInfo(this.client, this.house, nonce);
        stillPending = info === null ? null : info.found;
      }
      if (stillPending === false) {
        log.info('pending entry settled/timed out without consuming link; link kept for next entry', {
          ...headFields,
          revealIndex: sync.nextIndex,
          consequence: pending.headInfo
            ? pendingTimeoutConsequence(pending.headInfo.kind)
            : undefined,
        });
        this._dropPending(pending, nonce);
        return 'gone';
      }
      log.warn('Reveal not confirmed within timeout; resending same link', {
        ...headFields,
        revealIndex: sync.nextIndex,
        attempt,
        consequence: pending.headInfo
          ? pendingTimeoutConsequence(pending.headInfo.kind)
          : undefined,
      });
    }
    return 'timeout';
  }

  _revealConfirmed(entry, sync, pending) {
    const settledNonce = pending.oldest;
    sync.nextIndex += 1;
    sync.revealsLeft -= 1;
    sync.commitment = entry.chain.reveals[sync.nextIndex - 1];
    entry.meta.nextIndex = sync.nextIndex;
    this.state.lastRevealAt = new Date().toISOString();
    const headFields = pendingLogFields(pending.headInfo, settledNonce);
    this._dropPending(pending, settledNonce, { persist: false });
    this._persist();
    log.info('Reveal confirmed; entry settled', {
      ...headFields,
      revealsLeft: sync.revealsLeft,
    });
    return 'confirmed';
  }

  _dropPending(pending, nonce, { persist = true } = {}) {
    this._pendingInfoCache.delete(nonce.toString());
    if (pending.headInfo?.queryId === nonce) pending.headInfo = null;
    if (pending.source === 'chainData') {
      // Exact head/count refreshed from chainData after each reveal.
      pending.pendingCount = Math.max(0, pending.pendingCount - 1);
      pending.oldest = null;
    } else if (pending.fallback) {
      if (BigInt(this.state.nextUnsettledNonce) <= nonce) {
        this.state.nextUnsettledNonce = (nonce + 1n).toString();
      }
      pending.pendingCount = Math.max(0, pending.pendingCount - 1);
      pending.oldest = pending.pendingCount > 0 ? nonce + 1n : null;
    } else {
      this.state.knownPending = this.state.knownPending.filter(
        (q) => q !== nonce.toString(),
      );
      pending.pendingCount = this.state.knownPending.length;
      pending.oldest = this.state.knownPending.length
        ? BigInt(this.state.knownPending[0])
        : null;
    }
    if (persist) this._persist();
  }

  // --- main cycle --------------------------------------------------------------

  async runOnce() {
    this._cycle += 1;
    let sync = await this._syncChain();
    let pending = await this._scanPending(sync);

    // Chain supply.
    let prepared = this._preparedEntry();
    const supply = decideChainSupply({
      hasActiveChain: !!sync.active,
      unknownChain: sync.unknownChain,
      revealsLeft: sync.revealsLeft,
      pendingCount: pending.pendingCount,
      hasPreparedChain: !!prepared,
      preparedCommitSent: !!prepared?.meta.commitSentAt,
      unknownNextChain: sync.unknownNextChain,
      rotateBelow: this.config.rotateBelow,
    });
    if (supply.generate && !prepared) {
      prepared = this._generatePrepared();
    }
    if (supply.commit && prepared) {
      await this._commitPrepared(prepared, sync);
      // Re-sync: commit may have activated or queued the prepared chain.
      sync = await this._syncChain();
      pending = await this._scanPending(sync);
    }

    // Reveals: drain FIFO queue, one confirmed link at a time.
    let revealed = 0;
    while (revealed < MAX_REVEALS_PER_CYCLE) {
      const decision = decideReveal({
        pendingCount: pending.pendingCount,
        hasActiveChain: !!sync.active,
        revealsLeft: sync.revealsLeft,
      });
      if (!decision.reveal || pending.oldest === null) {
        if (pending.pendingCount > 0) {
          log.warn('pending entries waiting but cannot reveal', {
            reason: pending.oldest === null ? 'no-head-nonce' : decision.reason,
            pending: pending.pendingCount,
            pendingByKind: pending.pendingByKind,
            ...(pending.oldest !== null
              ? pendingLogFields(pending.headInfo, pending.oldest)
              : {}),
            consequence: pending.headInfo
              ? pendingTimeoutConsequence(pending.headInfo.kind)
              : undefined,
            revealsLeft: sync.revealsLeft,
          });
        }
        break;
      }
      const result = await this._revealOldest(sync, pending);
      if (result === 'confirmed' || result === 'gone') {
        revealed += 1;
        // Refresh exact head/count/position (also picks up next-chain
        // activation at exhaustion) before revealing the next round.
        sync = await this._syncChain();
        pending = await this._scanPending(sync);
        continue;
      }
      break; // timeout or dry-run: wait for next cycle
    }

    // Head-entry timeout warning: entries still pending after the reveal
    // loop (dry-run, reveal timeout, cannot reveal) that are near/past
    // their 600s deadline. Warn once per head per threshold crossing.
    if (pending.pendingCount > 0 && pending.headInfo && pending.oldest !== null) {
      const secondsToTimeout =
        Number(pending.headInfo.deadline) - Math.floor(Date.now() / 1000);
      if (secondsToTimeout <= HEAD_TIMEOUT_WARN_SECONDS) {
        const warnKey = `${pending.oldest}:${secondsToTimeout <= 0 ? 'past' : 'near'}`;
        if (this._warnedHeadTimeoutFor !== warnKey) {
          this._warnedHeadTimeoutFor = warnKey;
          log.warn('head pending entry near/past its 600s timeout', {
            ...pendingLogFields(pending.headInfo, pending.oldest),
            pending: pending.pendingCount,
            pendingByKind: pending.pendingByKind,
            consequence: pendingTimeoutConsequence(pending.headInfo.kind),
          });
        }
      } else {
        this._warnedHeadTimeoutFor = null;
      }
    } else {
      this._warnedHeadTimeoutFor = null;
    }

    // Periodic keeper-address + balance checks.
    if (this.wallet && this._cycle % 20 === 1) {
      try {
        const onChainKeeper = await getKeeperAddress(this.client, this.house);
        warnIfKeeperMismatch(onChainKeeper, this.wallet.address, this.config.network);
        const balance = await getKeeperBalanceTon(this.client, this.wallet);
        if (balance < this.config.lowBalanceTon) {
          log.warn('keeper wallet balance low — top up the float (~1 TON)', {
            balanceTon: balance,
            wallet: friendlyAddress(this.wallet.address, this.config.network),
          });
        }
      } catch (err) {
        log.warn('keeper balance/address check failed', { error: err.message });
      }
    }

    const headInfo = pending.headInfo ?? null;
    const headDeadline = headInfo ? Number(headInfo.deadline) : null;
    this.health = {
      ok: !(sync.unknownChain && (sync.revealsLeft === null || sync.revealsLeft > 0)),
      revealsLeft: sync.revealsLeft,
      lastRevealAt: this.state.lastRevealAt,
      pendingSeen: pending.pendingCount,
      pendingTotalSeen: this.state.pendingTotalSeen,
      // Kind breakdown of the pending queue (single/session/lottery/
      // unknown). Partial only if enumeration hit its budget or
      // pendingOf is unavailable — see pendingByKindComplete.
      pendingByKind: pending.pendingByKind ?? emptyPendingByKind(),
      pendingByKindComplete:
        pending.pendingByKindComplete ?? pending.pendingCount === 0,
      headNonce: pending.oldest !== null ? pending.oldest.toString() : null,
      headKind: headInfo ? headInfo.kind : null,
      headKindName: headInfo ? pendingKindName(headInfo.kind) : null,
      headDeadline,
      secondsToHeadTimeout:
        headDeadline === null
          ? null
          : headDeadline - Math.floor(Date.now() / 1000),
      // Next chain queued on-chain (chainData), or — without chainData —
      // our prepared chain's commit has been sent.
      nextChainQueued: sync.chainData
        ? sync.nextChainQueued
        : !!prepared?.meta.commitSentAt,
      unknownNextChain: sync.unknownNextChain,
      network: this.config.network,
      dryRun: this.config.dryRun,
      unknownChain: sync.unknownChain,
      updatedAt: new Date().toISOString(),
    };
    return this.health;
  }

  async start() {
    let backoffMs = 1000;
    while (!this.stopped) {
      try {
        await this.runOnce();
        backoffMs = 1000;
        await sleep(this.config.pollMs);
      } catch (err) {
        this.health = { ...this.health, ok: false, updatedAt: new Date().toISOString() };
        const rateLimited = /429/.test(err.message ?? '');
        if (rateLimited) backoffMs = Math.max(backoffMs, 30000);
        log.error('keeper cycle failed; backing off', { error: err.message, backoffMs });
        await sleep(backoffMs);
        backoffMs = Math.min(backoffMs * 2, 120000);
      }
    }
    log.info('keeper loop stopped');
  }

  stop() {
    this.stopped = true;
  }
}
