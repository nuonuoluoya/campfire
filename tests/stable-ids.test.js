'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const schema = require('../miniprogram/data/schema')
const book = require('../miniprogram/lib/book')
const { dispatch } = require('../server/core')
const { build, assignIds, stripV2, lockPositions, packInts, unpackInts, packKeys, unpackKeys } = require('../scripts/content')

const clone = x => JSON.parse(JSON.stringify(x))

function sampleGuide(id = 'stable-demo') {
  return {
    id, title: '稳定编号测试卷', version: '1.0', scope: '测试', sources: [],
    chapters: [
      {
        title: '第一章', intro: '起程',
        steps: [
          {
            title: '进城', tip: '',
            items: [
              ['must', '主线', '城门报到', '', 0],
              ['get', '支线', '帮铁匠买炭', '', 1]
            ]
          },
          {
            title: '出城', tip: '',
            items: [
              ['must', '主线', '击败盗贼', '', 0],
              ['skip', '对话', '向守卫道别', '', 0]
            ]
          }
        ]
      },
      {
        title: '第二章', intro: '远行',
        steps: [
          {
            title: '渡口', tip: '',
            items: [
              ['must', '主线', '登上渡船', '', 0]
            ]
          }
        ]
      }
    ],
    collections: [
      {
        title: '图鉴', note: '',
        rows: [
          ['木剑', '城门宝箱', '', 0],
          ['铁剑', '铁匠铺赠礼', '', 0],
          ['船票', '渡口领取', '', 1]
        ]
      }
    ]
  }
}

test('packInts / packKeys 与 unpack 系列函数可无损还原', () => {
  assert.deepEqual(packInts([0, 1, 2, 5, 6, 9]), ['0-2', '5-6', '9'])
  assert.deepEqual([...unpackInts(['0-2', '5-6', '9'])], [0, 1, 2, 5, 6, 9])
  const keys = ['r0-0', 'r0-1', 'r0-2', 'r0-5', 'r0-6', 'r12-0', 'b0-0', 'b0-1', 'b0-3']
  const packed = packKeys(keys)
  assert.deepEqual(packed, ['b0:0-1,3', 'r0:0-2,5-6', 'r12:0'])
  assert.deepEqual([...unpackKeys(packed)].sort(), [...keys].sort())
})

