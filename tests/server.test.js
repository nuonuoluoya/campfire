'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { DatabaseSync } = require('node:sqlite')
const { Readable } = require('node:stream')
const { compileFunction } = require('node:vm')
const fs = require('node:fs')
const { createJournal } = require('../server')
const transport = require('../miniprogram/lib/transport')
const { compileExtra } = require('../scripts/content')
const origin = 'https://api.example.com/journey'
const catalogUrl = 'https://static.example.com/guides'
const files = new Map()
const [guide] = compileExtra([['yijian.json', require('../content/yijian.json')]], [], {}, files)
const save = (profile, rev, at = 1, id = 'first') => ({
  op: 'save', profile, rev, id, at, count: at, total: 30,
  body: { snapshots: [], state: { at, high: at, done: { 'r0-1': true },
    notes: { 0: '游击士手册 🎣' }, stats: { '0:0': '52' } } }
})

// 仅在测试进程中用 SQLite 执行适配器的 SQL。将建表语句和过期清理的 MySQL 方言转换为 SQLite 语法。
function fixture(t) {
  const db = new DatabaseSync(':memory:')
  const schema = fs.readFileSync(require.resolve('../server/schema.sql'), 'utf8')
    .replaceAll(' CHARACTER SET ascii COLLATE ascii_bin', '')
    .replaceAll(' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4', '')
    .replace(/,\s*INDEX journey_expiry \(expires_ms\)/, '')
  db.exec(schema)
  const pool = {
    async execute(sql, args) {
      const query = db.prepare(sql.replace('DELETE FROM journey_sessions WHERE expires_ms <= ? LIMIT 100',
        'DELETE FROM journey_sessions WHERE expires_ms <= ?'))
      if (sql.startsWith('SELECT')) return [query.all(...args)]
      return [{ affectedRows: query.run(...args).changes }]
    }
  }
  const api = createJournal({ pool, appId: 'test-app', appSecret: 'test-only' })
  const client = { user: 'alice', logins: 0, db, headers: [] }
  t.mock.method(global, 'fetch', async (url, opts) => {
    assert.equal(url.origin + url.pathname, 'https://api.weixin.qq.com/sns/jscode2session')
    assert.equal(url.searchParams.get('appid'), 'test-app')
    assert.equal(url.searchParams.get('secret'), 'test-only')
    assert.equal(url.searchParams.get('grant_type'), 'authorization_code')
    assert.equal(opts.redirect, 'error')
    const code = url.searchParams.get('js_code')
    return { ok: true, json: async () => code === 'invalid' ? { errcode: 40029 }
      : { openid: 'wx-user-' + code, session_key: 'never-send' } }
  })
  client.call = async (url, data, token, method = 'POST') => {
    const bytes = Buffer.from(JSON.stringify(data))
    const req = Object.assign(Readable.from([bytes]), { url, method,
      headers: { authorization: token ? 'Bearer ' + token : '', 'content-type': 'application/json',
        'content-length': bytes.length } })
    const result = {}
    await api(req, {
      writeHead(status, header) { result.statusCode = status; result.header = header },
      end(text) { result.data = JSON.parse(text) }
    })
    assert.equal(result.header['Cache-Control'], 'private, no-store')
    assert.doesNotMatch(JSON.stringify(result.data), /test-only|session_key|never-send|wx-user-/)
    return result
  }
  client.auth = async code => (await client.call('/session', { code })).data.token
  client.createWx = storage => ({
    login({ success }) { client.logins++; success({ code: client.user }) },
    async request({ url, data, method, header, success }) {
      assert.equal(url.startsWith(origin + '/'), true)
      client.headers.push(header)
      const token = (header.Authorization || '').slice(7)
      success(await client.call(url.slice(origin.length), data, token, method))
    },
    getStorageInfoSync() { return { keys: [...storage.keys()] } },
    getStorageSync(k) { return structuredClone(storage.get(k)) },
    setStorageSync(k, v) { storage.set(k, structuredClone(v)) },
    removeStorageSync(k) { storage.delete(k) }
  })
  client.storage = new Map()
  global.wx = client.createWx(client.storage)
  t.after(() => { db.close(); delete global.wx })
  return client
}

