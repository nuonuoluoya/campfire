'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { build, extract, lockPositions, compileExtra, compileRemote, simulate } = require('../scripts/content')
const schema = require('../miniprogram/data/schema')
const source = path.resolve(__dirname, '../../行旅手记')
const server = 'https://example.invalid/guides'
const clone = x => JSON.parse(JSON.stringify(x))

function library() {
  const file = require.resolve('../miniprogram/lib/library')
  delete require.cache[file]
  return require(file)
}

function entry(id) {
  const D = {
    id, title: '测试卷 ' + id, version: '1.0', scope: '样例', sources: [],
    chapters: [{ title: '城外', intro: '', steps: [
      { title: '入城', tip: '', items: [['must', '主线', '先过桥', '', 0], ['skip', '对话', '打招呼', '', 1]] },
      { title: '返程', tip: '', items: [['get', '支线', '摘花', '', 1]] }
    ] }],
    collections: [{ title: '花草', note: '', rows: [['月季', '桥西', '', 0], ['梅花', '桥东', '', 0]] }]
  }
  return [id + '.json', { tag: '示例', D }]
}

function serve(t, n) {
  const output = new Map()
  const data = Array.from({ length: n }, (_, i) => entry('test-' + i))
  const books = compileExtra(data, library().local(), Object.create(null), output)
  const cache = new Map()
  const seen = []
  const api = {
    offline: false, currentSize: 0,
    request(req) {
      seen.push(req.url)
      assert.equal(req.dataType, 'text')
      assert.equal(req.method, 'GET')
      assert.ok(req.url.startsWith(server + '/'))
      const file = 'static' + req.url.slice(server.length)
      if (api.offline) req.fail({})
      else req.success({ statusCode: output.has(file) ? 200 : 404, data: output.get(file) })
    },
    getStorageSync(key) { return cache.has(key) ? clone(cache.get(key)) : '' },
    setStorageSync(key, value) { cache.set(key, clone(value)) },
    getStorageInfoSync() { return { currentSize: api.currentSize, limitSize: 10240 } }
  }
  const previous = global.wx
  global.wx = api
  t.after(() => { if (previous) global.wx = previous; else delete global.wx })
  return { cache, seen, books, api, output }
}

test('书架只读索引，三册可离线打开且进度计数与原始数据吻合', async () => {
  const lib = library()
  const local = lib.local()
  assert.equal(local.length, 3)
  for (const m of local) assert.equal(require.cache[require.resolve('../miniprogram/data/' + m.id)], undefined)
  assert.deepEqual(await lib.catalog(''), local)
  assert.deepEqual(local.map(m => [m.id, m.chapters, m.steps, m.tasks, m.total, m.items]), [
    ['yijian', 15, 55, 237, 228, 1557], ['first', 6, 35, 189, 180, 1043], ['second', 11, 44, 203, 192, 1765]
  ])
  for (const m of local) {
    const d = await lib.load(m.id)
    assert.deepEqual(schema.describe(d, m.tag, m.theme, m), m)
    assert.ok(d.sources.length > 0)
  }
  await assert.rejects(lib.load('not-there'))
})

test('内置检索词可用于系列、类型、简拼和常用简称，客户端修改别名不污染索引', () => {
  const lib = library()
  const games = lib.local()
  assert.deepEqual(games.map(g => g.series), ['逸剑风云决', '空之轨迹', '空之轨迹'])
  assert.deepEqual(games.map(g => g.genre), ['武侠 RPG', '日式 RPG', '日式 RPG'])
  for (const [index, word] of [[0, 'yjfyj'], [1, '空轨FC'], [2, 'kzgjsc']]) {
    assert.ok(games[index].aliases.includes(word))
  }
  games[0].aliases.length = 0
  assert.ok(lib.local()[0].aliases.includes('yjfyj'))
})

