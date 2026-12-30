// 发送文件与 Range 支持，曲库和缓存共用。
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** 解析 Range 头。返回 null 表示发整个文件，false 表示范围无效。 */
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? false : { start, end };
}

/** 写好响应头并返回要发送的字节范围；范围无效时直接回 416 并返回 null。 */
export function startRange(req, res, size, type) {
  const range = parseRange(req.headers.range, size);
  if (range === false) {
    res.writeHead(416, { 'content-range': `bytes */${size}` });
    res.end();
    return null;
  }
  const { start, end } = range || { start: 0, end: size - 1 };
  const headers = {
    'content-type': type,
    'accept-ranges': 'bytes',
    'cache-control': 'no-cache',
    'content-length': size ? end - start + 1 : 0,
  };
  if (range) headers['content-range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(range ? 206 : 200, headers);
  return { start, end };
}

export async function sendFile(req, res, file, type) {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new HttpError(404, '文件不存在，可能已被移动，请重新扫描');
  const range = startRange(req, res, info.size, type);
  if (!range) return;
  if (req.method === 'HEAD' || !info.size) return void res.end();
  const stream = createReadStream(file, range);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
