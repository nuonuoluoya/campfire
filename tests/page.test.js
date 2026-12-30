'use strict'

// 使用真实 Page、书库、路标计算和存档实现，替换设备及对话框接口。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const clone = x => JSON.parse(JSON.stringify(x))
const event = (dataset = {}, value = '') => ({ currentTarget: { dataset }, detail: { value } })
const input = value => event({}, value)
const settle = () => new Promise(resolve => setImmediate(resolve))
const pages = '../miniprogram/pages/desk/index'

async function launch(t, storage = new Map()) {
  const previous = { wx: global.wx, Page: global.Page }
  const config = require('../miniprogram/config')
  const savedConfig = { ...config }
  Object.assign(config, { apiBase:'', cloudEnv: '', catalogUrl: '' })
  let page
  const api = {
    storage, modals: [], toasts: [], confirm: true, content: '', action: 0,
    file: '', output: '', env: { USER_DATA_PATH: '/mock' },
    getWindowInfo: () => ({ statusBarHeight: 24 }),
    getMenuButtonBoundingClientRect: () => ({ top: 30, height: 32 }),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    getStorageSync: key => storage.has(key) ? clone(storage.get(key)) : '',
    setStorageSync(key, data) {
      if (api.full) throw new Error('storage full')
      storage.set(key, clone(data))
    },
    pageScrollTo() {},
    setNavigationBarColor() {},
    showToast({ title }) { api.toasts.push(title) },
    showModal(opts) {
      api.modals.push(opts)
      opts.success({ confirm: api.confirm, content: api.content })
    },
    showActionSheet({ success }) { success({ tapIndex: api.action }) },
    chooseMessageFile({ success }) {
      success({ tempFiles: [{ path: '/mock/input.json', size: Buffer.byteLength(api.file) }] })
    },
    getFileSystemManager() {
      return {
        readFile({ success }) { success({ data: api.file }) },
        writeFile({ filePath, data, success }) { api.output = data; api.path = filePath; success() },
        unlink({ filePath }) { api.deleted = filePath }
      }
    },
    shareFileMessage({ filePath, fileName, complete }) {
      api.shared = { filePath, fileName }
      complete()
    }
  }
  global.wx = api
  global.Page = definition => {
    page = { ...definition, data: clone(definition.data), setData(update, cb) {
      Object.assign(this.data, clone(update))
      if (cb) cb.call(this)
    } }
  }
  t.after(() => {
    if (page) page.onUnload()
    Object.assign(global, previous)
    Object.assign(config, savedConfig)
  })
  delete require.cache[require.resolve(pages)]
  delete require.cache[require.resolve('../miniprogram/lib/vault')]
  require(pages)
  page.onLoad()
  page.onShow()
  await settle()
  assert.equal(page.data.busy, false)
  assert.equal(page.data.blocked, false)
  const open = async id => {
    await page.openBook(event({ id }))
    assert.equal(page.data.panel, 'route')
    assert.equal(page.data.guide.id, id)
  }
  const go = to => page.navigate(event({ to }))
  const mark = key => page.mark(event({ key }))
  const jump = n => page.jump(event({ n }))
  return { page, api, open, go, mark, jump }
}

test('书架按名称、版本标签和状态筛选，300 册仍分批渲染', async t => {
  const { page: p, open } = await launch(t)
  assert.equal(p.data.books.length, 3)
  p.searchShelf()
  p.queryShelf(input('空 轨迹 ＴＨＥ １st'))
  assert.deepEqual(p.data.books.map(b => b.id), ['first'])
  p.queryShelf(input('重制版'))
  assert.equal(p.data.matched, 2)
  p.searchShelf()
  await open('second')
  p.back()
  p.bookFilter(event({ i: 1 }))
  assert.deepEqual(p.data.books.map(b => b.id), ['second'])
  p.bookFilter(event({ i: 2 }))
  assert.equal(p.data.matched, 0)
  const template = p.catalog[0]
  for (let i = 4; i <= 300; i++) p.catalog.push({ ...template, id: 'demo-' + i, title: '试读卷 ' + i })
  p.bookFilter(event({ i: 0 }))
  assert.equal(p.data.bookTotal, 300)
  assert.equal(p.data.books.length, 12)
  p.onReachBottom()
  assert.equal(p.data.books.length, 24)
  p.onReachBottom()
  assert.equal(p.data.books.length, 24)
  p.turnShelf(event({ d:1 }))
  assert.equal(p.data.offset, 24)
  assert.equal(p.data.books.length, 24)
  p.queryShelf(input('试读卷 300'))
  assert.deepEqual(p.data.books.map(b => b.id), ['demo-300'])
})