const event = dataset => ({ currentTarget: { dataset } })
const settle = () => new Promise(resolve => setImmediate(resolve))

// 两台设备只共享微信账号和测试服务。分别载入有状态的模块，让异步回调始终使用各自的 wx。
async function device(t, client, wide = false) {
  const storage = new Map()
  const api = client.createWx(storage)
  const requests = []
  let connected = true, onNetworkChange
  const wx = {
    ...api,
    onNetworkStatusChange(fn) { onNetworkChange = fn },
    request(opts) {
      if (!connected) return opts.fail()
      if (opts.method !== 'GET') return api.request(opts)
      requests.push(opts.url)
      assert.equal(opts.header?.Authorization, undefined)
      const data = files.get(opts.url.replace(catalogUrl, 'static'))
      opts.success({ statusCode: data ? 200 : 404, data })
    },
    getWindowInfo: () => wide ? { windowWidth: 1194, windowHeight: 834 } : { windowWidth: 390, windowHeight: 844 },
    showModal({ success }) { success({ confirm: true, content: '山门前' }) },
    showToast() {},
    pageScrollTo() {}
  }
  let page
  function Page(definition) {
    page = { ...definition, setData(update, cb) {
      Object.assign(this.data, structuredClone(update))
      if (cb) cb.call(this)
    } }
  }
  function load(path, imports = {}) {
    const filename = require.resolve('../miniprogram/' + path)
    const localRequire = createRequire(filename)
    const module = { exports: {} }
    const run = compileFunction(fs.readFileSync(filename, 'utf8'), ['module', 'require', 'wx', 'Page'], { filename })
    run(module, id => imports[id] || localRequire(id), wx, Page)
    return module.exports
  }
  const vault = load('lib/vault', { './transport': load('lib/transport') })
  load('pages/desk/index', {
    '../../config': { apiBase: origin, cloudEnv: '', catalogUrl },
    '../../lib/vault': vault, '../../lib/library': load('lib/library')
  })
  t.after(() => {
    page.onUnload()
    return vault.init('') // 结束该设备会话，取消尚未触发的上传和重试计时器。
  })
  page.onLoad()
  await page.onShow()
  await settle()
  assert.equal(page.data.busy, false)
  assert.equal(page.data.blocked, false)
  assert.equal(page.data.wide, wide)
  assert.deepEqual(requests, [catalogUrl + '/catalog.json', catalogUrl + '/books/yijian.' + guide.rev + '.json'])
  return {
    page, vault, storage,
    network(isConnected) {
      connected = isConnected
      onNetworkChange({ isConnected })
    },
    async open() {
      await page.openBook(event({ id: 'yijian' }))
      assert.equal(page.data.panel, 'route')
    },
    go(to) { page.navigate(event({ to })) },
    mark(key) { page.mark(event({ key })) },
    legacyNote(value) {
      // 模拟旧版客户端修改笔记，沿用真实存档、版本控制与同步流程。
      assert.ok(page.change(s => {
        if (value) s.notes[s.at] = value
        else delete s.notes[s.at]
      }))
    }
  }
}

function checkLegacyNotes(page, expected) {
  assert.deepEqual(page.s.notes, expected)
  const view = JSON.stringify(page.data)
  for (const state of [page.s, ...page.snapshots.map(x => x.state)]) {
    for (const text of Object.values(state.notes)) {
      assert.equal(view.includes(text), false, '旧存档和分支中的私人笔记不得进入页面数据')
    }
  }
}

test('MySQL 与微信云函数的存档规则、身份算法及冲突协议一致', () => {
  assert.equal(fs.readFileSync(require.resolve('../server/core'), 'utf8'),
    fs.readFileSync(require.resolve('../cloudfunctions/journal/core'), 'utf8'))
})

