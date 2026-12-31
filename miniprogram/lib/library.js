const builtIn = require('../data/index')
const schema = require('../data/schema')

const prefix = 'journey:library:v1:'
const validBase = /^https:\/\/[a-z0-9.-]+(:\d+)?(\/[a-z0-9._~/-]*)?$/i
const slots = 3
let source = ''
let extra = []
let notice = ''
let sequence = 0
const pending = Object.create(null)

function copyMeta(m) {
  const item = Object.assign({}, m)
  if (m.aliases) item.aliases = m.aliases.slice()
  return item
}

function local() {
  return builtIn.books.map(copyMeta)
}

function allBooks() {
  return local().concat(extra.map(copyMeta))
}

function read(key) {
  try { return wx.getStorageSync(prefix + key) } catch (err) { return null }
}

// 公共内容缓存可随时丢弃。存档独立存储，即使没有缓存空间，下载成功的正文仍可阅读。
function store(key, value) {
  try {
    const info = wx.getStorageInfoSync()
    const size = Math.ceil(utf8Length(JSON.stringify(value)) / 1024)
    if (size > 512 || info.limitSize - info.currentSize < 3072 + size) return false
    wx.setStorageSync(prefix + key, value)
    return true
  } catch (err) {
    return false
  }
}

function utf8Length(s) {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n++
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c < 0xdc00 && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

function request(url, maxBytes) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('下载失败，请检查网络后重试'))
    wx.request({
      url, method: 'GET', dataType: 'text', timeout: 8000,
      success(res) {
        if (res.statusCode !== 200) return fail()
        try {
          const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
          if (text.length > maxBytes || utf8Length(text) > maxBytes) throw new Error('下载内容过大')
          resolve(JSON.parse(text))
        } catch (err) { reject(err) }
      },
      fail
    })
  })
}

async function catalog(baseUrl) {
  const turn = ++sequence
  const base = String(baseUrl || '').trim().replace(/\/+$/, '')
  notice = ''
  if (source !== base) extra = []
  source = base
  if (!base) return local()
  if (!validBase.test(base)) {
    notice = '书库地址无效，已显示内置攻略'
    return local()
  }
  try {
    const data = await request(base + '/catalog.json', schema.catalogLimit)
    if (turn === sequence) {
      extra = schema.checkCatalog(data, builtIn.books)
      store('catalog', { base, data })
    }
  } catch (err) {
    if (turn === sequence) {
      const cache = read('catalog')
      if (extra.length === 0 && cache && cache.base === base) {
        try { extra = schema.checkCatalog(cache.data, builtIn.books) } catch (ignored) { extra = [] }
      }
      notice = extra.length ? '书库更新失败，已显示上次目录' : '书库更新失败，已显示内置攻略'
    }
  }
  return allBooks()
}

function entries() {
  const keys = read('slots')
  return Array.isArray(keys) ? keys.filter(k => k && Number.isInteger(k.slot) &&
    k.slot >= 0 && k.slot < slots).slice(0, slots) : []
}

function verify(d, meta) {
  const actual = schema.describe(d, meta.tag, meta.theme)
  if (Object.keys(actual).some(k => actual[k] !== meta[k])) {
    throw new Error('本册版本与目录不符，请刷新后重试')
  }
  return d
}

// 公开白名单由安装包确定。每册的目录项与正文作为一个快照写入，
// 新版本校验完成前始终能使用前一版。旧的匿名扩展书库缓存不能充当授权。
const publicIds = builtIn.publicIds || []
const approved = id => publicIds.includes(id)
const publicKey = id => 'public:2:' + id
let publicTurn = 0
let published = new Map()

function snapshot(base, id) {
  const item = read(publicKey(id))
  if (!item || item.base !== base || !item.meta || item.meta.id !== id) return null
  try {
    verify(item.body, item.meta)
    return item
  } catch (_) { return null }
}

function publicBooks() {
  return local().map(m => published.has(m.id) ? copyMeta(published.get(m.id).meta) : m)
}

