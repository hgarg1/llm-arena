const store = new Map<string, unknown>();
const runtimeCache = {
  get: jest.fn(async (key: string) => store.get(key) ?? null),
  set: jest.fn(async (key: string, value: unknown) => { store.set(key, value); }),
  delete: jest.fn(async (key: string) => { store.delete(key); })
};
jest.mock('@vercel/functions', () => ({ getCache: () => runtimeCache }));

import { isSweeperIdle, markSweeperIdle, wakeSweeper } from '../src/services/runner/idle-marker';

const saved = { ...process.env };
beforeEach(() => { process.env = { ...saved }; delete process.env.SWEEP_IDLE_SECONDS; store.clear(); jest.clearAllMocks(); });
afterAll(() => { process.env = saved; });

describe('sweeper idle marker', () => {
  it('is set for an hour by default and cleared by new work', async () => {
    expect(await isSweeperIdle()).toBe(false);
    await markSweeperIdle();
    expect(runtimeCache.set).toHaveBeenCalledWith(expect.any(String), true, { ttl: 3600 });
    expect(await isSweeperIdle()).toBe(true);
    await wakeSweeper();
    expect(await isSweeperIdle()).toBe(false);
  });

  it('can be disabled', async () => {
    await markSweeperIdle();
    process.env.SWEEP_IDLE_SECONDS = '0';
    expect(await isSweeperIdle()).toBe(false);
  });

  it('falls back to sweeping when the cache fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    runtimeCache.get.mockRejectedValueOnce(new Error('down'));
    runtimeCache.set.mockRejectedValueOnce(new Error('down'));
    runtimeCache.delete.mockRejectedValueOnce(new Error('down'));
    expect(await isSweeperIdle()).toBe(false);
    await expect(markSweeperIdle()).resolves.toBeUndefined();
    await expect(wakeSweeper()).resolves.toBeUndefined();
    warn.mockRestore();
  });
});
