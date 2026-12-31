'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { revision } = require('../miniprogram/data/schema')
const config = require('../miniprogram/config')
const event = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } })
const art = '/9j/' + 'A'.repeat(2048) + '/9k='

// 用同一主题和打乱的图号排除按颜色、书架位置或列表顺序选图的可能。
const samples = [8, 4, 9, 11, 5, 3, 1, 10, 2, 6, 7].map((coverIndex, i) => ({
  id: 'sample-' + i, title: '样书 ' + String.fromCharCode(75 - i), version: '1', rev: '1234abcd',
  theme: 'green', tag: '测试', chapters: 1, steps: 2, tasks: 2, total: 2, groups: 1, items: 1, coverIndex
}))

async function launch(t, fullAccess) {
  const previous = { wx: global.wx, Page: global.Page }
  const saved = { ...config }
  Object.assign(config, { apiBase: 'https://test.invalid/journey', cloudEnv: '' })
  const session = { fullAccess, books: samples.slice(), calls: [], writes: [] }
  let page
  global.Page = def => {
    page = { ...def, data: structuredClone(def.data), setData(patch, cb) {
      Object.assign(this.data, structuredClone(patch))
      if (cb) cb.call(this)
    } }
  }
  global.wx = {
    getWindowInfo: () => ({ windowWidth: 375, windowHeight: 812 }),
    getStorageInfoSync: () => ({ keys: [] }),
    getStorageSync() {},
    setStorageSync(key, value) { session.writes.push(structuredClone(value)) },
    pageScrollTo() {},
    login: ({ success }) => success({ code: 'test-code' }),
    request({ url, data, success, fail }) {
      if (session.offline) return fail()
      const reply = body => success({ statusCode: 200, data: { ok: true, ...body } })
      if (url.endsWith('/session')) return reply({ token: 'test-token' })
      session.calls.push(data.op)
      if (data.op === 'list') {
        const items = [samples[9], samples[3]].map(({ id }, i) => ({
          id, rev: 1, at: 0, count: 1, total: 2, updated: 100 - i
        }))
        return reply({ profile: 'reader', fullAccess: session.fullAccess, items, more: false })
      }
      if (data.op === 'catalog' && session.fullAccess) {
        const books = session.books.slice()
        const send = () => reply({ catalog: { format: 1, rev: revision(books), books, art } })
        if (session.delay) session.resume = send
        else send()
        return
      }
      reply({ ok: false, code: 'FORBIDDEN' })
    }
  }
  t.after(() => {
    if (page) page.onUnload()
    Object.assign(global, previous)
    Object.assign(config, saved)
  })
  const desk = '../miniprogram/pages/desk/index'
  for (const path of [desk, '../miniprogram/lib/library', '../miniprogram/lib/vault']) {
    delete require.cache[require.resolve(path)]
  }
  const library = require('../miniprogram/lib/library')
  t.mock.method(library, 'publicCatalog', async () => ({ books: library.local(), warning: '' }))
  require(desk)
  page.onLoad()
  await page.starting
  assert.equal(page.data.blocked, false)
  return { page, session }
}

function assertPublicOnly(page) {
  assert.deepEqual(page.data.books.map(b => b.id), ['yijian'])
  assert.equal(page.data.books[0].localCover, true)
  assert.equal(page.data.coverSheet, '')
  assert.ok(!JSON.stringify(page.data).includes(art))
}

test('12 册封面随书走，最近游玩、名称排序、搜索、进度筛选和目录重排均不串图', async t => {
  const { page, session } = await launch(t, true)
  assert.equal(page.data.coverSheet, 'data:image/jpeg;base64,' + art)
  assert.equal(page.data.books.length, 12)
  assert.deepEqual(page.data.books.slice(0, 2).map(b => b.id), [samples[9].id, samples[3].id])
  assert.equal(page.data.books.find(b => b.id === 'yijian').localCover, true)
  const styles = new Map()
  for (const { id, coverIndex } of samples) {
    const row = page.data.books.find(b => b.id === id)
    assert.equal(row.coverIndex, coverIndex)
    assert.ok(!row.localCover)
    // 3 列 4 行的图集保留左上角，第一册从第一行中格开始。
    const position = row.coverStyle.match(/background-position:\s*([\d.]+)%\s+([\d.]+)%/)
    assert.ok(position, id)
    assert.equal(Number(position[1]), [0, 50, 100][coverIndex % 3])
    assert.ok(Math.abs(Number(position[2]) - Math.floor(coverIndex / 3) * 100 / 3) < 0.01, id)
    styles.set(id, row.coverStyle)
  }
  assert.equal(new Set(styles.values()).size, 11)
  function check(count) {
    assert.equal(page.data.books.length, count)
    assert.ok(!JSON.stringify(page.data.books).includes(art))
    for (const row of page.data.books) {
      if (row.id !== 'yijian') assert.equal(row.coverStyle, styles.get(row.id), row.id)
    }
  }
  page.classify(event({ key: 'order' }, 2))
  check(12)
  assert.deepEqual(page.data.books.filter(b => !b.localCover).map(b => b.id),
    samples.slice().reverse().map(b => b.id))
  page.queryShelf(event({}, samples[5].title))
  check(1)
  assert.equal(page.data.books[0].id, samples[5].id)
  page.queryShelf(event({}, ''))
  page.bookFilter(event({ i: 1 }))
  check(2)
  page.bookFilter(event({ i: 0 }))
  page.classify(event({ key: 'order' }, 1))
  session.books.reverse()
  await page.refreshLibrary()
  check(12)
})

test('普通读者只用公开册的本地封面，不请求私有目录和图集', async t => {
  const { page, session } = await launch(t, false)
  assertPublicOnly(page)
  assert.deepEqual(session.calls, ['list'])
})

test('前台断网保留已验证会话的封面，私有图集不写入持久存储', async t => {
  const { page, session } = await launch(t, true)
  const original = page.data.coverSheet
  assert.ok(original)
  session.offline = true
  await page.refreshLibrary()
  assert.equal(page.data.coverSheet, original)
  assert.equal(page.data.books.length, 12)
  assert.ok(!JSON.stringify(session.writes).includes(art))
})

test('回到前台时失去授权，清空私有图集，迟到的旧目录不能恢复封面', async t => {
  const { page, session } = await launch(t, true)
  assert.ok(page.data.coverSheet)
  session.delay = true
  const pending = page.refreshLibrary()
  await new Promise(resolve => setImmediate(resolve))
  page.onHide()
  session.fullAccess = false
  await page.onShow()
  assertPublicOnly(page)
  session.resume()
  await pending
  assertPublicOnly(page)
})
