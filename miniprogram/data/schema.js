// 生成器和小程序共用同一份规则。rev 检测缓存串版或内容损坏，来源仍由 HTTPS 保证。
const themes = ['red', 'green', 'purple']
const catalogLimit = 512 * 1024
const types = ['must', 'get', 'skip']
const validId = id => typeof id === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(id)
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
  let steps = 0, tasks = 0, total = 0, items = 0
  d.chapters.forEach((c, i) => {
    check(c && label(c.title, 200) && typeof c.intro === 'string' && list(c.steps), 'chapters[' + i + ']')
    c.steps.forEach(s => {
      check(s && label(s.title, 200) && typeof s.tip === 'string' && list(s.items), 'steps @ ' + c.title)
      steps++
      s.items.forEach(t => {
        check(Array.isArray(t) && t.length === 5 && types.indexOf(t[0]) >= 0 &&
          label(t[1], 100) && label(t[2], 2000) && typeof t[3] === 'string' && (t[4] === 0 || t[4] === 1),
        'items @ ' + s.title)
        tasks++
        if (t[0] !== 'skip') total++
      })
    })
  })
  d.collections.forEach((group, k) => {
    check(group && label(group.title, 200) && typeof group.note === 'string' && list(group.rows), 'collections[' + k + ']')
    group.rows.forEach(row => {
      check(Array.isArray(row) && row.length === 4 && label(row[0], 300) &&
        typeof row[1] === 'string' && typeof row[2] === 'string' &&
        Number.isInteger(row[3]) && row[3] >= 0 && row[3] < d.chapters.length, 'rows @ ' + group.title)
      items++
    })
  })
  const meta = { id: d.id, title: d.title, version: d.version, tag, theme, rev: revision(d),
    chapters: d.chapters.length, steps, tasks, total, groups: d.collections.length, items }
  // 检索字段只出现在目录。调整别名无需重发正文或改变存档键。
  for (const k of ['series', 'genre', 'aliases']) if (fields[k] !== undefined) meta[k] = fields[k]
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

module.exports = { validId, revision, describe, checkCatalog, catalogLimit }