test('v1 稿件无损升级为 v2 稳定编号（含步骤 ID）后，插步骤、移任务并自动迁移老存档阅读位置', () => {
  const d = sampleGuide()
  const v1Lock = lockPositions(d)
  assert.equal(v1Lock.version, undefined)

  // 首次迁移固化原有步骤与条目编号，确保与老存档完全一致
  const migrated = assignIds(d, v1Lock)
  assert.equal(migrated.changed, true)
  assert.deepEqual(migrated.assignedSteps, [0, 1, 2])
  assert.equal(d.chapters[0].steps[0].id, 0)
  assert.equal(d.chapters[0].steps[1].id, 1)
  assert.equal(d.chapters[1].steps[0].id, 2)
  assert.equal(d.chapters[0].steps[0].items[0][5], 'r0-0')
  assert.equal(d.chapters[1].steps[0].items[0][5], 'r2-0')
  assert.equal(d.collections[0].rows[2][4], 'b0-2')

  const v2Lock = lockPositions(d, v1Lock)
  assert.equal(v2Lock.version, 2)
  assert.deepEqual(v2Lock.steps, ['0-2'])
  assert.equal(v2Lock.maxSteps, 3)

  // 拒绝从 v2 退回无显式编号稿件
  assert.throws(() => lockPositions(sampleGuide(), v2Lock), /不能退回/)

  // 模拟老用户存档：停留在旧第 2 步「渡口」（无 atId/highId），已勾选 r1-0、r2-0 和 b0-2
  const oldSave = {
    ...book.fresh(), at: 2, high: 2, cleared: true,
    done: { 'r1-0': true, 'r2-0': true, 'b0-2': true },
    notes: { 2: '准备上船' }
  }

  // 1) 把「击败盗贼」(r1-0) 提前到第一章第 0 步最前面，并插入一条新的无编号任务
  const movedItem = d.chapters[0].steps[1].items.shift()
  d.chapters[0].steps[0].items.unshift(['get', '支线', '提前和村长寒暄', '', 0])
  d.chapters[0].steps[0].items.unshift(movedItem)

  // 2) 在第一章和第二章之间插入全新步骤（无 id）和无编号任务
  d.chapters[0].steps.push({
    title: '山路埋伏', tip: '',
    items: [['must', '主线', '解救商队', '', 1]]
  })

  // 3) 调换收集表顺序，并在最前面插入新收集项
  d.collections[0].rows.reverse()
  d.collections[0].rows.unshift(['银剑', '山路宝箱', '', 0])

  // 未分配新步骤/新条目的稳定编号前，lockPositions 拦截
  assert.throws(() => lockPositions(d, v2Lock), /未分配稳定编号/)

  // 自动为新插入的 1 个步骤（id=3）和 3 条内容分配从未使用过的编号
  const added = assignIds(d, v2Lock)
  assert.equal(added.changed, true)
  assert.deepEqual(added.assignedSteps, [3])
  assert.equal(added.assigned.length, 3)
  assert.equal(new Set(added.assigned).size, 3)
  for (const k of added.assigned) {
    assert.match(k, /^[rb]\d+-\d+$/)
    assert.ok(!['r0-0', 'r0-1', 'r1-0', 'r1-1', 'r2-0', 'b0-0', 'b0-1', 'b0-2'].includes(k))
  }

  // 新结构通过 schema 与 v2 锁校验，且 endingKey 仍指向搬移后的 r2-0
  const meta = schema.describe(d, '示例', 'green', { endingKey: 'r2-0' })
  assert.equal(meta.endingKey, 'r2-0')
  assert.equal(meta.steps, 4)
  const nextLock = lockPositions(d, v2Lock)
  assert.deepEqual(nextLock.steps, ['0-3'])

  // 老存档在新版攻略上无损迁移：原「渡口」(id=2) 现位于步骤下标 3，at/high 自动前移到 3，笔记保持在 id=2！
  const indexed = book.indexBook(d)
  assert.equal(indexed.steps[3].id, 2)
  assert.equal(indexed.steps[3].title, '渡口')
  assert.equal(indexed.byKey['r1-0'].n, 0)
  const cleaned = book.clean(indexed, oldSave)
  assert.equal(cleaned.at, 3)
  assert.equal(cleaned.high, 3)
  assert.deepEqual(cleaned.done, oldSave.done)
  assert.deepEqual(cleaned.notes, { 2: '准备上船' })
})

test('交换逸剑风云决前两个步骤，新旧存档的阅读位置、最远进度与历史笔记均不错位', () => {
  const yijian = clone(require('../content/yijian.json').D)
  const oldBook = book.indexBook(yijian)
  const s0Title = yijian.chapters[0].steps[0].title
  const s1Title = yijian.chapters[0].steps[1].title

  // 交换前两步（步骤 id 分别为 0 和 1）
  const [firstStep, secondStep] = yijian.chapters[0].steps
  yijian.chapters[0].steps[0] = secondStep
  yijian.chapters[0].steps[1] = firstStep
  schema.describe(yijian, '江湖卷', 'red')
  const swappedBook = book.indexBook(yijian)
  assert.equal(swappedBook.steps[0].title, s1Title)
  assert.equal(swappedBook.steps[1].title, s0Title)

  // 1) 无 atId 的老存档（原在第 0 步 s0Title）自动跟随到下标 1（s0Title）
  const legacySave = { ...book.fresh(), at: 0, high: 0, done: { 'r0-0': true }, notes: { 0: '首步笔记' } }
  const migratedLegacy = book.migrateState(swappedBook, legacySave, { stamp: true })
  assert.equal(migratedLegacy.at, 1)
  assert.equal(migratedLegacy.high, 1)
  assert.equal(migratedLegacy.atId, 0)
  assert.equal(swappedBook.steps[migratedLegacy.at].title, s0Title)
  assert.deepEqual(migratedLegacy.notes, { 0: '首步笔记' })

  // 2) 带 atId/highId/bookRev 的新存档（原在 s0Title、最远 s1Title）同样准确迁移
  const modernSave = book.stampState(oldBook, {
    ...book.fresh(), at: 0, high: 1, done: { 'r0-0': true, 'r1-0': true }, notes: { 0: '梧桐', 1: '洛村' }
  })
  const migratedModern = book.migrateState(swappedBook, modernSave)
  assert.equal(migratedModern.at, 1)
  assert.equal(migratedModern.high, 1)
  assert.equal(migratedModern.atId, 0)
  assert.equal(migratedModern.bookRev, swappedBook.rev)
  assert.equal(swappedBook.steps[migratedModern.at].title, s0Title)
  assert.deepEqual(migratedModern.notes, { 0: '梧桐', 1: '洛村' })
})

