// 由 scripts/preview.js 内联到 HTML，只用于预览本项目的单页原生小程序。
const host = document.querySelector('page')
const device = document.getElementById('wx-device')
const viewport = document.getElementById('wx-viewport')
const overlay = document.getElementById('wx-overlay')
const toast = document.getElementById('wx-toast')
let app, page, toastTimer, escapeDialog

const __wxString = value => value == null ? '' : String(value)
const __wxText = (key, value) => ({ key, tag: '#text', value: __wxString(value) })
const __wxElement = (key, tag, attrs, children) => ({ key, tag, attrs, children })
const __wxLoop = (items, fn) => Array.isArray(items) ? items.map(fn) :
  Object.keys(items || {}).map(key => fn(items[key], key))
const camel = name => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
const units = value => __wxString(value).replace(/(-?(?:\d+\.?\d*|\.\d+))rpx\b/g, 'calc($1 * var(--wx-rpx))')
const truth = v => !!v && v !== 'false'
function normalize(file) {
  const result = []
  for (const part of file.split('/')) {
    if (part === '..') result.pop()
    else if (part && part !== '.') result.push(part)
  }
  return result.join('/')
}
function asset(file) {
  if (!file || file.startsWith('data:')) return file
  const id = normalize(file.startsWith('/') ? file : __wxPage + '/../' + file)
  return __wxAssets[id] || __wxAssets[file] || ''
}

