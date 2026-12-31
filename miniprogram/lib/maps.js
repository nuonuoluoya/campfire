'use strict'

// 独立地图加载与离线缓存模块：
// - 公开地图缓存在微信独立文件系统 USER_DATA_PATH/campfire-maps/（不占用 wx.setStorageSync 存档配额），按 LRU 自动回收。
// - 私有地图仅通过带 Authorization 头的鉴权接口下载到临时路径并保存在内存，退出/切后台即清理，绝不落盘到公共缓存。
const { validId, mapFile } = require('../data/schema')
const library = require('./library')
const vault = require('./vault')
const config = require('../config')

const MAX_BYTES = 30 * 1024 * 1024
const MAX_FILES = 60
const privateTemp = new Map()
const inFlight = new Map()
const activeProtected = new Set()
let lru = null
let privateGen = 0

function cacheKeyOf(bookId, file) {
  return bookId + '__' + file
}

function toCacheKey(ref) {
  if (!ref || typeof ref !== 'string') return ''
  const slash = ref.indexOf('/')
  return slash > 0 ? ref.slice(0, slash) + '__' + ref.slice(slash + 1) : ref
}

function setProtected(refs) {
  activeProtected.clear()
  for (const ref of refs || []) {
    const k = toCacheKey(ref)
    if (k) activeProtected.add(k)
  }
}

function isValidPath(src) {
  if (!src || typeof src !== 'string') return false
  const root = cacheRoot()
  const fs = fsApi()
  if (!fs || typeof fs.accessSync !== 'function') return true
  if (root && src.startsWith(root + '/')) {
    try { fs.accessSync(src); return true } catch (_) { return false }
  }
  return true
}

function cacheRoot() {
  const base = typeof wx !== 'undefined' && wx.env && wx.env.USER_DATA_PATH
  return base ? base.replace(/\/+$/, '') + '/campfire-maps' : ''
}

function fsApi() {
  return typeof wx !== 'undefined' && typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null
}

function ensureDir(fs, dir) {
  try { fs.accessSync(dir) }
  catch (_) {
    try { fs.mkdirSync(dir, true) } catch (__) {}
  }
}

function loadIndex(fs, root) {
  if (lru) return lru
  ensureDir(fs, root)
  try {
    const raw = fs.readFileSync(root + '/index.json', 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.files === 'object') {
      lru = parsed.files
      return lru
    }
  } catch (_) {}
  lru = Object.create(null)
  return lru
}

function saveIndex(fs, root) {
  if (!lru) return
  try {
    ensureDir(fs, root)
    fs.writeFileSync(root + '/index.json', JSON.stringify({ files: lru }), 'utf8')
  } catch (_) {}
}

function evictIfNeeded(fs, root, incomingSize, protectSet) {
  const idx = loadIndex(fs, root)
  const entries = Object.entries(idx).sort((a, b) => (a[1].at || 0) - (b[1].at || 0))
  let total = entries.reduce((sum, [, info]) => sum + (info.size || 0), 0)
  let count = entries.length
  for (const [key, info] of entries) {
    if (count < MAX_FILES && total + incomingSize <= MAX_BYTES) break
    if ((protectSet && protectSet.has(key)) || activeProtected.has(key)) continue
    total -= info.size || 0
    count--
    delete idx[key]
    try { fs.unlinkSync(info.path) } catch (_) {}
  }
  return count < MAX_FILES && total + incomingSize <= MAX_BYTES
}

function publicUrl(bookId, file) {
  const base = String(config.catalogUrl || '').trim().replace(/\/+$/, '')
  return base ? base + '/maps/' + encodeURIComponent(bookId) + '/' + encodeURIComponent(file) : ''
}

function downloadPublic(url) {
  return new Promise((resolve, reject) => {
    if (typeof wx === 'undefined' || typeof wx.downloadFile !== 'function') {
      return resolve({ tempFilePath: url, remoteOnly: true })
    }
    wx.downloadFile({
      url,
      timeout: 20000,
      success: r => r.statusCode === 200 && r.tempFilePath
        ? resolve({ tempFilePath: r.tempFilePath })
        : reject(new Error('地图加载失败')),
      fail: () => reject(new Error('网络连接失败'))
    })
  })
}

async function resolvePublic(bookId, file, opts) {
  const key = cacheKeyOf(bookId, file)
  const fs = fsApi()
  const root = cacheRoot()
  if (fs && root && typeof fs.accessSync === 'function' && typeof fs.readFileSync === 'function') {
    const idx = loadIndex(fs, root)
    const hit = idx[key]
    if (hit && hit.path) {
      try {
        fs.accessSync(hit.path)
        hit.at = Date.now()
        saveIndex(fs, root)
        return hit.path
      } catch (_) {
        delete idx[key]
        saveIndex(fs, root)
      }
    }
  }
  const url = publicUrl(bookId, file)
  if (!url) throw new Error('离线预览未配置地图服务地址')
  const res = await downloadPublic(url)
  if (res.remoteOnly || !fs || !root || typeof fs.saveFileSync !== 'function') return res.tempFilePath
  try {
    let size = 0
    try { size = fs.statSync(res.tempFilePath).size || 0 } catch (_) {}
    const protectSet = new Set([key])
    for (const ref of (opts && opts.protect) || []) {
      const k = toCacheKey(ref)
      if (k) protectSet.add(k)
    }
    const canPersist = evictIfNeeded(fs, root, size, protectSet)
    if (!canPersist) {
      saveIndex(fs, root)
      // 正在显示的受保护地图占满预算时，不淘汰当前图片，本次直接使用临时路径
      return res.tempFilePath
    }
    ensureDir(fs, root)
    const dest = root + '/' + key
    fs.saveFileSync(res.tempFilePath, dest)
    loadIndex(fs, root)[key] = { path: dest, size, at: Date.now() }
    saveIndex(fs, root)
    return dest
  } catch (_) {
    // 磁盘空间紧张时直接返回临时文件，绝不覆盖用户存档
    return res.tempFilePath
  }
}

async function resolvePrivate(bookId, file) {
  const gen = privateGen
  const key = bookId + '/' + file
  if (privateTemp.has(key)) return privateTemp.get(key)
  const tempPath = await vault.downloadMap(bookId, file)
  if (gen !== privateGen) throw new Error('地图会话已失效')
  privateTemp.set(key, tempPath)
  return tempPath
}

function resolve(bookId, file, opts) {
  if (!validId(bookId) || !mapFile.test(file)) return Promise.reject(new Error('地图参数无效'))
  const isPub = library.approved(bookId)
  const gen = isPub ? 0 : privateGen
  const flightKey = (isPub ? 'pub:' : 'priv:' + gen + ':') + bookId + '/' + file
  if (inFlight.has(flightKey)) return inFlight.get(flightKey)
  const task = (isPub ? resolvePublic(bookId, file, opts) : resolvePrivate(bookId, file))
    .finally(() => { inFlight.delete(flightKey) })
  inFlight.set(flightKey, task)
  return task
}

function clearPrivate() {
  privateGen++
  privateTemp.clear()
  for (const key of [...inFlight.keys()]) {
    if (key.startsWith('priv:')) inFlight.delete(key)
  }
}

function resetForTest() {
  clearPrivate()
  inFlight.clear()
  activeProtected.clear()
  lru = null
}

module.exports = { resolve, clearPrivate, publicUrl, setProtected, isValidPath, resetForTest }
