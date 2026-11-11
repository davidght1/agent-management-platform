import { promises as fs } from 'node:fs';
import os from 'node:os';
import type { DesktopHardware } from '@amp/office-contracts';

const sampleLifetimeMs = 15_000;

/** Samples this computer and only the filesystem holding the app's own data. */
export function createDesktopHardwareReader(dataDirectory: string): () => Promise<DesktopHardware> {
  let cached: { at: number; value: DesktopHardware } | undefined;
  let pending: Promise<DesktopHardware> | undefined;

  async function sample(): Promise<DesktopHardware> {
    let cpuCount: number;
    try { cpuCount = os.availableParallelism(); }
    catch { cpuCount = os.cpus().length; }
    const result: DesktopHardware = {
      totalMemoryBytes: os.totalmem(),
      freeMemoryBytes: os.freemem(),
      cpuCount: Math.max(1, Math.floor(cpuCount)),
      platform: os.platform(),
      arch: os.arch(),
      diskScope: 'app-data-volume',
    };
    try {
      const disk = await fs.statfs(dataDirectory);
      const bytes = Math.max(0, disk.bavail) * disk.bsize;
      if (Number.isSafeInteger(bytes) && disk.bsize > 0) result.freeDiskBytes = bytes;
    } catch {
      // Some filesystems/platforms do not implement statfs. Keep real memory/CPU
      // data and omit disk availability instead of inventing a capacity.
    }
    return result;
  }

  return async () => {
    const now = Date.now();
    if (cached && now >= cached.at && now - cached.at < sampleLifetimeMs) return { ...cached.value };
    if (!pending) {
      pending = sample().then(value => { cached = { at: Date.now(), value }; return value; });
    }
    const current = pending;
    try { return { ...await current }; }
    finally { if (pending === current) pending = undefined; }
  };
}
