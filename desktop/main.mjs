// 桌面版的后台服务，由 App.swift 启动。就绪后在标准输出写一行「READY 端口」。
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

const dataDir = process.env.JIANGHU_DATA || path.join(os.homedir(), 'Library/Application Support/JianghuMusic');
const musicDir = process.env.JIANGHU_MUSIC || path.join(os.homedir(), 'Music/江湖音乐');

// 外壳退出或崩溃时管道会断开，服务跟着退出，不留后台进程。
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));

const { server, library } = await createApp({ dataDir, musicDir });
let port = Number(process.env.JIANGHU_PORT) || 46807;
server.on('error', (err) => {
  if (err.code !== 'EADDRINUSE' || port === 0) throw err;
  port = 0; // 端口被占就让系统挑一个
  server.listen(0, '127.0.0.1');
});
server.on('listening', () => {
  console.log(`READY ${server.address().port}`);
  library.scan().catch((err) => console.error('扫描本地音乐失败：', err));
});
server.listen(port, '127.0.0.1');
