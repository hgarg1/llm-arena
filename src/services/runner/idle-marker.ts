import { getCache } from '@vercel/functions';
import { getEnv } from '../../config/runtime';

/**
 * Lets the per-minute sweep skip the database while there is nothing to run, so a serverless Postgres that
 * suspends when idle (Neon) is allowed to. A query every minute keeps its compute billed around the clock.
 *
 * The marker lives in the Vercel Runtime Cache, shared by the functions of a region. It only ever saves work:
 * if it is missing, evicted or the cache fails, the sweep queries the database as before. Its lifetime
 * (SWEEP_IDLE_SECONDS, default 1 hour, `0` disables it) bounds how late a sweep can notice work whose dispatch
 * did not clear it, and how often the maintenance passes run on an idle site.
 */
const KEY = 'sweeper-idle';
const DEFAULT_TTL_SECONDS = 3600;

const cache = () => getCache({ namespace: 'runner' });

const ttlSeconds = () => {
  const raw = getEnv('SWEEP_IDLE_SECONDS');
  const value = Number(raw);
  return raw !== '' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_TTL_SECONDS;
};

export const isSweeperIdle = async (): Promise<boolean> => {
  if (ttlSeconds() === 0) return false;
  try {
    return Boolean(await cache().get(KEY));
  } catch {
    return false;
  }
};

export const markSweeperIdle = async (): Promise<void> => {
  const ttl = ttlSeconds();
  if (ttl === 0) return;
  try {
    await cache().set(KEY, true, { ttl });
  } catch (err: any) {
    console.warn(`Could not mark the sweeper idle: ${err?.message || err}`);
  }
};

export const wakeSweeper = async (): Promise<void> => {
  try {
    await cache().delete(KEY);
  } catch (err: any) {
    console.warn(`Could not wake the sweeper: ${err?.message || err}`);
  }
};
