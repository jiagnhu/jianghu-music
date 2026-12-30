import assert from 'node:assert/strict';
import { test } from 'node:test';
import { choose, cleanTitle, lineAt, parseLyrics } from '../public/js/lyrics.js';

test('解析 LRC：多个时间、翻译行、偏移和标签', () => {
  const { synced, lines } = parseLyrics('[ti:测试]\r\n[offset:500]\n[00:10.50][00:30.50]甲\n[00:20.500]乙\n[00:20.500]B\n[00:25]\n');
  assert.equal(synced, true);
  assert.deepEqual(lines, [
    { time: 10, text: '甲' },
    { time: 20, text: '乙', sub: 'B' },
    { time: 24.5, text: '' },
    { time: 30, text: '甲' },
  ]);
  assert.deepEqual([0, 10, 24.4, 99].map((t) => lineAt(lines, t)), [-1, 0, 1, 3]);
});

test('没有时间轴的歌词保留段落', () => {
  assert.deepEqual(parseLyrics('\n一\n\n二\n\n'), { synced: false, lines: [{ text: '一' }, { text: '' }, { text: '二' }] });
});

test('查找前清理歌名', () => {
  assert.equal(cleanTitle('Queen of X >'), 'Queen of X');
  assert.equal(cleanTitle('Song (feat. Someone)'), 'Song');
  assert.equal(cleanTitle('Song feat. Someone Else'), 'Song');
  assert.equal(cleanTitle('Artist - Song', 'Artist'), 'Song');
  assert.equal(cleanTitle('99 Problems'), '99 Problems');
  assert.equal(cleanTitle('Song (Part Two)'), 'Song (Part Two)');
});

test('只选歌名歌手都对得上的；时长不符时不用时间轴', () => {
  const track = { title: '晴', artist: '甲', duration: 200 };
  const hit = (o) => ({ trackName: '晴', artistName: '甲', duration: 200, plainLyrics: '文字', syncedLyrics: '[00:01.00]同步', ...o });
  assert.equal(choose([hit({ duration: 150 }), hit()], track), '[00:01.00]同步');
  assert.equal(choose([hit({ duration: 150 })], track), '文字');
  assert.equal(choose([hit({ duration: 150, plainLyrics: null })], track), '同步');
  assert.equal(choose([hit({ artistName: '乙' }), hit({ trackName: '雨' })], track), null);
  assert.equal(choose([hit()], { ...track, artist: '' }), null);
});