async function checkCleared(send) {
  const { profile } = await send({ op: 'list' })
  let rev = 0
  for (const cleared of [undefined, true, false, undefined]) {
    const data = save(profile, rev, cleared === false ? 30 : 1)
    data.cleared = !cleared // 摘要只认正文，不能信客户端随请求附带的标记。
    const state = data.body.state
    if (cleared !== undefined) state.cleared = cleared
    data.body.snapshots.push({ name: '另一条路线', stamp: 1, state: { ...state, cleared: !cleared } })
    const result = await send(data)
    assert.equal(result.ok, true)
    assert.equal(result.rev, ++rev)
    const { entry } = await send({ op: 'get', id: data.id, profile })
    const { items } = await send({ op: 'list', profile })
    const summary = { id: data.id, at: data.at, count: data.count, total: data.total, updated: result.updated, rev }
    if (cleared !== undefined) summary.cleared = cleared
    assert.deepEqual(items, [summary])
    assert.deepEqual(entry, { ...summary, body: data.body })
  }
  for (const value of [null, 1, 'true']) {
    const data = save(profile, rev)
    const invalid = { ...data.body.state, cleared: value }
    data.body.snapshots.push({ name: '无效分支', stamp: 2, state: invalid })
    assert.equal((await send(data)).code, 'INVALID')
    data.body.snapshots = []
    data.body.state = invalid
    assert.equal((await send(data)).code, 'INVALID')
  }
}

test('SQL 书架和单册摘要区分未标记、通关和取消通关，分支独立校验', async t => {
  fixture(t)
  await checkCleared(transport(origin))
})

test('SQL 驱动返回布尔值、数字或文本时，摘要保留明确的 false 并忽略空值', async () => {
  const createStore = require('../server/mysql')
  const values = [true, 1, 'true', '1', false, 0, 'false', '0', null, undefined]
  const store = createStore({ execute: async () => [values.map(cleared => ({ cleared }))] })
  const rows = await store.list('reader', '', 80)
  assert.deepEqual(rows.map(row => row.cleared), [true, true, true, true, false, false, false, false, undefined, undefined])
})

test('云函数原子更新通关摘要，旧档覆盖后清除标记，列表查询不读取正文', async () => {
  const handle = require('../cloudfunctions/journal/service')
  const context = { APPID: 'test', OPENID: 'reader' }
  let row
  const table = {
    add({ data }) { row = data },
    where(filter) {
      let fields
      return {
        orderBy() { return this },
        limit() { return this },
        field(projection) {
          assert.equal(projection.cleared, true)
          assert.equal(projection.payload, undefined)
          fields = Object.keys(projection)
          return this
        },
        get() {
          if (!row) return { data: [] }
          return { data: [fields ? Object.fromEntries(fields.map(k => [k, row[k]])) : row] }
        },
        update({ data }) {
          assert.equal(filter.rev, row.rev)
          Object.assign(row, data)
          return { stats: { updated: 1 } }
        }
      }
    }
  }
  await checkCleared(event => handle({ collection: () => table }, context, event))
  assert.equal(row.cleared, null)
})

test('登录只接受临时凭证，拒绝明文地址、无令牌、失效身份与超大请求', async t => {
  const c = fixture(t)
  assert.throws(() => transport('http://example.com'), /地址/)
  assert.equal((await c.call('/session', { code: 'invalid' })).statusCode, 401)
  assert.equal((await c.call('/session', { openid: 'alice' })).statusCode, 400)
  assert.equal((await c.call('/session', { code: 'x'.repeat(2000) })).statusCode, 413)
  assert.equal((await c.call('/journal', { op: 'list' })).statusCode, 401)
  assert.equal((await c.call('/journal', {}, '', 'GET')).statusCode, 405)
  const token = await c.auth('alice')
  assert.equal(token.length, 43)
  const row = c.db.prepare('SELECT * FROM journey_sessions').get()
  assert.equal(row.token_hash.length, 64)
  assert.doesNotMatch(row.token_hash, new RegExp(token))
  c.db.exec('UPDATE journey_sessions SET expires_ms=1')
  assert.equal((await c.call('/journal', { op: 'list' }, token)).statusCode, 401)
})