test('示例稿可直接生成分册，单册重发只修订本册目录，其他书目和正文版本保留', t => {
  const local = library().local()
  const locks = Object.create(null)
  const output = new Map()
  const sample = clone(require('../docs/示例攻略.json'))
  const first = compileExtra([['river.json', sample], entry('other')], local, locks, output)
  const manifest = output.get('static/catalog.json')
  const initial = first.find(m => m.id === 'river')
  assert.equal(initial.series, sample.series)
  assert.equal(initial.genre, sample.genre)
  assert.deepEqual(initial.aliases, sample.aliases)
  const bodyPath = 'static/books/river.' + initial.rev + '.json'
  assert.deepEqual(JSON.parse(output.get(bodyPath)), sample.D)
  const folder = path.resolve(__dirname, 'mock/content')
  const catalog = path.resolve(__dirname, 'mock/static/catalog.json')
  sample.aliases = ['dklx', '渡口手记']
  const files = new Map([[path.join(folder, 'river.json'), JSON.stringify(sample)], [catalog, manifest]])
  const exists = fs.existsSync, read = fs.readFileSync
  t.mock.method(fs, 'existsSync', f => files.has(f) || exists(f))
  t.mock.method(fs, 'readFileSync', (f, ...options) => files.has(f) ? files.get(f) : read(f, ...options))
  const delta = new Map()
  const updated = compileRemote(folder, catalog, 'river', local, locks, delta)
  assert.deepEqual(updated.find(m => m.id === 'other'), first.find(m => m.id === 'other'))
  assert.deepEqual(updated.find(m => m.id === 'river').aliases, sample.aliases)
  assert.equal(delta.get(bodyPath), output.get(bodyPath))
  assert.notEqual(delta.get('static/catalog.json'), manifest)
  assert.equal(delta.size, 2)
  assert.throws(() => compileRemote(folder, catalog, '../first', local, locks, delta), /id/)
})

test('可选检索字段限制同时适用于构建和客户端目录解析，旧格式仍可读', () => {
  const source = entry('demo')[1]
  const base = schema.describe(source.D, source.tag, 'green')
  assert.ok(!('aliases' in base))
  const accepted = { series: '甲'.repeat(50), genre: '乙'.repeat(30), aliases: Array(10).fill('合法') }
  assert.deepEqual(schema.describe(source.D, source.tag, 'green', accepted), { ...base, ...accepted })
  for (const invalid of [{ series: '甲'.repeat(51) }, { genre: '乙'.repeat(31) }, { aliases: 'abc' },
    { aliases: [1] }, { aliases: Array(11).fill('abc') }]) {
    assert.throws(() => schema.describe(source.D, source.tag, 'green', invalid))
    const books = [{ ...base, ...invalid }]
    assert.throws(() => schema.checkCatalog({ format: 1, rev: schema.revision(books), books }, []))
  }
})

test('带系列与别名的 300 册静态和合并目录均低于 512 KiB，超限在写入前失败', () => {
  const report = simulate(300)
  assert.equal(report.local, 3)
  assert.equal(report.remote, 297)
  assert.ok(report.catalogBytes > 0 && report.catalogBytes < 512 * 1024)
  assert.ok(report.combinedBytes > report.catalogBytes && report.combinedBytes < 512 * 1024)
  const huge = Array.from({ length: 300 }, (_, i) => {
    const file = entry('oversize-' + i)
    file[1].aliases = Array(10).fill('测'.repeat(60))
    return file
  })
  const output = new Map()
  assert.throws(() => compileExtra(huge, [], Object.create(null), output), /目录超出 512 KiB/)
  assert.ok(!output.has('static/catalog.json'))
})

test('原 HTML 的 D 对象逐字段一致，换行格式不影响提取', { skip: !fs.existsSync(source) }, async () => {
  const lib = library()
  const result = build({ check: true })
  assert.deepEqual(result.local, lib.local())
  for (const f of fs.readdirSync(source).filter(f => /^0[123]-.*\.html$/.test(f))) {
    const { D } = extract(fs.readFileSync(path.join(source, f), 'utf8').replace(/\r?\n/g, '\r\n'))
    assert.deepEqual(await lib.load(D.id), D)
  }
})

