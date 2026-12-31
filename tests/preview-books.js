'use strict'

const fs = require('node:fs')
const path = require('node:path')
const index = require('../miniprogram/data/index')
const schema = require('../miniprogram/data/schema')
const { D } = require('../content/yijian.json')

// 优先从本机 content/*.json 读取私有攻略，兼容尚未抽离时的旧离线预览。
const bodies = new Map([[D.id, D]])
const extras = []
for (const id of ['first', 'second']) {
  const source = path.resolve(__dirname, '../content/' + id + '.json')
  if (!fs.existsSync(source)) continue
  const record = JSON.parse(fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, ''))
  bodies.set(id, record.D)
  extras.push(schema.describe(record.D, record.tag, record.theme || 'green', record))
}
if (!bodies.has('first') || !bodies.has('second')) {
  const file = path.resolve(__dirname, '../preview/index.html')
  const html = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  for (const [, json] of html.matchAll(/^module\.exports = (\{"id":"(?:first|second)",.*\})$/gm)) {
    const book = JSON.parse(json)
    if (!bodies.has(book.id)) bodies.set(book.id, book)
  }
  const match = html.match(/^exports\.books = (\[.*\])$/m)
  if (match) {
    for (const meta of JSON.parse(match[1])) {
      if ((meta.id === 'first' || meta.id === 'second') && !extras.some(m => m.id === meta.id)) {
        extras.push(meta)
      }
    }
  }
}
const hasTrails = bodies.has('first') && bodies.has('second')

function usePreview(t) {
  const original = index.books
  index.books = original.concat(extras)
  t.mock.method(index, 'read', id => bodies.get(id) || null)
  t.after(() => { index.books = original })
}

module.exports = { usePreview, hasTrails }
