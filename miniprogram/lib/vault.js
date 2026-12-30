'use strict'

const { validId } = require('../data/schema')
const transport = require('./transport')
const listeners = new Set()
const copy = value => JSON.parse(JSON.stringify(value))
let active, watching = false

function conflicts() {
  if (!active || !active.ready) return []
  const ids = []
  active.index.forEach(m => { if (m.conflict != null) ids.push(m.id) })
  return ids
}

function list() {
  if (!active || !active.ready) return []
  return Array.from(active.index.values(), m => ({ ...m })).sort((a, b) => b.updated - a.updated)
}

function pending(s) {
  return Array.from(s.index.values()).find(m => m.dirty && m.conflict == null)
}

function status() {
  const s = active
  if (!s) return '未初始化'
  if (s.error) return s.error
  if (!s.ready) return '连接中'
  if (!s.env) return '仅存本机'
  if (conflicts().length) return '同步冲突'
  if (s.running) return '同步中'
  if (s.offline) return pending(s) ? '离线待同步' : '使用本机缓存'
  return pending(s) ? '待同步' : '已同步'
}

function notify() {
  const label = status()
  listeners.forEach(fn => {
    try { fn(label) } catch (err) { console.error('存档状态更新失败', err) }
  })
}

function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function check(s) {
  if (s !== active) throw new Error('旅人已切换')
}

function checkGame(s, id) {
  if (!s || !s.ready) throw new Error(status())
  if (!validId(id)) throw new Error('游戏编号有误')
}

async function request(s, data) {
  check(s)
  if (s.profile) data.profile = s.profile
  const result = await s.send(data)
  check(s)
  if (result && result.code === 'FORBIDDEN') {
    s.fullAccess = false
    notify()
    const err = new Error('当前微信账号没有这册攻略的权限')
    err.permanent = true
    throw err
  }
  if (result && result.code === 'AUTH') {
    s.ready = false
    s.error = '请重新验证身份'
    notify()
  }
  if (result && result.code === 'STALE_BOOK') throw new Error('本册已更新，请刷新书库')
  if (result && result.code === 'INVALID') {
    const err = new Error('云端存档格式有误')
    err.permanent = true
    throw err
  }
  if (!result || (!result.ok && result.code !== 'CONFLICT')) throw new Error(s.error || '云端未接受存档')
  return result
}

// 只给书库提供当前登录会话的目录和分册读取能力，令牌留在 transport。
function fullAccess() {
  return !!(active && active.ready && active.fullAccess)
}

// 从后台回来时重新用微信身份验证，旧会话本身不能证明现在仍是同一账号。
async function recheckAccess() {
  const s = active
  if (!fullAccess()) return
  try {
    s.send = transport(s.env)
    const page = await request(s, { op: 'list', after: '' })
    check(s)
    if (page.profile !== s.profile) throw new Error('身份不匹配')
    s.fullAccess = page.fullAccess === true
    notify()
  } catch (err) {
    if (s !== active || !s.ready) return
    s.ready = false
    s.error = '请重新验证身份'
    notify()
  }
}

async function readLibrary(meta) {
  const s = active
  if (!fullAccess()) throw new Error('当前账号未获书库授权')
  const result = await request(s, meta ? { op: 'book', id: meta.id, rev: meta.rev } : { op: 'catalog' })
  check(s)
  if (!fullAccess()) throw new Error('书库权限已变更')
  return meta ? result.book : result.catalog
}

function remember(s, entry) {
  const { body, ...meta } = entry
  s.index.set(meta.id, meta)
  s.cached.add(meta.id)
}

function read(s, id) {
  if (!s.cached.has(id)) return null
  const value = wx.getStorageSync(s.prefix + id)
  if (!value || value.id !== id || !value.body || !value.body.state || !Array.isArray(value.body.snapshots)) {
    throw new Error('本机存档读取失败')
  }
  return value
}

// 存档正文和待上传标记同键写入。只回收当前账号已成功同步的副本。
function write(s, entry) {
  check(s)
  const put = () => wx.setStorageSync(s.prefix + entry.id, entry)
  try {
    put()
  } catch (err) {
    if (!s.env) throw new Error('本机空间不足')
    const clean = list().reverse().filter(m => m.id !== entry.id && !m.dirty &&
      m.conflict == null && s.cached.has(m.id))
    let saved = false
    for (const m of clean) {
      wx.removeStorageSync(s.prefix + m.id)
      s.cached.delete(m.id)
      try { put(); saved = true; break } catch (_) {}
    }
    if (!saved) throw new Error('本机空间不足')
  }
  remember(s, entry)
}

async function init(env, slot) {
  if (active) clearTimeout(active.timer)
  const s = { env, index: new Map(), cached: new Set(), ready: false, retry: 2000 }
  active = s
  notify()
  try {
    if (env) {
      s.send = transport(env)
      let after = ''
      do {
        const page = await request(s, { op: 'list', after })
        if (!page.profile || (s.profile && s.profile !== page.profile)) throw new Error('身份不匹配')
        s.fullAccess = page.fullAccess === true
        s.profile = page.profile
        page.items.forEach(m => s.index.set(m.id, m))
        after = page.more ? page.items[page.items.length - 1].id : ''
      } while (after)
      s.prefix = 'journey:2:' + env + ':' + s.profile + ':'
      if (!watching && wx.onNetworkStatusChange) {
        wx.onNetworkStatusChange(e => { if (e.isConnected) flush() })
        watching = true
      }
    } else {
      s.prefix = 'journey:2:guest:' + ([2, 3].includes(Number(slot)) ? Number(slot) : 1) + ':'
    }
    check(s)
    // 冷启动时从存储键重建本机索引，不另存可能在意外退出时失效的索引文件。
    for (const key of wx.getStorageInfoSync().keys) {
      if (!key.startsWith(s.prefix)) continue
      const id = key.slice(s.prefix.length)
      if (!validId(id)) continue
      s.cached.add(id)
      const local = read(s, id)
      if (local.dirty || !s.index.has(id)) remember(s, local)
    }
    s.ready = true
    if (pending(s)) schedule(s, 200)
    notify()
    return true
  } catch (err) {
    if (s !== active) return false
    s.error = s.error || (s.prefix ? '本机存档读取失败' : '无法连接云端')
    notify()
    return false
  }
}

