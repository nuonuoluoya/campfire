// 编译此项目使用的 WXML 子集，直接在浏览器里运行同一份小程序页面逻辑。
// 只对受信任的本地源代码运行构建。攻略数据始终以普通文本插入页面。
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const schema = require('../miniprogram/data/schema')
const { compileExtra, allRecords } = require('./content')
const project = path.join(__dirname, '..')
const root = path.join(project, 'miniprogram')
const preview = path.join(project, 'preview')
const page = 'pages/desk/index'
const read = filename => fs.readFileSync(path.join(root, filename), 'utf8')
const readTool = filename => fs.readFileSync(path.join(preview, filename), 'utf8')
const quote = JSON.stringify

function decode(value) {
  const entities = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', nbsp: '\u00a0' }
  return value.replace(/&(lt|gt|quot|apos|amp|nbsp);/g, (whole, key) => entities[key])
}

function parse(wxml) {
  const stack = [{ children: [] }]
  let pos = 0, number = 0
  function fail(message) {
    throw new Error('index.wxml 第 ' + wxml.slice(0, pos).split('\n').length + ' 行 ' + message)
  }
  function readToken(pattern) {
    pattern.lastIndex = pos
    const match = pattern.exec(wxml)
    if (match) pos = pattern.lastIndex
    return match && match[0]
  }
  while (pos < wxml.length) {
    const parent = stack[stack.length - 1]
    if (readToken(/<!--[\s\S]*?-->/y)) continue
    const end = readToken(/<\/\s*[\w-]+\s*>/y)
    if (end) {
      if (end.slice(2,-1).trim() !== parent.tag) fail('闭合标签不匹配 ' + end)
      stack.pop()
      continue
    }
    const open = readToken(/<[\w-]+/y)
    if (!open) {
      const value = readToken(/(?:(?:\{\{[\s\S]*?\}\})|[^<{]|\{(?!\{))+/y)
      if (!value) fail('无法解析 ' + wxml.slice(pos, pos + 48))
      if (value.trim() || !value.includes('\n')) {
        parent.children.push({ n: ++number, text: decode(value.replace(/^\s*\n\s*|\s*\n\s*$/g, '')) })
      }
      continue
    }
    const node = { n: ++number, tag: open.slice(1), attrs: {}, children: [] }
    parent.children.push(node)
    while (true) {
      readToken(/\s+/y)
      if (readToken(/\/>/y)) break
      if (readToken(/>/y)) { stack.push(node); break }
      const name = readToken(/[\w:-]+/y)
      if (!name) fail('标签属性格式错误 ' + wxml.slice(pos, pos + 48))
      if (!readToken(/\s*=\s*/y)) { node.attrs[name] = true; continue }
      const value = readToken(/"[^"]*"|'[^']*'/y)
      if (value === null) fail('属性缺少引号 ' + name)
      node.attrs[name] = decode(value.slice(1,-1))
    }
  }
  if (stack.length > 1) fail('标签未闭合 ' + stack[stack.length - 1].tag)
  return stack[0].children
}

function valueCode(value) {
  if (typeof value !== 'string') return quote(value)
  const parts = value.split(/(\{\{[\s\S]*?\}\})/g).filter(Boolean)
  if (!parts.length) return '""'
  return parts.map(part => {
    if (!part.startsWith('{{')) return quote(part)
    const expr = part.slice(2, -2)
    return parts.length === 1 ? '(' + expr + ')' : '__wxString(' + expr + ')'
  }).join('+')
}

function compile(wxml) {
  function childrenCode(list, prefix) {
    // 忽略条件分支之间的空白，其余行内空格原样保留。
    list = list.filter((v, i) => !(v.text !== undefined && !v.text.trim() &&
      (list[i + 1]?.attrs?.['wx:elif'] || list[i + 1]?.attrs?.['wx:else'])))
    const output = []
    for (let i = 0; i < list.length; i++) {
      const node = list[i], attrs = node.attrs || {}
      if (attrs['wx:if'] && !attrs['wx:for']) {
        let code = '(' + valueCode(attrs['wx:if']) + '?' + entry(node, prefix) + ':'
        while (list[i + 1]?.attrs?.['wx:elif']) {
          const other = list[++i]
          code += valueCode(other.attrs['wx:elif']) + '?' + entry(other, prefix) + ':'
        }
        code += (list[i + 1]?.attrs?.['wx:else'] ? entry(list[++i], prefix) : 'null') + ')'
        output.push(code)
      } else {
        if (attrs['wx:elif'] || attrs['wx:else']) throw Error('wx:elif/wx:else 前缺少 wx:if')
        output.push(entry(node, prefix))
      }
    }
    return '[' + output.join(',\n') + ']'
  }
  function entry(node, prefix) {
    const key = prefix + '+' + quote('/' + node.n)
    if (node.text !== undefined) return '__wxText(' + key + ',' + valueCode(node.text) + ')'
    const attrs = node.attrs
    const props = Object.entries(attrs).filter(([k]) => !k.startsWith('wx:'))
      .map(([k,v]) => quote(k) + ':' + valueCode(v)).join(',')
    function tagCode(name) {
      const kids = childrenCode(node.children, node.tag === 'block' ? name : '""')
      if (node.tag === 'block') return kids
      return '__wxElement(' + name + ',' + quote(node.tag) + ',{' + props + '},' + kids + ')'
    }
    if (!attrs['wx:for']) return tagCode(key)
    const item = attrs['wx:for-item'] || 'item', index = attrs['wx:for-index'] || 'index'
    if (![item,index].every(v => /^[a-zA-Z_$][\w$]*$/.test(v))) throw Error('无效的循环变量名')
    const field = attrs['wx:key']
    const id = !field || field === index ? index : field === '*this' ? item :
      '(' + item + '[' + quote(field) + ']??' + index + ')'
    const loopKey = key + '+":"+' + id
    let body = tagCode(loopKey)
    if (attrs['wx:if']) body = '(' + valueCode(attrs['wx:if']) + '?' + body + ':null)'
    return '__wxLoop(' + valueCode(attrs['wx:for']) + ',(' + item + ',' + index + ')=>' + body + ')'
  }
  return 'function __wxRender(__wxScope){with(__wxScope){return ' + childrenCode(parse(wxml), '""') + '}}'
}

// 优先读取本地 content/*.json（含公开与未入库的私有稿件）；若旧预览里还有未抽离的分册则一并保留。
function previewBooks(filename) {
  const records = allRecords(project)
  if (fs.existsSync(path.join(preview, filename))) {
    const lines = readTool(filename).split(/\r?\n/)
    const prefix = 'exports.books = '
    const index = lines.find(line => line.startsWith(prefix))
    if (!index) throw Error('无法读取原有预览目录，已停止覆盖 ' + filename)
    const ids = new Set(records.map(([, { D }]) => D.id))
    for (const meta of JSON.parse(index.slice(prefix.length))) {
      if (ids.has(meta.id)) continue
      const header = quote('data/' + meta.id + '.js') + ':function('
      const pos = lines.findIndex(line => line.startsWith(header))
      const body = 'module.exports = '
      if (pos < 0 || !lines[pos + 1]?.startsWith(body)) throw Error('原有预览缺少正文 · ' + meta.id)
      const D = JSON.parse(lines[pos + 1].slice(body.length))
      if (D.id !== meta.id || schema.revision(D) !== meta.rev) throw Error('原有预览版本不符 · ' + meta.id)
      records.push([D.id + '.json', { ...meta, D }])
    }
  }
  const catalog = compileExtra(records, [], Object.create(null), new Map())
  const books = records.map(([, { D }]) => catalog.find(m => m.id === D.id))
  const modules = new Map(records.map(([, { D }]) => ['data/' + D.id + '.js', 'module.exports = ' + quote(D)]))
  modules.set('data/index.js', [
    'exports.books = ' + quote(books),
    'exports.publicIds = []',
    "exports.read = id => exports.books.some(m => m.id === id) ? require('./' + id) : null"
  ].join('\n'))
  return { books, modules }
}

// 和发布书库共用生成器。只内联一份正文模板，打开分册时再套用对应编号与标题。
function makeDemo(local) {
  const sample = JSON.parse(fs.readFileSync(path.join(project, 'docs/示例攻略.json'), 'utf8').replace(/^\uFEFF/, ''))
  const series = [
    ['水路行商','靠岸之前','kazq'], ['驿站旧闻','水驿灯火','sydh'], ['江上归途','白鹭归信','blgx'],
    ['桥畔物语','石桥遗笺','sqyj'], ['溯流一日','船票背面','cpbm'], ['千里邮差','北岸晨钟','bacz'],
    ['巡岸笔谈','栈桥之约','zqzy'], ['湖海浮生','茶摊旧友','ctjy'], [sample.series,sample.D.title,'dklx']
  ]
  const genres = ['剧情探索','模拟经营',sample.genre]
  const records = Array.from({length:300-local.length}, (_, i) => {
    const number = String(i + local.length + 1).padStart(3,'0')
    const [name,title,alias] = series[i % series.length]
    // 每页交错显示类型，每个系列内三种类型各 11 册。
    const kind = (i + 1 + Math.floor(i / series.length)) % genres.length
    const D = {...sample.D, id:'sample-' + number, title:'样例 ' + number + ' · ' + title}
    const record = {D, tag:['故事卷','经营卷',sample.tag][kind], theme:['red','green','purple'][i % 3],
      series:name, genre:genres[kind], aliases:[alias,'邮差','sample' + number]}
    return [D.id + '.json', record]
  })
  const output = new Map()
  compileExtra(records, local, Object.create(null), output)
  const catalog = JSON.parse(output.get('static/catalog.json'))
  return {base:'https://catalog.preview.invalid', catalog, template:sample.D}
}

function build(demoMode = false) {
  const filename = demoMode ? '300册演示.html' : 'index.html'
  const local = previewBooks(filename)
  const demo = demoMode ? makeDemo(local.books) : null
  const config = {apiBase:'', cloudEnv:'', catalogUrl:demo ? demo.base : ''}
  const files = []
  function walk(folder) {
    for (const item of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
      const file = path.posix.join(folder, item.name)
      if (item.isDirectory()) walk(file)
      if (item.isFile()) files.push(file)
    }
  }
  walk('')
  const sources = new Map(files.filter(f => f.endsWith('.js')).map(file => [file, read(file)]))
  sources.set('config.js', 'module.exports = ' + quote(config))
  for (const [file, source] of local.modules) sources.set(file, source)
  const modules = Array.from(sources, ([file, source]) =>
    quote(file) + ':function(module,exports,require,wx,App,Page,getApp,getCurrentPages){\n' +
      source + '\n}'
  )
  const mime = { '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.woff2':'font/woff2' }
  const assets = {}
  for (const f of files) {
    const type = mime[path.extname(f).toLowerCase()]
    if (type) assets[f] = 'data:' + type + ';base64,' + fs.readFileSync(path.join(root, f)).toString('base64')
  }
  function style(file) {
    const dirname = path.posix.dirname(file)
    const resolve = ref => ref.startsWith('/') ? ref.slice(1) : path.posix.join(dirname, ref)
    return read(file)
      .replace(/@import\s*['"](.+?)['"]\s*;/g, (_, ref) => style(resolve(ref)))
      .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)|(-?(?:\d+\.?\d*|\.\d+))rpx\b/g,
        (raw, _, src, number) => {
          if (number) return 'calc(' + number + ' * var(--wx-rpx))'
          if (src.startsWith('data:')) return raw
          const key = resolve(src)
          if (!assets[key]) throw Error('WXSS 资源缺失 ' + src)
          return 'url("' + assets[key] + '")'
        })
      .replace(/(^|[\s>,+~])image(?=[:.#\s>,+~{\[])/g, '$1img')
  }
  const css = [readTool('frame.css'), style('app.wxss'), style(page + '.wxss')].join('\n')
  const js = [
    '(function(){',
    'const __wxDemo=' + quote(demo) + ';',
    'const __wxModules={' + modules.join(',\n') + '};',
    'const __wxAssets=' + quote(assets) + ',__wxPage=' + quote(page) + ';',
    compile(read(page + '.wxml')),
    readTool('runtime.js'),
    '})();'
  ].join('\n')
  new vm.Script(js, { filename: 'preview/' + filename })
  const html = [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">',
    '<title>像素罗盘 · ' + (demo ? '300 册书库演示' : '小程序预览') + '</title>',
    '<!--\n' + read('assets/NOTICE.txt').replace(/-->/g, '-- >') + '\n-->',
    '<style>' + css.replace(/<\/style/ig, '<\\/style') + '</style></head><body>',
    '<div id="wx-device"><div id="wx-viewport"><page></page></div><div id="wx-overlay"></div><div id="wx-toast" hidden role="status"></div></div>',
    '<script>' + js.replace(/<\/script/ig, '<\\/script') + '</script></body></html>'
  ].join('\n')
  fs.writeFileSync(path.join(preview, filename), html)
  console.log('已生成 preview/' + filename + '，' + Buffer.byteLength(html).toLocaleString() + ' 字节，仅供本机预览。')
}

if (require.main === module) build(process.argv.includes('--demo'))
module.exports = { parse, compile }