// 对同一条目复用已有 DOM 节点，搜索框、输入法状态、光标和滚动位置得以保留。
function patch(parent, children) {
  const existing = new Map(Array.from(parent.childNodes).filter(n => n.wxKey).map(n => [n.wxKey, n]))
  let cursor = parent.firstChild
  const seen = new Set()
  for (const spec of children.flat(Infinity)) {
    if (!spec) continue
    while (seen.has(spec.key)) spec.key += '#'
    seen.add(spec.key)
    let node = existing.get(spec.key)
    // 横竖屏切换时，重新绑定从普通内容变为按钮的节点，反之亦然。
    if (node && !!node.wxAttrs?.bindtap !== !!spec.attrs?.bindtap) node = null
    if (node) existing.delete(spec.key)
    else {
      node = spec.tag === '#text' ? document.createTextNode('') :
        document.createElement(spec.tag === 'image' ? 'img' : spec.tag)
      node.wxKey = spec.key
      if (spec.attrs) bind(node, spec)
    }
    if (node !== cursor) parent.insertBefore(node, cursor)
    cursor = node.nextSibling
    if (spec.tag === '#text') {
      if (node.nodeValue !== spec.value) node.nodeValue = spec.value
      continue
    }
    apply(node, spec)
    patch(node, spec.children)
    if (spec.tag === 'picker') updatePicker(node, spec.attrs)
  }
  for (const old of existing.values()) old.remove()
}
function apply(node, spec) {
  const a = spec.attrs, last = node.wxAttrs || {}
  node.wxAttrs = a
  node.wxDataset = {}
  for (const key in a) {
    const value = a[key]
    if (key.startsWith('data-')) node.wxDataset[camel(key.slice(5))] = value
    if (value === last[key]) continue
    if (key === 'class') node.className = __wxString(value)
    else if (key === 'style') node.style.cssText = units(value)
    else if (key === 'hidden' || key === 'disabled') node[key] = truth(value)
    else if (key === 'aria-role') node.setAttribute('role', __wxString(value))
    else if (key === 'id' || key.startsWith('aria-') || key.startsWith('data-') || ['role', 'title', 'placeholder', 'name'].includes(key)) {
      node.setAttribute(key, __wxString(value))
    }
  }
  if (spec.tag === 'image') {
    if (a.src !== last.src) node.src = asset(a.src)
    node.style.objectFit = ({ aspectFill:'cover', aspectFit:'contain' })[a.mode] || 'fill'
    if (a.mode === 'widthFix') node.style.height = 'auto'
    if (a.mode === 'heightFix') node.style.width = 'auto'
    node.alt = a['aria-label'] || ''
  }
  if (spec.tag === 'input' || spec.tag === 'textarea') {
    if (a.maxlength != null && +a.maxlength >= 0) node.maxLength = +a.maxlength
    node.inputMode = ({ number:'numeric', digit:'decimal' })[a.type] || 'text'
    node.enterKeyHint = a['confirm-type'] || 'done'
    if (a.value !== last.value && node.value !== __wxString(a.value) && !node.composing) {
      node.value = __wxString(a.value)
    }
    if (a['auto-height']) {
      node.style.height = 'auto'
      node.style.height = node.scrollHeight + 'px'
    }
    if (a.focus && !last.focus) requestAnimationFrame(() => node.focus())
  }
  if (spec.tag === 'switch') {
    node.setAttribute('role', 'switch')
    node.setAttribute('aria-checked', String(truth(a.checked)))
    if (a.color) node.style.setProperty('--wx-color', a.color)
  }
  if (spec.tag === 'scroll-view') {
    node.style.overflowY = truth(a['scroll-y']) ? 'auto' : ''
    node.style.overflowX = truth(a['scroll-x']) ? 'auto' : ''
    if (a['scroll-top'] !== last['scroll-top']) node.scrollTop = +a['scroll-top'] || 0
    if (a['scroll-into-view'] && a['scroll-into-view'] !== last['scroll-into-view']) {
      requestAnimationFrame(() => document.getElementById(a['scroll-into-view'])?.scrollIntoView({block:'nearest'}))
    }
  }
}
function updatePicker(node, a) {
  if (!node.selector) {
    const menu = node.selector = document.createElement('select')
    node.append(menu)
    menu.addEventListener('change', event => emit(node, 'change', event, {value: String(menu.value)}))
  }
  const menu = node.selector
  menu.disabled = truth(a.disabled)
  const labels = (a.range || []).map(x => a['range-key'] ? x[a['range-key']] : x)
  const key = JSON.stringify(labels)
  if (menu.labelsKey !== key) {
    menu.labelsKey = key
    menu.replaceChildren(...labels.map((text, i) => new Option(text, String(i))))
  }
  menu.selectedIndex = +a.value || 0
}
function emit(node, type, event, detail) {
  const attrs = node.wxAttrs || {}
  const stop = attrs['catch' + type] || attrs['catch:' + type]
  const method = stop || attrs['bind' + type] || attrs['bind:' + type]
  if (stop) event.stopPropagation()
  if (!method || typeof page[method] !== 'function' || node.disabled) return
  const target = item => ({ id: item.id || '', dataset: item.wxDataset || {} })
  const e = { type, timeStamp: event.timeStamp, target: target(event.target), currentTarget: target(node),
    detail: detail || {x:event.clientX, y:event.clientY}, touches: event.touches || [], changedTouches: event.changedTouches || [] }
  return page[method](e)
}
function bind(node, spec) {
  const fields = Object.keys(spec.attrs)
  const has = type => fields.some(key => spec.attrs[key] && key.replace(/^(bind|catch):?/, '') === type)
  const press = spec.attrs['hover-class']
  if (press && press !== 'none') {
    node.addEventListener('pointerdown', () => node.classList.add(press))
    for (const name of ['pointerup','pointerleave','pointercancel']) {
      node.addEventListener(name, () => node.classList.remove(press))
    }
  }
  if (has('tap') || spec.tag === 'switch') {
    node.setAttribute('data-wx-tap', '')
    if (!['button','input','textarea','picker'].includes(spec.tag)) {
      node.setAttribute('role','button')
      node.tabIndex = 0
      node.addEventListener('keydown', e => {
        if (e.target === node && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          node.click()
        }
      })
    }
    node.addEventListener('click', event => {
      if (spec.tag === 'switch') emit(node, 'change', event, {value:!truth(node.wxAttrs.checked)})
      emit(node, 'tap', event)
    })
  }
  if (spec.tag === 'input' || spec.tag === 'textarea') {
    const input = event => {
      if (node.composing) return
      const val = emit(node, event.type === 'compositionend' ? 'input' : event.type, event,
        { value:node.value, cursor:node.selectionStart })
      if (typeof val === 'string' && val !== node.value) node.value = val
    }
    node.addEventListener('compositionstart', () => { node.composing = true })
    node.addEventListener('compositionend', e => { node.composing = false; input(e) })
    for (const type of ['input','change','focus','blur']) if (has(type)) node.addEventListener(type, input)
    node.addEventListener('keydown', e => {
      if (!node.composing && e.key === 'Enter' && (spec.tag === 'input' || has('confirm'))) {
        e.preventDefault()
        emit(node, 'confirm', e, {value:node.value})
      }
    })
  }
  for (const type of ['touchstart','touchmove','touchend','touchcancel']) {
    if (has(type)) node.addEventListener(type, event => emit(node, type, event), { passive:true })
  }
}