test('两个用户分开保存，双设备首存与后续覆盖均验证原版本', async t => {
  const c = fixture(t)
  const a = await c.auth('alice'), b = await c.auth('bob')
  const call = (data, token = a) => c.call('/journal', data, token)
  const { profile } = (await call({ op: 'list' })).data
  assert.equal((await call(save(profile, 0), b)).statusCode, 403)
  assert.equal((await call(save(profile, 0, 1, '../a'))).statusCode, 400)
  const [one, two] = await Promise.all([call(save(profile, 0)), call(save(profile, 0, 2))])
  assert.deepEqual([one.statusCode, two.statusCode].sort(), [200, 409])
  assert.deepEqual((await call({ op: 'list' }, b)).data.items, [])
  assert.equal((await call(save(profile, 1, 3))).data.rev, 2)
  assert.equal((await call(save(profile, 1, 3))).data.rev, 2)
  assert.deepEqual((await call(save(profile, 1, 4))).data, { ok: false, code: 'CONFLICT', rev: 2 })
  const result = (await call({ op: 'get', profile, id: 'first' })).data
  assert.deepEqual(result.entry.body, save(profile, 1, 3).body)
})

test('小程序 HTTPS 传输与服务端联通，令牌过期自动重登，切换账号拒绝旧档', async t => {
  const c = fixture(t)
  const v = require('../miniprogram/lib/vault')
  assert.equal(await v.init(origin), true)
  assert.equal(await v.open('first'), null)
  const data = save('', 0, 3)
  assert.equal(v.save(data.id, data.body, data), true)
  await v.flush()
  assert.equal(v.status(), '已同步')
  assert.deepEqual(await v.open('first'), data.body)
  assert.equal(c.logins, 1)
  for (const header of c.headers.slice(1)) {
    assert.equal(JSON.stringify([...c.storage]).includes(header.Authorization.slice(7)), false)
  }
  c.db.exec('UPDATE journey_sessions SET expires_ms=1')
  assert.deepEqual(await v.open('first'), data.body)
  assert.equal(c.logins, 2)
  c.user = 'bob'
  c.db.exec('UPDATE journey_sessions SET expires_ms=1')
  await assert.rejects(v.open('first'), /验证身份/)
  assert.deepEqual(v.list(), [])
  assert.equal(await v.init(origin), true)
  assert.equal(await v.open('first'), null)
  assert.equal(v.save(data.id, data.body, data), true)
  await v.flush()
  c.db.exec('UPDATE journey_sessions SET expires_ms=1')
  c.user = 'invalid'
  await assert.rejects(v.open('first'), /验证身份/)
  assert.deepEqual(v.list(), [])
})

test('首次下载公开逸剑后，沿用原账号同名云档的勾选、通关、笔记和分支', async t => {
  const c = fixture(t)
  const send = transport(origin)
  const { profile } = await send({ op: 'list' })
  const old = save(profile, 0, 52, 'yijian')
  old.count = 2
  old.total = 228
  Object.assign(old.body.state, {
    cleared: true, high: 54, notes: { 52: '旧档终战' },
    done: { 'r0-2': true, 'r52-6': true, 'b0-273': true, 'b16-236': true }
  })
  old.body.snapshots.push({ name: '终战前', stamp: 1, state: save(profile, 0, 1, 'yijian').body.state })
  assert.equal((await send(old)).ok, true)

  const { page, open, vault } = await device(t, c)
  assert.equal(page.data.finished, 1)
  await open()
  assert.equal(page.data.checked, 2)
  assert.deepEqual(page.s, old.body.state)
  assert.deepEqual(page.snapshots, old.body.snapshots)
  checkLegacyNotes(page, old.body.state.notes)
  await vault.flush()
  assert.equal((await send({ op: 'get', profile, id: old.id })).entry.rev, 1)
})

