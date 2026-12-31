'use strict'

function login() {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('微信登录失败'))
    wx.login({ timeout: 10000, success: r => r.code ? resolve(r.code) : fail(), fail })
  })
}

function post(url, data, token) {
  return new Promise((resolve, reject) => {
    const header = { 'Content-Type': 'application/json' }
    if (token) header.Authorization = 'Bearer ' + token
    wx.request({
      url, data, header, method: 'POST', timeout: 12000,
      success: r => {
        if (r.statusCode === 401) return resolve({ ok: false, code: 'SESSION' })
        if (r.statusCode === 429) return resolve({ ok: false, code: 'LIMIT' })
        if ([200, 400, 403, 409].includes(r.statusCode) && r.data && typeof r.data === 'object') {
          return resolve(r.data)
        }
        reject(new Error('存档服务暂时不可用'))
      },
      fail: () => reject(new Error('网络连接失败'))
    })
  })
}

module.exports = function transport(address) {
  if (/^[a-z0-9_-]+$/i.test(address)) {
    wx.cloud.init({ env: address })
    return async data => (await wx.cloud.callFunction({ name: 'journal', config: { env: address }, data })).result
  }
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9._~-]+)*$/i.test(address)) {
    throw new Error('存档服务地址无效')
  }
  // 每次初始化独立持有内存令牌。并发请求共享一次登录，令牌过期只重试一次。
  let token, signingIn
  async function session() {
    const code = await login()
    const r = await post(address + '/session', { code })
    if (r.code === 'LIMIT') {
      const err = new Error('请求过于频繁，请稍后再试')
      err.rateLimited = true
      throw err
    }
    if (!r.ok || typeof r.token !== 'string' || !r.token) throw new Error('微信身份验证失败')
    token = r.token
    return token
  }
  async function acquire() {
    if (token) return token
    if (!signingIn) signingIn = session()
    try { return await signingIn } finally { signingIn = null }
  }
  function download(url, authToken) {
    return new Promise((resolve, reject) => {
      if (!wx.downloadFile) return reject(new Error('当前环境不支持下载地图'))
      wx.downloadFile({
        url,
        header: authToken ? { Authorization: 'Bearer ' + authToken } : {},
        timeout: 20000,
        success: r => {
          if (r.statusCode === 200 && r.tempFilePath) return resolve({ ok: true, tempFilePath: r.tempFilePath })
          if (r.statusCode === 401) return resolve({ ok: false, code: 'SESSION' })
          if (r.statusCode === 403) return resolve({ ok: false, code: 'FORBIDDEN' })
          if (r.statusCode === 429) return resolve({ ok: false, code: 'LIMIT' })
          reject(new Error('地图加载失败'))
        },
        fail: () => reject(new Error('网络连接失败'))
      })
    })
  }
  const send = async data => {
    const url = address + '/journal'
    const used = await acquire()
    let result = await post(url, data, used)
    if (result.code === 'SESSION') {
      if (used === token) token = null
      // 已收到会话失效信号。重新验证失败时禁止回退到上一个身份的缓存。
      let renewed
      try { renewed = await acquire() } catch (_) { return { ok: false, code: 'AUTH' } }
      result = await post(url, data, renewed)
    }
    return result.code === 'SESSION' ? { ok: false, code: 'AUTH' } : result
  }
  send.download = async (id, file) => {
    const url = address + '/map/' + encodeURIComponent(id) + '/' + encodeURIComponent(file)
    const used = await acquire()
    let result = await download(url, used)
    if (result.code === 'SESSION') {
      if (used === token) token = null
      let renewed
      try { renewed = await acquire() } catch (_) { return { ok: false, code: 'AUTH' } }
      result = await download(url, renewed)
    }
    return result.code === 'SESSION' ? { ok: false, code: 'AUTH' } : result
  }
  return send
}