test('旧存档的步骤、任务、收集顺序不可改写，允许修订说明和末尾扩充', () => {
  const original = entry('demo')[1].D
  const old = lockPositions(original)
  for (const change of [
    d => d.chapters[0].steps.reverse(),
    d => d.chapters[0].steps[0].items.reverse(),
    d => d.collections[0].rows.reverse(),
    d => d.collections[0].rows.pop()
  ]) {
    const d = clone(original)
    change(d)
    assert.throws(() => lockPositions(d, old), /修改或移动/)
  }
  const append = clone(original)
  append.chapters[0].steps[0].tip = '新提示'
  append.collections[0].rows.push(['桂花', '桥北', '', 0])
  append.chapters[0].steps[0].items.push(['get', '支线', '搭船', '', 0])
  const next = lockPositions(append, old)
  assert.notEqual(next.hash, old.hash)
  assert.throws(() => lockPositions(original, next), /修改或移动/)
})

test('三册加 297 册模拟扩容，启动只拉目录，打开单册合并并发，重启离线命中缓存', async t => {
  const { api, seen, books, output } = serve(t, 297)
  const lib = library()
  assert.equal(output.size, 298)
  assert.equal((await lib.catalog(server + '/')).length, 300)
  assert.deepEqual(seen, [server + '/catalog.json'])
  const m = books[296]
  const [a, b] = await Promise.all([lib.load(m.id), lib.load(m.id)])
  assert.equal(a.id, m.id)
  assert.deepEqual(a, b)
  assert.equal(seen.length, 2)
  assert.equal(seen[1], server + '/books/' + m.id + '.' + m.rev + '.json')
  await lib.load(m.id)
  assert.equal(seen.length, 2)
  api.offline = true
  const fresh = library()
  assert.equal((await fresh.catalog(server)).length, 300)
  assert.match(fresh.warning(), /上次目录/)
  assert.deepEqual(await fresh.load(m.id), a)
  await assert.rejects(fresh.load(books[0].id))
  assert.equal((await fresh.catalog('')).length, 3)
  assert.equal(fresh.warning(), '')
})

test('空间不足时仍可在线阅读，缓存上限三册且不会挤占预留的存档空间', async t => {
  const { cache, api, books } = serve(t, 5)
  api.currentSize = 8100
  let lib = library()
  await lib.catalog(server)
  assert.equal((await lib.load(books[0].id)).id, books[0].id)
  assert.equal(cache.size, 0)
  api.currentSize = 0
  lib = library()
  await lib.catalog(server)
  for (const m of books) await lib.load(m.id)
  assert.equal([...cache.keys()].filter(key => /:book\d+$/.test(key)).length, 3)
  api.offline = true
  await assert.rejects(lib.load(books[0].id))
  assert.equal((await lib.load(books[4].id)).id, books[4].id)
})

test('拒绝无效来源、损坏分册、错误目录及与内置游戏重复的 id', async t => {
  const { output, seen, books } = serve(t, 2)
  const lib = library()
  assert.equal((await lib.catalog('http://example.invalid')).length, 3)
  assert.equal(seen.length, 0)
  assert.equal((await lib.catalog(server)).length, 5)
  const m = books[0]
  const file = 'static/books/' + m.id + '.' + m.rev + '.json'
  output.set(file, output.get(file).replace('桥西', '桥南'))
  await assert.rejects(lib.load(m.id), /版本/)
  output.set('static/catalog.json', '{}')
  assert.equal((await lib.catalog(server)).length, 5)
  assert.match(lib.warning(), /上次目录/)
  for (const id of ['first', 'abc/def', '../yijian']) {
    assert.throws(() => compileExtra([entry(id)], lib.local(), Object.create(null), new Map()))
  }
})
