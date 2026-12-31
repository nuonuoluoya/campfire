'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const schema = require('../miniprogram/data/schema')
const guide = require('../content/yijian.json')
const visible = require('../miniprogram/data/index').books.map(m => m.id)
const publicMeta = { ...schema.describe(guide.D, guide.tag, guide.theme, guide), endingKey: guide.endingKey }
const publicCatalog = { format: 1, books: [publicMeta], rev: schema.revision([publicMeta]) }
const config = require('../miniprogram/config')
const apiBase = 'https://test.invalid/journey'
const catalogUrl = 'https://test.invalid/guides'
const book = {
  id: 'private-test', title: '私有测试卷', version: '1', scope: '', sources: [],
  chapters: [{ title: '序章', intro: '', steps: [
    { title: '出发', tip: '', items: [['must', '主线', '领取测试地图', '', 0]] }
  ] }],
  collections: [{ title: '道具', note: '', rows: [['地图', '领取', '', 0]] }]
}
const meta = schema.describe(book, '测试', 'green')
const catalog = { format: 1, books: [meta], rev: schema.revision([meta]) }
const settle = () => new Promise(resolve => setImmediate(resolve))
const publicEvent = { currentTarget: { dataset: { id: 'yijian' } } }
const cacheKey = 'journey:library:v1:public:2:yijian'
const cached = () => ({ base: catalogUrl, meta: publicMeta, body: guide.D })

async function launch(t, fullAccess, denial, options = {}) {
  const previous = { wx: global.wx, Page: global.Page }
  const saved = { ...config }
  Object.assign(config, { apiBase, catalogUrl, cloudEnv: '' })
  // 曾经匿名下载过同版本的目录和正文，均不能代替当前账号的授权。
  const storage = options.storage || new Map([
    ['journey:library:v1:catalog', { base: catalogUrl, data: catalog }],
    ['journey:library:v1:slots', [{ base: catalogUrl, id: book.id, rev: meta.rev, slot: 0 }]],
    ['journey:library:v1:book0', book]
  ])
  const calls = [], writes = [], downloads = []
  let offline = !!options.offline, reconnect
  let profile = fullAccess ? 'owner' : 'reader'
  let page
  global.Page = def => {
    page = { ...def, data: structuredClone(def.data), setData(patch, cb) {
      Object.assign(this.data, structuredClone(patch))
      if (cb) cb()
    } }
  }
  global.wx = {
    getWindowInfo: () => ({ statusBarHeight: 24 }),
    getStorageInfoSync: () => ({ keys: [...storage.keys()], currentSize: options.used || 0, limitSize: 10240 }),
    getStorageSync: key => structuredClone(storage.get(key)),
    setStorageSync(key, value) {
      writes.push(JSON.stringify(value))
      storage.set(key, structuredClone(value))
    },
    removeStorageSync: key => storage.delete(key),
    showToast() {}, pageScrollTo() {},
    onNetworkStatusChange(fn) { reconnect = fn },
    login: ({ success, fail }) => offline ? fail() : success({ code: 'test-code' }),
    request({ url, method, header, data, success, fail }) {
      const reply = (body, statusCode = 200) => success({ statusCode, data: JSON.parse(JSON.stringify(body)) })
      if (offline) return fail()
      if (method === 'GET' && !header?.Authorization) {
        downloads.push(url)
        if (url === catalogUrl + '/catalog.json') return reply(options.catalog || publicCatalog)
        const target = options.catalog?.books[0] || publicMeta
        if (target.id === 'yijian' && url === catalogUrl + '/books/' + target.id + '.' + target.rev + '.json') {
          if (options.failDownload) return fail()
          return reply(options.guide || guide.D)
        }
      }
      if (method === 'POST' && url === apiBase + '/session' && data.code === 'test-code') {
        return reply({ ok: true, token: 'test-token' })
      }
      if (method !== 'POST' || url !== apiBase + '/journal' || header.Authorization !== 'Bearer test-token') {
        calls.push('unexpected')
        return fail()
      }
      calls.push(data.op)
      if (data.op === 'list' && !data.profile) return reply({ ok: true, profile, fullAccess, items: [], more: false })
      if (data.profile !== profile) return reply({ ok: false, code: 'AUTH' }, 403)
      if (data.op === 'list') return reply({ ok: true, profile, fullAccess, items: [], more: false })
      if (data.op === 'get') return reply({ ok: true, entry: null })
      if (data.op === 'save') return reply({ ok: true, rev: 1, updated: Date.now() })
      if (fullAccess && data.op === 'catalog') return reply({ ok: true, catalog })
      if (fullAccess && data.op === 'book' && data.id === book.id && data.rev === meta.rev && !denial) {
        return reply({ ok: true, book })
      }
      return reply({ ok: false, code: denial || 'FORBIDDEN' }, 403)
    }
  }
  t.after(async () => {
    page.onHide()
    await settle()
    page.onUnload()
    Object.assign(global, previous)
    Object.assign(config, saved)
    assert.ok(!calls.includes('unexpected'), '只有白名单内的书可以公开下载')
    assert.doesNotMatch(writes.join(''), /私有测试卷|领取测试地图/)
  })
  const path = require.resolve('../miniprogram/pages/desk/index')
  delete require.cache[require.resolve('../miniprogram/lib/library')]
  delete require.cache[require.resolve('../miniprogram/lib/vault')]
  delete require.cache[path]
  require(path)
  page.onLoad()
  page.onShow()
  await settle()
  assert.equal(page.data.blocked, !!options.blocked)
  assert.equal(page.data.busy, false)
  const ids = () => page.data.books.map(b => b.id)
  const open = () => page.openBook({ currentTarget: { dataset: { id: book.id } } })
  function revoke(switchUser) {
    fullAccess = false
    if (switchUser) profile = 'reader'
  }
  return { page, ids, open, calls, revoke, storage, downloads, writes,
    connect(value) { offline = !value; reconnect({ isConnected: value }) } }
}