test('同一微信账号，iPad 冷启动和回前台读取手机进度，手机在存档页同步 iPad 的修改', async t => {
  const c = fixture(t)
  const phone = await device(t, c)
  await phone.open()
  phone.mark('r0-2')
  phone.go('collection')
  phone.page.openGroup(event({ k: 0 }))
  phone.mark('b0-0')
  phone.legacyNote('旧档-入山前检查装备')
  phone.go('saves')
  phone.page.snapshot()
  await phone.vault.flush()

  const pad = await device(t, c, true)
  const sessions = c.db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT owner_key) AS owners FROM journey_sessions').get()
  assert.ok(sessions.n >= 2)
  assert.equal(sessions.owners, 1)
  assert.deepEqual([...pad.storage.values()].map(item => item.body?.id), ['yijian'])
  assert.equal(pad.page.data.books[0].count, 1)
  await pad.open()
  checkLegacyNotes(pad.page, { 0: '旧档-入山前检查装备' })
  assert.deepEqual(pad.page.s.done, { 'r0-2': true, 'b0-0': true })
  assert.deepEqual(pad.page.snapshots, phone.page.snapshots)
  assert.equal(pad.page.snapshots[0].name, '山门前')
  pad.page.onHide()

  phone.go('route')
  phone.mark('r0-2')
  phone.go('collection')
  phone.page.openGroup(event({ k: 0 }))
  phone.mark('b0-0')
  phone.legacyNote('')
  phone.go('route')
  phone.page.jump(event({ n: 1 }))
  phone.legacyNote('旧档-到村口')
  phone.go('saves')
  phone.page.snapshot()
  await phone.vault.flush()

  await pad.page.onShow()
  assert.equal(pad.page.data.panel, 'route')
  assert.equal(pad.page.data.at, 1)
  assert.equal(pad.page.data.checked, 0)
  assert.deepEqual(pad.page.s.done, {})
  checkLegacyNotes(pad.page, { 1: '旧档-到村口' })
  assert.equal(pad.page.snapshots.length, 2)
  assert.deepEqual(pad.page.snapshots, phone.page.snapshots)

  pad.page.jump(event({ n: 0 }))
  pad.mark('r0-0')
  pad.go('collection')
  pad.page.openGroup(event({ k: 0 }))
  pad.mark('b0-0')
  pad.legacyNote('旧档-平板补记')
  pad.go('saves')
  pad.page.removeCopy(event({ i: 0 }))
  pad.page.onHide()
  await settle()

  await phone.page.sync()
  assert.equal(phone.page.data.panel, 'saves')
  assert.equal(phone.page.data.copies.length, 1)
  assert.equal(phone.page.data.checked, 1)
  assert.deepEqual(phone.page.s, pad.page.s)
  assert.deepEqual(phone.page.snapshots, pad.page.snapshots)
  checkLegacyNotes(phone.page, { 0: '旧档-平板补记', 1: '旧档-到村口' })
  phone.go('route')
  assert.equal(phone.page.data.at, 0)
  checkLegacyNotes(phone.page, { 0: '旧档-平板补记', 1: '旧档-到村口' })
  phone.go('collection')
  assert.equal(phone.page.data.itemCount, 1)
})

test('iPad 停留书架时手机新增存档，回前台刷新书架摘要', async t => {
  const c = fixture(t)
  const phone = await device(t, c)
  const pad = await device(t, c, true)
  assert.equal(pad.page.data.played, 0)
  pad.page.onHide()
  await phone.open()
  phone.mark('r0-2')
  phone.page.jump(event({ n: 1 }))
  await phone.vault.flush()
  await pad.page.onShow()
  assert.equal(pad.page.data.played, 1)
  assert.equal(pad.page.data.books[0].count, 1)
  assert.equal(pad.page.data.books[0].at, 2)
})

