'use strict'

// 仅在开发机运行。源 HTML 不执行，仅读取嵌入的 JSON。
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const schema = require('../miniprogram/data/schema')
const defaults = [
  ['01-逸剑风云决.html', 'yijian', 'red', {
    series: '逸剑风云决', genre: '武侠 RPG',
    aliases: ['逸剑', '逸剑风云诀', 'yjfyj', 'yijian', 'Wandering Sword', '武侠角色扮演']
  }],
  ['02-空之轨迹-the-1st.html', 'first', 'green', {
    series: '空之轨迹', genre: '日式 RPG',
    aliases: ['空轨1st', '空轨FC', '空之轨迹FC', 'kzgj1st', 'kzgjfc', '英雄传说', 'Trails in the Sky', 'JRPG', '空轨一代', '空之轨迹1']
  }],
  ['03-空之轨迹-the-2nd.html', 'second', 'purple', {
    series: '空之轨迹', genre: '日式 RPG',
    aliases: ['空轨2nd', '空轨SC', '空之轨迹SC', 'kzgj2nd', 'kzgjsc', '英雄传说', 'Trails in the Sky', 'JRPG', '空轨二代', '空之轨迹2']
  }]
]
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')

function extract(html) {
  const marker = 'const {D,books}='
  const start = html.indexOf(marker)
  if (start < 0) throw new Error('找不到原始 HTML 中的 D / books 数据')
  const raw = html.slice(start + marker.length)
  const end = raw.search(/;\r?\n/)
  if (end < 0) throw new Error('原始 HTML 中的 JSON 不完整')
  return JSON.parse(raw.slice(0, end))
}

// 旧版键 r{全局步骤}-{序号} 与 b{分组}-{序号} 依赖顺序。
// 只比较已经发布的前缀，允许在每一步、每组末尾追加条目，以及在全书末尾追加步骤。
function lockPositions(d, old) {
  const shape = {
    chapters: d.chapters.map(c => c.steps.map(s => s.items.length)),
    groups: d.collections.map(g => g.rows.length)
  }
  function digest(layout) {
    const invalid = () => { throw new Error(d.id + ' 的旧条目被修改或移动，请核对原有存档键或改用新 id。') }
    const chapters = layout.chapters.map((lengths, i) => {
      const c = d.chapters[i]
      if (!c || c.steps.length < lengths.length ||
        (i < layout.chapters.length - 1 && c.steps.length !== lengths.length)) invalid()
      return [c.title, lengths.map((n, j) => {
        const s = c.steps[j]
        return [s.title, s.items.slice(0, n).map(t => t.slice(0, 3))]
      })]
    })
    const groups = layout.groups.map((n, k) => {
      const g = d.collections[k]
      if (!g) invalid()
      return [g.title, g.rows.slice(0, n).map(r => [r[0], r[1], r[3]])]
    })
    const hash = createHash('sha256').update(JSON.stringify([chapters, groups])).digest('hex')
    if (layout.hash && layout.hash !== hash) invalid()
    return hash
  }
  if (old) {
    if (!old.hash) throw new Error('存档位置锁缺少摘要 · ' + d.id)
    digest(old)
  }
  return { ...shape, hash: digest(shape) }
}

function makeIndex(local) {
  const lines = ['// 由 scripts/content.js 生成。只在读取某一册时载入其正文。',
    'exports.books = ' + JSON.stringify(local, null, 2),
    'exports.read = function (id) {', '  switch (id) {']
  for (const { id } of local) lines.push("    case '" + id + "': return require('./" + id + "')")
  lines.push('    default: return null', '  }', '}', '')
  return lines.join('\n')
}

function* records(dir) {
  if (!fs.existsSync(dir)) return
  for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.json')).sort()) {
    yield [file, JSON.parse(read(path.join(dir, file)))]
  }
}

function compileExtra(files, local, locks, output, previous = []) {
  const byId = new Map(previous.map(m => [m.id, m]))
  const changed = new Set()
  for (const [file, record] of files) {
    const { D, tag, theme } = record
    const meta = schema.describe(D, tag, theme || 'green', record)
    if (file !== D.id + '.json') throw new Error('文件名与 id 不一致 · ' + file)
    if (changed.has(D.id)) throw new Error('id 重复 · ' + D.id)
    changed.add(D.id)
    const body = JSON.stringify(D)
    if (Buffer.byteLength(body) > 2 * 1024 * 1024) throw new Error('单册 JSON 超出 2 MiB · ' + file)
    locks[D.id] = lockPositions(D, locks[D.id])
    output.set('static/books/' + D.id + '.' + meta.rev + '.json', body)
    byId.set(D.id, meta)
  }
  const books = Array.from(byId.values()).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const catalog = { format: 1, rev: schema.revision(books), books }
  schema.checkCatalog(catalog, local)
  const manifest = JSON.stringify(catalog)
  const bytes = Buffer.byteLength(manifest)
  if (bytes > schema.catalogLimit) throw new Error('目录超出 512 KiB，实际 ' + bytes + ' 字节。请精简版本说明和检索别名。')
  output.set('static/catalog.json', manifest)
  return books
}

