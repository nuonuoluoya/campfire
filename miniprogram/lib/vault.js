'use strict'

const { validId } = require('../data/schema')
const transport = require('./transport')
const book = require('./book')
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

function pending(s, skipped) {
  return Array.from(s.index.values()).find(m => m.dirty && m.conflict == null && !(skipped && skipped.has(m.id)))
}

function status() {
  const s = active
  if (!s) return '未初始化'
  if (s.error) return s.error
  if (!s.ready) return '连接中'
  if (!s.env) return '仅存本机'
  if (conflicts().length) return '同步冲突'
  if (s.running || s.syncing) return '同步中'
  if (s.errors.size) return s.errors.values().next().value
  if (s.offline || s.pullFailed) return pending(s) ? '离线待同步' : '使用本机缓存'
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
  const ready = s.ready
  if (s.profile) data.profile = s.profile
  const result = await s.send(data)
  check(s)
  if (ready && !s.ready) throw new Error(status())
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
  if (result && result.code === 'LIMIT') {
    const err = new Error('请求过于频繁，稍后自动重试')
    err.rateLimited = true
    throw err
  }
  if (result && result.code === 'STALE_BOOK') throw new Error('本册已更新，请刷新书库')
  if (result && ['INVALID', 'UPGRADE_REQUIRED'].includes(result.code)) {
    const err = new Error(result.code === 'INVALID' ? '云端存档格式有误' : '当前存档需要新版客户端')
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

// 完整读完各页才更新书架。读取期间有修改或正在阅读的册子只按实际正文推进版本。
async function refreshIndex(s) {
  const before = new Map(s.index)
  const rows = new Map()
  let after = '', authorized = true
  do {
    const page = await request(s, { op: 'list', after })
    if (!page.profile || (s.profile && page.profile !== s.profile)) {
      s.ready = false
      s.error = '请重新验证身份'
      notify()
      throw new Error(s.error)
    }
    authorized = authorized && page.fullAccess === true
    s.profile = page.profile
    page.items.forEach(m => rows.set(m.id, m))
    after = page.more ? page.items[page.items.length - 1].id : ''
  } while (after)
  check(s)
  s.fullAccess = authorized
  const current = s.hooks.current && s.hooks.current()
  rows.forEach((m, id) => {
    const prev = before.get(id)
    if (s.index.get(id) !== prev || (current && current.id === id)) return
    if (!prev || (!prev.dirty && m.rev >= prev.rev)) s.index.set(id, m)
  })
  if (s.ready) notify()
  return rows
}

async function readLibrary(meta) {
  const s = active
  if (!fullAccess()) throw new Error('当前账号未获书库授权')
  const result = await request(s, meta ? { op: 'book', id: meta.id, rev: meta.rev, format: 2 } : { op: 'catalog', format: 2 })
  check(s)
  if (!fullAccess()) throw new Error('书库权限已变更')
  return meta ? result.book : result.catalog
}

async function downloadMap(id, file) {
  const s = active
  if (!fullAccess()) throw new Error('当前账号未获私有地图权限')
  if (!s.send || typeof s.send.download !== 'function') throw new Error('当前环境不支持私有地图')
  const result = await s.send.download(id, file)
  check(s)
  if (result && result.code === 'FORBIDDEN') {
    s.fullAccess = false
    notify()
    const err = new Error('当前微信账号没有这张地图的权限')
    err.permanent = true
    throw err
  }
  if (result && result.code === 'AUTH') {
    s.ready = false
    s.fullAccess = false
    s.error = '请重新验证身份'
    notify()
    throw new Error(s.error)
  }
  if (!fullAccess()) throw new Error('书库权限已变更')
  if (result && result.code === 'LIMIT') {
    const err = new Error('请求过于频繁，稍后自动重试')
    err.rateLimited = true
    throw err
  }
  if (!result || !result.ok || !result.tempFilePath) throw new Error('地图加载失败')
  return result.tempFilePath
}

function remember(s, entry) {
  const { body, base, inFlight, ...meta } = entry
  // 本机编辑、合并及恢复都以当前分支为准，不能继承上次下载的摘要标记。
  if (typeof body.state.cleared === 'boolean') meta.cleared = body.state.cleared
  else delete meta.cleared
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
      m.conflict == null && s.cached.has(m.id) && !currentBook(s, m.id))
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

async function init(env, slot, hooks = {}) {
  if (active) clearTimeout(active.timer)
  const s = { env, hooks, index: new Map(), cached: new Set(), errors: new Map(), ready: false, retry: 2000 }
  active = s
  notify()
  try {
    if (env) {
      if (!watching && wx.onNetworkStatusChange) {
        wx.onNetworkStatusChange(e => {
          if (!e.isConnected || !active || !active.env) return
          if (active.hooks.reconnect) active.hooks.reconnect()
          else sync()
        })
        watching = true
      }
      s.send = transport(env)
      await refreshIndex(s)
      s.prefix = 'journey:2:' + env + ':' + s.profile + ':'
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
      let local
      try { local = read(s, id) }
      catch (err) {
        // 保留无法读取的原键，不用云端或空白存档覆盖，也不阻止其他册启动。
        s.errors.set(id, '本机存档读取失败')
        continue
      }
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

function validate(id, entry, b) {
  if (!entry) return
  const body = entry.body
  if (entry.id !== id || !Number.isSafeInteger(entry.rev) || entry.rev < 1 ||
      !body || !body.state || !Array.isArray(body.snapshots) || body.snapshots.length > 3) {
    throw new Error('云端存档格式有误')
  }
  if (b) {
    try {
      book.clean(b, body.state)
      body.snapshots.forEach(x => book.clean(b, x.state))
    } catch (err) {
      if (err && err.code === 'BOOK_MISMATCH') {
        err.cloudBookRev = body.state.bookRev || (body.snapshots.find(x => x.state && x.state.bookRev)?.state.bookRev)
      }
      throw err
    }
  }
}

async function open(id, b) {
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
    if (!s.ready || err.permanent) throw err
    if (s.index.get(id) !== start) return open(id, b)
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
  if (s.index.get(id) !== start) return open(id, b)
  s.offline = false
  if (result.entry) {
    try {
      validate(id, result.entry, b)
      if (local && result.entry.rev < local.rev) throw new Error('云端版本较旧，已保留本机进度')
      write(s, result.entry)
    } catch (err) {
      s.errors.set(id, err.message)
      notify()
      throw err
    }
  } else if (local) {
    // 云端曾被手动清空，保留本机最后一份，交给旅人决定。
    write(s, { ...local, dirty: true, conflict: 0 })
  } else {
    s.index.delete(id)
  }
  s.errors.delete(id)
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

function save(id, body, summary, replacing = false) {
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
    const local = s.env && read(s, id)
    // 只用实际打开过的版本作基线。旧版留下的待上传存档没有基线，遇到冲突须人工选择。
    if (local && (!prev || prev.rev !== local.rev)) throw new Error('请重新打开这册攻略')
    const entry = { id, at, count, total, updated: Date.now(), rev: prev ? prev.rev : 0,
      body: JSON.parse(text), dirty: !!s.env }
    // 上次请求结果未知时继续编辑，旧基线可能已过期（例如已上传勾选、丢回执后又取消）。
    if (local && !replacing && !local.inFlight) {
      const base = local.dirty ? local.base : local.body
      if (base) entry.base = base
    }
    if (s.env && (replacing || (local && local.replacing))) entry.replacing = true
    if (prev && prev.conflict != null) {
      entry.conflict = prev.conflict
      if (prev.deferred) entry.deferred = true
    }
    write(s, entry)
    s.error = ''
    s.errors.delete(id)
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

function currentBook(s, id) {
  const b = s.hooks.current && s.hooks.current()
  return b && b.id === id ? b : null
}

// 先在本地完整落盘，再同步替换当前页面，避免给旧正文套上新的云端版本号。
function install(s, entry) {
  write(s, entry)
  if (currentBook(s, entry.id)) s.hooks.apply(copy(entry.body))
}

async function combine(s, id) {
  const b = currentBook(s, id)
  const start = read(s, id)
  if (!b || !start.base || start.replacing) return false
  const { entry } = await request(s, { op: 'get', id })
  if (!entry || currentBook(s, id) !== b) return false
  const local = read(s, id)
  if (!local.dirty || local.rev !== start.rev || local.replacing || entry.rev <= local.rev) return false
  if (entry.id !== id || !Number.isSafeInteger(entry.rev)) return false
  const body = book.merge(b, local.base, local.body, entry.body)
  if (!body || bytes(JSON.stringify(body)) > 384 * 1024) return false
  install(s, { id, rev: entry.rev, base: entry.body, body, dirty: true, updated: Date.now(),
    at: body.state.at, count: book.count(b.tasks, body.state), total: b.tasks.length })
  return true
}

function upload(s, { id, rev, at, count, total, body }) {
  return request(s, { op: 'save', id, rev, at, count, total, body })
}

function acknowledge(s, sent, body, result) {
  const local = read(s, sent.id)
  local.rev = result.rev
  delete local.conflict
  delete local.deferred
  delete local.inFlight
  if (s.index.get(sent.id) === sent) {
    local.updated = result.updated
    local.dirty = false
    delete local.base
    delete local.replacing
  } else if (!local.replacing) {
    // 回执只确认实际发出的内容，后续勾选仍待上传。
    local.base = body
  }
  write(s, local)
}

function failure(s, id, err) {
  if (err.permanent || ['本机空间不足', '本机存档读取失败'].includes(err.message)) {
    s.errors.set(id, err.message)
    return false
  }
  s.offline = true
  return true
}

async function drain(s) {
  const skipped = new Set(), merged = new Set()
  let retry = false, rateLimited = false
  while (s === active && s.ready) {
    let sent = pending(s, skipped)
    if (!sent) break
    const { id } = sent
    try {
      const local = read(s, id)
      if (local.base && !local.inFlight) {
        write(s, { ...local, inFlight: true })
        sent = s.index.get(id)
      }
      const result = await upload(s, local)
      check(s)
      if (result.code === 'CONFLICT') {
        // 每册每轮至多自动重试一次。无基线、整档替换或重叠编辑都保留两份。
        if (!merged.has(id) && result.rev > sent.rev && await combine(s, id)) {
          merged.add(id)
          continue
        }
        const conflict = { ...read(s, id), conflict: result.rev }
        delete conflict.inFlight
        if (conflict.base && !currentBook(s, id)) conflict.deferred = true
        write(s, conflict)
      } else {
        acknowledge(s, sent, local.body, result)
      }
      s.errors.delete(id)
    } catch (err) {
      if (s !== active || !s.ready) return
      skipped.add(id)
      if (err && err.rateLimited) rateLimited = true
      if (failure(s, id, err)) retry = true
    }
  }
  if (retry) {
    const wait = rateLimited ? Math.max(s.retry, 10000) : s.retry
    schedule(s, wait)
    s.retry = Math.min(wait * 2, 60000)
  } else {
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
  s.running = drain(s).finally(() => {
    s.running = null
    if (s === active) notify()
  })
  notify()
  return s.running
}

async function refresh(s, renew, poll) {
  if (renew) s.send = transport(s.env)
  let rows
  try {
    rows = await refreshIndex(s)
  } catch (err) {
    if (s !== active || !s.ready) return
    // 从后台返回时，网络故障也不能证明仍是同一个微信账号。
    // 前台短暂断网则沿用已经验证的本机会话和待同步队列。
    if (renew) {
      s.ready = false
      s.error = '无法连接云端'
    } else {
      s.pullFailed = true
    }
    return
  }
  check(s)
  if (!s.ready) return
  s.pullFailed = false
  s.offline = false
  s.errors.delete('sync')
  const current = s.hooks.current && s.hooks.current()
  const deferred = current && s.index.get(current.id)
  if (deferred && deferred.deferred && !s.running) {
    // 在书架或重启时尚未加载这本攻略，此时已有真实任务清单，可以重算合并后的进度。
    if (!await combine(s, current.id) && currentBook(s, current.id) === current && s.index.get(current.id) === deferred) {
      const local = read(s, current.id)
      delete local.deferred
      write(s, local)
    }
  }
  await flush()
  check(s)
  if (!s.ready) return
  const b = s.hooks.current && s.hooks.current()
  if (!b) return
  const id = b.id
  const prev = s.index.get(id)
  if (prev && prev.dirty) return
  if (poll && prev && rows.has(id) && rows.get(id).rev === prev.rev && !s.errors.has(id)) return
  const { entry } = await request(s, { op: 'get', id })
  // 拉取途中离开本册、切换账号、继续编辑或收到更新的回执，均放弃这次旧响应。
  if (currentBook(s, id) !== b || prev !== s.index.get(id)) return
  const local = read(s, id)
  if (!entry) {
    if (local) write(s, { ...local, dirty: true, conflict: 0 })
    return
  }
  try {
    validate(id, entry, b)
    if (prev && entry.rev < prev.rev) throw new Error('云端版本较旧，已保留本机进度')
    if (!local || entry.rev !== local.rev) install(s, entry)
    s.errors.delete(id)
  } catch (err) {
    const outdated = err && err.code === 'BOOK_MISMATCH' && err.cloudBookRev && b.rev && err.cloudBookRev !== b.rev
    s.errors.set(id, outdated ? '本册攻略已更新，请返回书架刷新' : err.message)
  }
}

async function sync(renew = false, poll = false) {
  const s = active
  if (!s || !s.ready || !s.env) return
  while (s.syncing) {
    if (poll) return s.syncing
    await s.syncing
    if (s !== active || !s.ready) return
  }
  s.syncing = refresh(s, renew, poll).catch(err => {
    if (s === active && s.ready) s.pullFailed = failure(s, 'sync', err)
  }).finally(() => {
    s.syncing = null
    if (s === active) notify()
  })
  notify()
  return s.syncing
}

// 冲突备份单独按账号、册和时间隔离，不占用三个分支位，也不参与缓存回收。
function backups(id) {
  const s = active
  if (!s || !s.env || !s.ready) return []
  const prefix = s.prefix + 'backup:' + id + ':'
  return wx.getStorageInfoSync().keys.filter(k => k.startsWith(prefix)).map(key => {
    const [stamp, side] = key.slice(prefix.length).split(':')
    return { stamp: Number(stamp), side }
  }).sort((a, b) => b.stamp - a.stamp)
}

function backup(s, id, entry, side) {
  if (!entry) return
  const prefix = s.prefix + 'backup:' + id + ':'
  const latest = backups(id)[0]
  if (latest && latest.side === side) {
    const last = wx.getStorageSync(prefix + latest.stamp + ':' + side)
    if (last && last.rev === entry.rev && JSON.stringify(last.body) === JSON.stringify(entry.body)) return
  }
  const stamp = Math.max(Date.now(), latest ? latest.stamp + 1 : 0)
  try {
    wx.setStorageSync(prefix + stamp + ':' + side, { body: entry.body, rev: entry.rev })
  } catch (_) {
    throw new Error('备份空间不足，已取消替换')
  }
}

function recover(id, stamp) {
  const s = active
  checkGame(s, id)
  const item = backups(id).find(x => x.stamp === stamp)
  const b = currentBook(s, id)
  const local = read(s, id)
  if (!item || !b || (local && local.conflict != null)) throw new Error('请重新查看存档状态')
  const { body } = wx.getStorageSync(s.prefix + 'backup:' + id + ':' + stamp + ':' + item.side)
  const migrated = book.migrateBody(b, body, { preserveExtra: true })
  book.stampState(b, migrated.state)
  migrated.snapshots.forEach(x => book.stampState(b, x.state))
  backup(s, id, local, 'local')
  if (!save(id, migrated, { at: migrated.state.at, count: book.count(b.tasks, migrated.state), total: b.tasks.length }, true)) {
    throw new Error(status())
  }
  s.hooks.apply(copy(migrated))
}

async function resolve(id, choice) {
  const s = active
  checkGame(s, id)
  const prev = s.index.get(id)
  if (!prev || prev.conflict == null || !['local', 'cloud'].includes(choice)) {
    throw new Error('请重新查看存档状态')
  }
  const local = read(s, id)
  const { entry } = await request(s, { op: 'get', id })
  check(s)
  if (prev !== s.index.get(id)) throw new Error('本机存档已更新，请重新确认')
  const rev = entry ? entry.rev : 0
  if (rev !== prev.conflict) {
    write(s, { ...local, conflict: rev })
    throw new Error('云端存档已更新，请重新确认')
  }
  if (choice === 'local') {
    backup(s, id, entry, 'cloud')
    // 发送时使用已确认的云端版本，落盘仍保留冲突标记，直至服务器确认写入。
    const result = await upload(s, { ...local, rev })
    check(s)
    if (result.code === 'CONFLICT') {
      write(s, { ...read(s, id), conflict: result.rev })
      throw new Error('云端存档已更新，请重新确认')
    }
    acknowledge(s, prev, local.body, result)
    if (pending(s)) schedule(s, 700)
  } else {
    validate(id, entry, currentBook(s, id))
    backup(s, id, local, 'local')
    if (entry) write(s, entry)
    else {
      wx.removeStorageSync(s.prefix + id)
      s.cached.delete(id)
      s.index.delete(id)
    }
  }
  s.offline = false
  s.errors.delete(id)
  const value = read(s, id)
  if (currentBook(s, id)) s.hooks.apply(value ? copy(value.body) : null)
  notify()
  return value ? copy(value.body) : null
}

module.exports = { init, list, open, save, status, subscribe, flush, sync, conflicts, resolve, backups, recover,
  fullAccess, readLibrary, downloadMap }
