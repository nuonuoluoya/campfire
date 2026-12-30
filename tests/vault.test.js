'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const handle = require('../cloudfunctions/journal/service')

function newVault() {
  delete require.cache[require.resolve('../miniprogram/lib/vault')]
  return require('../miniprogram/lib/vault')
}

function createDatabase() {
  const docs = new Map()
  return {
    docs,
    command: { gt: after => ({ after }) },
    collection(name) {
      assert.equal(name, 'journal_saves')
      return {
        add({ data }) {
          if (docs.has(data._id)) throw new Error('duplicate')
          docs.set(data._id, data)
        },
        where(filter) {
          let max, fields
          const matches = () => [...docs.values()].filter(row =>
            Object.entries(filter).every(([k, v]) =>
              typeof v === 'object' ? row[k] > v.after : row[k] === v))
          return {
            limit(n) { max = n; return this },
            orderBy(key, order) {
              assert.equal(key, 'game')
              assert.equal(order, 'asc')
              return this
            },
            field(map) { fields = map; return this },
            get() {
              const rows = matches().sort((a, b) => a.game < b.game ? -1 : 1).slice(0, max)
              return { data: rows.map(row => fields
                ? Object.fromEntries(Object.keys(fields).map(k => [k, row[k]]))
                : structuredClone(row)) }
            },
            update({ data }) {
              const rows = matches()
              rows.forEach(row => Object.assign(row, data))
              return { stats: { updated: rows.length } }
            }
          }
        }
      }
    }
  }
}

function fixture() {
  const host = {
    user: 'a', online: true, storage: new Map(), capacity: Infinity, calls: [],
    db: createDatabase(),
    call(data) { return handle(this.db, { APPID: 'app', OPENID: this.user }, data) }
  }
  global.wx = {
    cloud: {
      init({ env }) { assert.equal(env, 'env') },
      async callFunction({ name, config, data }) {
        assert.equal(name, 'journal')
        assert.equal(config.env, 'env')
        host.calls.push(data)
        if (!host.online) throw new Error('离线')
        const result = await host.call(data)
        if (host.after) await host.after(data)
        return { result }
      }
    },
    getStorageInfoSync() { return { keys: [...host.storage.keys()] } },
    getStorageSync(k) { return structuredClone(host.storage.get(k)) },
    setStorageSync(k, value) {
      if (host.storage.size >= host.capacity && !host.storage.has(k)) throw new Error('full')
      host.storage.set(k, structuredClone(value))
    },
    removeStorageSync(k) { host.storage.delete(k) }
  }
  return host
}

const body = n => ({
  state: { at: n, high: n, done: { 'r0-1': true, 'b2-12': true },
    notes: { 0: '塔顶前另存 ' + n }, stats: { '0:2': '32' } },
  snapshots: [{ name: '入山前', stamp: '12/19', state: { at: 0, high: 0, done: {}, notes: {}, stats: {} } }]
})
const summary = n => ({ at: n, count: n, total: 50 })
const save = (v, id, n) => assert.equal(v.save(id, body(n), summary(n)), true)
const payload = (profile, id, n, rev = 0) => ({ op: 'save', rev, id, profile, body: body(n), ...summary(n) })

test('本机三位旅人相互隔离，重启保留，读取副本互不污染', async () => {
  const h = fixture()
  const v = newVault()
  for (const n of [1, 2, 3]) {
    assert.equal(await v.init('', n), true)
    assert.equal(await v.open('first'), null)
    save(v, 'first', n)
    save(v, 'second', 2 * n)
    assert.equal(v.list().length, 2)
    assert.equal(v.status(), '仅存本机')
  }
  const restarted = newVault()
  assert.equal(await restarted.init(''), true)
  const value = await restarted.open('first')
  value.state.notes[0] = '改动副本'
  assert.deepEqual(await restarted.open('first'), body(1))
  await restarted.init('', 3)
  assert.deepEqual(await restarted.open('first'), body(3))
  assert.deepEqual(await restarted.open('second'), body(6))
  assert.equal(h.calls.length, 0)
})

test('本机空间不足或单份过大，保留原进度并告警', async () => {
  const h = fixture()
  const v = newVault()
  await v.init('')
  save(v, 'first', 1)
  h.capacity = 1
  assert.equal(v.save('second', body(2), summary(2)), false)
  assert.equal(v.status(), '本机空间不足')
  const large = body(3)
  for (let i = 0; i < 40; i++) large.state.notes[i] = '字'.repeat(4000)
  assert.equal(v.save('first', large, summary(3)), false)
  assert.equal(v.status(), '存档过大')
  assert.deepEqual(await v.open('first'), body(1))
})

test('云端只接受上下文身份，换账号及离线冷启动均不泄露旧档', async () => {
  const h = fixture()
  const v = newVault()
  await v.init('env', 1)
  save(v, 'first', 4)
  await v.flush()
  const profile = h.calls.find(c => c.op === 'save').profile
  h.user = 'b'
  assert.equal((await h.call({ op: 'get', id: 'first', profile })).code, 'AUTH')
  await assert.rejects(v.open('first'), /验证身份/)
  assert.deepEqual(v.list(), [])
  assert.equal(await v.init('env', 2), true)
  assert.equal(await v.open('first'), null)
  save(v, 'first', 5)
  await v.flush()
  h.user = 'a'
  await v.init('env', 3)
  assert.deepEqual(await v.open('first'), body(4))
  h.online = false
  assert.equal(await v.init('env'), false)
  assert.deepEqual(v.list(), [])
  await assert.rejects(v.open('first'), /无法连接/)
  assert.equal(v.save('first', body(9), summary(9)), false)
  assert.equal(h.db.docs.size, 2)
})