test('书架支持简拼、系列、类型和最近进度排序', async t => {
  const { page:p, open } = await launch(t)
  p.queryShelf(input('空轨 fc'))
  assert.deepEqual(p.data.books.map(b=>b.id),['first'])
  p.queryShelf(input('yjfyj'))
  assert.deepEqual(p.data.books.map(b=>b.id),['yijian'])
  p.queryShelf(input(''))
  p.classify(event({key:'series'},String(p.data.seriesNames.indexOf('空之轨迹'))))
  assert.equal(p.data.matched,2)
  p.classify(event({key:'genre'},String(p.data.genres.indexOf('武侠 RPG'))))
  assert.equal(p.data.matched,0)
  p.searchShelf()
  await open('second')
  p.back()
  assert.equal(p.data.books[0].id,'second')
  await open('second')
  assert.equal(p.data.resuming,true)
  assert.ok(p.data.reminder.length > 0)
})

test('路标和搜索只显示原有补充说明，收集列表保留所属章节', async t => {
  const { page: p, open, go } = await launch(t)
  await open('yijian')
  const step = require('../miniprogram/data/yijian').chapters[0].steps[0]
  assert.deepEqual(p.data.rows.map(r => r.more), step.items.map(item => item[3]))
  const detail = p.data.rows.find(r => r.more)
  const plain = p.data.rows.find(r => !r.more)
  go('find')
  p.query(input(detail.more))
  assert.equal(p.data.results.find(r => r.key === detail.key).more, detail.more)
  p.query(input(plain.title))
  const result = p.data.results.find(r => r.key === plain.key)
  assert.equal(result.source, step.title)
  assert.equal(result.more, '')
  go('collection')
  p.openGroup(event({ k: 0 }))
  assert.equal(p.data.results[0].more, p.b.chapters[0].title)
})

test('iPad 横竖屏和分屏切换保留勾选、筛选、专注与展开状态，不改写存档', async t => {
  const { page: p, api, open, mark } = await launch(t)
  await open('yijian')
  mark('r0-2')
  p.taskFilter(event({ i: 2 }))
  p.toggle(event({ key: 'focus' }))
  p.details(event({ key: 'r0-0' }))
  const saved = structuredClone(api.storage)
  for (const [windowWidth, windowHeight, wide] of [
    [1194, 834, true], [1024, 1366, false], [1194, 834, true], [760, 740, false]
  ]) {
    p.onResize({ size: { windowWidth, windowHeight } })
    assert.equal(p.data.wide, wide)
    assert.equal(p.data.panel, 'route')
    assert.equal(p.data.checked, 1)
    assert.equal(p.data.taskFilter, 2)
    assert.equal(p.data.focus, true)
    assert.equal(p.data.expanded, 'r0-0')
    assert.deepEqual(api.storage, saved)
  }
})

test('iPad 横屏目录隐藏未读内容，确认跳章后定位，退出时清空目录', async t => {
  const { page: p, api, open, jump } = await launch(t)
  p.onResize({ size: { windowWidth: 1194, windowHeight: 834 } })
  await open('yijian')
  assert.equal(p.data.fold, 0)
  const next = p.b.chapters[1].start
  assert.equal(p.data.chapters[1].lock, true)
  assert.notEqual(p.data.chapters[1].title, p.b.chapters[1].title)
  p.foldChapter(event({ c: 1 }))
  assert.equal(p.data.places[0].n, next)
  assert.ok(p.data.places.every(st => st.lock && st.title !== p.b.steps[st.n].title))
  api.confirm = false
  jump(next)
  assert.equal(p.data.at, 0)
  assert.equal(p.data.chapters[1].lock, true)
  api.confirm = true
  jump(next)
  assert.equal(p.data.panel, 'route')
  assert.equal(p.data.at, next)
  assert.equal(p.data.places[0].title, p.b.steps[next].title)
  assert.equal(p.data.places[1].lock, true)
  jump(next - 1)
  assert.equal(p.data.fold, 0)
  jump(next)
  assert.equal(p.data.fold, 1)
  p.foldChapter(event({ c: 0 }))
  p.back()
  assert.deepEqual(p.data.chapters, [])
  assert.deepEqual(p.data.places, [])
  await open('yijian')
  assert.equal(p.data.fold, 1)
  assert.equal(p.data.places[0].n, next)
})

test('筛选、专注和跨章不改变全册进度，本步项数随步骤更新', async t => {
  const { page: p, open, mark, jump } = await launch(t)
  await open('yijian')
  const progress = () => [p.data.progress, p.data.stepDone, p.data.stepTotal]
  mark('r0-1') // 可跳过
  assert.deepEqual(progress(), [0, 0, 2])
  assert.equal(p.data.progressLabel, '0%')
  mark('r0-2')
  p.taskFilter(event({ i: 1 }))
  p.toggle(event({ key: 'focus' }))
  assert.equal(p.data.rows.length, 0)
  assert.deepEqual(progress(), [100 / 228, 1, 2])
  assert.equal(p.data.progressLabel, '0.44%')
  p.resetFilters()
  mark('r0-0')
  assert.deepEqual(progress(), [200 / 228, 2, 2])
  mark('r0-0')
  assert.deepEqual(progress(), [100 / 228, 1, 2])
  jump(p.b.chapters[1].start)
  assert.equal(p.data.progressLabel, '0.44%')
  assert.equal(p.data.stepDone, 0)
})