// 保留其余分册的已发布版本。首次建库时读取所有源文件，生成完整基线。
function compileRemote(extra, manifest, id, local, locks, output) {
  if (id !== undefined) {
    if (!schema.validId(id)) throw new Error('请指定有效的 --book 游戏 id')
    const name = id + '.json'
    const file = path.join(extra, name)
    if (!fs.existsSync(file)) throw new Error('缺少源文件 · ' + file)
    if (fs.existsSync(manifest)) {
      const previous = schema.checkCatalog(JSON.parse(read(manifest)), local)
      return compileExtra([[name, JSON.parse(read(file))]], local, locks, output, previous)
    }
  }
  if (!fs.existsSync(extra)) {
    if (fs.existsSync(manifest)) throw new Error('找不到 content 目录，保留现有静态书库。')
    return []
  }
  return compileExtra(records(extra), local, locks, output)
}

function build(options = {}) {
  const root = options.root || path.resolve(__dirname, '..')
  const source = options.source || path.resolve(root, '../行旅手记')
  const extra = path.join(root, 'content')
  const lockPath = path.join(root, 'content.lock.json')
  const locks = Object.assign(Object.create(null), fs.existsSync(lockPath) ? JSON.parse(read(lockPath)) : {})
  const output = new Map()
  const remoteOnly = options.remote || options.book !== undefined
  const local = remoteOnly ? require(path.join(root, 'miniprogram/data/index.js')).books : []
  for (const [filename, id, theme, fields] of remoteOnly ? [] : defaults) {
    const { D, books } = extract(read(path.join(source, filename)))
    if (D.id !== id || books[id][0] !== D.title) throw new Error('游戏信息不匹配 · ' + filename)
    local.push(schema.describe(D, books[id][2], theme, fields))
    locks[id] = lockPositions(D, locks[id])
    const json = JSON.stringify(D).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
    output.set('miniprogram/data/' + id + '.js', 'module.exports = ' + json + '\n')
  }
  if (!remoteOnly) output.set('miniprogram/data/index.js', makeIndex(local))
  const remote = compileRemote(extra, path.join(root, 'static/catalog.json'), options.book, local, locks, output)
  output.set('content.lock.json', JSON.stringify(locks, null, 2) + '\n')
  for (const [name, body] of output) {
    const dest = path.join(root, name)
    if (fs.existsSync(dest) && read(dest).replace(/\r\n/g, '\n') === body) continue
    if (options.check) throw new Error('产物缺失或未更新 · ' + name)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, body, 'utf8')
  }
  const bytes = [...output].reduce((n, [p, s]) => n + (p.startsWith('miniprogram/') ? Buffer.byteLength(s) : 0), 0)
  return { local, remote, bytes, catalogBytes: Buffer.byteLength(output.get('static/catalog.json') || '') }
}

function simulate(count) {
  const local = require('../miniprogram/data/index').books
  const sample = JSON.parse(read(path.join(__dirname, '../docs/示例攻略.json')))
  if (!Number.isInteger(count) || count < local.length || count > 10000) {
    throw new Error('--simulate 指定书库总册数，范围 ' + local.length + ' 至 10000')
  }
  const files = Array.from({ length: count - local.length }, (_, index) => {
    const n = index + local.length + 1
    const D = { ...sample.D, id: 'sample-' + n, title: sample.D.title + ' 第 ' + n + ' 册' }
    return [D.id + '.json', { ...sample, D }]
  })
  const output = new Map()
  const remote = compileExtra(files, local, Object.create(null), output)
  return {
    count, local: local.length, remote: remote.length,
    catalogBytes: Buffer.byteLength(output.get('static/catalog.json')),
    combinedBytes: Buffer.byteLength(JSON.stringify(local.concat(remote)))
  }
}

if (require.main === module) {
  const args = process.argv.slice(2)
  const option = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] || '' : undefined
  if (args.includes('--simulate')) {
    const s = simulate(Number(option('--simulate')))
    console.log('模拟 ' + s.count + ' 册，内置 ' + s.local + ' 册，远端 ' + s.remote +
      ' 册。静态目录 ' + s.catalogBytes + ' 字节，合并后索引 ' + s.combinedBytes + ' 字节，未写入文件。')
  } else {
    const result = build({ check: args.includes('--check'), remote: args.includes('--remote'), book: option('--book') })
    if (result.bytes) {
      console.table(result.local)
      console.log('内置数据与索引 ' + result.bytes + ' 字节。')
    }
    console.log('远端扩展 ' + result.remote.length + ' 册，静态目录 ' + result.catalogBytes + ' 字节。')
    if (args.includes('--book')) {
      const m = result.remote.find(m => m.id === option('--book'))
      console.log('本册路径 static/books/' + m.id + '.' + m.rev + '.json')
    }
  }
}
module.exports = { build, extract, lockPositions, compileExtra, compileRemote, simulate }