test('待同步改动可跨重启，回执丢失重试不生成额外版本', async () => {
  const h = fixture()
  const v = newVault()
  await v.init('env')
  h.online = false
  save(v, 'yijian', 2)
  await v.flush()
  assert.equal(v.status(), '离线待同步')
  await v.init('') // 模拟旧进程停止
  const restarted = newVault()
  h.online = true
  await restarted.init('env')
  h.after = data => { if (data.op === 'save') throw new Error('响应丢失') }
  await restarted.flush()
  assert.equal(restarted.status(), '离线待同步')
  h.after = null
  await restarted.flush()
  assert.equal(restarted.status(), '已同步')
  assert.equal([...h.db.docs.values()][0].rev, 1)
  assert.deepEqual(await restarted.open('yijian'), body(2))
})

test('云请求途中继续勾选，最新内容不会被旧回执覆盖', async () => {
  const h = fixture()
  const v = newVault()
  await v.init('env')
  h.after = () => { h.after = null; save(v, 'first', 3) }
  save(v, 'first', 2)
  await v.flush()
  assert.equal([...h.db.docs.values()][0].rev, 2)
  assert.deepEqual(await v.open('first'), body(3))
  assert.equal(v.status(), '已同步')
})

test('两台设备并发首存及后续更新发生冲突，用户可明确选取一份', async () => {
  const h = fixture()
  const v = newVault()
  await v.init('env')
  const { profile } = await h.call({ op: 'list' })
  await h.call(payload(profile, 'first', 7))
  save(v, 'first', 2)
  await v.flush()
  assert.equal(v.status(), '同步冲突')
  assert.deepEqual(v.conflicts(), ['first'])
  assert.deepEqual(await v.open('first'), body(2))
  assert.deepEqual(await v.resolve('first', 'cloud'), body(7))
  await h.call(payload(profile, 'first', 8, 1))
  save(v, 'first', 3)
  await v.flush()
  assert.equal(v.status(), '同步冲突')
  assert.deepEqual(await v.resolve('first', 'local'), body(3))
  assert.deepEqual(v.conflicts(), [])
  assert.equal([...h.db.docs.values()][0].rev, 3)
  assert.deepEqual(await v.open('first'), body(3))
})

test('书架先收到新版摘要，断网读取旧缓存后不借用新版号覆盖云端', async () => {
  const h = fixture()
  const v = newVault()
  await v.init('env')
  const { profile } = await h.call({ op: 'list' })
  save(v, 'first', 1)
  await v.flush()
  await h.call(payload(profile, 'first', 2, 1))
  await v.init('env')
  assert.equal(v.list()[0].rev, 2)
  h.online = false
  assert.deepEqual(await v.open('first'), body(1))
  save(v, 'first', 3)
  h.online = true
  await v.flush()
  assert.deepEqual(v.conflicts(), ['first'])
  await h.call(payload(profile, 'first', 4, 2))
  await assert.rejects(v.resolve('first', 'cloud'), /重新确认/)
  assert.deepEqual(await v.open('first'), body(3))
  assert.deepEqual(await v.resolve('first', 'cloud'), body(4))
})

test('切换身份时旧会话的未完成读取不会返回到新旅人', async () => {
  const h = fixture()
  const v = newVault()
  await v.init('env')
  save(v, 'first', 2)
  await v.flush()
  let finish, started
  const requestStarted = new Promise(resolve => { started = resolve })
  h.after = () => new Promise(resolve => { finish = resolve; started() })
  const pendingRead = v.open('first')
  await requestStarted
  h.after = null
  h.user = 'b'
  await v.init('env')
  finish()
  await assert.rejects(pendingRead, /旅人已切换/)
  assert.deepEqual(v.list(), [])
  assert.equal(await v.open('first'), null)
})

test('云端只回收本账号已同步缓存，未上传的本机进度不被淘汰', async () => {
  const h = fixture()
  const v = newVault()
  h.capacity = 1
  await v.init('env')
  save(v, 'first', 2)
  assert.equal(v.save('second', body(4), summary(4)), false)
  await v.flush()
  save(v, 'second', 4)
  await v.flush()
  assert.equal(h.storage.size, 1)
  assert.equal(v.list().length, 2)
  assert.deepEqual(await v.open('first'), body(2))
})

test('300 款游戏按游标读取四页轻量摘要，按需单独取正文', async () => {
  const h = fixture()
  const { profile } = await h.call({ op: 'list' })
  for (let n = 0; n < 300; n++) await h.call(payload(profile, 'game-' + n, n % 50))
  const v = newVault()
  await v.init('env')
  assert.equal(h.calls.length, 4)
  assert.equal(v.list().length, 300)
  assert.equal(v.list().some(x => x.body || x.payload || x.owner), false)
  assert.equal(h.storage.size, 0)
  assert.deepEqual(await v.open('game-299'), body(49))
  assert.equal(h.calls.length, 5)
  assert.equal(h.storage.size, 1)
})

test('拒绝未登录请求、非法 ID、超量快照、非法勾选与溢出笔记', async () => {
  const h = fixture()
  assert.equal((await handle(h.db, {}, { op: 'list' })).code, 'AUTH')
  const { profile } = await h.call({ op: 'list' })
  const bad = () => payload(profile, 'first', 0)
  const tooMany = bad(), tamper = bad(), tooLong = bad()
  tooMany.body.snapshots = Array(4).fill(tooMany.body.snapshots[0])
  tamper.body.state.done['$set'] = true
  tooLong.body.state.notes[0] = '字'.repeat(4001)
  for (const p of [tooMany, tamper, tooLong, { ...bad(), id: '../first' }, { ...bad(), rev: -1 }]) {
    assert.equal((await h.call(p)).code, 'INVALID')
  }
  assert.equal(h.db.docs.size, 0)
})