test('重复任务合并（D.retired + D.remap）在主档、分支、导入与跨版本三方合并中均无损继承', () => {
  const d = sampleGuide()
  assignIds(d)
  const lock1 = lockPositions(d)

  // 把重复支线 r0-1 合并入 r1-0，并删除 r0-1
  const v2 = clone(d)
  v2.chapters[0].steps[0].items.pop()
  assert.throws(() => lockPositions(v2, lock1), /D\.retired/)

  v2.retired = ['r0-1']
  v2.remap = { 'r0-1': 'r1-0' }
  schema.describe(v2, '示例', 'green')
  const lock2 = lockPositions(v2, lock1)
  assert.deepEqual(lock2.retired, ['r0-1'])

  // 废弃编号不可复用，新插入项也不会再分配 r0-1
  const inserted = clone(v2)
  inserted.chapters[0].steps[0].items.push(['get', '支线', '新支线', '', 0])
  const res = assignIds(inserted, lock2)
  assert.equal(res.assigned[0], 'r0-2')

  const indexedV2 = book.indexBook(v2)
  const oldBody = {
    state: { ...book.fresh(), at: 0, high: 1, done: { 'r0-1': true, 'b0-0': true } },
    snapshots: [{ name: '旧分支', stamp: 100, state: { ...book.fresh(), at: 0, high: 0, done: { 'r0-1': true } } }]
  }

  // 主档与分支统一继承 r0-1 -> r1-0
  const migrated = book.migrateBody(indexedV2, oldBody, { stamp: true })
  assert.deepEqual(migrated.state.done, { 'r1-0': true, 'b0-0': true })
  assert.deepEqual(migrated.snapshots[0].state.done, { 'r1-0': true })
  assert.equal(migrated.state.bookRev, indexedV2.rev)

  // 导入旧 JSON 文件同样继承 r1-0
  const importedState = book.imported(indexedV2, JSON.stringify({ format: 1, book: v2.id, state: oldBody.state }))
  assert.deepEqual(importedState.done, { 'r1-0': true, 'b0-0': true })

  // 跨版本三方合并：base/remote 来自 v1（勾选了 r0-1 与 b0-1），local 已在 v2 上勾选了 r2-0
  const base = clone(oldBody)
  const remote = clone(oldBody)
  remote.state.done['b0-1'] = true
  const local = clone(migrated)
  local.state.done['r2-0'] = true
  const merged = book.merge(indexedV2, base, local, remote)
  assert.deepEqual(merged.state.done, { 'r1-0': true, 'r2-0': true, 'b0-0': true, 'b0-1': true })
  assert.equal(merged.state.bookRev, indexedV2.rev)

  // 真正未知的编号仍抛出 BOOK_MISMATCH
  assert.throws(
    () => book.clean(indexedV2, { ...book.fresh(), done: { 'r99-9': true } }),
    err => err.code === 'BOOK_MISMATCH' && /不匹配的任务编号/.test(err.message)
  )
})