async function open(id) {
  const s = active
  checkGame(s, id)
  const start = s.index.get(id)
  const local = read(s, id)
  if (!s.env || (local && local.dirty)) return local ? copy(local.body) : null
  let result
  try {
    result = await request(s, { op: 'get', id })
  } catch (err) {
    check(s)
    if (!s.ready) throw new Error(status())
    if (s.index.get(id) !== start) return open(id)
    s.offline = true
    notify()
    if (local) {
      // 后续修改必须基于实际读取的缓存版本，不能借用较新的书架摘要版本。
      remember(s, local)
      return copy(local.body)
    }
    if (!start) return null
    throw new Error('本机暂无这份存档，请联网重试')
  }
  check(s)
  if (s.index.get(id) !== start) return open(id)
  s.offline = false
  if (result.entry) {
    try {
      write(s, result.entry)
    } catch (err) {
      s.error = err.message
      notify()
      throw err
    }
  } else if (local) {
    // 云端曾被手动清空，保留本机最后一份，交给旅人决定。
    write(s, { ...local, dirty: true, conflict: 0 })
  } else {
    s.index.delete(id)
  }
  notify()
  const value = result.entry || local
  return value ? copy(value.body) : null
}

function bytes(text) {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const u = text.charCodeAt(i)
    if (u >= 0xd800 && u <= 0xdbff) { n += 4; i++ }
    else n += u < 128 ? 1 : u < 2048 ? 2 : 3
  }
  return n
}

function save(id, body, summary) {
  const s = active
  if (!s || !s.ready) return false
  try {
    checkGame(s, id)
    const text = JSON.stringify(body)
    if (bytes(text) > 384 * 1024) throw new Error('存档过大')
    const { at, count, total } = summary
    if (at !== body.state.at || !Array.isArray(body.snapshots) || body.snapshots.length > 3 ||
        ![at, count, total].every(n => Number.isSafeInteger(n) && n >= 0) || count > total) {
      throw new Error('存档格式有误')
    }
    const prev = s.index.get(id)
    const entry = { id, at, count, total, updated: Date.now(), rev: prev ? prev.rev : 0,
      body: JSON.parse(text), dirty: !!s.env }
    if (prev && prev.conflict != null) entry.conflict = prev.conflict
    write(s, entry)
    s.error = ''
    if (s.env) schedule(s, 700)
    notify()
    return true
  } catch (err) {
    s.error = err.message
    notify()
    return false
  }
}

function schedule(s, delay) {
  clearTimeout(s.timer)
  s.timer = setTimeout(() => { if (s === active) flush() }, delay)
}

async function drain(s) {
  while (s === active && s.ready) {
    const sent = pending(s)
    if (!sent) break
    const { id, rev, at, count, total } = sent
    const { body } = read(s, id)
    const result = await request(s, { op: 'save', id, rev, at, count, total, body })
    check(s)
    const local = read(s, id)
    if (result.code === 'CONFLICT') {
      local.conflict = result.rev
    } else {
      local.rev = result.rev
      // 请求途中出现新的勾选，沿用刚刚确认的版本号，继续发送最新内容。
      if (s.index.get(id) === sent) {
        local.updated = result.updated
        local.dirty = false
      }
    }
    write(s, local)
    s.retry = 2000
    s.offline = false
  }
}

async function flush() {
  const s = active
  if (!s || !s.ready || !s.env) return
  if (s.running) return s.running
  clearTimeout(s.timer)
  if (!pending(s)) return
  s.running = drain(s).catch(err => {
    if (s !== active || !s.ready) return
    if (err.permanent || err.message === '本机空间不足' || err.message === '本机存档读取失败') {
      s.error = err.message
      return
    }
    s.offline = true
    schedule(s, s.retry)
    s.retry = Math.min(s.retry * 2, 60000)
  }).then(() => {
    s.running = null
    if (s === active) notify()
  })
  notify()
  return s.running
}

async function resolve(id, choice) {
  const s = active
  checkGame(s, id)
  const prev = s.index.get(id)
  if (!prev || prev.conflict == null || !['local', 'cloud'].includes(choice)) {
    throw new Error('请重新查看存档状态')
  }
  const local = read(s, id)
  if (choice === 'local') {
    local.rev = prev.conflict
    delete local.conflict
    write(s, local)
    await flush()
    check(s)
    if (!s.ready || s.index.get(id).conflict != null) throw new Error('请重新确认存档版本')
    return copy(read(s, id).body)
  }
  const { entry } = await request(s, { op: 'get', id })
  check(s)
  if (prev !== s.index.get(id)) throw new Error('本机存档已更新，请重新确认')
  if ((entry ? entry.rev : 0) !== prev.conflict) {
    write(s, { ...local, conflict: entry ? entry.rev : 0 })
    throw new Error('云端存档已更新，请重新确认')
  }
  if (entry) write(s, entry)
  else {
    wx.removeStorageSync(s.prefix + id)
    s.cached.delete(id)
    s.index.delete(id)
  }
  s.offline = false
  notify()
  return entry ? copy(entry.body) : null
}

module.exports = { init, list, open, save, status, subscribe, flush, conflicts, resolve, fullAccess, readLibrary, recheckAccess }
