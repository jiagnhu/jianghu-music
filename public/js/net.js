// 查询结果缓存：短时间内重复打开不再请求；断网时用上次的结果顶上。
const FRESH_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 15_000;
const STORE = 'jianghu-queries';
const STORE_MAX = 200;
const memory = new Map();

const disk = async () => (globalThis.caches ? caches.open(STORE).catch(() => null) : null);

async function persist(url, data) {
  const box = await disk();
  if (!box) return;
  await box.delete(url); // 先删再存，让最近用过的排在后面
  await box.put(url, new Response(JSON.stringify(data)));
  const keys = await box.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - STORE_MAX)).map((k) => box.delete(k)));
}

export async function getJson(url, { signal, from }) {
  const hit = memory.get(url);
  if (hit && Date.now() - hit.at < FRESH_MS) return structuredClone(hit.data);
  try {
    const slow = AbortSignal.timeout(TIMEOUT_MS);
    const res = await fetch(url, { signal: signal ? AbortSignal.any([signal, slow]) : slow });
    if (!res.ok) throw new Error(`${from} 返回 ${res.status}`);
    const data = await res.json();
    memory.set(url, { at: Date.now(), data });
    persist(url, data).catch(() => {});
    return structuredClone(data);
  } catch (err) {
    if (signal?.aborted) throw err;
    const old = await (await disk())?.match(url);
    if (old) return old.json();
    if (err.name === 'TimeoutError') throw new Error(`${from} 响应太慢，请稍后再试`);
    throw err;
  }
}