test('合并步骤（D.retiredSteps + D.stepRemap）无损迁移阅读位置与历史笔记', () => {
  const d = sampleGuide()
  assignIds(d)
  const lock1 = lockPositions(d)

  // 把第二章步骤 id=2 合并到第一章步骤 id=1，并移除第二章
  const movedTask = d.chapters[1].steps[0].items[0]
  d.chapters[0].steps[1].items.push(movedTask)
  d.chapters.pop()
  d.collections[0].rows.forEach(r => { r[3] = 0 })

  // 未登记 retiredSteps 被锁拦截
  assert.throws(() => lockPositions(d, lock1), /D\.retiredSteps/)

  d.retiredSteps = [2]
  d.stepRemap = { '2': 1 }
  schema.describe(d, '示例', 'green')
  const lock2 = lockPositions(d, lock1)
  assert.deepEqual(lock2.retiredSteps, [2])

  // 新增步骤不会复用已废弃的 id=2，而是分配 id=3
  const withNewStep = clone(d)
  withNewStep.chapters[0].steps.push({ title: '尾声', tip: '', items: [['must', '主线', '返回城中', '', 0]] })
  const added = assignIds(withNewStep, lock2)
  assert.deepEqual(added.assignedSteps, [3])

  // 老存档停留在被合并的 step 2，且 step 1 和 step 2 都有笔记 -> 自动合并保留双方笔记
  const indexed = book.indexBook(d)
  const oldSave = {
    ...book.fresh(), at: 2, high: 2, atId: 2, highId: 2,
    done: { 'r2-0': true }, notes: { 1: '出城前准备', 2: '渡口笔记' }
  }
  const migrated = book.migrateState(indexed, oldSave)
  assert.equal(migrated.at, 1)
  assert.equal(migrated.high, 1)
  assert.equal(migrated.atId, 1)
  assert.equal(migrated.highId, 1)
  assert.equal(migrated.notes['1'], '出城前准备\n渡口笔记')
  assert.equal(migrated.notes['2'], undefined)

  // 超出已知步骤与历史上限的非法下标仍拒绝
  assert.throws(() => book.clean(indexed, { ...book.fresh(), at: 5, high: 5 }), /不匹配/)
})

test('server/core.js 校验接受 atId、highId、bookRev，并拒绝非法格式', async () => {
  const rows = new Map()
  const store = {
    list: async () => [...rows.values()],
    read: async (o, id) => rows.get(o + ':' + id) || null,
    create: async (o, id, data) => rows.set(o + ':' + id, { game: id, ...data }),
    update: async (o, id, rev, data) => {
      const cur = rows.get(o + ':' + id)
      if (!cur || cur.rev !== rev) return false
      rows.set(o + ':' + id, { game: id, ...data })
      return true
    }
  }
  const ok = await dispatch(store, 'owner1', {
    op: 'save', profile: 'owner1', id: 'yijian', rev: 0, at: 1, count: 1, total: 10,
    body: {
      state: { at: 1, high: 2, atId: 0, highId: 3, bookRev: '11d8cdcc', cleared: false, done: { 'r0-0': true }, notes: { 0: '注' }, stats: {} },
      snapshots: []
    }
  })
  assert.equal(ok.ok, true)

  for (const badField of [{ bookRev: 'not-hex!' }, { atId: -1 }, { highId: '1' }, { extraField: 1 }]) {
    const bad = await dispatch(store, 'owner1', {
      op: 'save', profile: 'owner1', id: 'yijian', rev: 1, at: 1, count: 1, total: 10,
      body: {
        state: { at: 1, high: 2, done: {}, notes: {}, stats: {}, ...badField },
        snapshots: []
      }
    })
    assert.equal(bad.code, 'INVALID')
  }
})