function publicBook(meta) {
  const item = published.get(meta.id)
  if (!item || item.meta.rev !== meta.rev) throw new Error('请联网下载这册攻略')
  return item.body
}

async function publicCatalog(baseUrl) {
  const turn = ++publicTurn
  const base = String(baseUrl || '').trim().replace(/\/+$/, '')
  const next = new Map()
  if (!validBase.test(base)) {
    published = next
    return { books: local(), cached: false, warning: '书库地址无效' }
  }
  for (const id of publicIds) {
    const current = published.get(id)
    const old = current && current.base === base ? current : snapshot(base, id)
    if (old) next.set(id, old)
  }
  let warning = ''
  try {
    const data = await request(base + '/catalog.json', schema.catalogLimit)
    const books = schema.checkCatalog(data, [])
    if (books.length !== publicIds.length || books.some(m => !approved(m.id))) {
      throw new Error('公开目录不匹配')
    }
    for (const meta of books) {
      if (turn !== publicTurn) break
      const { id, rev } = meta
      const old = next.get(id)
      if (old && old.meta.rev === rev && JSON.stringify(meta) === JSON.stringify(old.meta)) {
        if (old.unsaved && store(publicKey(id), { base, meta, body: old.body })) delete old.unsaved
        continue
      }
      const body = verify(await request(base + '/books/' + id + '.' + rev + '.json', 2 * 1024 * 1024), meta)
      if (turn !== publicTurn) break
      const item = { base, meta, body }
      if (!store(publicKey(id), item)) item.unsaved = true
      next.set(id, item)
    }
  } catch (_) {
    warning = next.size ? '正在使用上次下载的攻略 · 重试' : '首次阅读需联网下载 · 重试'
  }
  if (turn === publicTurn) published = next
  if ([...published.values()].some(item => item.unsaved)) warning = '空间不足，攻略未缓存 · 重试'
  return { books: publicBooks(), cached: published.size > 0, warning }
}

// 账号书库不使用公共目录、磁盘缓存或公共下载队列。
async function accountCatalog(readLibrary, visible = local()) {
  const data = await readLibrary()
  const books = visible.concat(schema.checkCatalog(data, visible).map(copyMeta))
  // 私有图集只留在授权会话中，不进入公开书库的本地缓存或分册元数据。
  const art = data.art
  const coverSheet = typeof art === 'string' && art.length <= schema.catalogLimit &&
    /^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(art) ? 'data:image/jpeg;base64,' + art : ''
  return { books, coverSheet }
}

async function accountBook(meta, readLibrary) {
  const book = builtIn.read(meta.id)
  if (book) return book
  if (approved(meta.id)) return publicBook(meta)
  return verify(await readLibrary(meta), meta)
}

async function fetchBook(base, meta) {
  const { id, rev } = meta
  const hit = entries().find(k => k.base === base && k.id === id && k.rev === rev)
  if (hit) {
    try { return verify(read('book' + hit.slot), meta) } catch (ignored) { /* 缓存损坏时重取 */ }
  }
  const url = base + '/books/' + id + '.' + rev + '.json'
  const d = verify(await request(url, 2 * 1024 * 1024), meta)
  if (base === source) {
    const keys = entries().filter(k => k.base !== base || k.id !== id).slice(0, slots - 1)
    let slot = 0
    while (keys.some(k => k.slot === slot)) slot++
    if (store('book' + slot, d)) store('slots', [{ base, id, rev, slot }].concat(keys))
  }
  return d
}

async function load(id) {
  const book = builtIn.read(id)
  if (book) return book
  const meta = extra.find(m => m.id === id)
  if (!meta) throw new Error('目录中没有这册攻略')
  const key = source + '/' + id + '.' + meta.rev
  if (!pending[key]) pending[key] = fetchBook(source, meta)
  try { return await pending[key] } finally { delete pending[key] }
}

module.exports = { local, catalog, load, accountCatalog, accountBook, publicCatalog, publicBooks, approved,
  hasPublic: publicIds.length > 0, warning: () => notice }
