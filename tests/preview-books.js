'use strict'

const fs = require('node:fs')
const path = require('node:path')
const index = require('../miniprogram/data/index')
const { D } = require('../content/yijian.json')

// 老版离线预览仅在本机存在。只解析两册 JSON，不执行 HTML 中的脚本。
const file = path.resolve(__dirname, '../preview/index.html')
const html = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
const bodies = new Map([[D.id, D]])
for (const [, json] of html.matchAll(/^module\.exports = (\{"id":"(?:first|second)",.*\})$/gm)) {
  const book = JSON.parse(json)
  bodies.set(book.id, book)
}
const hasTrails = bodies.has('first') && bodies.has('second')
const extras = hasTrails ? JSON.parse(html.match(/^exports\.books = (\[.*\])$/m)[1])
  .filter(m => m.id === 'first' || m.id === 'second') : []

function usePreview(t) {
  const original = index.books
  index.books = original.concat(extras)
  t.mock.method(index, 'read', id => bodies.get(id) || null)
  t.after(() => { index.books = original })
}

module.exports = { usePreview, hasTrails }