test('stripV2 剥离稳定编号后符合旧客户端 5/4 列格式，schema 拒绝重复编号与非法映射', () => {
  const d = sampleGuide()
  assignIds(d)
  const v1 = stripV2(d)
  assert.equal(v1.chapters[0].steps[0].id, undefined)
  assert.equal(v1.chapters[0].steps[0].items[0].length, 5)
  assert.equal(v1.collections[0].rows[0].length, 4)
  schema.describe(v1, '示例', 'green')

  const dup = clone(d)
  dup.chapters[0].steps[1].items[0][5] = 'r0-0'
  assert.throws(() => schema.describe(dup, '示例', 'green'), /重复编号/)
  assert.throws(() => book.indexBook(dup), /重复编号/)

  const badRemap = clone(d)
  badRemap.retired = ['r9-9']
  badRemap.remap = { 'r9-9': 'b0-0' } // 跨类型映射非法
  assert.throws(() => schema.describe(badRemap, '示例', 'green'), /remap/)
})

test('跨版本打开云存档时，旧缓存检测到新攻略任务键会自动刷新书库并无感打开', async t => {
  const guideV1 = clone(require('../content/yijian.json'))
  const guideV2 = clone(guideV1)
  guideV2.D.chapters[0].steps[0].items.push(['get', '支线', '新版追加测试任务', '', 0, 'r0-99'])
  const metaV1 = { ...schema.describe(guideV1.D, guideV1.tag, guideV1.theme, guideV1), endingKey: guideV1.endingKey }
  const metaV2 = { ...schema.describe(guideV2.D, guideV2.tag, guideV2.theme, guideV2), endingKey: guideV2.endingKey }
  const catalogV1 = { format: 1, books: [metaV1], rev: schema.revision([metaV1]) }
  const catalogV2 = { format: 1, books: [metaV2], rev: schema.revision([metaV2]) }

  const config = require('../miniprogram/config')
  const savedCfg = { ...config }
  const previous = { wx: global.wx, Page: global.Page }
  const apiBase = 'https://test.invalid/journey'
  const catalogUrl = 'https://test.invalid/guides/v2'
  Object.assign(config, { apiBase, catalogUrl, cloudEnv: '' })

  let serveV2 = false
  const storage = new Map()
  let page
  global.Page = def => {
    page = { ...def, data: structuredClone(def.data), setData(patch, cb) {
      Object.assign(this.data, structuredClone(patch))
      if (cb) cb()
    } }
  }
  const cloudEntry = {
    id: 'yijian', rev: 3, at: 0, count: 1, total: metaV2.total, updated: 100,
    body: {
      state: { at: 0, high: 0, atId: 0, highId: 0, bookRev: metaV2.rev, cleared: false, done: { 'r0-99': true }, notes: {}, stats: {} },
      snapshots: []
    }
  }
  global.wx = {
    getWindowInfo: () => ({ statusBarHeight: 24 }),
    getStorageInfoSync: () => ({ keys: [...storage.keys()], currentSize: 0, limitSize: 10240 }),
    getStorageSync: k => structuredClone(storage.get(k)),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: k => storage.delete(k),
    showToast() {}, pageScrollTo() {}, onNetworkStatusChange() {},
    login: ({ success }) => success({ code: 'ok' }),
    request({ url, method, data, success }) {
      const reply = (body, statusCode = 200) => success({ statusCode, data: clone(body) })
      if (method === 'GET') {
        const cat = serveV2 ? catalogV2 : catalogV1
        if (url === catalogUrl + '/catalog.json') return reply(cat)
        if (url === catalogUrl + '/books/yijian.' + metaV1.rev + '.json') return reply(guideV1.D)
        if (url === catalogUrl + '/books/yijian.' + metaV2.rev + '.json') return reply(guideV2.D)
      }
      if (url === apiBase + '/session') return reply({ ok: true, token: 'tok' })
      if (data.op === 'list') return reply({ ok: true, profile: 'u1', fullAccess: false, items: [{ id: 'yijian', at: 0, count: 1, total: metaV2.total, updated: 100, rev: 3 }], more: false })
      if (data.op === 'get') return reply({ ok: true, entry: cloudEntry })
      return reply({ ok: true, rev: 4, updated: 101 })
    }
  }
  t.after(() => {
    page.onUnload()
    Object.assign(global, previous)
    Object.assign(config, savedCfg)
  })
  const deskPath = require.resolve('../miniprogram/pages/desk/index')
  delete require.cache[require.resolve('../miniprogram/lib/library')]
  delete require.cache[require.resolve('../miniprogram/lib/vault')]
  delete require.cache[deskPath]
  require(deskPath)

  page.onLoad()
  page.onShow()
  await new Promise(r => setImmediate(r))
  // 此时本机缓存的是 v1 攻略，但服务端已切到 v2 且云端存档包含 v2 新任务 r0-99
  serveV2 = true
  await page.openBook({ currentTarget: { dataset: { id: 'yijian' } } })
  assert.equal(page.data.panel, 'route')
  assert.equal(page.b.rev, metaV2.rev)
  assert.equal(page.s.done['r0-99'], true)
})