test('断网冷启动只读公开缓存，翻页与勾选不创建新存档，重连后保留旧分支与进度', async t => {
  const saveKey = 'journey:2:' + apiBase + ':reader:yijian'
  const state = { at: 2, high: 4, done: { 'r0-2': true, 'b0-0': true }, notes: { 2: '旧笔记' }, stats: {} }
  const entry = { id: 'yijian', rev: 6, at: 2, count: 1, total: 228, updated: 17, dirty: true, conflict: 7,
    body: { state, snapshots: [{ name: '王家', stamp: 18, state }] } }
  const storage = new Map([[cacheKey, cached()], [saveKey, entry]])
  const initial = structuredClone(storage)
  const { page, ids, connect, calls } = await launch(t, false, null, { storage, offline: true })
  assert.equal(page.data.readOnly, true)
  assert.deepEqual(ids(), ['yijian'])
  assert.equal(page.data.books[0].started, false)
  await page.openBook(publicEvent)
  assert.equal(page.data.panel, 'route')
  assert.equal(page.data.high, guide.D.chapters.length - 1)
  page.jump({ currentTarget: { dataset: { n: 52 } } })
  assert.equal(page.data.at, 52)
  page.mark({ currentTarget: { dataset: { key: 'r52-6' } } })
  assert.equal(page.data.checked, 0)
  page.switchTo('collection')
  assert.equal(page.data.items, 1557)
  assert.deepEqual(calls, [])
  assert.deepEqual(storage, initial)
  connect(true)
  await settle()
  assert.equal(page.data.readOnly, false)
  assert.equal(page.data.panel, 'shelf')
  assert.equal(page.data.books[0].count, 1)
  await page.openBook(publicEvent)
  assert.deepEqual(page.s, state)
  assert.deepEqual(page.snapshots, entry.body.snapshots)
  assert.equal(page.data.conflict, true)
  assert.deepEqual(storage.get(saveKey), initial.get(saveKey))
  assert.ok(!calls.includes('save'))
})

test('身份验证失败时清除私有阅读界面，离线仍可查阅公开正文', async t => {
  const { page, open, ids, connect, storage } = await launch(t, true)
  await open()
  await settle()
  assert.equal(page.b.id, book.id)
  assert.equal(storage.get(cacheKey).body.id, 'yijian')
  page.onHide()
  connect(false)
  await page.onShow()
  assert.equal(page.data.readOnly, true)
  assert.equal(page.data.panel, 'shelf')
  assert.deepEqual(ids(), ['yijian'])
  assert.doesNotMatch(JSON.stringify(page.data), /私有测试卷|领取测试地图/)
  await page.openBook(publicEvent)
  assert.equal(page.b.id, 'yijian')
  assert.equal(page.data.readOnly, true)
})

test('拒绝匿名目录混入私有册，不写入未授权内容', async t => {
  const books = [publicMeta, meta]
  const { page, ids, downloads, storage } = await launch(t, false, null, {
    catalog: { format: 1, books, rev: schema.revision(books) }
  })
  assert.deepEqual(ids(), ['yijian'])
  assert.deepEqual(downloads, [catalogUrl + '/catalog.json'])
  assert.equal(storage.has(cacheKey), false)
  await page.openBook(publicEvent)
  assert.equal(page.data.panel, 'shelf')
})

test('缓存来源不匹配或正文损坏时，离线不得创建进度或显示损坏内容', async t => {
  for (const item of [{ ...cached(), base: 'https://other.invalid' }, { ...cached(), body: book }]) {
    await t.test(item.body.id, async t => {
      const storage = new Map([[cacheKey, item]])
      const { page, writes } = await launch(t, false, null, { offline: true, blocked: true, storage })
      await page.openBook(publicEvent)
      assert.equal(page.data.guide, null)
      assert.deepEqual(writes, [])
    })
  }
})

