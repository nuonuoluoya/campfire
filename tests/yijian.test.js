'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { lockPositions } = require('../scripts/content')
const { describe } = require('../miniprogram/data/schema')
const { indexBook, clean, fresh } = require('../miniprogram/lib/book')
const { endingKey } = require('../miniprogram/lib/tools')
const guide = require('../content/yijian.json').D
const meta = require('../miniprogram/data/index').books.find(m => m.id === guide.id)

test('逸剑修订版沿用旧存档的勾选位置与主线终战标记', () => {
  assert.deepEqual(describe(guide, meta.tag, meta.theme, meta), meta)
  const lock = require('../content.lock.json').yijian
  assert.deepEqual(lockPositions(guide, lock), lock)
  const book = indexBook(guide)
  const key = endingKey({ id: guide.id, rev: '48dc73e0' })
  assert.equal(key, 'r52-6')
  assert.equal(endingKey(meta), key)
  assert.match(book.byKey[key].more, /玉龙吟/)
  assert.match(book.byKey[key].more, /英雄大会/)
  const saved = {
    ...fresh(), at: 52, high: 54, cleared: true, notes: { 52: '终战前' },
    done: { 'r0-2': true, 'r52-6': true, 'b0-273': true, 'b16-236': true, 'b19-7': true }
  }
  assert.deepEqual(clean(book, saved), saved)
  assert.equal(book.tasks.length, 228)
  assert.equal(meta.items, 1557)
})

test('逸剑引用仅指向指定 Wiki 与站点许可，同名图鉴按原编号独立记录', () => {
  for (const [, url] of guide.sources) {
    if (url === 'https://creativecommons.org/licenses/by-sa/4.0/') continue
    assert.equal(new URL(url).origin, 'https://yijianwiki.cn')
  }
  const rows = guide.collections.slice(5, 17).flatMap(g => g.rows)
  const ids = rows.map(([name]) => Number(name.match(/ · (\d+)$/)[1]))
  assert.equal(rows.length, 1064)
  assert.equal(new Set(ids).size, rows.length)
  const events = guide.collections[16].rows
  assert.equal(events.length, 237)
  assert.match(events[0][0], /池鱼之殃 · 2000/)
  assert.match(events[0][1], /5008/)
  assert.match(events[236][0], / · 2239$/)
})

test('逸剑的成就、鱼种、队友图鉴与蜃楼分别核算', () => {
  const groups = guide.collections
  const achievements = groups[1].rows
  assert.equal(new Set(achievements.map(r => r[0])).size, 110)
  assert.match(achievements.find(r => r[0] === '开箱圣手')[1], /200/)
  const fish = groups[2].rows
  assert.equal(fish.length, 47)
  assert.equal(fish.filter(r => r[2].includes('不计入钓鱼成就')).length, 15)
  assert.equal(groups[8].rows.length, 27)
  assert.equal(groups[18].rows.length, 11)
})
