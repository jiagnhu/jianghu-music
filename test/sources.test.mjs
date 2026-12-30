import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GENRES, cleanTerms, fixText, genreQuery, licenseName, parseLength, tracksFromMetadata } from '../public/js/sources/archive.js';
import { BROWSE, browse, isListed, isPlayable } from '../public/js/sources/audius.js';
import { toStation } from '../public/js/sources/radio.js';

const meta = {
  metadata: { identifier: 'demo', title: '专辑', creator: '乐队' },
  files: [
    { name: '10 End.flac', format: 'Flac', source: 'original', title: 'End', length: '61.5' },
    { name: '10 End_64kb.mp3', format: '64Kbps MP3', source: 'derivative', original: '10 End.flac' },
    { name: '10 End.mp3', format: 'VBR MP3', source: 'derivative', original: '10 End.flac', length: '1:01' },
    { name: 'd1/2 Start #1.flac', format: '24bit Flac', source: 'original', length: '02:03' },
    { name: 'd1/2 Start #1.mp3', format: 'VBR MP3', source: 'derivative', original: 'd1/2 Start #1.flac' },
    { name: '3 Stream.flac', format: 'Flac', source: 'original', private: 'true' },
    { name: '3 Stream.mp3', format: 'VBR MP3', source: 'derivative', original: '3 Stream.flac', title: 'Stream' },
    { name: 'cover.jpg', format: 'JPEG', source: 'original' },
  ],
};

test('同一首歌的多种格式合并，并各取最好的版本', () => {
  const tracks = tracksFromMetadata(meta);
  assert.deepEqual(tracks.map((t) => t.title), ['Stream', 'End', '2 Start #1']);
  const end = tracks[1];
  assert.equal(end.streams.lossless.label, 'FLAC');
  assert.equal(end.streams.standard.label, 'MP3 VBR');
  assert.equal(end.duration, 61.5);
  assert.equal(tracks[2].streams.lossless.url, 'https://archive.org/download/demo/d1/2%20Start%20%231.flac');
  assert.equal(tracks[0].streams.lossless, undefined, '不可公开下载的无损文件不能出现');
});

test('文件名对不上的无损和有损版本也算同一首歌', () => {
  const file = (name, format, title) => ({ name, format, title, source: 'original' });
  const tracks = tracksFromMetadata({
    metadata: { identifier: 'demo' },
    files: [
      file('01_A.flac', 'Flac', 'A'),
      file('01_A_320kb.mp3', '320Kbps MP3', 'A'),
      file('02_long-name.flac', 'Flac', 'B'),
      file('02_long.mp3', '320Kbps MP3', 'b'),
      file('03_C.mp3', 'VBR MP3', 'C'),
    ],
  });
  assert.deepEqual(tracks.map((t) => [t.title, Object.keys(t.streams).sort().join()]), [
    ['A', 'lossless,standard'],
    ['B', 'lossless,standard'],
    ['C', 'standard'],
  ]);
});