test('手机和 iPad 从同一已保存版本分别勾选，合并后保留取消、统计和分支', async t => {
  const c = fixture(t)
  const phone = await device(t, c)
  await phone.open()
  phone.mark('r0-1')
  phone.go('collection')
  phone.page.openGroup(event({ k: 0 }))
  phone.mark('b0-0')
  phone.legacyNote('旧档-待删除')
  phone.go('saves')
  phone.page.snapshot()
  await phone.vault.flush()
  const pad = await device(t, c, true)
  await pad.open()
  const base = phone.vault.list()[0].rev
  assert.ok(base > 0)
  assert.equal(pad.vault.list()[0].rev, base)

  phone.go('route')
  phone.mark('r0-0')
  phone.mark('r0-1')
  // 模拟旧版设备各自记录的统计数据，合并时仍应保留两份。
  assert.ok(phone.page.change(s => { s.stats['0:0'] = '25' }))
  phone.go('saves')
  pad.mark('r0-2')
  pad.go('collection')
  pad.page.openGroup(event({ k: 0 }))
  pad.mark('b0-0')
  pad.legacyNote('')
  assert.ok(pad.page.change(s => { s.stats['0:1'] = '32' }))
  pad.go('saves')
  pad.page.snapshot()
  const branches = structuredClone(pad.page.snapshots)
  assert.equal(branches.length, 2)

  await Promise.all([phone.page.sync(), pad.page.sync()])
  await Promise.all([phone.page.sync(), pad.page.sync()])
  const row = c.db.prepare("SELECT payload, checked_count, rev FROM journey_saves WHERE game_id='yijian'").get()
  assert.equal(row.checked_count, 2)
  const expected = {
    at: 0, high: 0, atId: 0, highId: 0, bookRev: guide.rev, cleared: false,
    done: { 'r0-0': true, 'r0-2': true }, notes: {}, stats: { '0:0': '25', '0:1': '32' }
  }
  assert.deepEqual(JSON.parse(row.payload), { state: expected, snapshots: branches })
  for (const d of [phone, pad]) {
    assert.equal(d.vault.status(), '已同步')
    assert.equal(d.vault.list()[0].rev, row.rev)
    assert.equal(d.page.data.conflict, false)
    assert.equal(d.page.data.checked, 2)
    assert.deepEqual(d.page.s, expected)
    assert.deepEqual(d.page.snapshots, branches)
    checkLegacyNotes(d.page, {})
  }
})

test('手机拉取 iPad 新版时又勾选任务，迟到的响应不能覆盖本机新改动', async t => {
  const c = fixture(t)
  const phone = await device(t, c)
  await phone.open()
  await phone.vault.flush()
  const pad = await device(t, c, true)
  await pad.open()
  phone.page.onHide()
  pad.mark('r0-2')
  await pad.vault.flush()

  const call = c.call
  const gate = Promise.withResolvers()
  let held = false
  c.call = async (url, data, ...args) => {
    const response = await call(url, data, ...args)
    if (!held && data.op === 'get') {
      held = true
      await gate.promise
    }
    return response
  }
  const pulling = phone.page.onShow()
  await settle()
  try {
    assert.ok(held)
    phone.mark('r0-0')
  } finally {
    gate.resolve()
    await pulling
  }
  assert.equal(phone.page.s.done['r0-0'], true)
  await phone.page.sync()
  await pad.page.sync()
  for (const d of [phone, pad]) {
    assert.deepEqual(d.page.s.done, { 'r0-0': true, 'r0-2': true })
    assert.equal(d.page.data.checked, 2)
    assert.equal(d.page.data.conflict, false)
  }
})

