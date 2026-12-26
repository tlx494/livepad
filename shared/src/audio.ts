// LPA1 audio frame codec. Header 16 bytes little-endian: magic "LPA1",
// int64 session time of the first sample (ms), uint32 sequence; then
// 16-bit signed mono PCM at 16 kHz.
import { AUDIO_HEADER_BYTES, AUDIO_MAGIC, type AudioFrame } from "./protocol.js";

const MAGIC = [0x4c, 0x50, 0x41, 0x31]; // "LPA1"

export function encodeAudioFrame(t: number, seq: number, pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(AUDIO_HEADER_BYTES + pcm.length * 2);
  const dv = new DataView(out.buffer);
  MAGIC.forEach((b, i) => dv.setUint8(i, b));
  dv.setBigInt64(4, BigInt(Math.round(t)), true);
  dv.setUint32(12, seq >>> 0, true);
  for (let i = 0; i < pcm.length; i++) dv.setInt16(AUDIO_HEADER_BYTES + i * 2, pcm[i]!, true);
  return out;
}

/** Returns null if the frame is too short, has the wrong magic or an odd PCM length. */
export function decodeAudioFrame(bytes: Uint8Array): AudioFrame | null {
  if (bytes.length < AUDIO_HEADER_BYTES || (bytes.length - AUDIO_HEADER_BYTES) % 2 !== 0) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < 4; i++) if (dv.getUint8(i) !== MAGIC[i]) return null;
  const t = Number(dv.getBigInt64(4, true));
  const seq = dv.getUint32(12, true);
  const n = (bytes.length - AUDIO_HEADER_BYTES) / 2;
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = dv.getInt16(AUDIO_HEADER_BYTES + i * 2, true);
  return { t, seq, pcm };
}

export { AUDIO_MAGIC };
