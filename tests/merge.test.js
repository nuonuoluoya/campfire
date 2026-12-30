'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { indexBook, fresh, clone, merge } = require('../miniprogram/lib/book')

const book = indexBook({
  chapters: [{ title: '测试章', steps: [0, 1, 2, 3].map(i => ({
    title: '步骤' + i, items: [['must', '主线', '前往渡口', '', 0]]
  })) }],
  collections: [{ title: '收集', rows: [['船票', '领取', '', 0]] }]
})
const body = () => ({ state: fresh(), snapshots: [] })
const copy = stamp => ({ stamp, name: '分支' + stamp, state: fresh() })

test('独立改动按键合并，删除不会复活，相同改动只保留一份', () => {
  const base = body()
  Object.assign(base.state, { high: 2, done: { 'r0-0': true }, notes: { 0: '旧笔记' }, stats: { '0:0': '1' } })
  const local = clone(base), remote = clone(base)
  delete local.state.done['r0-0']
  delete remote.state.notes[0]
  delete local.state.stats['0:0']
  local.state.done['r1-0'] = remote.state.done['r1-0'] = true
  remote.state.done['b0-0'] = true
  local.state.notes[1] = '下次出发'
  remote.state.stats['0:1'] = '7'
  local.state.at = 1
  remote.state.high = 3
  const expected = {
    state: { at: 1, high: 3, done: { 'r1-0': true, 'b0-0': true }, notes: { 1: '下次出发' }, stats: { '0:1': '7' } },
    snapshots: []
  }
  assert.deepEqual(merge(book, base, local, remote), expected)
  assert.deepEqual(merge(book, base, remote, local), expected)
})

test('同键改写、删除对改写、位置分歧或回退阅读范围均需人工选择', () => {
  const base = body()
  base.state.high = 2
  base.state.notes[0] = '原文'
  const check = (left, right) => {
    const local = clone(base), remote = clone(base)
    Object.assign(local.state, left)
    Object.assign(remote.state, right)
    assert.equal(merge(book, base, local, remote), null)
  }
  check({ notes: {} }, { notes: { 0: '改写' } })
  check({ stats: { '0:1': '3' } }, { stats: { '0:1': '4' } })
  check({ at: 1 }, { at: 2 })
  check({ high: 1 }, { high: 3 })
})

test('合并两端独立新增、删除的分支，冲突时间戳及超过三份时不丢弃分支', () => {
  const base = body()
  base.snapshots = [copy(2), copy(1)]
  const local = clone(base), remote = clone(base)
  local.snapshots = [copy(3), copy(2)]
  remote.snapshots = [copy(4), copy(1)]
  assert.deepEqual(merge(book, base, local, remote).snapshots, [copy(4), copy(3)])
  remote.snapshots = [copy(3), copy(1)]
  assert.deepEqual(merge(book, base, local, remote).snapshots, [copy(3)])
  remote.snapshots[0].name = '同一时刻的不同分支'
  assert.equal(merge(book, base, local, remote), null)
  remote.snapshots = [copy(4), copy(4)]
  assert.equal(merge(book, base, local, remote), null)
  remote.snapshots = [copy(5), copy(4), copy(2)]
  assert.equal(merge(book, base, local, remote), null)
})

test('不透明字段整体比较并独立复制，含义不明时保留冲突', () => {
  const base = body()
  base.companion = { x: 1, y: [2] }
  base.state.future = { v: 1 }
  base.snapshots = [copy('旧分支')]
  base.snapshots[0].state.future = '保留'
  const local = clone(base), remote = clone(base)
  local.companion = { y: [2], x: 1 }
  remote.companion.x = 3
  local.extra = { v: 4 }
  const merged = merge(book, base, local, remote)
  assert.deepEqual(merged, { ...remote, extra: { v: 4 } })
  merged.companion.y.push(5)
  assert.deepEqual(remote.companion.y, [2])
  local.companion.y.push(6)
  assert.equal(merge(book, base, local, remote), null)
  delete remote.state.future
  assert.equal(merge(book, base, base, remote), null)
})

test('缺少共同基线或正文与书册不兼容时拒绝合并', () => {
  assert.equal(merge(book, null, body(), body()), null)
  const remote = body()
  remote.state.done['r99-0'] = true
  assert.equal(merge(book, body(), body(), remote), null)
})

test('另一端切换了活跃路线时，不跨路线写入勾选或笔记', () => {
  const base = body()
  base.companion = { active:0 }
  const local = clone(base), remote = clone(base)
  local.state.notes[0] = '第一条路线'
  remote.companion.active = 1
  assert.equal(merge(book, base, local, remote), null)
})