test('手机和 iPad 并发修改旧档笔记，冲突端回前台和手动同步均保留原值且不展示', async t => {
  const c = fixture(t)
  const phone = await device(t, c)
  await phone.open()
  await phone.vault.flush()
  const pad = await device(t, c, true)
  await pad.open()
  for (const [d, text] of [[phone, '手机笔记'], [pad, '平板笔记']]) {
    d.legacyNote(text)
    d.go('saves')
  }
  await Promise.all([phone.page.sync(), pad.page.sync()])
  checkLegacyNotes(phone.page, { 0: '手机笔记' })
  checkLegacyNotes(pad.page, { 0: '平板笔记' })
  const [local, cloud] = phone.page.data.conflict ? [phone, pad] : [pad, phone]
  assert.equal(local.page.data.conflict, true)
  assert.equal(cloud.page.data.conflict, false)
  const localNote = local.page.s.notes[0]
  local.page.onHide()
  await local.page.onShow()
  await local.page.sync()
  checkLegacyNotes(local.page, { 0: localNote })
  assert.deepEqual(local.vault.conflicts(), ['yijian'])
  assert.equal((await local.vault.open('yijian')).state.notes[0], localNote)
  const row = c.db.prepare("SELECT payload, rev FROM journey_saves WHERE game_id='yijian'").get()
  assert.equal(row.rev, 2)
  assert.equal(JSON.parse(row.payload).state.notes[0], cloud.page.s.notes[0])
})

test('保留云端后可在当前存档页查看并恢复本机备份及全部分支', async t => {
  const c = fixture(t)
  const phone = await device(t, c)
  await phone.open()
  await phone.vault.flush()
  const pad = await device(t, c, true)
  await pad.open()
  phone.legacyNote('旧档-云端进度')
  await phone.vault.flush()

  pad.mark('r0-2')
  pad.legacyNote('旧档-本机进度')
  pad.go('saves')
  pad.page.snapshot()
  pad.go('route')
  pad.page.jump(event({ n: 1 }))
  pad.go('saves')
  pad.page.snapshot()
  const state = structuredClone(pad.page.s)
  const copies = structuredClone(pad.page.snapshots)
  assert.deepEqual(copies.map(x => x.state.at), [1, 0])
  await pad.page.sync()
  assert.equal(pad.page.data.conflict, true)
  pad.page.resolve(event({ side: 'cloud' }))
  await settle()
  assert.equal(pad.page.data.panel, 'saves')
  assert.equal(pad.page.data.conflict, false)
  assert.deepEqual(pad.page.s, phone.page.s)
  checkLegacyNotes(pad.page, { 0: '旧档-云端进度' })
  assert.equal(pad.page.data.copies.length, 0)
  assert.deepEqual(pad.page.data.backups.map(x => x.label), ['本机'])

  pad.page.recover(event({ id: pad.page.data.backups[0].id }))
  assert.equal(pad.page.data.panel, 'saves')
  assert.deepEqual(pad.page.s, state)
  assert.deepEqual(pad.page.snapshots, copies)
  checkLegacyNotes(pad.page, { 0: '旧档-本机进度' })
  assert.equal(pad.page.data.copies.length, 2)
  assert.equal(pad.page.data.backups.length, 2)
  await pad.page.sync()
  await phone.page.sync()
  assert.deepEqual(phone.page.s, state)
  assert.deepEqual(phone.page.snapshots, copies)
  checkLegacyNotes(phone.page, { 0: '旧档-本机进度' })
  assert.deepEqual(phone.vault.backups('yijian'), [])
})

test('iPad 停留在路标页，断网后重新联网自动拉取手机的新进度', async t => {
  const c = fixture(t)
  const phone = await device(t, c)
  await phone.open()
  await phone.vault.flush()
  const pad = await device(t, c, true)
  await pad.open()
  pad.network(false)
  phone.mark('r0-2')
  phone.page.jump(event({ n: 1 }))
  phone.legacyNote('旧档-重连验证')
  await phone.vault.flush()
  await pad.page.sync()
  assert.equal(pad.page.data.status, '使用本机缓存')
  assert.equal(pad.page.data.at, 0)
  assert.equal(pad.page.data.checked, 0)

  pad.network(true)
  await settle()
  assert.equal(pad.page.data.status, '已同步')
  assert.equal(pad.page.data.at, 1)
  assert.equal(pad.page.data.checked, 1)
  checkLegacyNotes(pad.page, { 1: '旧档-重连验证' })
  assert.deepEqual(pad.page.s, phone.page.s)
})