test('scripts/content.js --private 与 --compat-v1 支持独立管理私有源文件与 v1 兼容包', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'campfire-private-'))
  try {
    fs.mkdirSync(path.join(tmp, 'miniprogram/data'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'content'), { recursive: true })
    fs.writeFileSync(
      path.join(tmp, 'miniprogram/data/index.js'),
      "exports.publicIds = ['pub']\nexports.books = []\nexports.read = () => null\n"
    )
    const pub = { tag: '公开', theme: 'red', endingKey: 'r2-0', D: sampleGuide('pub') }
    const priv = { tag: '私有', theme: 'purple', endingKey: 'r2-0', D: sampleGuide('priv') }
    fs.writeFileSync(path.join(tmp, 'content/pub.json'), JSON.stringify(pub, null, 2))
    fs.writeFileSync(path.join(tmp, 'content/priv.json'), JSON.stringify(priv, null, 2))

    build({ root: tmp, assignIds: true, compatV1: true })
    const privRes = build({ root: tmp, private: true, assignIds: true })
    assert.equal(privRes.remote.length, 1)
    assert.equal(privRes.remote[0].id, 'priv')
    assert.ok(fs.existsSync(path.join(tmp, 'static/catalog.json')))
    assert.ok(fs.existsSync(path.join(tmp, 'static/v1/catalog.json')))
    assert.ok(fs.existsSync(path.join(tmp, 'static/private/catalog.json')))

    const edited = JSON.parse(fs.readFileSync(path.join(tmp, 'content/priv.json'), 'utf8'))
    edited.D.chapters[0].steps[0].items.unshift(['get', '支线', '新增私有任务', '', 1])
    fs.writeFileSync(path.join(tmp, 'content/priv.json'), JSON.stringify(edited, null, 2))

    assert.throws(() => build({ root: tmp, private: true, check: true }), /未分配稳定编号/)
    const rebuilt = build({ root: tmp, private: true })
    assert.deepEqual(rebuilt.assigned, [{ id: 'priv', count: 1, steps: 0 }])
    build({ root: tmp, private: true, check: true })

    const savedSource = JSON.parse(fs.readFileSync(path.join(tmp, 'content/priv.json'), 'utf8'))
    assert.equal(savedSource.D.chapters[0].steps[0].items[0][5], 'r0-2')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('私有单册构建保留既有其他书目与封面 art，且默认阻断未经批准的减册', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'campfire-guard-'))
  try {
    fs.mkdirSync(path.join(tmp, 'miniprogram/data'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'content'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'static/private/books'), { recursive: true })
    fs.writeFileSync(
      path.join(tmp, 'miniprogram/data/index.js'),
      "exports.publicIds = ['pub']\nexports.books = []\nexports.read = () => null\n"
    )
    const art = { palette: 'test-art-payload', covers: ['c1', 'c2', 'c3'] }
    fs.writeFileSync(path.join(tmp, 'content/private-art.json'), JSON.stringify(art))
    const mk = (id, coverIndex) => {
      const D = sampleGuide(id)
      assignIds(D)
      return { tag: '私有', theme: 'green', coverIndex, endingKey: 'r2-0', D }
    }
    const a = mk('alpha', 1), b = mk('beta', 2), c = mk('gamma', 3)
    for (const r of [a, b, c]) {
      fs.writeFileSync(path.join(tmp, 'content', r.D.id + '.json'), JSON.stringify(r, null, 2))
    }

    // 1) 全量构建 3 册私有书库，保留 art 与每册 coverIndex
    build({ root: tmp, private: true })
    const cat3 = JSON.parse(fs.readFileSync(path.join(tmp, 'static/private/catalog.json'), 'utf8'))
    assert.deepEqual(cat3.books.map(m => m.id), ['alpha', 'beta', 'gamma'])
    assert.deepEqual(cat3.books.map(m => m.coverIndex), [1, 2, 3])
    assert.deepEqual(cat3.art, art)

    // 2) 模拟本机缺失 beta/gamma 源稿，仅单册更新 alpha：必须保留既有 beta/gamma 与 art，绝不丢失书目
    fs.unlinkSync(path.join(tmp, 'content/beta.json'))
    fs.unlinkSync(path.join(tmp, 'content/gamma.json'))
    fs.unlinkSync(path.join(tmp, 'content/private-art.json'))
    a.D.version = '1.1'
    fs.writeFileSync(path.join(tmp, 'content/alpha.json'), JSON.stringify(a, null, 2))

    build({ root: tmp, private: true, book: 'alpha' })
    const afterSingle = JSON.parse(fs.readFileSync(path.join(tmp, 'static/private/catalog.json'), 'utf8'))
    assert.deepEqual(afterSingle.books.map(m => m.id), ['alpha', 'beta', 'gamma'])
    assert.equal(afterSingle.books.find(m => m.id === 'alpha').version, '1.1')
    assert.deepEqual(afterSingle.art, art)

    // 3) 若在缺失源稿状态下误跑全量构建，必须触发减册门禁阻断，除非显式传 allowRemove
    assert.throws(() => build({ root: tmp, private: true }), /禁止未经批准减少书册数量/)
    build({ root: tmp, private: true, allowRemove: true })
    const afterApproved = JSON.parse(fs.readFileSync(path.join(tmp, 'static/private/catalog.json'), 'utf8'))
    assert.deepEqual(afterApproved.books.map(m => m.id), ['alpha'])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('客户端遇到 HTTP 429 限流时保留本机进度并采用温和退避重试', async t => {
  const transport = require('../miniprogram/lib/transport')
  const prevWx = global.wx
  let status = 429
  const storage = new Map()
  global.wx = {
    login: ({ success }) => success({ code: 'ok' }),
    request: ({ url, success }) => {
      if (url.endsWith('/session')) {
        if (status === 429) return success({ statusCode: 429, data: { ok: false, code: 'LIMIT' } })
        return success({ statusCode: 200, data: { ok: true, token: 't'.repeat(43) } })
      }
      if (status === 429) return success({ statusCode: 429, data: { ok: false, code: 'LIMIT' } })
      return success({ statusCode: 200, data: { ok: true, rev: 1, updated: 100 } })
    },
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    getStorageSync: k => structuredClone(storage.get(k)),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: k => storage.delete(k)
  }
  t.after(() => { if (prevWx) global.wx = prevWx; else delete global.wx })

  const send = transport('https://limit.invalid/journey')
  await assert.rejects(() => send({ op: 'list' }), err => err.rateLimited === true && /频繁/.test(err.message))
  status = 200
  const ok = await send({ op: 'save' })
  assert.equal(ok.ok, true)
})

test('当前仓库已发布的公开稿件已启用包含步骤 ID 的 v2 稳定编号锁', () => {
  const locks = require('../content.lock.json')
  assert.equal(locks.yijian.version, 2)
  assert.deepEqual(locks.yijian.steps, ['0-54'])
  const yijian = require('../content/yijian.json')
  let idx = 0
  for (const ch of yijian.D.chapters) {
    for (const st of ch.steps) {
      assert.equal(st.id, idx++)
      for (const item of st.items) assert.equal(item.length, 6)
    }
  }
  for (const g of yijian.D.collections) {
    for (const row of g.rows) assert.equal(row.length, 5)
  }
})
