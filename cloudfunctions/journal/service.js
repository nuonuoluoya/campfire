'use strict'

const { dispatch, hash } = require('./core')

module.exports = async function handle(db, context, event) {
  // 身份只取自云函数运行环境。客户端的 profile 仅用于发现会话切换。
  if (!context || !context.OPENID || !context.APPID) return { ok: false, code: 'AUTH' }
  const table = db.collection('journal_saves')
  const key = (owner, game) => ({ _id: hash(owner, game), owner, game })
  const store = {
    async list(owner, after, size) {
      const filter = after ? { owner, game: db.command.gt(after) } : { owner }
      const { data } = await table.where(filter).orderBy('game', 'asc').limit(size)
        .field({ game: true, at: true, count: true, total: true, updated: true, rev: true, cleared: true }).get()
      return data
    },
    async read(owner, game) {
      return (await table.where(key(owner, game)).limit(1).get()).data[0]
    },
    create(owner, game, data) {
      return table.add({ data: { ...key(owner, game), ...data } })
    },
    async update(owner, game, rev, data) {
      const { stats } = await table.where({ ...key(owner, game), rev }).update({ data })
      return stats.updated === 1
    }
  }
  return dispatch(store, hash(context.APPID, context.OPENID), event)
}
