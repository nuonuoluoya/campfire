const builtIn = require('../data/index')
const schema = require('../data/schema')

const prefix = 'journey:library:v1:'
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
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[a-z0-9._~/-]*)?$/i.test(base)) {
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

// 账号书库不使用公共目录、磁盘缓存或公共下载队列。
async function accountCatalog(readLibrary) {
  const data = await readLibrary()
  return local().concat(schema.checkCatalog(data, builtIn.books).map(copyMeta))
}

async function accountBook(meta, readLibrary) {
  const book = builtIn.read(meta.id)
  return book || verify(await readLibrary(meta), meta)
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

module.exports = { local, catalog, load, accountCatalog, accountBook, warning: () => notice }