function render() {
  // WXML 中未赋值的变量为空。此作用域只用于本地页面模板。
  const scope = new Proxy(page.data, { has: (_, k) => typeof k === 'string' && !k.startsWith('__wx') })
  patch(host, __wxRender(scope))
}
let scheduled = false
function setData(changes, callback) {
  for (const [key,value] of Object.entries(changes)) {
    const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.')
    let cursor = page.data
    parts.forEach((part, i) => {
      if (/^(__proto__|prototype|constructor)$/.test(part)) throw Error('无效的字段名')
      if (i === parts.length - 1) cursor[part] = value
      else cursor = cursor[part] || (cursor[part] = /^\d+$/.test(parts[i+1]) ? [] : {})
    })
  }
  if (!scheduled) {
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      render()
    })
  }
  if (callback) queueMicrotask(() => callback.call(page))
}

function element(tag, parent, name, value) {
  const n = document.createElement(tag)
  if (name) n.className = 'wx-' + name
  if (value != null) n.textContent = value
  parent.append(n)
  return n
}
function api(options, operation) {
  const p = new Promise(operation)
  if (!options.success && !options.fail && !options.complete) return p
  p.then(result => { options.success?.(result); options.complete?.(result) },
         error => { options.fail?.(error); options.complete?.(error) })
}
function dialog(options, sheet) {
  return api(options, (resolve, reject) => {
    const active = document.activeElement
    const box = element('div', overlay, sheet ? 'sheet' : 'dialog')
    box.setAttribute('role','dialog')
    box.setAttribute('aria-modal','true')
    viewport.inert = true
    function close(value, cancelled) {
      overlay.replaceChildren()
      escapeDialog = overlay.onclick = null
      viewport.inert = false
      active?.focus({preventScroll:true})
      if (cancelled) reject({errMsg:'showActionSheet:fail cancel'})
      else resolve(value)
    }
    function add(parent, text, color, click) {
      const btn = element('button', parent, 'button', text)
      if (color) btn.style.color = color
      btn.onclick = click
      return btn
    }
    if (sheet) {
      escapeDialog = () => close(null, true)
      options.itemList.forEach((text,i) => add(box, text, options.itemColor, () => close({tapIndex:i})))
      add(box, '取消', '', escapeDialog)
      overlay.onclick = e => { if (e.target === overlay) escapeDialog?.() }
      box.firstChild.focus()
    } else {
      if (options.title) element('div', box, 'title', options.title)
      let field
      if (options.editable) {
        field = element('input', box, 'field')
        field.value = options.content || ''
        field.placeholder = options.placeholderText || ''
      } else if (options.content) element('div', box, 'detail', options.content)
      const bar = element('div', box, 'actions')
      const accept = () => close({confirm:true, cancel:false, content:field?.value})
      escapeDialog = options.showCancel === false ? accept : () => close({confirm:false,cancel:true})
      if (options.showCancel !== false) add(bar, options.cancelText || '取消', options.cancelColor, escapeDialog)
      const ok = add(bar, options.confirmText || '确定', options.confirmColor || '#006860', accept)
      if (field) field.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) accept() }
      ;(field || ok).focus()
    }
  })
}
document.addEventListener('keydown', event => { if (event.key === 'Escape') escapeDialog?.() })
const storagePrefix = __wxDemo ? 'journey-demo300-v1:' : 'journey-preview-v1:'
const windowInfo = () => {
  const width = device.clientWidth, height = device.clientHeight
  return { windowWidth:width, windowHeight:height, screenWidth:width, screenHeight:height,
    pixelRatio:window.devicePixelRatio, statusBarHeight:0, safeArea:{ left:0, top:0, right:width, bottom:height, width, height } }
}
const wx = {
  getStorageSync(key) {
    const raw = localStorage.getItem(storagePrefix + key)
    return raw == null ? '' : JSON.parse(raw)
  },
  setStorageSync(key, value) { localStorage.setItem(storagePrefix + key, JSON.stringify(value)) },
  removeStorageSync(key) { localStorage.removeItem(storagePrefix + key) },
  getStorageInfoSync() {
    const keys = Object.keys(localStorage).filter(k => k.startsWith(storagePrefix))
    const bytes = new Blob(keys.map(k => localStorage.getItem(k))).size
    return { keys:keys.map(k => k.slice(storagePrefix.length)), currentSize:Math.ceil(bytes / 1024), limitSize:10240 }
  },
  getWindowInfo:windowInfo,
  getSystemInfoSync:() => ({...windowInfo(), platform:'devtools', theme:'light'}),
  getMenuButtonBoundingClientRect() {
    const right = device.clientWidth - 8
    return {width:88,height:32,top:6,bottom:38,left:right-88,right}
  },
  setNavigationBarColor() {},
  setBackgroundColor() {},
  nextTick(fn) { requestAnimationFrame(fn) },
  hideKeyboard() { document.activeElement?.blur() },
  showToast({title, duration = 1600}) {
    clearTimeout(toastTimer)
    toast.hidden = false
    toast.textContent = title
    toastTimer = setTimeout(() => { toast.hidden = true }, duration)
  },
  hideToast() { clearTimeout(toastTimer); toast.hidden = true },
  showLoading({title}) { wx.showToast({ title, duration:60000 }) },
  hideLoading() { wx.hideToast() },
  showModal(options) { return dialog(options, false) },
  showActionSheet(options) { return dialog(options, true) },
  pageScrollTo(options) {
    let top = Number(options.scrollTop) || 0
    if (options.selector) {
      const el = host.querySelector(options.selector)
      if (el) top = el.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop
    }
    viewport.scrollTo({top:top+(options.offsetTop || 0), behavior:options.duration ? 'smooth' : 'instant'})
    options.success?.({})
    options.complete?.({})
  },
  setClipboardData(options) {
    return api(options, (resolve, reject) => {
      function copied() {
        wx.showToast({title:'已复制'})
        resolve({})
      }
      function fallback() {
        const field = element('textarea', document.body)
        field.value = options.data
        field.select()
        let ok = false
        try { ok = document.execCommand('copy') } catch (_) {}
        field.remove()
        if (ok) return copied()
        if (options.fail) return reject({errMsg:'setClipboardData:fail'})
        wx.showModal({title:'请手动复制链接',editable:true,content:options.data,showCancel:false})
        resolve({})
      }
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(options.data).then(copied, fallback)
      else fallback()
    })
  },
  chooseMessageFile(options) {
    return api(options, (resolve, reject) => {
      const chooser = document.createElement('input')
      chooser.type = 'file'
      chooser.accept = (options.extension || []).map(x => '.' + x).join(',')
      chooser.oncancel = () => reject({errMsg:'chooseMessageFile:fail cancel'})
      chooser.onchange = () => {
        const file = chooser.files[0]
        if (!file) return chooser.oncancel()
        resolve({tempFiles:[{name:file.name, size:file.size, path:file}]})
      }
      chooser.click()
    })
  },
  getFileSystemManager() {
    return { readFile(options) {
      return api(options, (resolve,reject) => {
        options.filePath.text().then(data => resolve({data}), reject)
      })
    } }
  },
  downloadJSON(filename, text) {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([text], {type:'application/json'}))
    link.download = filename
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 5000)
  },
  previewImage(options) {
    const urls = Array.isArray(options?.urls) && options.urls.length ? options.urls : (options?.current ? [options.current] : [])
    if (!urls.length) return
    let idx = Math.max(0, urls.indexOf(options.current))
    overlay.replaceChildren()
    const box = element('div', overlay, 'modal')
    box.style.cssText = 'position:fixed;inset:0;background:rgba(15,12,10,.92);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;z-index:200'
    const img = element('img', box)
    img.src = asset(urls[idx]) || urls[idx]
    img.style.cssText = 'max-width:94vw;max-height:84vh;object-fit:contain;border-radius:8px'
    const bar = element('div', box)
    bar.style.cssText = 'display:flex;gap:16px;margin-top:14px;color:#fff'
    const close = () => { overlay.replaceChildren(); viewport.inert = false }
    if (urls.length > 1) {
      const prev = element('button', bar, '', '上一张')
      const next = element('button', bar, '', '下一张')
      prev.onclick = () => { idx = (idx + urls.length - 1) % urls.length; img.src = asset(urls[idx]) || urls[idx] }
      next.onclick = () => { idx = (idx + 1) % urls.length; img.src = asset(urls[idx]) || urls[idx] }
    }
    const done = element('button', bar, '', '关闭')
    done.onclick = close
    box.onclick = e => { if (e.target === box) close() }
    viewport.inert = true
  }
}

