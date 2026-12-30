'use strict'

const http = require('node:http')
const { createHash, randomBytes } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { dispatch, hash } = require('./core')
const createStore = require('./mysql')
const ttl = 1800
const digest = token => createHash('sha256').update(token).digest('hex')

function error(status, code) {
  return Object.assign(new Error(code), { status, publicCode: code })
}

async function exchangeCode(appId, appSecret, code) {
  const url = new URL('https://api.weixin.qq.com/sns/jscode2session')
  url.search = new URLSearchParams({ appid: appId, secret: appSecret, js_code: code,
    grant_type: 'authorization_code' }).toString()
  const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(7000) })
  if (!r.ok) throw error(502, 'WECHAT')
  const result = await r.json()
  if (result.errcode === 45011) throw error(429, 'LIMIT')
  if (result.errcode === 40029 || result.errcode === 40226) throw error(401, 'LOGIN')
  if (result.errcode || !result.openid || typeof result.openid !== 'string') throw error(502, 'WECHAT')
  // 不保留、传递或记录微信 session_key。
  return hash(appId, result.openid)
}

async function parse(req, limit) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    throw error(415, 'TYPE')
  }
  if (Number(req.headers['content-length']) > limit) throw error(413, 'SIZE')
  if (req.body !== undefined) {
    if (Buffer.byteLength(JSON.stringify(req.body)) > limit) throw error(413, 'SIZE')
    return req.body
  }
  let bytes = 0
  const parts = []
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > limit) throw error(413, 'SIZE')
    parts.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')) }
  catch (_) { throw error(400, 'INVALID') }
}

function send(response, status, result) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
  response.end(JSON.stringify(result))
}

// 可直接作为 Node.js 请求处理函数或 Express 子路径中间件使用。
function createJournal({ pool, appId, appSecret }) {
  if (!pool || typeof pool.execute !== 'function' || !appId || !appSecret) {
    throw new Error('需要数据库连接池、微信 AppID 和 AppSecret')
  }
  const store = createStore(pool)
  return async function journal(req, res) {
    try {
      if (req.url === '/health' && req.method === 'GET') return send(res, 200, { ok: true })
      if (!['/session', '/journal'].includes(req.url)) throw error(404, 'PATH')
      if (req.method !== 'POST') throw error(405, 'METHOD')
      if (req.url === '/session') {
        const body = await parse(req, 1024)
        if (!body || Object.keys(body).length !== 1 || typeof body.code !== 'string' ||
            !/^[A-Za-z0-9_-]{1,256}$/.test(body.code)) throw error(400, 'INVALID')
        const owner = await exchangeCode(appId, appSecret, body.code)
        const token = randomBytes(32).toString('base64url')
        const now = Date.now()
        await store.issue(digest(token), owner, now, now + ttl * 1000)
        return send(res, 200, { ok: true, token, expiresIn: ttl })
      }
      const match = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.headers.authorization || '')
      const owner = match && await store.authenticate(digest(match[1]), Date.now())
      if (!owner) throw error(401, 'SESSION')
      const event = await parse(req, 512 * 1024)
      const result = await dispatch(store, owner, event)
      const status = result.ok ? 200 : ({ AUTH: 403, INVALID: 400, CONFLICT: 409 })[result.code]
      return send(res, status, result)
    } catch (err) {
      // 不回传或打印含凭证的上游 URL、SQL 参数及用户笔记。
      if (err.publicCode) return send(res, err.status, { ok: false, code: err.publicCode })
      return send(res, 503, { ok: false, code: 'UNAVAILABLE' })
    }
  }
}

module.exports = { createJournal }

if (require.main === module) {
  const env = process.env
  const required = ['WX_APP_ID', 'WX_APP_SECRET', 'DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']
  const missing = required.filter(k => !env[k])
  if (missing.length) throw new Error('缺少环境变量 ' + missing.join(', '))
  const pool = require('mysql2/promise').createPool({
    host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER,
    database: env.DB_NAME, password: env.DB_PASSWORD, charset: 'utf8mb4',
    connectionLimit: 8, queueLimit: 100, connectTimeout: 5000,
    ssl: env.DB_CA_FILE ? { ca: readFileSync(env.DB_CA_FILE), rejectUnauthorized: true } : undefined
  })
  const handler = createJournal({ pool, appId: env.WX_APP_ID, appSecret: env.WX_APP_SECRET })
  const server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, handler)
  const host = env.HOST || '127.0.0.1'
  server.listen(Number(env.PORT || 8787), host, () => console.log('像素罗盘服务已启动，监听 ' + host))
  process.once('SIGTERM', () => server.close(() => pool.end()))
}
