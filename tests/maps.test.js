'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const schema = require('../miniprogram/data/schema')
const book = require('../miniprogram/lib/book')
const content = require('../scripts/content')

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePng(w = 2, h = 2, shade = 0x22) {
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii')
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
    return Buffer.concat([len, t, data, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8; ihdr[9] = 2 // 8-bit RGB
  const raw = Buffer.alloc(h * (1 + w * 3), shade)
  for (let y = 0; y < h; y++) raw[y * (1 + w * 3)] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// 真实最小 1×1 JPEG（含 SOI、APP0、SOF0、SOS、EOI）
const validJpeg1x1 = Buffer.from(
  'ffd8ffe000104a46494600010100000100010000ffdb004300080606070605080707070909080a0c140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c20242e2720222c231c1c2837292c30313434341f27393d38323c2e333432ffc0000b080001000101011100ffc40014000100000000000000000000000000000009ffc40014100100000000000000000000000000000000ffda0008010100003f00d2cf20ffd9',
  'hex'
)

const validImg1 = makePng(16, 8, 0x22)
const validImg2 = makePng(16, 8, 0x55)
const h1 = content.mapHash(validImg1)
const h2 = content.mapHash(validImg2)
const clone = x => JSON.parse(JSON.stringify(x))
const ev = (dataset = {}, detail = {}) => ({ currentTarget: { dataset }, detail })
const settle = () => new Promise(resolve => setImmediate(resolve))

function guideWithMaps(id = 'yijian') {
  return {
    id, title: '地图测试卷', version: '1.0', scope: '样例', sources: [],
    chapters: [{
      title: '第一章', intro: '起程',
      steps: [
        {
          id: 0, title: '葬龙谷', tip: '进入山谷',
          items: [
            ['must', '主线', '与同行的三人交谈', '', 0, 'r0-0'],
            ['get', '支线', '前往地图①处领取宝箱', '谷底桥边', 1, 'r0-1'],
            ['must', '主线', '前往地图②处触发剧情', '', 0, 'r0-2']
          ],
          maps: [
            {
              id: 'valley',
              title: '葬龙谷区域地图',
              file: 'valley.' + h1 + '.png',
              thumb: 'valley.thumb.' + h1 + '.png',
              w: 1600,
              h: 800,
              note: '① 宝箱 ② 剧情触发点',
              afterKey: 'r0-0',
              pins: [
                { x: 32.5, y: 10.0, label: '①', key: 'b0-0', cat: '宝箱' },
                { x: 70.0, y: 25.0, label: '②', key: 'r0-2', cat: '主线' }
              ]
            },
            {
              id: 'overview',
              title: '山谷全览',
              file: 'overview.' + h1 + '.png'
            },
            {
              id: 'altview',
              title: '山谷侧景',
              file: 'altview.' + h2 + '.png'
            }
          ]
        },
        {
          id: 1, title: '落英林', tip: '穿过山林',
          items: [
            ['must', '主线', '探索落英林深处', '', 0, 'r1-0']
          ],
          maps: [
            {
              id: 'forest',
              title: '落英林区域地图',
              file: 'forest.' + h2 + '.png',
              w: 1200,
              h: 1200,
              pins: [
                { x: 50, y: 50, label: '①', key: 'b0-1', cat: '宝箱' }
              ]
            }
          ]
        }
      ]
    }],
    collections: [{
      title: '宝箱', note: '',
      rows: [
        ['葬龙谷宝箱 1', '谷底桥边', '', 0, 'b0-0'],
        ['落英林宝箱 2', '林间石碑', '', 0, 'b0-1']
      ]
    }]
  }
}

async function launchDeskWithGuide(t, guideData, opts = {}) {
  const prevWx = global.wx
  const prevPage = global.Page
  const config = require('../miniprogram/config')
  const savedConfig = { ...config }
  Object.assign(config, {
    apiBase: opts.apiBase || '',
    cloudEnv: '',
    catalogUrl: opts.catalogUrl || ''
  })

  const storage = new Map()
  const toasts = []
  const previews = []
  let page
  const wxMock = {
    env: { USER_DATA_PATH: '/mock' },
    getWindowInfo: () => ({
      statusBarHeight: 24,
      windowWidth: opts.winWidth || 360,
      windowHeight: opts.winHeight || 640
    }),
    getMenuButtonBoundingClientRect: () => ({ top: 30, height: 32 }),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    getStorageSync: key => storage.has(key) ? clone(storage.get(key)) : '',
    setStorageSync(key, data) { storage.set(key, clone(data)) },
    pageScrollTo() {},
    setNavigationBarColor() {},
    showToast({ title }) { toasts.push(title) },
    previewImage(args) { previews.push(args) },
    ...(opts.wxExtra || {})
  }
  if (opts.stageRect) {
    wxMock.createSelectorQuery = () => ({
      select() {
        return {
          boundingClientRect(cb) {
            return { exec() { cb(typeof opts.stageRect === 'function' ? opts.stageRect() : opts.stageRect) } }
          }
        }
      }
    })
  }
  global.wx = wxMock
  global.Page = def => {
    page = {
      ...def,
      data: clone(def.data),
      setData(update, cb) {
        Object.assign(this.data, clone(update))
        if (cb) cb.call(this)
      }
    }
  }

  const pagePath = '../miniprogram/pages/desk/index'
  delete require.cache[require.resolve(pagePath)]
  delete require.cache[require.resolve('../miniprogram/lib/vault')]
  delete require.cache[require.resolve('../miniprogram/lib/maps')]

  const maps = require('../miniprogram/lib/maps')
  maps.resetForTest()
  const resolveMock = opts.useRealMaps
    ? null
    : t.mock.method(maps, 'resolve', opts.resolveMap || (async (id, file) => '/mock/maps/' + id + '/' + file))

  t.after(() => {
    if (page) page.onUnload()
    maps.resetForTest()
    Object.assign(config, savedConfig)
    if (prevWx) global.wx = prevWx; else delete global.wx
    if (prevPage) global.Page = prevPage; else delete global.Page
  })

  require(pagePath)
  page.onLoad()
  page.onShow()
  if (page.starting) await page.starting
  await settle()

  const indexed = book.indexBook(guideData)
  page.b = indexed
  page.s = book.fresh()
  page.snapshots = []
  page.extra = {}
  page.setData({ guide: { id: guideData.id, title: guideData.title }, theme: 'red', readOnly: false })
  page.switchTo('route')
  await settle()
  return { page, toasts, previews, resolveMock, maps, vault: require('../miniprogram/lib/vault') }
}

test('schema 与 book 支持 afterKey 稳定锚点、双向编号关联，并拒绝跨步锚点与非法路径', () => {
  const d = guideWithMaps()
  const meta = schema.describe(d, '江湖卷', 'red')
  assert.equal(meta.steps, 2)
  const indexed = book.indexBook(d)
  assert.equal(indexed.steps[0].maps.length, 3)
  assert.equal(indexed.steps[0].maps[0].afterKey, 'r0-0')
  assert.equal(indexed.steps[0].maps[1].after, -1)
  assert.equal(indexed.steps[0].maps[1].thumb, 'overview.' + h1 + '.png')
  assert.deepEqual(indexed.byKey['b0-0'].mapRef, { n: 0, mapId: 'valley', pinIndex: 0, label: '①' })
  assert.deepEqual(indexed.byKey['b0-1'].mapRef, { n: 1, mapId: 'forest', pinIndex: 0, label: '①' })
  assert.deepEqual(indexed.byKey['r0-2'].mapRef, { n: 0, mapId: 'valley', pinIndex: 1, label: '②' })

  // stripV2 剥离 maps，保持旧客户端 5/4 列兼容
  const v1 = content.stripV2(d)
  assert.equal(v1.chapters[0].steps[0].maps, undefined)

  // 非法文件名（目录穿越）拒绝
  const badFile = clone(d)
  badFile.chapters[0].steps[0].maps[0].file = '../secret.png'
  assert.throws(() => schema.describe(badFile, '江湖卷', 'red'), /map\.file/)

  // 悬空 pin.key 拒绝
  const badPin = clone(d)
  badPin.chapters[0].steps[0].maps[0].pins[0].key = 'b9-9'
  assert.throws(() => schema.describe(badPin, '江湖卷', 'red'), /不存在的编号/)

  // 指向其他步骤任务的 afterKey 拒绝
  const badAfterKey = clone(d)
  badAfterKey.chapters[0].steps[0].maps[0].afterKey = 'r1-0'
  assert.throws(() => schema.describe(badAfterKey, '江湖卷', 'red'), /afterKey/)

  // assignIds 自动把旧的下标 after 迁移为稳定锚点 afterKey
  const legacy = clone(d)
  delete legacy.chapters[0].steps[0].maps[0].afterKey
  legacy.chapters[0].steps[0].maps[0].after = 1
  const res = content.assignIds(legacy)
  assert.equal(res.changed, true)
  assert.equal(res.migratedMaps, 1)
  assert.equal(legacy.chapters[0].steps[0].maps[0].afterKey, 'r0-1')
  assert.equal(legacy.chapters[0].steps[0].maps[0].after, undefined)
})

test('缺陷1：地图标记按实际图片渲染框定位，支持真实 .map-canvas 测量、长说明不裁切与屏幕旋转重算', async t => {
  // 场景 A：无 SelectorQuery 时按保守估算适应 360×640
  const { page } = await launchDeskWithGuide(t, guideWithMaps(), { winWidth: 360, winHeight: 640 })
  await page.openMap(ev({ step: 0, id: 'valley', pin: 0 }))
  assert.equal(page.data.mapViewer.boxW, 360)
  assert.equal(page.data.mapViewer.boxH, 180)

  // 图片实际加载后上报竖图尺寸（800×1600），重算为等比竖框
  page.onMapImageLoad(ev({}, { width: 800, height: 1600 }))
  const portraitH = page.data.mapViewer.boxH
  const portraitW = page.data.mapViewer.boxW
  assert.ok(Math.abs(portraitW / portraitH - 0.5) < 0.02, '竖图框比例应保持 1:2')

  // 旋转为 iPad 横屏（1024×768）时重新计算显示框
  page.onResize({ size: { windowWidth: 1024, windowHeight: 768 } })
  assert.ok(page.data.mapViewer.boxH > portraitH, '横屏更高视口下显示框应同步放大')
  assert.ok(Math.abs(page.data.mapViewer.boxW / page.data.mapViewer.boxH - 0.5) < 0.02)

  // 场景 B：真实测量 .map-canvas 高度（模拟 125 字 / 250 字长说明压缩舞台），boxW/boxH 严守实测容器（0 px 裁切）
  const longGuide = guideWithMaps()
  longGuide.chapters[0].steps[0].maps[0].w = 1000
  longGuide.chapters[0].steps[0].maps[0].h = 1000
  longGuide.chapters[0].steps[0].maps[0].note = '说明'.repeat(125)
  let stage = { width: 360, height: 390 }
  const { page: pMeasured } = await launchDeskWithGuide(t, longGuide, {
    winWidth: 360, winHeight: 640, stageRect: () => stage
  })
  await pMeasured.openMap(ev({ step: 0, id: 'valley', pin: 0 }))
  assert.ok(pMeasured.data.mapViewer.boxW <= 360 && pMeasured.data.mapViewer.boxH <= 390)
  assert.equal(pMeasured.data.mapViewer.boxW, 360)
  assert.equal(pMeasured.data.mapViewer.boxH, 360)

  // 模拟 iPad 横屏 1366×1024 + 250 字说明，实际舞台 1366×780：方图应刚好缩放到 780×780，上下 0 px 裁切
  stage = { width: 1366, height: 780 }
  pMeasured.onResize({ size: { windowWidth: 1366, windowHeight: 1024 } })
  assert.equal(pMeasured.data.mapViewer.boxW, 780)
  assert.equal(pMeasured.data.mapViewer.boxH, 780)
})

test('缺陷2：跨步骤打开地图精确定位目标步骤与标记，绝不误勾错位存档；不存在的地图安全中止', async t => {
  const { page, toasts } = await launchDeskWithGuide(t, guideWithMaps())
  assert.equal(page.s.at, 0)

  await page.openMap(ev({ step: 1, id: 'forest', pin: 0 }))
  assert.equal(page.data.mapViewer.stepIndex, 1)
  assert.equal(page.data.mapViewer.id, 'forest')
  assert.equal(page.data.mapViewer.activePin.key, 'b0-1')

  page.togglePinDone()
  assert.equal(page.s.done['b0-1'], true)
  assert.equal(page.s.done['b0-0'], undefined)
  assert.equal(page.data.mapViewer.activePin.done, true)

  page.closeMap()
  await page.openMap(ev({ step: 0, id: 'nonexistent-map' }))
  assert.equal(page.data.mapViewer, null)
  assert.ok(toasts.includes('未找到对应地图'))
})

test('缺陷3 & 复查1：私有地图异步清理防竞态；第二张图 403 或连续 401 时撤权且绝不调用 previewImage', async t => {
  // Part A：模拟第二张私有地图返回 403 FORBIDDEN -> 撤销权限退回书架，绝不调用 wx.previewImage 展示第一张私有地图！
  const privGuide = guideWithMaps('bg3')
  // 使用两张无标记纯图，触发 openMap 的批量下载 + wx.previewImage 路径
  privGuide.chapters[0].steps[0].maps = [
    { id: 'm1', title: '密室 1', file: 'overview.' + h1 + '.png' },
    { id: 'm2', title: '密室 2', file: 'altview.' + h2 + '.png' }
  ]

  let failSecond = false
  const { page, previews, vault } = await launchDeskWithGuide(t, privGuide, {
    apiBase: 'https://api.example.invalid/journey',
    useRealMaps: true,
    wxExtra: {
      login({ success }) { success({ code: 'owner-code' }) },
      request({ url, data, success }) {
        if (url.endsWith('/session')) return success({ statusCode: 200, data: { ok: true, token: 'tok-1' } })
        if (data && data.op === 'list') return success({ statusCode: 200, data: { ok: true, profile: 'owner-p', fullAccess: true, items: [], more: false } })
        success({ statusCode: 200, data: { ok: true, items: [] } })
      },
      downloadFile({ url, success }) {
        if (failSecond && url.includes('altview.')) return success({ statusCode: 403 })
        return success({ statusCode: 200, tempFilePath: '/tmp/priv-' + (url.includes('altview.') ? 'm2' : 'm1') + '.png' })
      }
    }
  })
  // 清空缩略图阶段的内存临时缓存，模拟用户点击 m1 时重新拉取两张私有图且第二张返回 403！
  mapsClearForTest: {
    const mapsMod = require('../miniprogram/lib/maps')
    mapsMod.clearPrivate()
  }
  page.authorized = true
  assert.equal(vault.fullAccess(), true)
  failSecond = true

  await page.openMap(ev({ step: 0, id: 'm1' }))
  assert.equal(vault.fullAccess(), false, '收到 403 后必须撤销 fullAccess')
  assert.equal(page.data.home, true, '收到 403 后页面必须退回书架')
  assert.equal(previews.length, 0, '撤权后绝不能再调用 previewImage 显示已下载的私有地图！')

  // Part B：连续两次 401（AUTH）时，vault.downloadMap 也必须清除授权状态并通知页面撤权
  let failAuth = false
  const { page: pAuth, vault: vAuth } = await launchDeskWithGuide(t, privGuide, {
    apiBase: 'https://api.example.invalid/journey',
    useRealMaps: true,
    wxExtra: {
      login({ success }) { success({ code: 'owner-code' }) },
      request({ url, data, success }) {
        if (url.endsWith('/session')) return success({ statusCode: 200, data: { ok: true, token: 'tok-2' } })
        if (data && data.op === 'list') return success({ statusCode: 200, data: { ok: true, profile: 'owner-p', fullAccess: true, items: [], more: false } })
        success({ statusCode: 200, data: { ok: true, items: [] } })
      },
      downloadFile({ success }) {
        if (failAuth) return success({ statusCode: 401 })
        return success({ statusCode: 200, tempFilePath: '/tmp/priv-ok.png' })
      }
    }
  })
  pAuth.authorized = true
  assert.equal(vAuth.fullAccess(), true)
  failAuth = true
  await assert.rejects(vAuth.downloadMap('bg3', 'overview.' + h1 + '.png'), /重新验证身份/)
  assert.equal(vAuth.fullAccess(), false)
  assert.equal(vAuth.status(), '请重新验证身份')
  assert.equal(pAuth.data.home, true)
})

test('复查2：8 张 4 MiB 公开地图超出 30 MiB 缓存上限时保护当前地图不被淘汰，且失效路径自动重新下载', async t => {
  const files = new Map()
  const sizes = new Map()
  const FOUR_MB = 4 * 1024 * 1024
  let dlCount = 0

  const bigGuide = guideWithMaps('yijian')
  bigGuide.chapters[0].steps[0].maps = Array.from({ length: 8 }, (_, i) => ({
    id: 'm' + i,
    title: '区域 ' + i,
    file: 'area' + i + '.' + h1 + '.png'
  }))

  const { page, previews, maps } = await launchDeskWithGuide(t, bigGuide, {
    catalogUrl: 'https://static.example.invalid/guides/v2',
    useRealMaps: true,
    wxExtra: {
      env: { USER_DATA_PATH: '/sandbox' },
      getFileSystemManager: () => ({
        accessSync(p) { if (!files.has(p) && p !== '/sandbox/campfire-maps') throw new Error('ENOENT') },
        mkdirSync() {},
        readFileSync(p) { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p) },
        writeFileSync(p, data) { files.set(p, data) },
        statSync(p) { return { size: sizes.get(p) || 1024 } },
        saveFileSync(src, dest) { files.set(dest, files.get(src)); sizes.set(dest, sizes.get(src) || 1024) },
        unlinkSync(p) { files.delete(p); sizes.delete(p) }
      }),
      downloadFile({ url, success }) {
        dlCount++
        const temp = '/tmp/big-' + dlCount + '.png'
        files.set(temp, 'bytes-' + url)
        sizes.set(temp, FOUR_MB)
        success({ statusCode: 200, tempFilePath: temp })
      }
    }
  })

  // 打开第 0 张地图（同时预加载同步骤第 1..7 张，总计 32 MiB > 30 MiB）：
  // 正在预览的第 0 张地图必须受保护，绝不能在预加载第 7 张时被淘汰！
  await page.openMap(ev({ step: 0, id: 'm0' }))
  assert.equal(previews.length, 1)
  assert.equal(maps.isValidPath(previews[0].current), true, '用户点击的当前地图在预览前必须仍然有效')
  assert.ok(files.has(previews[0].current), '受保护的当前地图文件不能被 LRU 淘汰删除')
  assert.equal(previews[0].urls.every(u => maps.isValidPath(u)), true)

  // 若某个缓存文件在外部被清理失效，cachedMapSrc 立即感知并允许重新下载，而非长期持死路径
  const p0 = page.mapSrcs['yijian/area0.' + h1 + '.png']
  files.delete(p0)
  assert.equal(page.cachedMapSrc('yijian/area0.' + h1 + '.png'), '')
  const beforeDl = dlCount
  await page.loadStepMaps('yijian', [page.b.steps[0].maps[0]])
  assert.ok(dlCount > beforeDl, '失效路径清除后必须自动重新下载')
  assert.equal(maps.isValidPath(page.mapSrcs['yijian/area0.' + h1 + '.png']), true)
})

test('缺陷4 & 复查4：结构化校验拒绝损坏图片，构建自动哈希并清理原图，阻断残留未引用图片', () => {
  // 1) 真实 JPEG / PNG 通过校验；伪造魔数或 CRC 损坏的图片必须拒绝！
  assert.equal(content.validateMapImage(validJpeg1x1, 'ok.jpg').format, 'jpeg')
  assert.equal(content.validateMapImage(validImg1, 'ok.png').format, 'png')

  const dummyJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 0x22), Buffer.from([0xff, 0xd9])])
  assert.throws(() => content.validateMapImage(dummyJpeg, 'corrupt.jpg'), /已损坏/)

  const badCrcPng = Buffer.from(validImg1)
  badCrcPng[badCrcPng.length - 1] ^= 0xff // 破坏 IEND CRC
  assert.throws(() => content.validateMapImage(badCrcPng, 'bad.png'), /已损坏/)

  const truncatedWebp = Buffer.from('RIFF\xff\x00\x00\x00WEBPVP8 \x10\x00\x00\x001234567890', 'binary')
  assert.throws(() => content.validateMapImage(truncatedWebp, 'trunc.webp'), /体积无效|已损坏/)

  // 2) 构建自动哈希并清理旧原图 + 阻断未引用残留文件
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'campfire-map-build-'))
  try {
    fs.mkdirSync(path.join(tmp, 'miniprogram/data'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'content/maps/pub'), { recursive: true })
    fs.writeFileSync(
      path.join(tmp, 'miniprogram/data/index.js'),
      "exports.publicIds = ['pub']\nexports.books = []\nexports.read = () => null\n"
    )
    const d = guideWithMaps('pub')
    d.chapters[0].steps[0].maps[0].file = 'valley.png'
    d.chapters[0].steps[0].maps[0].thumb = 'valley.thumb.png'
    delete d.chapters[0].steps[0].maps[0].afterKey
    d.chapters[0].steps[0].maps[0].after = 0
    d.chapters[0].steps[0].maps[1].file = 'overview.png'
    d.chapters[0].steps[0].maps[2].file = 'altview.png'
    d.chapters[0].steps[1].maps[0].file = 'forest.png'
    fs.writeFileSync(path.join(tmp, 'content/pub.json'), JSON.stringify({ tag: '测试', theme: 'red', D: d }, null, 2))

    for (const f of ['valley.png', 'valley.thumb.png', 'overview.png']) {
      fs.writeFileSync(path.join(tmp, 'content/maps/pub', f), validImg1)
    }
    for (const f of ['altview.png', 'forest.png']) {
      fs.writeFileSync(path.join(tmp, 'content/maps/pub', f), validImg2)
    }

    assert.throws(() => content.build({ root: tmp, check: true }), /after|哈希/)

    const res = content.build({ root: tmp })
    assert.equal(res.maps.length, 5)
    // 原未哈希文件已被清理，不会残留造成后续替换不生效！
    assert.equal(fs.existsSync(path.join(tmp, 'content/maps/pub/valley.png')), false)
    assert.equal(fs.existsSync(path.join(tmp, 'content/maps/pub/valley.' + h1 + '.png')), true)
    content.build({ root: tmp, check: true })

    // 如果有人误放了未被引用的原图 valley.png，构建立即报错阻断
    fs.writeFileSync(path.join(tmp, 'content/maps/pub/valley.png'), validImg2)
    assert.throws(() => content.build({ root: tmp, check: true }), /未被攻略引用的残留地图文件/)
    fs.unlinkSync(path.join(tmp, 'content/maps/pub/valley.png'))

    // 直接覆盖已引用的哈希文件修订地图 -> 构建重命名为新哈希并删除旧哈希文件
    fs.writeFileSync(path.join(tmp, 'content/maps/pub/valley.' + h1 + '.png'), validImg2)
    assert.throws(() => content.build({ root: tmp, check: true }), /哈希与内容不符/)
    content.build({ root: tmp })
    assert.equal(fs.existsSync(path.join(tmp, 'content/maps/pub/valley.' + h1 + '.png')), false)
    assert.equal(fs.existsSync(path.join(tmp, 'content/maps/pub/valley.' + h2 + '.png')), true)
    content.build({ root: tmp, check: true })
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('缺陷5：调整步骤内任务顺序后，带 afterKey 的地图仍紧跟绑定任务渲染', async t => {
  const reordered = guideWithMaps()
  const items = reordered.chapters[0].steps[0].items
  reordered.chapters[0].steps[0].items = [items[1], items[2], items[0]]
  const { page } = await launchDeskWithGuide(t, reordered)
  assert.equal(page.data.rows[0].key, 'r0-1')
  assert.equal(page.data.rows[0].mapsAfter.length, 0)
  assert.equal(page.data.rows[2].key, 'r0-0')
  assert.equal(page.data.rows[2].mapsAfter.length, 1)
  assert.equal(page.data.rows[2].mapsAfter[0].id, 'valley')
})

test('缺陷6 & 复查4：失败重试不替换他图；切换地图页签时保留用户刚选的分类和标记', async t => {
  let releaseTabHd
  const guide = guideWithMaps()
  // 给第二张图也加标记，测试 switchMapTab 异步下载完成时保留用户刚点的分类与标记
  guide.chapters[0].steps[0].maps[1].pins = [
    { x: 20, y: 20, label: '①', key: 'b0-0', cat: '宝箱' },
    { x: 60, y: 60, label: '②', key: 'r0-2', cat: '主线' }
  ]
  const { page, toasts, previews } = await launchDeskWithGuide(t, guide, {
    resolveMap: (id, file) => {
      if (file.startsWith('valley.thumb.') || file.startsWith('altview.')) return Promise.reject(new Error('网络超时'))
      if (file.startsWith('overview.')) {
        return new Promise(resolve => { releaseTabHd = () => resolve('/mock/maps/' + id + '/' + file) })
      }
      return Promise.resolve('/mock/maps/' + id + '/' + file)
    }
  })

  // 当可见图 overview 仍在加载时，点击展开 r0-0 会立刻优先拉取该任务的配图（不被前一张慢图阻塞），失败显示错误态
  assert.equal(page.data.rows[0].hasDetail, true)
  assert.equal(page.data.expanded, '')
  page.details(ev({ key: 'r0-0' }))
  await settle()
  assert.equal(page.data.expanded, 'r0-0')
  assert.equal(page.data.rows[0].mapsAfter[0].error, '网络超时')

  // 点击失败的无标记纯图 altview，绝不静默展示其他图
  await page.openMap(ev({ step: 0, id: 'altview' }))
  assert.equal(previews.length, 0)
  assert.ok(toasts.includes('网络超时'))

  // 打开 valley，切换到 overview，在高清图尚未下载完前筛选分类 1（宝箱）并选中标记 0
  await page.openMap(ev({ step: 0, id: 'valley', pin: 0 }))
  const switching = page.switchMapTab(ev({ id: 'overview' }))
  page.filterMapCat(ev({ i: 1 }))
  page.selectMapPin(ev({ i: 0 }))
  assert.equal(page.data.mapViewer.cat, 1)
  assert.equal(page.data.mapViewer.selected, 0)
  // 高清图下载完成后，分类与选中标记必须保留！
  releaseTabHd()
  await switching
  assert.equal(page.data.mapViewer.id, 'overview')
  assert.equal(page.data.mapViewer.cat, 1)
  assert.equal(page.data.mapViewer.selected, 0)
  assert.equal(page.data.mapViewer.src, '/mock/maps/yijian/overview.' + h1 + '.png')
})

test('缺陷7：收集清单与全书检索结果提供反向“查看地图”入口，并能直接勾选同步状态', async t => {
  const { page } = await launchDeskWithGuide(t, guideWithMaps())
  page.openGroup(ev({ k: 0 }))
  assert.equal(page.data.panel, 'list')
  assert.deepEqual(page.data.results[0].mapRef, { n: 0, mapId: 'valley', pinIndex: 0, label: '①' })
  assert.deepEqual(page.data.results[1].mapRef, { n: 1, mapId: 'forest', pinIndex: 0, label: '①' })

  const ref = page.data.results[1].mapRef
  await page.openMap(ev({ step: ref.n, id: ref.mapId, pin: ref.pinIndex }))
  page.togglePinDone()
  assert.equal(page.s.done['b0-1'], true)
  assert.equal(page.data.mapViewer.activePin.done, true)
  assert.equal(page.data.results[1].done, true)

  page.closeMap()
  page.switchTo('find')
  page.query(ev({}, { value: '落英林宝箱' }))
  assert.equal(page.data.results.length, 1)
  assert.deepEqual(page.data.results[0].mapRef, { n: 1, mapId: 'forest', pinIndex: 0, label: '①' })
})

test('切步预加载：进入步骤立即预载折叠配图（点右箭头 0 等待），快速翻到下一步自动中止旧步骤预载', async t => {
  const requested = []
  let releaseFirst
  const g = guideWithMaps()
  g.chapters[0].steps[0].maps = [
    { id: 'valley', title: '图1', file: 'valley.' + h1 + '.png', afterKey: 'r0-0' },
    { id: 'overview', title: '图2', file: 'overview.' + h1 + '.png', afterKey: 'r0-1' }
  ]
  const { page } = await launchDeskWithGuide(t, g, {
    resolveMap: (id, file) => {
      requested.push(file)
      if (file.startsWith('valley.')) {
        return new Promise(resolve => { releaseFirst = () => resolve('/mock/maps/' + id + '/' + file) })
      }
      return Promise.resolve('/mock/maps/' + id + '/' + file)
    }
  })

  // 未点右箭头时已开始预加载第 0 步的第一张图
  assert.equal(page.data.expanded, '')
  assert.equal(requested.includes('valley.' + h1 + '.png'), true)

  // 快速翻到第 1 步（此时第 0 步第一张图还没下完）：第 1 步图立刻开始预加载
  page.jump(ev({ n: 1 }))
  await settle()
  assert.equal(page.s.at, 1)
  assert.equal(requested.includes('forest.' + h2 + '.png'), true)
  assert.equal(page.mapSrcs['yijian/forest.' + h2 + '.png'], '/mock/maps/yijian/forest.' + h2 + '.png')

  // 旧步骤迟到返回时，不得继续拉取旧步骤剩余图片
  releaseFirst()
  await settle()
  assert.equal(requested.includes('overview.' + h1 + '.png'), false, '切走后旧步骤后续图片预加载必须中止')
})