// 模拟静态书库的两种响应，交给原生 library.js 处理校验、按需加载和缓存。
// 仅匹配构建时生成的地址，不调用网络接口。其他路径一律拒绝。
if (__wxDemo) {
  const {base, catalog, template} = __wxDemo
  const books = new Map(catalog.books.map(m => [base + '/books/' + m.id + '.' + m.rev + '.json', m]))
  wx.request = options => {
    queueMicrotask(() => {
      let body
      if (options.method === 'GET') {
        const meta = books.get(options.url)
        if (options.url === base + '/catalog.json') body = catalog
        else if (meta) body = {...template, id:meta.id, title:meta.title}
      }
      if (body) options.success?.({statusCode:200, data:JSON.stringify(body)})
      else options.fail?.({errMsg:'预览仅提供演示目录与样例攻略'})
      options.complete?.()
    })
  }
}

// 仅加载内联模块，预览强制本地模式，不读取生产环境配置。
const moduleCache = Object.create(null)
const getApp = () => app
const getPages = () => [page]
function load(file) {
  if (!file.endsWith('.js')) file += '.js'
  if (moduleCache[file]) return moduleCache[file].exports
  const factory = __wxModules[file]
  if (!factory) throw Error('没有内联模块 ' + file)
  const mod = moduleCache[file] = {exports:{}}
  const require = ref => load(normalize(ref[0] === '/' ? ref : file + '/../' + ref))
  factory(mod, mod.exports, require, wx, def => { app = def }, def => { page = def }, getApp, getPages)
  return mod.exports
}
function resize() {
  device.style.setProperty('--wx-rpx', device.clientWidth / 750 + 'px')
  page?.onResize?.({size:windowInfo()})
}
function show() { app?.onShow?.({}); page?.onShow?.() }
function hide() { page?.onHide?.(); app?.onHide?.() }
function error(error) {
  console.error(error)
  overlay.replaceChildren()
  element('div', overlay, 'error', '预览未能运行\n' + (error?.message || String(error)))
}
window.addEventListener('error', e => error(e.error || e.message))
window.addEventListener('unhandledrejection', e => error(e.reason))
window.addEventListener('resize', resize)
window.addEventListener('wheel', e => {
  if (!device.contains(e.target) && !viewport.inert) viewport.scrollTop += e.deltaY
}, {passive:true})
viewport.addEventListener('scroll', () => {
  page?.onPageScroll?.({scrollTop:viewport.scrollTop})
  if (viewport.scrollTop + viewport.clientHeight + 50 >= viewport.scrollHeight) page?.onReachBottom?.()
}, {passive:true})
document.addEventListener('visibilitychange', () => document.hidden ? hide() : show())
window.addEventListener('pagehide', e => { if (!e.persisted) page?.onUnload?.() })
resize()
load('app')
app?.onLaunch?.({})
load(__wxPage)
page.setData = setData
page.data ||= {}
page.onLoad?.({})
show()
if (!scheduled) render()
requestAnimationFrame(() => page.onReady?.())