test('只取 78rpm 中文历史录音，老唱片不强求无损，常规曲风仍只要无损', () => {
  const chinese = GENRES.find((g) => g.id === 'chinese');
  assert.equal(chinese.name, '华语老唱片');
  const q = genreQuery('chinese');
  assert.match(q, /collection:78rpm/);
  assert.match(q, /language:\(chi/);
  assert.doesNotMatch(q, /format:Flac/, '老唱片不加无损限制');
  assert.doesNotMatch(q, /language:\(?.*\b(zh|chinese)\b.*\)?.*netlabels/i);
  assert.match(genreQuery('jazz'), /subject:jazz.*AND \(format:Flac OR format:"24bit Flac"\)/);
  assert.throws(() => genreQuery('nope'), /没有这个曲风/);
});

test('疗愈分类用逐一挑选的平静钢琴，不按格式过滤', () => {
  assert.equal(GENRES.find((g) => g.id === 'calm').name, '疗愈');
  const q = genreQuery('calm');
  assert.match(q, /identifier:\(/);
  assert.match(q, /satie-gnossienne-gymnopedie/);
  assert.doesNotMatch(q, /ErikSatie_201903|pianomusicoferik00sati/); // 唱片公司的录音，不能放
  assert.match(q, /musopen-chopin-complete-works-flac/);
  assert.doesNotMatch(q, /format:Flac/); // anyFormat：MP3 单曲也放进来
});

test('日本音乐只取 78rpm 与 CC 网络厂牌，挡住盗版商业专辑', () => {
  assert.equal(GENRES.find((g) => g.id === 'japanese').name, '日本音乐');
  const q = genreQuery('japanese');
  assert.match(q, /collection:78rpm/);
  assert.match(q, /collection:netlabels AND licenseurl:\*creativecommons\*/);
  assert.match(q, /language:\(jpn OR Japanese\)/);
  assert.doesNotMatch(q, /hifidelity|kpopstand|opensource_audio|anime-soundtracks/);
});

test('老唱片的 GBK 乱码标题还原成中文，正常标题不被误伤', () => {
  // 下面这串是「魏珏卿《珍珠塔"后哭塔"》1929年开明唱片」的 GBK 字节被当成单字节编码读出的结果
  assert.equal(fixText('ÎºçåÇä¡¶ÕäÖéËþ¡°ºó¿ÞËþ¡±¡·1929Äê¿ªÃ÷³ªÆ¬'), '魏珏卿《珍珠塔“后哭塔”》1929年开明唱片');
  assert.equal(fixText('Chee Lai - SONGS OF NEW CHINA'), 'Chee Lai - SONGS OF NEW CHINA');
  assert.equal(fixText('七线古琴独奏：醉渔唱晚'), '七线古琴独奏：醉渔唱晚');
  assert.equal(fixText(['群星']), '群星');
  assert.equal(fixText(undefined), undefined);
  assert.equal(fixText('Café del Mar'), 'Café del Mar'); // 偶有重音字母的西文标题不该被当成乱码
});

test('只有 MP3 和 OGG 的老唱片也能解析出可播放的曲目', () => {
  const tracks = tracksFromMetadata({
    metadata: { identifier: '78_demo', title: '苏州弹词', creator: '魏钰卿' },
    files: [
      { name: '01_side-a.mp3', format: 'VBR MP3', source: 'original', title: '珍珠塔', length: '3:14' },
      { name: '01_side-a.ogg', format: 'Ogg Vorbis', source: 'derivative', original: '01_side-a.mp3' },
      { name: 'cover.jpg', format: 'JPEG', source: 'original' },
    ],
  });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].title, '珍珠塔');
  assert.equal(tracks[0].artist, '魏钰卿');
  assert.equal(tracks[0].streams.standard.label, 'MP3 VBR');
  assert.equal(tracks[0].streams.lossless, undefined);
  assert.equal(tracks[0].duration, 194);
});

test('时长、授权和搜索词清洗', () => {
  assert.equal(parseLength('1:02:03'), 3723);
  assert.equal(parseLength('abc'), null);
  assert.equal(licenseName('http://creativecommons.org/licenses/by-nc-sa/3.0/us/'), 'CC BY-NC-SA');
  assert.equal(licenseName('http://creativecommons.org/publicdomain/zero/1.0/'), '公有领域');
  assert.deepEqual(cleanTerms('AC/DC (live) OR "月光" title:*'), ['AC', 'DC', 'live', 'or', '月光', 'title']);
  assert.deepEqual(cleanTerms('***'), []);
});

test('付费和未认证的曲目被过滤，电台标出音质', () => {
  const user = { is_verified: true };
  assert.equal(isListed({ user, is_streamable: true, access: { stream: true } }), true);
  assert.equal(isListed({ user, is_stream_gated: true }), false);
  assert.equal(isListed({ user: { is_verified: false }, access: { stream: true } }), false);
  const s = toStation({ stationuuid: '1', name: ' A ', codec: 'FLAC', bitrate: 0, url_resolved: 'https://x/y', favicon: 'http://insecure/i.png', tags: 'jazz,blues' });
  assert.deepEqual([s.title, s.cover, s.streams.lossless.label, s.live], ['A', '', 'FLAC', true]);
});

test('按流派浏览放宽到未认证的真·独立音乐人，但仍挡住付费和下架', () => {
  const unverified = { user: { is_verified: false }, is_streamable: true, access: { stream: true } };
  assert.equal(isPlayable(unverified), true); // 浏览时进得来
  assert.equal(isListed(unverified), false); // 搜索时仍被挡（防冒名）
  assert.equal(isPlayable({ ...unverified, is_stream_gated: true }), false);
  assert.equal(isPlayable({ ...unverified, is_delete: true }), false);
  assert.equal(BROWSE[0].id, 'hot'); // 第一项是综合热门，无 genre 参数
  assert.equal(BROWSE[0].genre, undefined);
  assert.ok(BROWSE.some((g) => g.genre === 'Hip-Hop/Rap'));
  assert.equal(typeof browse, 'function');
});