test('空任务和大容量书册的百分比不会产生无效值或提前显示完成', () => {
  const { pct, pctText } = require('../miniprogram/lib/book')
  assert.equal(pct(0, 0), 0)
  assert.equal(pctText(pct(1, 99999)), '<0.01%')
  assert.equal(pctText(pct(99998, 99999)), '>99.99%')
  assert.equal(pctText(pct(99999, 99999)), '100%')
})

test('导入接近完成的存档，补齐最后一项才显示 100%', async t => {
  const { page: p, api, open, go, mark } = await launch(t)
  await open('yijian')
  const done = Object.fromEntries(p.b.tasks.slice(1).map(row => [row.key, true]))
  const state = { ...p.s, high: p.b.steps.length - 1, done }
  go('saves')
  api.file = JSON.stringify({ format: 1, book: 'yijian', state })
  p.importFile()
  assert.equal(p.data.progress, 227 * 100 / 228)
  assert.equal(p.data.progressLabel, '99.56%')
  mark('r0-0')
  assert.equal(p.data.progress, 100)
  assert.equal(p.data.progressLabel, '100%')
})

test('翻步提醒可以取消，可跳过不计进度，写入失败回滚，重新启动恢复原位置', async t => {
  const { page: p, api, open, mark, jump, go } = await launch(t)
  await open('yijian')
  api.confirm = false
  jump(1)
  assert.match(api.modals[0].content, /必做/)
  assert.equal(p.data.at, 0)
  api.confirm = true
  p.taskFilter(event({ i: 1 }))
  assert.deepEqual(p.data.rows.map(r => r.key), ['r0-2'])
  p.resetFilters()
  mark('r0-1')
  assert.equal(p.data.checked, 0)
  api.full = true
  mark('r0-2')
  assert.equal(p.data.checked, 0)
  assert.equal(p.data.progress, 0)
  assert.match(api.toasts.at(-1), /未保存/)
  api.full = false
  mark('r0-2')
  p.toggle(event({ key: 'focus' }))
  assert.deepEqual(p.data.rows.map(r => r.key), ['r0-0'])
  jump(1)
  assert.equal(api.modals.length, 1)
  assert.equal(p.data.at, 1)
  go('diary')
  p.note(input('到村口再回头'))
  p.onHide()
  p.onUnload()
  const next = await launch(t, api.storage)
  assert.equal(next.page.data.played, 1)
  await next.open('yijian')
  assert.equal(next.page.data.at, 1)
  assert.equal(next.page.data.checked, 1)
  assert.equal(next.page.data.progressLabel, '0.44%')
  assert.equal(next.page.data.stepDone, 0)
  assert.equal(next.page.data.myNote, '到村口再回头')
})

test('切换本机旅人时，同款游戏的勾选、笔记、分支相互隔离', async t => {
  const { page: p, api, open, mark, go } = await launch(t)
  await open('first')
  mark('r0-0')
  go('diary')
  p.note(input('旅人一的计划'))
  go('saves')
  api.content = '一号分支'
  p.snapshot()
  p.back()
  go('settings')
  p.changeSlot(event({ slot: 2 }))
  await settle()
  go('shelf')
  assert.equal(p.data.played, 0)
  await open('first')
  assert.equal(p.data.checked, 0)
  assert.equal(p.data.myNote, '')
  go('saves')
  assert.equal(p.data.copies.length, 0)
  go('route')
  mark('r0-5')
  p.back()
  go('settings')
  p.changeSlot(event({ slot: 1 }))
  await settle()
  go('trail')
  await open('first')
  assert.deepEqual(p.s.done, { 'r0-0': true })
  assert.equal(p.data.myNote, '旅人一的计划')
  go('saves')
  assert.equal(p.data.copies[0].name, '一号分支')
})

