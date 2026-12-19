export async function loadMatcher() {
  const bytes = await (await fetch(new URL('sift.wasm', import.meta.url))).arrayBuffer();
  const {instance} = await WebAssembly.instantiate(bytes);
  const {memory, match} = instance.exports;

  return (left, right, ratio, mutual) => {
    const a = left.getBuffer('u8');
    const b = right.getBuffer('u8');
    try {
      const n = a.data.length / 128, m = b.data.length / 128;
      if (!Number.isInteger(n) || !Number.isInteger(m) || Math.min(n, m) < 2) {
        throw new Error('Invalid SIFT descriptor dimensions');
      }
      const extra = (n + m) * 140 - memory.buffer.byteLength;
      if (extra > 0) memory.grow(Math.ceil(extra / 65536));
      const descriptors = new Uint8Array(memory.buffer);
      descriptors.set(a.data);
      descriptors.set(b.data, a.data.length);
      match(n, m, mutual);
      const rows = new Uint32Array(memory.buffer, (n + m) * 128, (n + m) * 3);
      // OpenCV exposes float32 distances. Round each root before the ratio test.
      const best = i => Math.fround(Math.sqrt(rows[3*i])) < ratio * Math.fround(Math.sqrt(rows[3*i+1]))
        ? rows[3*i+2] : -1;
      const result = [];
      for (let i = 0; i < n; i++) {
        const j = best(i);
        if (j >= 0 && (!mutual || best(n+j) === i)) result.push(i, j);
      }
      return Int32Array.from(result);
    } finally {
      a.release();
      b.release();
    }
  };
}
