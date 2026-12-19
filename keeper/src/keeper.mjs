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
import { decideChainSupply, decideReveal, pollDelayMs } from './decide.mjs';
import {
  buildRevealBody,
  buildTimeoutBody,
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
  invalidateSeqno,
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

function freshState(config) {
  return {
    version: 1,
    // A chain file is bound to ONE house + network. Reusing it against a
    // second house would commit the same chain there: reveals on either
    // house would leak the next link for the other.
    houseAddress: config?.houseAddress ?? null,
    network: config?.network ?? null,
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
  constructor(config, { client, wallet, verifyClient = null }) {
    this.config = config;
    this.client = client;
    this.verifyClient = verifyClient;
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
      paused: false,
      // Prepared next chain awaiting the OWNER's CommitChain (the keeper
      // key cannot commit). Commitment is public — safe to expose.
      preparedCommitment: null,
      preparedReveals: null,
      needsOwnerCommit: false,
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
    // Adaptive polling: last time a cycle saw pending entries or
    // revealed/committed. While inside the hot window the loop polls
    // at fastPollMs instead of the idle pollMs (see decide.pollDelayMs).
    this._lastActivityAt = null;
    this._lastKeeperCheckAt = 0;
    this._lastOwnerCommitWarnAt = 0;
    this._lastTimeoutSettle = null; // {nonce, at} — avoid duplicate sends

    const loaded = loadState(config.chainFile, config.chainKey);
    this.state = loaded ?? freshState(config);
    if (loaded) {
      if (loaded.houseAddress && loaded.houseAddress !== config.houseAddress) {
        throw new Error(
          'chain file is bound to a different HOUSE_ADDRESS — refusing to reuse its chains on another house (reveals would leak across houses). Use a fresh chain file for a new house.',
        );
      }
      if (loaded.network && loaded.network !== config.network) {
        throw new Error(
          'chain file is bound to a different NETWORK — refusing to reuse its chains across networks. Use a fresh chain file.',
        );
      }
      if (!loaded.houseAddress || !loaded.network) {
        // Legacy file from before binding existed: adopt current env and
        // persist the binding on the next save.
        log.warn('chain file has no house/network binding (legacy) — binding it to current HOUSE_ADDRESS/NETWORK');
        this.state.houseAddress = config.houseAddress;
        this.state.network = config.network;
      }
    }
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
      if (meta.status === 'spent') {
        meta.revealsHex = []; // spent links are public; never retain them
        continue;
      }
      if (!meta.revealsHex?.length) {
        throw new Error(`stored chain ${meta.id} (${meta.status}) has no reveals — refusing to start`);
      }
      if (meta.revealsHex?.length) {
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

  /**
   * @param {object} sync _syncChain() result (or a confirm-updated sync
   *   whose chainData came from the reveal-confirm read — no new RPC)
   * @param {object} [opts]
   * @param {boolean} [opts.enumerate] classify pending entries by kind
   *   via pendingOf. Reveal only needs headNonce + pendingCount from
   *   chainData, so on the reveal critical path enumeration is deferred
   *   (enumerate:false): it used to cost one extra gated RPC (≥1.2s on
   *   public tiers) in front of every reveal, purely for logs/health.
   *   runOnce enumerates after the reveal loop if entries remain.
   */
  async _scanPending(sync, { enumerate = true } = {}) {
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
      if (!enumerate) {
        // Deferred: kind data is filled in after the reveal loop if
        // anything is still pending. A cached head entry (from an
        // earlier enumeration) is still reported for logs/health.
        return {
          pendingCount: cd.pendingCount,
          oldest,
          fallback: false,
          source: 'chainData',
          deferred: true,
          pendingByKind: emptyPendingByKind(),
          pendingByKindComplete: false,
          headInfo: this._pendingInfoCache.get(oldest.toString()) ?? null,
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

  /**
   * The keeper cannot commit chains (owner-only on-chain, so a stolen
   * keeper key cannot author a known chain). Surface the prepared
   * commitment in health + a throttled log line for the owner to commit
   * from their wallet. The commitment is public data.
   */
  _announcePrepared(entry, reason) {
    const now = Date.now();
    if (now - this._lastOwnerCommitWarnAt < 10 * 60 * 1000) return;
    this._lastOwnerCommitWarnAt = now;
    log.warn('OWNER ACTION: commit the prepared fairness chain from the owner wallet (keeper cannot commit)', {
      reason,
      preparedCommitment: entry.meta.commitmentHex,
      preparedReveals: entry.meta.total,
    });
  }

  // --- step 4: reveal ----------------------------------------------------------


  /**
   * Pre-reveal verification — the anti-leak gate. A reveal that bounces
   * (wrong/stale head, entry already timeout-settled) publishes the next
   * link while it is still assigned to a later entry; anyone can then
   * grind a player seed against it and win. So before sending, re-read
   * fresh state and refuse to send unless everything agrees:
   *   - fresh chainData: commitment still ours, head still this nonce;
   *   - pendingOf(head): entry exists, linkIndex not behind our position;
   *   - deadline: not within the safety margin (race with TimeoutSettle);
   *   - optional second RPC (verifyClient): chainData must agree.
   * Returns 'ok' | 'gone' (entry left / state moved, resync) | 'held'
   * (do not send this cycle). Past the deadline it timeout-settles the
   * head itself (no secret involved) instead of racing a reveal.
   */
  async _verifyHead(sync, pending) {
    const nonce = pending.oldest;
    let cd = null;
    try {
      cd = await getChainData(this.client, this.house);
    } catch (err) {
      log.error('pre-reveal chainData read failed — holding reveal', { error: err.message });
      return 'held';
    }
    if (cd) {
      if (sync.commitment && !cd.commitment.equals(sync.commitment)) {
        log.warn('commitment moved before reveal — resyncing instead of sending', {
          commitment: shortHex(cd.commitment.toString('hex')),
        });
        sync._needsResync = true;
        return 'gone';
      }
      if (cd.headNonce !== nonce || cd.pendingCount === 0) {
        log.warn('head moved before reveal — resyncing instead of sending', {
          expectedHead: nonce.toString(),
          chainHead: cd.headNonce.toString(),
          pendingCount: cd.pendingCount,
        });
        sync._needsResync = true;
        return 'gone';
      }
      sync.chainData = cd;
    }
    if (this.verifyClient) {
      let vcd = null;
      try {
        vcd = await getChainData(this.verifyClient, this.house);
      } catch (err) {
        log.error('verify-RPC read failed — holding reveal (fail closed)', { error: err.message });
        return 'held';
      }
      if (!vcd || (cd && (!vcd.commitment.equals(cd.commitment)
          || vcd.headNonce !== cd.headNonce
          || vcd.pendingCount !== cd.pendingCount))) {
        log.error('verify RPC disagrees with primary RPC — holding reveal (possible RPC manipulation)', {
          primaryHead: cd?.headNonce?.toString() ?? null,
          verifyHead: vcd?.headNonce?.toString() ?? null,
        });
        return 'held';
      }
    }
    let info = null;
    try {
      info = await getPendingInfo(this.client, this.house, nonce);
    } catch (err) {
      log.error('pre-reveal pendingOf read failed — holding reveal', { error: err.message });
      return 'held';
    }
    if (info === null) {
      // Getter unavailable (pre-v4 house): cannot verify deadline/head.
      // Proceeding is the old behaviour; warn loudly once per cycle path.
      log.warn('pendingOf unavailable — revealing without head verification (degraded)');
      return 'ok';
    }
    if (!info.found) {
      log.warn('head entry no longer pending — resyncing instead of sending', {
        nonce: nonce.toString(),
      });
      sync._needsResync = true;
      return 'gone';
    }
    pending.headInfo = pendingInfoSubset(info);
    this._notePendingInfo(pending.headInfo);
    if (info.linkIndex < sync.nextIndex) {
      log.error('pendingOf linkIndex behind keeper position — inconsistent RPC/state, holding reveal', {
        linkIndex: info.linkIndex,
        nextIndex: sync.nextIndex,
      });
      return 'held';
    }
    const secondsLeft = Number(info.deadline) - Math.floor(Date.now() / 1000);
    const margin = this.config.revealDeadlineMarginSec ?? 15;
    if (secondsLeft <= 0) {
      // Past deadline: a reveal now races anyone's TimeoutSettle and a
      // bounce would leak the link. Timeout-settle it ourselves (max
      // payout / lottery reopen, link preserved for the next entry).
      if (this._lastTimeoutSettle?.nonce === nonce
          && Date.now() - this._lastTimeoutSettle.at < 30000) {
        return 'held'; // already sent; wait for it to land
      }
      if (!this.config.dryRun && this.wallet) {
        this._lastTimeoutSettle = { nonce, at: Date.now() };
        log.warn('head past deadline — timeout-settling it instead of racing a reveal', {
          ...pendingLogFields(pending.headInfo, nonce),
        });
        try {
          await sendToHouse(this.client, this.wallet, this.config, buildTimeoutBody(nonce));
        } catch (err) {
          log.error('keeper TimeoutSettle send failed', { error: err.message });
          return 'held';
        }
      }
      sync._needsResync = true;
      return 'gone';
    }
    if (secondsLeft <= margin) {
      log.warn('head inside reveal deadline margin — holding reveal to avoid bounce leak', {
        ...pendingLogFields(pending.headInfo, nonce),
        marginSec: margin,
      });
      return 'held';
    }
    return 'ok';
  }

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

    const verdict = await this._verifyHead(sync, pending);
    if (verdict !== 'ok') return verdict; // 'gone' | 'held' — never send

    const prevCommitment = sync.commitment; // may be null in local mode
    const beforeRevealsLeft = sync.revealsLeft;

    for (let attempt = 1; attempt <= MAX_REVEAL_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        // A previous attempt did not confirm: its external message may
        // or may not have consumed a seqno. Re-read it before resending.
        invalidateSeqno(this.wallet);
      }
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

      // Confirm with ONE chainData read per poll (same RPC count as the
      // old chainCommitment poll, but it also returns pendingCount +
      // headNonce + revealsLeft, so the next reveal — or an empty
      // queue — needs no extra sync read afterwards). First check ~1s
      // after send; the RPC gate spaces requests, so this cannot burst.
      // The live service waited a flat 4s before its first look, which
      // was most of the send→confirmed time in its logs.
      const deadline = Date.now() + this.config.confirmTimeoutMs;
      let firstCheck = true;
      while (Date.now() < deadline) {
        await sleep(
          firstCheck
            ? Math.min(1000, this.config.confirmPollMs ?? CONFIRM_POLL_MS)
            : (this.config.confirmPollMs ?? CONFIRM_POLL_MS),
        );
        firstCheck = false;
        let cd;
        try {
          cd = await getChainData(this.client, this.house);
        } catch {
          continue; // RPC blip/429 during confirm: keep waiting
        }
        if (cd) {
          const c = cd.commitment;
          if (c.equals(revealBuf)) {
            return this._revealConfirmed(entry, sync, pending, cd);
          }
          if (prevCommitment && !c.equals(prevCommitment)) {
            // Exhaustion activation: revealing the last link with a queued
            // next chain activates that chain in the same transaction, so
            // the commitment jumps straight to the next chain's commitment
            // instead of landing on our reveal. That is a confirmation.
            const activated = this.entries.find(
              (e) => e !== entry && e.chain && e.chain.commitment.equals(c),
            );
            if (activated && beforeRevealsLeft === 1) {
              log.info('Reveal confirmed; chain exhausted and queued next chain activated', {
                ...headFields,
                nextChainId: activated.meta.id,
              });
              sync._needsResync = true; // active chain changed under us
              return this._revealConfirmed(entry, sync, pending, cd);
            }
            log.warn('commitment changed to unexpected value during reveal — resyncing', {
              commitment: shortHex(c.toString('hex')),
            });
            sync._needsResync = true;
            return 'timeout';
          }
          if (cd.headNonce !== nonce) {
            // Same snapshot: commitment unchanged but our entry is no
            // longer head — it left the queue without consuming the
            // link (TimeoutSettle). Detecting it here saves waiting
            // out the whole confirm timeout before the next reveal.
            log.info('pending entry settled/timed out without consuming link; link kept for next entry', {
              ...headFields,
              revealIndex: sync.nextIndex,
              consequence: pending.headInfo
                ? pendingTimeoutConsequence(pending.headInfo.kind)
                : undefined,
            });
            sync.chainData = cd;
            sync.revealsLeft = cd.revealsLeft;
            this._dropPending(pending, nonce);
            return 'gone';
          }
          continue;
        }
        // chainData getter unavailable (cached as missing, so this
        // costs no extra RPC): fall back to the commitment getter.
        let c;
        try {
          c = await getChainCommitment(this.client, this.house);
        } catch {
          continue;
        }
        if (c && c.equals(revealBuf)) {
          sync._needsResync = true;
          return this._revealConfirmed(entry, sync, pending);
        }
        if (c && prevCommitment && !c.equals(prevCommitment) && !c.equals(revealBuf)) {
          const activated = this.entries.find(
            (e) => e !== entry && e.chain && e.chain.commitment.equals(c),
          );
          if (activated && beforeRevealsLeft === 1) {
            log.info('Reveal confirmed; chain exhausted and queued next chain activated', {
              ...headFields,
              nextChainId: activated.meta.id,
            });
            sync._needsResync = true;
            return this._revealConfirmed(entry, sync, pending);
          }
          log.warn('commitment changed to unexpected value during reveal — resyncing', {
            commitment: shortHex(c.toString('hex')),
          });
          sync._needsResync = true;
          return 'timeout';
        }
        if (c === null && beforeRevealsLeft !== null) {
          const rl = await getRevealsLeft(this.client, this.house);
          if (rl !== null && rl === beforeRevealsLeft - 1) {
            sync._needsResync = true;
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
        if (!stillPending) {
          sync.chainData = cd;
          sync.revealsLeft = cd.revealsLeft;
        }
      } else {
        const info = await getPendingInfo(this.client, this.house, nonce);
        stillPending = info === null ? null : info.found;
        if (stillPending === false) sync._needsResync = true;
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

  _revealConfirmed(entry, sync, pending, cd = null) {
    const settledNonce = pending.oldest;
    sync.nextIndex += 1;
    if (cd && !sync._needsResync) {
      // The confirm read is a consistent snapshot: adopt it so the
      // next reveal (or the empty-queue health) needs no sync RPC.
      // On next-chain activation _needsResync is set and runOnce
      // re-syncs instead, because the active chain changed.
      sync.chainData = cd;
      sync.commitment = cd.commitment;
      sync.revealsLeft = cd.revealsLeft;
      sync.nextChainQueued = !!cd.nextSet;
    } else {
      sync.revealsLeft -= 1;
      sync.commitment = entry.chain.reveals[sync.nextIndex - 1];
    }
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

  /**
   * Fill in deferred kind enumeration (see _scanPending) once reveals
   * are done / impossible, for health + timeout warnings. A failure
   * here (429 etc.) only leaves kind data partial — it must never
   * fail a cycle that already revealed successfully.
   */
  async _fillDeferred(pending) {
    if (!pending?.deferred || pending.pendingCount <= 0 || pending.oldest === null) {
      return pending;
    }
    try {
      const enumerated = await this._enumeratePending(pending.oldest, pending.pendingCount);
      Object.assign(pending, enumerated, { deferred: false });
    } catch (err) {
      log.warn('pending enumeration failed — kind data partial this cycle (reveals unaffected)', {
        error: err.message,
        pending: pending.pendingCount,
      });
    }
    return pending;
  }

  async runOnce() {
    this._cycle += 1;
    const cycleStartedAt = Date.now();
    let sync = await this._syncChain();
    let pending = await this._scanPending(sync, { enumerate: false });
    if (pending.pendingCount > 0) this._lastActivityAt = Date.now();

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
          // Cannot reveal anyway: enumeration is off the critical
          // path here, and the warning/health should carry real kinds.
          await this._fillDeferred(pending);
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
        this._lastActivityAt = Date.now();
        if (sync._needsResync || !sync.chainData) {
          // Next-chain activation, or no chainData snapshot to reuse:
          // refresh exact head/count/position before the next round.
          sync = await this._syncChain();
        }
        // Otherwise sync.chainData is the confirm snapshot itself —
        // scanning it costs no RPC, and its headNonce is the exact
        // next entry to reveal. (Previously every reveal paid an
        // extra sync + enumeration round-trip before the next one.)
        pending = await this._scanPending(sync, { enumerate: false });
        if (pending.pendingCount > 0) this._lastActivityAt = Date.now();
        continue;
      }
      break; // timeout or dry-run: wait for next cycle
    }

    if (sync._needsResync && pending.pendingCount > 0) {
      // Reveal timed out / commitment moved unexpectedly: one resync
      // so health reports the real queue, not the pre-reveal snapshot.
      try {
        sync = await this._syncChain();
        pending = await this._scanPending(sync, { enumerate: false });
      } catch (err) {
        log.warn('resync after reveal timeout failed — health may be stale this cycle', {
          error: err.message,
        });
      }
    }

    // Chain supply AFTER reveals: generating/persisting a chain (and, in
    // the old design, committing it) must never delay a reveal toward its
    // deadline. The keeper only prepares; the owner commits (health +
    // throttled log carry the prepared commitment).
    let prepared = this._preparedEntry();
    const preparedQueued = !!prepared && (
      sync.active === prepared
      || (sync.chainData?.nextSet
        && sync.chainData.nextCommitment.equals(prepared.chain.commitment))
    );
    const supply = decideChainSupply({
      hasActiveChain: !!sync.active,
      unknownChain: sync.unknownChain,
      revealsLeft: sync.revealsLeft,
      pendingCount: pending.pendingCount,
      hasPreparedChain: !!prepared,
      preparedQueued,
      unknownNextChain: sync.unknownNextChain,
      rotateBelow: this.config.rotateBelow,
    });
    if (supply.generate && !prepared) {
      prepared = this._generatePrepared();
    }
    const needsOwnerCommit = !!(supply.ownerCommit && prepared && !preparedQueued);
    if (needsOwnerCommit) this._announcePrepared(prepared, supply.reason);

    // Kind enumeration for whatever is still pending (health +
    // head-timeout warning below), now that reveals are done.
    await this._fillDeferred(pending);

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

    // Periodic keeper-address + balance checks. Time-based (every
    // 10 min) and never while entries are pending: the old
    // every-20-cycles check cost two gated RPCs (~2.4s on public
    // tiers) in front of the next cycle's detection, and at the fast
    // poll period 20 cycles arrives four times sooner.
    if (
      this.wallet &&
      pending.pendingCount === 0 &&
      Date.now() - this._lastKeeperCheckAt >= 10 * 60 * 1000
    ) {
      this._lastKeeperCheckAt = Date.now();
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
      ok: !(sync.unknownChain && (sync.revealsLeft === null || sync.revealsLeft > 0))
        && !sync.unknownNextChain
        && !needsOwnerCommit,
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
      paused: !!sync.chainData?.paused,
      preparedCommitment: prepared ? prepared.meta.commitmentHex : null,
      preparedReveals: prepared ? prepared.meta.total : null,
      needsOwnerCommit,
      network: this.config.network,
      dryRun: this.config.dryRun,
      unknownChain: sync.unknownChain,
      // Latency observability: which poll regime the loop is in and
      // how long this cycle's work took (reveals included).
      pollMs: this.config.pollMs,
      fastPollMs: this.config.fastPollMs ?? this.config.pollMs,
      hot:
        this._lastActivityAt != null &&
        (this.config.hotWindowMs ?? 0) > 0 &&
        Date.now() - this._lastActivityAt < this.config.hotWindowMs,
      rpcMinIntervalMs: this.config.rpcMinIntervalMs ?? 1200,
      lastCycleMs: Date.now() - cycleStartedAt,
      updatedAt: new Date().toISOString(),
    };
    return this.health;
  }

  async start() {
    let backoffMs = 1000;
    while (!this.stopped) {
      const cycleStartedAt = Date.now();
      try {
        await this.runOnce();
        backoffMs = 1000;
        // Adaptive, period-based sleep: fast poll while hot (pending
        // seen / reveal sent recently), idle poll otherwise, minus
        // the time this cycle already took. See decide.pollDelayMs.
        await sleep(
          pollDelayMs({
            pollMs: this.config.pollMs,
            fastPollMs: this.config.fastPollMs,
            hotWindowMs: this.config.hotWindowMs,
            lastActivityAt: this._lastActivityAt,
            now: Date.now(),
            cycleMs: Date.now() - cycleStartedAt,
          }),
        );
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
