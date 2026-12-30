'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const schema = require('../miniprogram/data/schema')
const builtIn = require('../miniprogram/data/index').books.map(m => m.id)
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

async function launch(t, fullAccess, denial) {
  const previous = { wx: global.wx, Page: global.Page }
  const saved = { ...config }
  Object.assign(config, { apiBase, catalogUrl, cloudEnv: '' })
  // 曾经匿名下载过同版本的目录和正文，均不能代替当前账号的授权。
  const storage = new Map([
    ['journey:library:v1:catalog', { base: catalogUrl, data: catalog }],
    ['journey:library:v1:slots', [{ base: catalogUrl, id: book.id, rev: meta.rev, slot: 0 }]],
    ['journey:library:v1:book0', book]
  ])
  const calls = [], writes = []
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
    getStorageInfoSync: () => ({ keys: [...storage.keys()], currentSize: 0, limitSize: 10240 }),
    getStorageSync: key => structuredClone(storage.get(key)),
    setStorageSync(key, value) {
      writes.push(JSON.stringify(value))
      storage.set(key, structuredClone(value))
    },
    removeStorageSync: key => storage.delete(key),
    showToast() {}, pageScrollTo() {},
    login: ({ success }) => success({ code: 'test-code' }),
    request({ url, method, header, data, success, fail }) {
      const reply = (body, statusCode = 200) => success({ statusCode, data: JSON.parse(JSON.stringify(body)) })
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
    assert.ok(!calls.includes('unexpected'), '书库不得回退到匿名请求')
    assert.doesNotMatch(writes.join(''), /私有测试卷|领取测试地图/)
  })
  const path = require.resolve('../miniprogram/pages/desk/index')
  delete require.cache[path]
  require(path)
  page.onLoad()
  page.onShow()
  await settle()
  assert.equal(page.data.blocked, false)
  assert.equal(page.data.busy, false)
  const ids = () => page.data.books.map(b => b.id)
  const open = () => page.openBook({ currentTarget: { dataset: { id: book.id } } })
  function revoke(switchUser) {
    fullAccess = false
    if (switchUser) profile = 'reader'
  }
  return { page, ids, open, calls, revoke }
}

test('授权账号通过登录会话读取目录及正文，私有内容不落盘', async t => {
  const { page, ids, open, calls } = await launch(t, true)
  assert.deepEqual(ids(), [...builtIn, book.id])
  await open()
  assert.ok(calls.includes('catalog') && calls.includes('book'))
  assert.equal(page.data.panel, 'route')
  assert.equal(page.data.guide.id, book.id)
  assert.equal(page.data.rows[0].title, '领取测试地图')
})

for (const flag of [false, undefined]) {
  test('没有完整权限时只显示内置攻略，忽略旧公共缓存，fullAccess=' + flag, async t => {
    const { page, ids, calls } = await launch(t, flag)
    assert.deepEqual(ids(), builtIn)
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
    assert.deepEqual(ids(), builtIn)
    assert.doesNotMatch(JSON.stringify(page.data), /领取测试地图|私有测试卷/)
    if (switchUser) {
      assert.equal(page.data.blocked, true)
      await page.start()
      assert.equal(page.data.blocked, false)
      assert.deepEqual(ids(), builtIn)
    }
  })
}

for (const code of ['AUTH', 'FORBIDDEN']) {
  test('打开私有正文收到 ' + code + ' 后撤下所有扩展攻略', async t => {
    const { page, ids, open, calls } = await launch(t, true, code)
    assert.deepEqual(ids(), [...builtIn, book.id])
    await open()
    assert.ok(calls.includes('book'))
    assert.equal(page.data.panel, 'shelf')
    assert.equal(page.data.guide, null)
    assert.deepEqual(ids(), builtIn)
  })
}