test('手机和 iPad 在前台时按版本自动拉取，后台停止，回前台追上进度', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] })
  const c = fixture(t)
  const phone = await device(t, c)
  await phone.open()
  await phone.vault.flush()
  const pad = await device(t, c, true)
  await pad.open()
  const call = c.call
  let gets = 0
  c.call = async (url, data, ...args) => {
    if (data.op === 'get') gets++
    return call(url, data, ...args)
  }
  const tick = async () => {
    t.mock.timers.tick(30000)
    await settle()
  }
  await tick()
  assert.equal(gets, 0)
  phone.mark('r0-0')
  await phone.vault.flush()
  await tick()
  assert.equal(gets, 1)
  assert.equal(pad.page.data.checked, 1)
  phone.page.onHide()
  pad.mark('r0-2')
  await pad.vault.flush()
  await tick()
  assert.equal(gets, 1)
  assert.equal(phone.page.data.checked, 1)
  await phone.page.onShow()
  assert.equal(phone.page.data.checked, 2)
})

test('回到书架后才出现的并发修改，在重开该册时自动合并', async t => {
  const c = fixture(t)
  const phone = await device(t, c)
  await phone.open()
  await phone.vault.flush()
  const pad = await device(t, c, true)
  await pad.open()
  phone.mark('r0-0')
  await phone.vault.flush()
  pad.mark('r0-2')
  pad.page.back()
  await pad.vault.flush()
  assert.equal(pad.page.data.home, true)
  await pad.open()
  assert.equal(pad.page.data.checked, 2)
  assert.equal(pad.page.data.conflict, false)
  await phone.page.sync()
  assert.deepEqual(phone.page.s, pad.page.s)
})

test('手机确认通关后 iPad 书架立即归入已完成，平板撤销后手机同步，进度不变', async t => {
  const c = fixture(t)
  const phone = await device(t, c)
  await phone.open()
  phone.mark('r0-2')
  phone.go('saves')
  phone.page.toggleClear()
  await phone.page.sync()
  const pad = await device(t, c, true)
  pad.page.bookFilter(event({i:2}))
  assert.equal(pad.page.data.books[0].id, 'yijian')
  assert.equal(pad.page.data.finished, 1)
  assert.equal(pad.page.data.books[0].count, 1)
  await pad.open()
  pad.go('saves')
  assert.equal(pad.page.data.cleared, true)
  pad.page.toggleClear()
  await pad.page.sync()
  await phone.page.sync()
  assert.equal(phone.page.data.cleared, false)
  assert.equal(phone.page.data.checked, 1)
  phone.page.back()
  phone.page.bookFilter(event({i:1}))
  assert.equal(phone.page.data.books[0].id, 'yijian')
  assert.equal(phone.page.data.finished, 0)
})

test('300 份 SQL 存档每次按 80 份摘要顺序读取，摘要不含笔记', async t => {
  fixture(t)
  const send = transport(origin)
  const { profile } = await send({ op: 'list' })
  for (let i = 0; i < 300; i++) {
    const r = await send(save(profile, 0, 3, 'book-' + i))
    assert.equal(r.ok, true)
  }
  let after = '', pages = 0
  const ids = new Set()
  do {
    pages++
    const p = await send({ op: 'list', profile, after })
    for (const entry of p.items) {
      assert.equal(entry.body, undefined)
      assert.equal(entry.payload, undefined)
      ids.add(entry.id)
      after = entry.id
    }
    if (!p.more) break
  } while (pages < 10)
  assert.equal(pages, 4)
  assert.equal(ids.size, 300)
})