test('首次预取后的相同版本只更新目录，授权账号换成普通账号不能读私有正文', async t => {
  const { page, ids, revoke, downloads } = await launch(t, true)
  assert.deepEqual(ids(), ['yijian', book.id])
  page.onHide()
  revoke(true)
  await page.onShow()
  await page.start()
  assert.deepEqual(ids(), ['yijian'])
  assert.equal(downloads.filter(u => u.includes('/books/')).length, 1)
  await page.openBook(publicEvent)
  assert.equal(page.b.ending, 'r52-6')
})

test('新正文下载失败或版本不符沿用完整旧版，更新成功后自动切换并延续通关键', async t => {
  const next = structuredClone(guide.D)
  next.chapters[0].steps[0].tip += '修订'
  const books = [{ ...publicMeta, rev: schema.revision(next) }]
  const storage = new Map([[cacheKey, cached()]])
  const opts = { storage, catalog: { format: 1, books, rev: schema.revision(books) }, failDownload: true }
  const { page } = await launch(t, false, null, opts)
  assert.equal(page.catalog[0].rev, publicMeta.rev)
  opts.failDownload = false
  await page.refreshLibrary()
  assert.equal(page.catalog[0].rev, publicMeta.rev)
  assert.equal(storage.get(cacheKey).meta.rev, publicMeta.rev)
  await page.openBook(publicEvent)
  assert.equal(page.data.tip, guide.D.chapters[0].steps[0].tip)
  page.back()
  opts.guide = next
  await page.refreshLibrary()
  assert.equal(storage.get(cacheKey).meta.rev, books[0].rev)
  await page.openBook(publicEvent)
  assert.equal(page.b.ending, 'r52-6')
  assert.equal(page.b.steps[0].tip, next.chapters[0].steps[0].tip)
})

test('空间不足不挤占存档或删除其他缓存，已下载的公开册仍能阅读', async t => {
  const storage = new Map([['journey:2:other:unrelated', '旧数据']])
  const { page } = await launch(t, false, null, { storage, used: 7200 })
  assert.match(page.data.notice, /空间不足/)
  assert.equal(storage.has(cacheKey), false)
  await page.openBook(publicEvent)
  assert.equal(page.b.id, 'yijian')
  assert.equal(storage.get('journey:2:other:unrelated'), '旧数据')
})

test('授权账号通过登录会话读取目录及正文，私有内容不落盘', async t => {
  const { page, ids, open, calls } = await launch(t, true)
  assert.deepEqual(ids(), [...visible, book.id])
  await open()
  assert.ok(calls.includes('catalog') && calls.includes('book'))
  assert.equal(page.data.panel, 'route')
  assert.equal(page.data.guide.id, book.id)
  assert.equal(page.data.rows[0].title, '领取测试地图')
})

for (const flag of [false, undefined]) {
  test('没有完整权限时只下载公开攻略，忽略旧公共缓存，fullAccess=' + flag, async t => {
    const { page, ids, calls, downloads } = await launch(t, flag)
    assert.deepEqual(ids(), ['yijian'])
    assert.deepEqual(downloads, [catalogUrl + '/catalog.json', catalogUrl + '/books/yijian.' + publicMeta.rev + '.json'])
    await page.openBook({ currentTarget: { dataset: { id: 'yijian' } } })
    assert.equal(page.data.guide.id, 'yijian')
    assert.ok(calls.includes('list'))
    assert.ok(!calls.includes('catalog') && !calls.includes('book'))
  })
}

for (const switchUser of [false,true]) {
  test('回前台时重新验证，' + (switchUser ? '更换微信账号' : '旧授权失效') + '后撤下目录和正文', async t => {
    const { page, ids, open, revoke } = await launch(t, true)
    await open()
    page.onHide()
    await settle()
    revoke(switchUser)
    await page.onShow()
    assert.equal(page.data.panel, 'shelf')
    assert.deepEqual(ids(), visible)
    assert.doesNotMatch(JSON.stringify(page.data), /领取测试地图|私有测试卷/)
    if (switchUser) {
      assert.equal(page.data.blocked, true)
      await page.start()
      assert.equal(page.data.blocked, false)
      assert.deepEqual(ids(), visible)
    }
  })
}

for (const code of ['AUTH', 'FORBIDDEN']) {
  test('打开私有正文收到 ' + code + ' 后撤下所有扩展攻略', async t => {
    const { page, ids, open, calls } = await launch(t, true, code)
    assert.deepEqual(ids(), [...visible, book.id])
    await open()
    assert.ok(calls.includes('book'))
    assert.equal(page.data.panel, 'shelf')
    assert.equal(page.data.guide, null)
    assert.deepEqual(ids(), visible)
  })
}
