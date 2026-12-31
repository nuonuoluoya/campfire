'use strict'

const crypto = require('crypto')
const batchSize = 80
const hash = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)
const validId = id => typeof id === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(id)
const validRev = rev => typeof rev === 'string' && /^[a-f0-9]{8}$/.test(rev)
const int = n => Number.isSafeInteger(n) && n >= 0 && n < 10000000
const dict = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const invalid = { ok: false, code: 'INVALID' }

function validState(s) {
  return dict(s) && int(s.at) && int(s.high) && s.at <= s.high &&
    dict(s.done) && Object.keys(s.done).every(k => /^[rb]\d{1,7}-\d{1,7}$/.test(k) && s.done[k] === true) &&
    dict(s.notes) && Object.keys(s.notes).every(k => /^\d{1,7}$/.test(k) &&
      typeof s.notes[k] === 'string' && s.notes[k].length <= 4000) &&
    dict(s.stats) && Object.keys(s.stats).every(k => /^\d{1,7}:\d{1,7}$/.test(k) &&
      ['string', 'number'].includes(typeof s.stats[k]) && /^\d{1,5}$/.test(s.stats[k])) &&
    Object.keys(s).every(k => {
      if (k === 'cleared') return typeof s.cleared === 'boolean'
      if (k === 'atId' || k === 'highId') return int(s[k])
      if (k === 'bookRev') return validRev(s[k])
      return ['at', 'high', 'done', 'notes', 'stats'].includes(k)
    })
}

function validBody(b) {
  return dict(b) && Object.keys(b).length === 2 && validState(b.state) &&
    Array.isArray(b.snapshots) && b.snapshots.length <= 3 && b.snapshots.every(v =>
      dict(v) && Object.keys(v).length === 3 && validState(v.state) &&
      typeof v.name === 'string' && v.name.length <= 100 &&
      (Number.isSafeInteger(v.stamp) || (typeof v.stamp === 'string' && v.stamp.length <= 100)))
}

function summary({ game, at, count, total, updated, rev, cleared }) {
  const item = { id: game, at, count, total, updated, rev }
  if (typeof cleared === 'boolean') item.cleared = cleared
  return item
}

async function dispatch(store, owner, event) {
  if (!owner) return { ok: false, code: 'AUTH' }
  if (!dict(event)) return invalid
  const { op, id, rev, at, count, total, body, after } = event
  if ((op !== 'list' || after || event.profile) && event.profile !== owner) {
    return { ok: false, code: 'AUTH' }
  }
  if (op === 'list') {
    if (after && !validId(after)) return invalid
    const data = await store.list(owner, after || '', batchSize)
    return { ok: true, profile: owner, items: data.map(summary), more: data.length === batchSize }
  }
  if (!validId(id)) return invalid
  const current = () => store.read(owner, id)
  if (op === 'get') {
    const row = await current()
    if (!row) return { ok: true, entry: null }
    const saved = JSON.parse(row.payload)
    return { ok: true, entry: { ...summary({ ...row, cleared: saved.state.cleared }), body: saved } }
  }
  if (op !== 'save' || !int(rev) || !int(at) || !int(count) || !int(total) || count > total ||
      !validBody(body) || at !== body.state.at) return invalid
  // 按字符串整体替换，避免数据库对嵌套字典做局部更新，导致已取消的勾选复活。
  const payload = JSON.stringify(body)
  if (Buffer.byteLength(payload) > 384 * 1024) return invalid
  // 云数据库按字段更新。旧档未标记时写入 null，清除上次的通关标记。
  const data = { at, count, total, payload, cleared: body.state.cleared ?? null, updated: Date.now(), rev: rev + 1 }
  const success = row => ({ ok: true, rev: row.rev, updated: row.updated })
  let failure
  if (rev === 0) {
    // 初次写入也可能并发。只使用唯一主键插入，避免 set 覆盖另一台设备。
    try {
      await store.create(owner, id, data)
      return success(data)
    } catch (err) {
      failure = err
    }
  } else {
    if (await store.update(owner, id, rev, data)) return success(data)
  }
  const latest = await current()
  if (!latest && failure) throw failure
  // 上次写入已成功但响应丢失时，重复投递同一内容仍算成功。
  if (latest && latest.rev === data.rev && latest.payload === payload &&
      latest.at === at && latest.count === count && latest.total === total) return success(latest)
  return { ok: false, code: 'CONFLICT', rev: latest ? latest.rev : 0 }
}

module.exports = { dispatch, hash }
