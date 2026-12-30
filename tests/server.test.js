'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { Readable } = require('node:stream')
const fs = require('node:fs')
const { createJournal } = require('../server')
const transport = require('../miniprogram/lib/transport')
const origin = 'https://api.example.com/journey'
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
  const storage = new Map()
  global.wx = {
    login({ success }) { client.logins++; success({ code: client.user }) },
    async request({ url, data, method, header, success }) {
      assert.equal(url.startsWith(origin + '/'), true)
      client.headers.push(header)
      const token = (header.Authorization || '').slice(7)
      success(await client.call(url.slice(origin.length), data, token, method))
    },
    getStorageInfoSync() { return { keys: [...storage.keys()] } },
    getStorageSync(k) { return structuredClone(storage.get(k)) },
    setStorageSync(k, v) { storage.set(k, structuredClone(v)) }
  }
  client.storage = storage
  t.after(() => { db.close(); delete global.wx })
  return client
}

test('MySQL 与微信云函数的存档规则、身份算法及冲突协议一致', () => {
  assert.equal(fs.readFileSync(require.resolve('../server/core'), 'utf8'),
    fs.readFileSync(require.resolve('../cloudfunctions/journal/core'), 'utf8'))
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
