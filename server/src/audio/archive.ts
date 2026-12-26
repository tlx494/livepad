// Mic audio housekeeping. WAV is 115 MB an hour and the disk is tight, so a
// finished mic run is converted to AAC (afconvert, about 14 MB an hour) and
// session audio older than 30 days is deleted when the server starts. The
// per-frame stamps file stays next to the audio until the audio goes.
import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";

/** Runs afconvert with these arguments; rejects on failure. */
export type Converter = (args: string[]) => Promise<void>;

export const afconvert: Converter = (args) =>
  new Promise((ok, fail) => {
    execFile("/usr/bin/afconvert", args, { timeout: 120_000 }, (e) => (e ? fail(e) : ok()));
  });

export const AUDIO_MAX_AGE_DAYS = 30;

/** Fixes the RIFF and data sizes of a WAV whose writer never closed (server killed mid-run). */
export function repairWavHeader(path: string): void {
  const size = statSync(path).size;
  if (size < 44) return;
  const fd = openSync(path, "r+");
  const b = Buffer.alloc(4);
  b.writeUInt32LE(size - 8);
  writeSync(fd, b, 0, 4, 4);
  b.writeUInt32LE(size - 44);
  writeSync(fd, b, 0, 4, 40);
  closeSync(fd);
}

/** WAV -> AAC (.m4a) beside it; the WAV is removed only when the AAC file exists. */
export async function compressAudio(wavPath: string, run: Converter = afconvert): Promise<string | undefined> {
  const out = wavPath.replace(/\.wav$/i, ".m4a");
  try {
    await run(["-f", "m4af", "-d", "aac", "-b", "32000", wavPath, out]);
  } catch {
    return undefined;
  }
  if (!existsSync(out) || statSync(out).size === 0) return undefined;
  rmSync(wavPath, { force: true });
  return out;
}

/** Delete audio older than maxAgeDays, also that of designs in the trash. Safe while a recording runs. */
export function deleteOldAudio(dataDir: string, now = Date.now(), maxAgeDays = AUDIO_MAX_AGE_DAYS): number {
  const cutoff = now - maxAgeDays * 24 * 3600 * 1000;
  let deleted = 0;
  for (const root of [dataDir, join(dataDir, ".trash")]) {
    if (!existsSync(root)) continue;
    for (const ses of readdirSync(root)) {
      const dir = join(root, ses, "audio");
      if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).mtimeMs >= cutoff) continue;
        rmSync(p, { force: true });
        deleted++;
      }
    }
  }
  return deleted;
}

/** Server start: delete audio older than maxAgeDays, compress any WAV left from a run that never closed. */
export async function sweepAudio(dataDir: string, now = Date.now(), run: Converter = afconvert, maxAgeDays = AUDIO_MAX_AGE_DAYS): Promise<{ deleted: number; compressed: number }> {
  const r = { deleted: deleteOldAudio(dataDir, now, maxAgeDays), compressed: 0 };
  if (!existsSync(dataDir)) return r;
  for (const ses of readdirSync(dataDir)) {
    const dir = join(dataDir, ses, "audio");
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    for (const f of readdirSync(dir)) {
      if (!/\.wav$/i.test(f)) continue;
      const p = join(dir, f);
      if (statSync(p).mtimeMs >= now) continue; // a run that started after the server did
      repairWavHeader(p);
      if (await compressAudio(p, run)) r.compressed++;
    }
  }
  return r;
}
