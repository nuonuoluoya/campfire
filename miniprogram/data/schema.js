// 生成器和小程序共用同一份规则。rev 检测缓存串版或内容损坏，来源仍由 HTTPS 保证。
const themes = ['red', 'green', 'purple']
const catalogLimit = 512 * 1024
const types = ['must', 'get', 'skip']
const validId = id => typeof id === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(id)
const routeKey = /^r\d{1,7}-\d{1,7}$/
const itemKey = /^b\d{1,7}-\d{1,7}$/
const validKey = key => typeof key === 'string' && (routeKey.test(key) || itemKey.test(key))
const validStepId = id => Number.isSafeInteger(id) && id >= 0 && id < 10000000
const mapId = /^[a-z][a-z0-9_-]{0,31}$/
const mapFile = /^[a-z0-9][a-z0-9._-]{0,79}\.(?:webp|jpg|jpeg|png)$/
const label = (s, n) => typeof s === 'string' && s.trim().length > 0 && s.length <= n
const list = x => Array.isArray(x) && x.length > 0

function check(ok, field) {
  if (!ok) throw new Error('攻略数据格式有误 · ' + field)
}

function revision(data) {
  const s = JSON.stringify(data)
  let hash = 2166136261
  for (let i = 0; i < s.length; i++) hash = Math.imul(hash ^ s.charCodeAt(i), 16777619)
  return ('00000000' + (hash >>> 0).toString(16)).slice(-8)
}

function checkMeta(m) {
  check(m && validId(m.id) && label(m.title, 100) && label(m.version, 180), 'id / title / version')
  check(label(m.tag, 20) && themes.indexOf(m.theme) >= 0, 'tag / theme')
  if (m.series !== undefined) check(label(m.series, 50), 'series')
  if (m.genre !== undefined) check(label(m.genre, 30), 'genre')
  if (m.aliases !== undefined) check(Array.isArray(m.aliases) && m.aliases.length <= 10 &&
    m.aliases.every(s => typeof s === 'string' && s.trim()), 'aliases')
  if (m.coverIndex !== undefined) check(Number.isSafeInteger(m.coverIndex) && m.coverIndex >= 0 && m.coverIndex <= 99999, 'coverIndex')
  if (m.endingKey !== undefined) check(typeof m.endingKey === 'string' && routeKey.test(m.endingKey), 'endingKey')
  check(typeof m.rev === 'string' && /^[a-f0-9]{8}$/.test(m.rev), 'rev')
  ;['chapters', 'steps', 'tasks', 'total', 'groups', 'items'].forEach(key => {
    check(Number.isInteger(m[key]) && m[key] > 0 && m[key] <= 99999, key)
  })
  check(m.steps >= m.chapters && m.tasks >= m.steps && m.tasks >= m.total && m.items >= m.groups, '统计')
}