test('章节、查找和收集只显示已抵达的内容，主动跳章后开放并保留阅读范围', async t => {
  const { page: p, api, open, go, jump, mark } = await launch(t)
  await open('first')
  const next = p.b.chapters[1].start
  const title = p.b.steps[next].rows[0].title
  go('toc')
  assert.equal(p.data.chapters[1].lock, true)
  assert.notEqual(p.data.chapters[1].title, p.b.chapters[1].title)
  p.foldChapter(event({ c: 1 }))
  assert.ok(p.data.places.every(r => r.lock && r.title !== p.b.steps[r.n].title))
  go('find')
  p.query(input(title))
  assert.equal(p.data.matches, 0)
  go('collection')
  assert.equal(p.data.items, 1043)
  p.openGroup(event({ k: 1 }))
  assert.equal(p.data.matches, 32)
  assert.equal(p.data.results.length, 20)
  p.flip(event({ d: 1 }))
  assert.equal(p.data.results.length, 12)
  assert.ok(p.data.results.every(r => r.c === 0))
  p.query(input('001 回复药'))
  assert.equal(p.data.matches, 1)
  mark(p.data.results[0].key)
  assert.equal(p.data.checked, 0)
  p.toggle(event({ key: 'listPending' }))
  assert.equal(p.data.matches, 0)
  go('toc')
  jump(next)
  assert.match(api.modals.at(-1).content, /本章/)
  assert.equal(p.data.high, 1)
  jump(0)
  go('find')
  p.query(input(title))
  assert.ok(p.data.results.some(r => r.n === next))
  go('collection')
  assert.equal(p.data.itemCount, 1)
  p.openGroup(event({ k: 1 }))
  p.region(input('2'))
  assert.ok(p.data.matches > 0 && p.data.results.every(r => r.c === 1))
})

test('旧版格式校验、导入确认、替换前备份和分享后清理临时文件', async t => {
  const { page: p, api, open, go, mark } = await launch(t)
  await open('second')
  mark('r0-3')
  go('saves')
  const state = { at: 1, high: 3, done: { 'r0-0': true, 'b0-0': true }, notes: { 1: '旧手记' }, stats: { '0:0': '15' } }
  api.file = JSON.stringify({ format: 1, book: 'first', state })
  p.importFile()
  assert.equal(api.modals.length, 0)
  assert.deepEqual(p.s.done, { 'r0-3': true })
  api.file = '\uFEFF' + JSON.stringify({ format: 1, book: 'second', stamp: '历史备份', state })
  api.confirm = false
  p.importFile()
  assert.equal(p.s.at, 0)
  api.confirm = true
  p.importFile()
  assert.deepEqual(p.s, state)
  assert.equal(p.data.myNote, '旧手记')
  assert.deepEqual(p.snapshots[0].state.done, { 'r0-3': true })
  go('saves')
  p.exportFile()
  assert.equal(JSON.parse(api.output).book, 'second')
  assert.deepEqual(JSON.parse(api.output).state, state)
  assert.equal(api.shared.filePath, api.path)
  assert.equal(api.deleted, api.path)
})

test('恢复分支可以保留新收集，保留当前备份，达到三份上限后需先删除', async t => {
  const { page: p, api, open, go, mark, jump } = await launch(t)
  await open('yijian')
  go('saves')
  api.content = '开局'
  p.snapshot()
  go('route')
  mark('r0-0')
  jump(1)
  go('collection')
  p.openGroup(event({ k: 0 }))
  mark('b0-0')
  p.toggle(event({ key: 'listPending' }))
  assert.equal(p.data.groupProgress, 100 / 274)
  assert.equal(p.data.progressLabel, '0.44%')
  go('saves')
  api.action = 1
  p.restore(event({ i: 0 }))
  assert.equal(p.s.at, 0)
  assert.equal(p.s.high, 1)
  assert.deepEqual(p.s.done, { 'b0-0': true })
  assert.equal(p.data.progress, 0)
  go('collection')
  assert.equal(p.data.collectionProgress, 100 / 1557)
  assert.equal(p.snapshots[0].state.at, 1)
  assert.ok(p.snapshots[0].state.done['r0-0'])
  go('saves')
  api.content = '另一个分支'
  p.snapshot()
  p.snapshot()
  assert.equal(p.data.copies.length, 3)
  assert.match(api.toasts.at(-1), /删除/)
  p.removeCopy(event({ i: 0 }))
  assert.equal(p.data.copies.length, 2)
})

test('章末实数对账，回路试配支持仅看已拥有、撤销且不改动收集记录', async t => {
  const { page: p, open, go } = await launch(t)
  await open('first')
  go('audit')
  assert.equal(p.data.stats[0].goal, 52)
  p.stat(event({ k: '0:0' }, '50'))
  assert.equal(p.data.stats[0].gap, '差 2')
  assert.ok(p.data.stats[0].tip)
  assert.ok(p.data.gaps.every(r => r.n === 0))
  go('magic')
  assert.equal(p.data.calc.lack, '地1')
  p.mine()
  assert.equal(p.data.calc.jewels.length, 0)
  p.mine()
  p.jewel(event({ key: p.data.calc.jewels[0].key }))
  assert.equal(p.data.calc.lack, '')
  p.undo()
  assert.equal(p.data.calc.lack, '地1')
  assert.deepEqual(p.s.done, {})
  assert.deepEqual(p.s.stats, { '0:0': '50' })
})
