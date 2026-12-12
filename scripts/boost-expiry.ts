/**
 * Shared boost-expiry gate (Phase 5).
 *
 * A boost is only "active" for rendering/API purposes while its expiresAt
 * is in the future. Entries with a missing/unparseable expiry are treated
 * as expired (fail closed): a paid placement must never render forever
 * because a timestamp got corrupted. Filtering here is read-only — the
 * stored ledger is pruned separately (spotlight-trial.ts for trials);
 * cancelled/expired paid boosts simply stop rendering.
 */

export interface ExpiryCheckableBoost {
  expiresAt?: unknown;
}

export function isBoostActive(boost: ExpiryCheckableBoost, nowMs: number = Date.now()): boolean {
  const expiresAt = Date.parse(String(boost?.expiresAt ?? ''));
  return Number.isFinite(expiresAt) && expiresAt > nowMs;
}

export function filterActiveBoosts<T extends ExpiryCheckableBoost>(boosts: readonly T[], nowMs: number = Date.now()): T[] {
  return (boosts || []).filter((b) => isBoostActive(b, nowMs));
}
