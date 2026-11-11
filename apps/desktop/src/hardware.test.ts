import { promises as fs, type StatsFs } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDesktopHardwareReader } from './hardware.js';

const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true });
});
const disk = (): StatsFs => ({ type: 1, bsize: 4096, blocks: 100, bfree: 20, bavail: 16, files: 100, ffree: 40 });

describe('desktop hardware sampling', () => {
  it('samples actual memory, CPU and the app-data volume without claiming model-store or GPU knowledge', async () => {
    const directory = await fs.mkdtemp(join(os.tmpdir(), 'office-hardware-')); directories.push(directory);
    const result = await createDesktopHardwareReader(directory)();
    expect(result.totalMemoryBytes).toBeGreaterThan(0);
    expect(result.freeMemoryBytes).toBeGreaterThanOrEqual(0);
    expect(result.freeMemoryBytes).toBeLessThanOrEqual(result.totalMemoryBytes);
    expect(Number.isInteger(result.cpuCount)).toBe(true); expect(result.cpuCount).toBeGreaterThan(0);
    expect(result.platform).toBe(os.platform()); expect(result.arch).toBe(os.arch());
    expect(result.diskScope).toBe('app-data-volume');
    if (result.freeDiskBytes !== undefined) expect(result.freeDiskBytes).toBeGreaterThanOrEqual(0);
    expect(result).not.toHaveProperty('gpuMemoryBytes'); expect(result).not.toHaveProperty('ollamaModelDirectory');
  });

  it('caches samples for fifteen seconds and returns independent values to callers', async () => {
    let now = 1000, available = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(os, 'freemem').mockImplementation(() => available);
    const statfs = vi.spyOn(fs, 'statfs').mockResolvedValue(disk());
    const read = createDesktopHardwareReader('/app-data');
    const first = await read(); expect(first.freeMemoryBytes).toBe(available); first.freeMemoryBytes = 0;
    available = 2_000_000; now = 15_999;
    expect((await read()).freeMemoryBytes).toBe(1_000_000); expect(statfs).toHaveBeenCalledTimes(1);
    now = 16_000;
    const refreshed = await read();
    expect(refreshed.freeMemoryBytes).toBe(2_000_000); expect(refreshed.freeDiskBytes).toBe(65_536);
    expect(statfs).toHaveBeenCalledTimes(2); expect(statfs).toHaveBeenLastCalledWith('/app-data');
  });

  it('shares an in-flight disk sample across simultaneous status requests', async () => {
    let finish: ((value: StatsFs) => void) | undefined;
    const statfs = vi.spyOn(fs, 'statfs').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const read = createDesktopHardwareReader('/app-data');
    const first = read(), second = read();
    expect(statfs).toHaveBeenCalledTimes(1);
    finish!(disk());
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b); expect(a).not.toBe(b); expect(a.freeDiskBytes).toBe(65_536);
  });

  it('omits unavailable disk information while keeping real memory and CPU readings', async () => {
    vi.spyOn(fs, 'statfs').mockRejectedValue(Object.assign(new Error('unsupported'), { code: 'ENOSYS' }));
    const result = await createDesktopHardwareReader('/unsupported-volume')();
    expect(result.totalMemoryBytes).toBeGreaterThan(0); expect(result.cpuCount).toBeGreaterThan(0);
    expect(result).not.toHaveProperty('freeDiskBytes'); expect(result.diskScope).toBe('app-data-volume');
  });

  it('does not serialize a non-finite disk capacity and handles an unavailable parallelism API', async () => {
    vi.spyOn(fs, 'statfs').mockResolvedValue({ ...disk(), bavail: Infinity });
    vi.spyOn(os, 'availableParallelism').mockImplementation(() => { throw new Error('unsupported'); });
    const result = await createDesktopHardwareReader('/app-data')();
    expect(result).not.toHaveProperty('freeDiskBytes'); expect(result.cpuCount).toBe(os.cpus().length);
    expect(JSON.stringify(result)).not.toContain('null');
  });
});
