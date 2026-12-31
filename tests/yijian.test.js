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

test('逸剑配图跟随对应任务折叠，黎城、辽城和幻林四箱各自关联原存档', () => {
  const book = indexBook(guide)
  const maps = new Map()
  for (const step of book.steps) {
    for (const map of step.maps) {
      assert.ok(step.rows.some(r => r.key === map.afterKey), map.id)
      maps.set(map.id, map)
    }
  }
  assert.equal(maps.get('region-eastsea').afterKey, 'r17-0')
  assert.equal(maps.get('region-nanjiang').afterKey, 'r42-0')
  assert.equal(maps.get('waterfall-order').afterKey, 'r42-2')
  const pass = maps.get('region-guanwai')
  assert.equal(pass.afterKey, 'r27-2')
  assert.deepEqual(pass.pins.map(p => p.key), ['r27-2', 'r27-3'])
  assert.ok(pass.pins[0].x > pass.pins[1].x)
  assert.deepEqual(maps.get('huanlin-chests').pins.map(p => p.key),
    ['b0-270', 'b0-271', 'b0-272', 'b0-273'])
})

test('逸剑引用限于指定 Wiki、站点许可和已核对的配图参考页', () => {
  const diagramSources = new Set([
    'https://gl.ali213.net/html/2023-9/1150563.html',
    'https://gl.ali213.net/html/2023-9/1156011.html',
    'https://www.bilibili.com/opus/1081404316253683715',
    'https://wap.pp.cn/news/716928.html',
    'https://www.gamersky.com/handbook/202608/2188490_13.shtml'
  ])
  for (const [, url] of guide.sources) {
    if (url === 'https://creativecommons.org/licenses/by-sa/4.0/') continue
    if (diagramSources.delete(url)) continue
    assert.equal(new URL(url).origin, 'https://yijianwiki.cn')
  }
  assert.equal(diagramSources.size, 0)
})

test('逸剑同名图鉴按原编号独立记录', () => {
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
