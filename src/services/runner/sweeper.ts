import { prisma } from '../../config/db';
import { sealUnsealed } from '../match-manifest.service';
import { purgeExpiredRawResponses } from '../raw-retention.service';
import { getEnv } from '../../config/runtime';
import { dispatchSlice } from './dispatch';

const intEnv = (name: string, fallback: number) => {
  const value = Number(getEnv(name));
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export interface SweepResult {
  resumed: number;
  started: number;
  expired: number;
  active: number;
  cap: number;
  /** PENDING plus RUNNING matches after this sweep; 0 means the next sweeps have nothing to do. */
  outstanding: number;
}

/**
 * Runs every minute (Vercel Cron). It is the safety net behind slice chaining and also the admission
 * controller:
 *  - resumes RUNNING matches whose runner died (lease expired or never taken);
 *  - starts PENDING matches while fewer than MATCH_RUNNER_CONCURRENCY matches are active;
 *  - fails PENDING matches older than MATCH_PENDING_MAX_AGE_HOURS so an old backlog can never start by surprise.
 */
export const sweepMatches = async (now = new Date(), dispatch = dispatchSlice): Promise<SweepResult> => {
  const cap = intEnv('MATCH_RUNNER_CONCURRENCY', 50);
  const maxAgeMs = intEnv('MATCH_PENDING_MAX_AGE_HOURS', 24) * 3_600_000;
  const settleMs = 15_000; // let the creating request's own dispatch go first

  const expired = await prisma.match.updateMany({
    where: { status: 'PENDING', created_at: { lt: new Date(now.getTime() - maxAgeMs) } },
    data: { status: 'FAILED', finished_at: now, failure_reason: 'Expired before a runner picked it up. Retry it from the admin match list.' }
  });

  // Repair pass: seal recent finished matches whose runner died (or was cancelled) before it could. No-op unless signing is on.
  await sealUnsealed({ now }).catch(err => console.error(JSON.stringify({ at: 'integrity', level: 'error', message: 'seal repair pass failed', reason: String(err?.message || err) })));

  // Retention: expired raw provider responses are deleted; their digests stay in the signed moves, so verification is unaffected.
  await purgeExpiredRawResponses({ now }).catch(err => console.error(JSON.stringify({ at: 'integrity', level: 'error', message: 'raw response retention failed', reason: String(err?.message || err) })));

  const leaseFree = [{ lease_expires_at: null }, { lease_expires_at: { lt: now } }];
  const active = await prisma.match.count({ where: { status: 'RUNNING', lease_expires_at: { gt: now } } });

  const resumable = await prisma.match.findMany({
    where: { status: 'RUNNING', OR: leaseFree },
    orderBy: { created_at: 'asc' },
    take: 50,
    select: { id: true }
  });

  const room = Math.max(0, cap - active - resumable.length);
  const pending = room === 0 ? [] : await prisma.match.findMany({
    where: { status: 'PENDING', created_at: { lt: new Date(now.getTime() - settleMs) }, OR: leaseFree },
    orderBy: { created_at: 'asc' },
    take: Math.min(room, 50),
    select: { id: true }
  });

  await Promise.allSettled([
    ...resumable.map(m => dispatch(m.id, { continuation: true })),
    ...pending.map(m => dispatch(m.id, { continuation: false }))
  ]);

  // Counted separately: the queries above leave out matches that are too new, or whose lease is still held.
  const outstanding = await prisma.match.count({ where: { status: { in: ['PENDING', 'RUNNING'] } } });

  return { resumed: resumable.length, started: pending.length, expired: expired.count, active, cap, outstanding };
};
