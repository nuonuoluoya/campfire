'use strict'

// 兼容 mysql2/promise 的连接池。每次操作独立提交，更新条件同时匹配账号、游戏和原版本号。
function createStore(pool) {
  async function run(sql, args) {
    const [result] = await pool.execute(sql, args)
    return result
  }
  const fields = 'game_id, step_no, checked_count, total_count, updated_ms, rev'
  const clearedField = "CASE WHEN JSON_VALID(payload) THEN JSON_EXTRACT(payload, '$.state.cleared') END AS cleared"
  function entry(row) {
    const item = {
      game: row.game_id, at: Number(row.step_no), count: Number(row.checked_count),
      total: Number(row.total_count), updated: Number(row.updated_ms), rev: Number(row.rev)
    }
    if ([true, 1, 'true', '1'].includes(row.cleared)) item.cleared = true
    else if ([false, 0, 'false', '0'].includes(row.cleared)) item.cleared = false
    return item
  }
  const args = d => [d.at, d.count, d.total, d.updated, d.rev, d.payload]
  return {
    async list(owner, after, size) {
      if (size !== 80) throw new Error('不支持的分页大小')
      const rows = await run('SELECT ' + fields + ', ' + clearedField + ' FROM journey_saves ' +
        'WHERE owner_key=? AND game_id>? ORDER BY game_id ASC LIMIT 80', [owner, after])
      return rows.map(entry)
    },
    async read(owner, game) {
      const [row] = await run('SELECT ' + fields + ',payload FROM journey_saves ' +
        'WHERE owner_key=? AND game_id=?', [owner, game])
      return row && { ...entry(row), payload: row.payload }
    },
    create(owner, game, data) {
      return run('INSERT INTO journey_saves (owner_key,' + fields + ',payload) ' +
        'VALUES (?,?,?,?,?,?,?,?)', [owner, game, ...args(data)])
    },
    async update(owner, game, rev, data) {
      const r = await run('UPDATE journey_saves SET step_no=?,checked_count=?,total_count=?,' +
        'updated_ms=?,rev=?,payload=? WHERE owner_key=? AND game_id=? AND rev=?',
      [...args(data), owner, game, rev])
      return r.affectedRows === 1
    },
    async issue(digest, owner, now, expires) {
      await run('DELETE FROM journey_sessions WHERE expires_ms <= ? LIMIT 100', [now])
      await run('INSERT INTO journey_sessions (token_hash,owner_key,expires_ms) VALUES (?,?,?)',
        [digest, owner, expires])
    },
    async authenticate(digest, now) {
      const [row] = await run('SELECT owner_key FROM journey_sessions ' +
        'WHERE token_hash=? AND expires_ms>?', [digest, now])
      return row && row.owner_key
    }
  }
}
module.exports = createStore