function describe(d, tag, theme, fields = {}) {
  check(d && list(d.chapters) && list(d.collections) && typeof d.scope === 'string', 'chapters / collections / scope')
  check(Array.isArray(d.sources) && d.sources.every(s => Array.isArray(s) && s.length === 3 &&
    label(s[0], 300) && label(s[1], 2000) && /^https:\/\//.test(s[1]) && typeof s[2] === 'string'), 'sources')
  const activeKeys = Object.create(null)
  const eligibleRouteKeys = Object.create(null)
  const activeStepIds = Object.create(null)
  const pendingPins = []
  let steps = 0, tasks = 0, total = 0, items = 0
  d.chapters.forEach((c, i) => {
    check(c && label(c.title, 200) && typeof c.intro === 'string' && list(c.steps), 'chapters[' + i + ']')
    c.steps.forEach(s => {
      check(s && label(s.title, 200) && typeof s.tip === 'string' && list(s.items), 'steps @ ' + c.title)
      const n = steps++
      if (s.id !== undefined) check(validStepId(s.id), 'step.id @ ' + s.title)
      const sid = s.id !== undefined ? s.id : n
      check(!activeStepIds[sid], '重复步骤编号 · ' + sid)
      activeStepIds[sid] = true
      s.items.forEach((t, idx) => {
        check(Array.isArray(t) && (t.length === 5 || t.length === 6) && types.indexOf(t[0]) >= 0 &&
          label(t[1], 100) && label(t[2], 2000) && typeof t[3] === 'string' && (t[4] === 0 || t[4] === 1) &&
          (t.length === 5 || (typeof t[5] === 'string' && routeKey.test(t[5]))),
        'items @ ' + s.title)
        const key = t.length === 6 ? t[5] : 'r' + n + '-' + idx
        check(!activeKeys[key], '重复编号 · ' + key)
        activeKeys[key] = true
        tasks++
        if (t[0] !== 'skip') {
          total++
          eligibleRouteKeys[key] = true
        }
      })
      if (s.maps !== undefined) {
        check(Array.isArray(s.maps) && s.maps.length <= 16, 'maps @ ' + s.title)
        const stepMapIds = Object.create(null)
        s.maps.forEach(m => {
          check(m && typeof m === 'object' && !Array.isArray(m), 'map @ ' + s.title)
          check(typeof m.id === 'string' && mapId.test(m.id) && !stepMapIds[m.id], 'map.id @ ' + s.title)
          stepMapIds[m.id] = true
          check(label(m.title, 100) && typeof m.file === 'string' && mapFile.test(m.file), 'map.file @ ' + m.id)
          if (m.thumb !== undefined) check(typeof m.thumb === 'string' && mapFile.test(m.thumb), 'map.thumb @ ' + m.id)
          if (m.w !== undefined) check(Number.isInteger(m.w) && m.w > 0 && m.w <= 16384, 'map.w @ ' + m.id)
          if (m.h !== undefined) check(Number.isInteger(m.h) && m.h > 0 && m.h <= 16384, 'map.h @ ' + m.id)
          if (m.note !== undefined) check(typeof m.note === 'string' && m.note.length <= 500, 'map.note @ ' + m.id)
          if (m.after !== undefined) check(Number.isInteger(m.after) && m.after >= -1 && m.after < s.items.length, 'map.after @ ' + m.id)
          if (m.afterKey !== undefined) {
            check(typeof m.afterKey === 'string' && routeKey.test(m.afterKey), 'map.afterKey @ ' + m.id)
            const stepKeys = s.items.map((t, idx) => t.length === 6 ? t[5] : 'r' + n + '-' + idx)
            check(stepKeys.includes(m.afterKey), 'map.afterKey 不属于当前步骤 · ' + m.id + ':' + m.afterKey)
          }
          if (m.pins !== undefined) {
            check(Array.isArray(m.pins) && m.pins.length <= 128, 'map.pins @ ' + m.id)
            m.pins.forEach(p => {
              check(p && typeof p === 'object' && !Array.isArray(p), 'pin @ ' + m.id)
              check(typeof p.x === 'number' && Number.isFinite(p.x) && p.x >= 0 && p.x <= 100, 'pin.x @ ' + m.id)
              check(typeof p.y === 'number' && Number.isFinite(p.y) && p.y >= 0 && p.y <= 100, 'pin.y @ ' + m.id)
              check(label(p.label, 20), 'pin.label @ ' + m.id)
              if (p.cat !== undefined) check(label(p.cat, 30), 'pin.cat @ ' + m.id)
              if (p.key !== undefined) {
                check(validKey(p.key), 'pin.key @ ' + m.id)
                pendingPins.push({ mapId: m.id, key: p.key })
              }
            })
          }
        })
      }
    })
  })
  d.collections.forEach((group, k) => {
    check(group && label(group.title, 200) && typeof group.note === 'string' && list(group.rows), 'collections[' + k + ']')
    group.rows.forEach((row, idx) => {
      check(Array.isArray(row) && (row.length === 4 || row.length === 5) && label(row[0], 300) &&
        typeof row[1] === 'string' && typeof row[2] === 'string' &&
        Number.isInteger(row[3]) && row[3] >= 0 && row[3] < d.chapters.length &&
        (row.length === 4 || (typeof row[4] === 'string' && itemKey.test(row[4]))), 'rows @ ' + group.title)
      const key = row.length === 5 ? row[4] : 'b' + k + '-' + idx
      check(!activeKeys[key], '重复编号 · ' + key)
      activeKeys[key] = true
      items++
    })
  })
  pendingPins.forEach(({ mapId: mid, key }) => {
    check(activeKeys[key], 'map pin 指向不存在的编号 · ' + mid + ':' + key)
  })
  const retiredSet = Object.create(null)
  if (d.retired !== undefined) {
    check(Array.isArray(d.retired) && d.retired.length <= 100000, 'retired')
    d.retired.forEach(key => {
      check(validKey(key) && !retiredSet[key] && !activeKeys[key], 'retired · ' + key)
      retiredSet[key] = true
    })
  }
  if (d.remap !== undefined) {
    check(d.remap && typeof d.remap === 'object' && !Array.isArray(d.remap), 'remap')
    Object.keys(d.remap).forEach(from => {
      const to = d.remap[from]
      check(validKey(from) && retiredSet[from] && !activeKeys[from], 'remap · ' + from)
      check(validKey(to) && activeKeys[to] && from[0] === to[0], 'remap -> ' + to)
    })
  }
  const retiredStepSet = Object.create(null)
  if (d.retiredSteps !== undefined) {
    check(Array.isArray(d.retiredSteps) && d.retiredSteps.length <= 100000, 'retiredSteps')
    d.retiredSteps.forEach(sid => {
      check(validStepId(sid) && !retiredStepSet[sid] && !activeStepIds[sid], 'retiredSteps · ' + sid)
      retiredStepSet[sid] = true
    })
  }
  if (d.stepRemap !== undefined) {
    check(d.stepRemap && typeof d.stepRemap === 'object' && !Array.isArray(d.stepRemap), 'stepRemap')
    Object.keys(d.stepRemap).forEach(from => {
      const sid = Number(from)
      const to = d.stepRemap[from]
      check(/^\d{1,7}$/.test(from) && String(sid) === from && retiredStepSet[sid], 'stepRemap · ' + from)
      check(validStepId(to) && activeStepIds[to], 'stepRemap -> ' + to)
    })
  }
  if (d.legacySteps !== undefined) {
    check(Number.isInteger(d.legacySteps) && d.legacySteps > steps && d.legacySteps <= 99999, 'legacySteps')
  }
  const meta = { id: d.id, title: d.title, version: d.version, tag, theme, rev: revision(d),
    chapters: d.chapters.length, steps, tasks, total, groups: d.collections.length, items }
  // 检索字段只出现在目录。调整别名无需重发正文或改变存档键。
  for (const k of ['series', 'genre', 'aliases', 'coverIndex']) if (fields[k] !== undefined) meta[k] = fields[k]
  if (fields.endingKey !== undefined) {
    check(typeof fields.endingKey === 'string' && eligibleRouteKeys[fields.endingKey], 'endingKey')
    meta.endingKey = fields.endingKey
  }
  checkMeta(meta)
  return meta
}

function checkCatalog(catalog, local) {
  check(catalog && catalog.format === 1 && Array.isArray(catalog.books) &&
    catalog.rev === revision(catalog.books), 'catalog')
  const ids = Object.create(null)
  local.forEach(m => { ids[m.id] = true })
  catalog.books.forEach(m => {
    checkMeta(m)
    check(!ids[m.id], 'id 重复 · ' + m.id)
    ids[m.id] = true
  })
  return catalog.books
}

module.exports = { validId, routeKey, itemKey, validKey, validStepId, mapId, mapFile, revision, describe, checkCatalog, catalogLimit }
