'use strict'

// 仅在开发机运行。源 HTML 不执行，仅读取嵌入的 JSON。
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const schema = require('../miniprogram/data/schema')
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')

function extract(html) {
  const marker = 'const {D,books}='
  const start = html.indexOf(marker)
  if (start < 0) throw new Error('找不到原始 HTML 中的 D / books 数据')
  const raw = html.slice(start + marker.length)
  const end = raw.search(/;\r?\n/)
  if (end < 0) throw new Error('原始 HTML 中的 JSON 不完整')
  return JSON.parse(raw.slice(0, end))
}

function compareKeys(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function packInts(nums) {
  const sorted = [...new Set(nums)].sort((a, b) => a - b)
  if (!sorted.length) return []
  const ranges = []
  let start = sorted[0], end = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1) {
      end = sorted[i]
    } else {
      ranges.push(start === end ? String(start) : start + '-' + end)
      start = end = sorted[i]
    }
  }
  ranges.push(start === end ? String(start) : start + '-' + end)
  return ranges
}

function unpackInts(packed) {
  const set = new Set()
  for (const part of packed || []) {
    const dash = part.indexOf('-')
    if (dash < 0) {
      set.add(Number(part))
    } else {
      const start = Number(part.slice(0, dash))
      const end = Number(part.slice(dash + 1))
      for (let n = start; n <= end; n++) set.add(n)
    }
  }
  return set
}

function packKeys(keys) {
  const groups = new Map()
  const literal = []
  for (const key of keys) {
    const m = /^([rb]\d+)-(\d+)$/.exec(key)
    if (!m || String(Number(m[2])) !== m[2]) {
      literal.push(key)
      continue
    }
    if (!groups.has(m[1])) groups.set(m[1], [])
    groups.get(m[1]).push(Number(m[2]))
  }
  const out = []
  for (const prefix of [...groups.keys()].sort(compareKeys)) {
    out.push(prefix + ':' + packInts(groups.get(prefix)).join(','))
  }
  return out.concat([...new Set(literal)].sort(compareKeys))
}

function unpackKeys(packed) {
  const set = new Set()
  for (const entry of packed || []) {
    const colon = entry.indexOf(':')
    if (colon < 0) {
      set.add(entry)
      continue
    }
    const prefix = entry.slice(0, colon)
    for (const num of unpackInts(entry.slice(colon + 1).split(','))) {
      set.add(prefix + '-' + num)
    }
  }
  return set
}

function expandLegacyLock(old) {
  const keys = new Set()
  const steps = new Set()
  let step = 0
  for (const lengths of old.chapters) {
    for (const count of lengths) {
      steps.add(step)
      for (let i = 0; i < count; i++) keys.add('r' + step + '-' + i)
      step++
    }
  }
  old.groups.forEach((count, k) => {
    for (let i = 0; i < count; i++) keys.add('b' + k + '-' + i)
  })
  return { steps, retiredSteps: new Set(), keys, retired: new Set(), maxSteps: step }
}

function readLockState(d, old) {
  if (!old) return { steps: new Set(), retiredSteps: new Set(), keys: new Set(), retired: new Set(), maxSteps: 0 }
  if (old.version === 2) {
    const hasSteps = Array.isArray(old.steps)
    const payload = hasSteps
      ? [2, old.steps, old.retiredSteps || [], old.issued || [], old.retired || [], old.maxSteps || 0]
      : [2, old.issued || [], old.retired || [], old.maxSteps || 0]
    const expected = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
    if (!old.hash || old.hash !== expected) throw new Error('稳定编号锁摘要不匹配 · ' + d.id)
    const maxSteps = old.maxSteps || 0
    const steps = hasSteps ? unpackInts(old.steps) : new Set(Array.from({ length: maxSteps }, (_, i) => i))
    return {
      steps,
      retiredSteps: new Set(old.retiredSteps || []),
      keys: unpackKeys(old.issued),
      retired: new Set(old.retired || []),
      maxSteps
    }
  }
  if (!old.hash || !Array.isArray(old.chapters) || !Array.isArray(old.groups)) {
    throw new Error('存档位置锁缺少摘要 · ' + d.id)
  }
  return expandLegacyLock(old)
}

function inspectKeys(d) {
  let explicit = 0, missing = 0, explicitSteps = 0, missingSteps = 0, steps = 0
  const active = new Set()
  const activeSteps = new Set()
  for (const c of d.chapters) {
    for (const s of c.steps) {
      steps++
      if (Number.isSafeInteger(s.id) && s.id >= 0) {
        explicitSteps++
        if (activeSteps.has(s.id)) throw new Error(d.id + ' 存在重复步骤编号 · ' + s.id)
        activeSteps.add(s.id)
      } else {
        missingSteps++
      }
      for (const t of s.items) {
        if (t.length === 6 && typeof t[5] === 'string') {
          explicit++
          if (active.has(t[5])) throw new Error(d.id + ' 存在重复编号 · ' + t[5])
          active.add(t[5])
        } else {
          missing++
        }
      }
    }
  }
  for (const g of d.collections) {
    for (const row of g.rows) {
      if (row.length === 5 && typeof row[4] === 'string') {
        explicit++
        if (active.has(row[4])) throw new Error(d.id + ' 存在重复编号 · ' + row[4])
        active.add(row[4])
      } else {
        missing++
      }
    }
  }
  return { explicit, missing, explicitSteps, missingSteps, steps, active, activeSteps }
}

function migrateMapAnchors(d) {
  let count = 0
  for (const c of d.chapters || []) {
    for (const s of c.steps || []) {
      for (const m of s.maps || []) {
        if (typeof m.afterKey === 'string' && m.afterKey) {
          if (m.after !== undefined) {
            delete m.after
            count++
          }
          continue
        }
        if (Number.isInteger(m.after) && m.after >= 0 && s.items && s.items[m.after] &&
          s.items[m.after].length === 6 && typeof s.items[m.after][5] === 'string') {
          m.afterKey = s.items[m.after][5]
          delete m.after
          count++
        }
      }
    }
  }
  return count
}

function hasLegacyMapAfter(d) {
  for (const c of d.chapters || []) {
    for (const s of c.steps || []) {
      for (const m of s.maps || []) {
        if (Number.isInteger(m.after) && m.after >= 0) return true
      }
    }
  }
  return false
}

// 为缺少显式稳定编号的步骤与条目自动分配从未使用过的编号，并把地图下标定位 after 迁移为稳定锚点 afterKey。
// 首次迁移固化原有顺序编号（步骤 0..N-1，条目 r{步}-{号} / b{组}-{号}），零破坏老存档。
function assignIds(d, old) {
  const { explicit, missing, explicitSteps, missingSteps } = inspectKeys(d)
  const legacyAfter = hasLegacyMapAfter(d)
  if (missing === 0 && missingSteps === 0 && !legacyAfter) {
    return { changed: false, assigned: [], assignedSteps: [], migratedMaps: 0 }
  }
  const assigned = []
  const assignedSteps = []
  const isV1Migration = explicit === 0 && explicitSteps === 0 && (!old || old.version !== 2)
  if (isV1Migration && old) lockPositions(d, old)

  const prev = readLockState(d, old)
  const retiredSteps = new Set([...prev.retiredSteps, ...(d.retiredSteps || [])])
  const usedSteps = new Set([...prev.steps, ...retiredSteps])
  for (const c of d.chapters) {
    for (const s of c.steps) {
      if (Number.isSafeInteger(s.id) && s.id >= 0) usedSteps.add(s.id)
    }
  }

  let stepIdx = 0
  let nextStepId = usedSteps.size ? Math.max(...usedSteps) + 1 : 0
  for (const c of d.chapters) {
    c.steps = c.steps.map(s => {
      const n = stepIdx++
      if (Number.isSafeInteger(s.id) && s.id >= 0) return s
      let id
      if (explicitSteps === 0 && (!old || !Array.isArray(old.steps))) {
        id = n
        if (retiredSteps.has(id)) throw new Error(d.id + ' 迁移步骤编号与 retiredSteps 冲突 · ' + id)
      } else {
        while (usedSteps.has(nextStepId)) nextStepId++
        id = nextStepId++
      }
      usedSteps.add(id)
      assignedSteps.push(id)
      const { id: _ignored, ...rest } = s
      return { id, ...rest }
    })
  }

  if (missing > 0) {
    const retired = new Set([...prev.retired, ...(d.retired || [])])
    if (explicit === 0 && (!old || old.version !== 2)) {
      let n = 0
      for (const c of d.chapters) {
        for (const s of c.steps) {
          const stepNo = n++
          s.items.forEach((t, i) => {
            const key = 'r' + stepNo + '-' + i
            if (retired.has(key)) throw new Error(d.id + ' 迁移编号与 retired 冲突 · ' + key)
            t.push(key)
            assigned.push(key)
          })
        }
      }
      d.collections.forEach((g, k) => {
        g.rows.forEach((row, i) => {
          const key = 'b' + k + '-' + i
          if (retired.has(key)) throw new Error(d.id + ' 迁移编号与 retired 冲突 · ' + key)
          row.push(key)
          assigned.push(key)
        })
      })
    } else {
      const used = new Set([...prev.keys, ...retired])
      for (const c of d.chapters) {
        for (const s of c.steps) {
          for (const t of s.items) {
            if (t.length === 6 && typeof t[5] === 'string') used.add(t[5])
          }
        }
      }
      for (const g of d.collections) {
        for (const row of g.rows) {
          if (row.length === 5 && typeof row[4] === 'string') used.add(row[4])
        }
      }
      function allocate(prefix, preferred) {
        let candidate = prefix + '-' + preferred
        if (!used.has(candidate)) {
          used.add(candidate)
          return candidate
        }
        let seq = 0
        while (used.has(prefix + '-' + seq)) seq++
        candidate = prefix + '-' + seq
        used.add(candidate)
        return candidate
      }
      for (const c of d.chapters) {
        for (const s of c.steps) {
          s.items.forEach((t, i) => {
            if (t.length === 5) {
              const key = allocate('r' + s.id, i)
              t.push(key)
              assigned.push(key)
            }
          })
        }
      }
      d.collections.forEach((g, k) => {
        g.rows.forEach((row, i) => {
          if (row.length === 4) {
            const key = allocate('b' + k, i)
            row.push(key)
            assigned.push(key)
          }
        })
      })
    }
  }
  const migratedMaps = migrateMapAnchors(d)
  return {
    changed: assigned.length > 0 || assignedSteps.length > 0 || migratedMaps > 0,
    assigned,
    assignedSteps,
    migratedMaps
  }
}

// 兼容两代存档锁：
// - v1（未显式编号的旧稿件）：按位置顺序校验前缀，仅允许原地改文案或末尾追加。
// - v2（全部步骤与条目带显式稳定编号）：允许自由重排、跨步移动、中间插入步骤与条目，仅保护编号不误删、不复用。
function lockPositions(d, old) {
  const { explicit, missing, explicitSteps, missingSteps, steps, active, activeSteps } = inspectKeys(d)
  const hasAnyExplicit = explicit > 0 || explicitSteps > 0
  if (hasAnyExplicit && (missing > 0 || missingSteps > 0)) {
    throw new Error(d.id + ' 存在未分配稳定编号的新步骤或新条目，请先运行 node scripts/content.js 自动分配编号。')
  }
  if (!hasAnyExplicit) {
    if (old && old.version === 2) {
      throw new Error(d.id + ' 已升级为稳定编号模式，不能退回无编号稿件。')
    }
    const shape = {
      chapters: d.chapters.map(c => c.steps.map(s => s.items.length)),
      groups: d.collections.map(g => g.rows.length)
    }
    function digest(layout) {
      const invalid = () => { throw new Error(d.id + ' 的旧条目被修改或移动，请核对原有存档键或改用新 id。') }
      const chapters = layout.chapters.map((lengths, i) => {
        const c = d.chapters[i]
        if (!c || c.steps.length < lengths.length ||
          (i < layout.chapters.length - 1 && c.steps.length !== lengths.length)) invalid()
        return [c.title, lengths.map((n, j) => {
          const s = c.steps[j]
          return [s.title, s.items.slice(0, n).map(t => t.slice(0, 3))]
        })]
      })
      const groups = layout.groups.map((n, k) => {
        const g = d.collections[k]
        if (!g) invalid()
        return [g.title, g.rows.slice(0, n).map(r => [r[0], r[1], r[3]])]
      })
      const hash = createHash('sha256').update(JSON.stringify([chapters, groups])).digest('hex')
      if (layout.hash && layout.hash !== hash) invalid()
      return hash
    }
    if (old) {
      if (!old.hash) throw new Error('存档位置锁缺少摘要 · ' + d.id)
      digest(old)
    }
    return { ...shape, hash: digest(shape) }
  }

  const prev = readLockState(d, old)
  const retired = new Set(d.retired || [])
  const retiredSteps = new Set(d.retiredSteps || [])
  for (const key of retired) {
    if (active.has(key)) throw new Error(d.id + ' 的已废弃编号不能继续出现在正文中 · ' + key)
  }
  for (const key of prev.retired) {
    if (active.has(key)) throw new Error(d.id + ' 的已废弃编号不可复用 · ' + key)
    if (!retired.has(key)) throw new Error(d.id + ' 的 retired 缺少历史废弃编号 · ' + key)
  }
  const missingOld = []
  for (const key of prev.keys) {
    if (!active.has(key) && !retired.has(key)) missingOld.push(key)
  }
  if (missingOld.length) {
    throw new Error(d.id + ' 移除了历史编号，如确认删除请加入 D.retired · ' + missingOld.slice(0, 8).join(', '))
  }
  for (const sid of retiredSteps) {
    if (activeSteps.has(sid)) throw new Error(d.id + ' 的已废弃步骤编号不能继续出现在正文中 · ' + sid)
  }
  for (const sid of prev.retiredSteps) {
    if (activeSteps.has(sid)) throw new Error(d.id + ' 的已废弃步骤编号不可复用 · ' + sid)
    if (!retiredSteps.has(sid)) throw new Error(d.id + ' 的 retiredSteps 缺少历史废弃步骤 · ' + sid)
  }
  const missingOldSteps = []
  for (const sid of prev.steps) {
    if (!activeSteps.has(sid) && !retiredSteps.has(sid)) missingOldSteps.push(sid)
  }
  if (missingOldSteps.length) {
    throw new Error(d.id + ' 移除了历史步骤编号，如确认删除请加入 D.retiredSteps · ' + missingOldSteps.slice(0, 8).join(', '))
  }
  const maxSteps = Math.max(steps, prev.maxSteps)
  if (steps < prev.maxSteps && !retiredSteps.size && (!Number.isInteger(d.legacySteps) || d.legacySteps < prev.maxSteps)) {
    throw new Error(d.id + ' 步骤数少于历史版本，请记录 D.retiredSteps 或设置 D.legacySteps >= ' + prev.maxSteps)
  }
  const allSteps = new Set([...prev.steps, ...activeSteps, ...retiredSteps])
  const stepRanges = packInts(allSteps)
  const retiredStepList = [...retiredSteps].sort((a, b) => a - b)
  const allIssued = new Set([...prev.keys, ...active, ...retired])
  const issued = packKeys(allIssued)
  const retiredList = [...retired].sort(compareKeys)
  const hash = createHash('sha256')
    .update(JSON.stringify([2, stepRanges, retiredStepList, issued, retiredList, maxSteps]))
    .digest('hex')
  return { version: 2, steps: stepRanges, retiredSteps: retiredStepList, issued, retired: retiredList, maxSteps, hash }
}

function collectMapFiles(d) {
  const files = new Set()
  for (const ch of d.chapters || []) {
    for (const st of ch.steps || []) {
      for (const m of st.maps || []) {
        if (m.file) files.add(m.file)
        if (m.thumb) files.add(m.thumb)
      }
    }
  }
  return [...files].sort(compareKeys)
}

const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function parsePng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return null
  let pos = 8, width = 0, height = 0, hasIdat = false, sawIend = false
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos)
    const end = pos + 12 + len
    if (end > buf.length) return null
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii')
    const expectedCrc = buf.readUInt32BE(pos + 8 + len)
    if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== expectedCrc) return null
    if (pos === 8) {
      if (type !== 'IHDR' || len !== 13) return null
      width = buf.readUInt32BE(pos + 8)
      height = buf.readUInt32BE(pos + 12)
    } else if (type === 'IDAT') {
      hasIdat = true
    } else if (type === 'IEND') {
      if (len !== 0 || end !== buf.length) return null
      sawIend = true
      break
    }
    pos = end
  }
  if (!sawIend || !hasIdat || width < 1 || height < 1 || width > 16384 || height > 16384) return null
  return { format: 'png', width, height }
}

function parseWebp(buf) {
  if (buf.length < 20 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') return null
  const riffSize = buf.readUInt32LE(4)
  const end = 8 + riffSize
  if (riffSize < 12 || end > buf.length || end < buf.length - 1) return null
  let pos = 12, width = 0, height = 0
  while (pos < end) {
    if (pos + 8 > end) return null
    const fourcc = buf.subarray(pos, pos + 4).toString('ascii')
    const size = buf.readUInt32LE(pos + 4)
    const dataStart = pos + 8
    const dataEnd = dataStart + size
    if (dataEnd > end) return null
    if (fourcc === 'VP8 ' && size >= 10) {
      if ((buf[dataStart] & 1) !== 0) return null
      if (buf[dataStart + 3] !== 0x9d || buf[dataStart + 4] !== 0x01 || buf[dataStart + 5] !== 0x2a) return null
      width = buf.readUInt16LE(dataStart + 6) & 0x3fff
      height = buf.readUInt16LE(dataStart + 8) & 0x3fff
    } else if (fourcc === 'VP8L' && size >= 5) {
      if (buf[dataStart] !== 0x2f) return null
      const bits = buf.readUInt32LE(dataStart + 1)
      width = (bits & 0x3fff) + 1
      height = ((bits >>> 14) & 0x3fff) + 1
    } else if (fourcc === 'VP8X' && size >= 10) {
      width = 1 + (buf[dataStart + 4] | (buf[dataStart + 5] << 8) | (buf[dataStart + 6] << 16))
      height = 1 + (buf[dataStart + 7] | (buf[dataStart + 8] << 8) | (buf[dataStart + 9] << 16))
    }
    pos = dataEnd + (size & 1)
  }
  if (pos !== end || width < 1 || height < 1 || width > 16384 || height > 16384) return null
  return { format: 'webp', width, height }
}

function parseJpeg(buf) {
  if (buf.length < 32 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) return null
  let pos = 2, width = 0, height = 0, hasSos = false, sawEoi = false
  const isSof = m => (m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)
  while (pos < buf.length) {
    if (buf[pos] !== 0xff) return null
    while (pos < buf.length && buf[pos] === 0xff) pos++
    if (pos >= buf.length) return null
    const m = buf[pos++]
    if (m === 0xd9) { sawEoi = true; break }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xd8) continue
    if (pos + 2 > buf.length) return null
    const len = buf.readUInt16BE(pos)
    if (len < 2 || pos + len > buf.length) return null
    if (isSof(m)) {
      if (len < 8) return null
      height = buf.readUInt16BE(pos + 3)
      width = buf.readUInt16BE(pos + 5)
      const comp = buf[pos + 7]
      if (![1, 3, 4].includes(comp)) return null
    }
    pos += len
    if (m === 0xda) {
      if (!width || !height) return null
      hasSos = true
      let foundNext = false
      while (pos < buf.length - 1) {
        if (buf[pos] === 0xff) {
          let next = pos + 1
          while (next < buf.length && buf[next] === 0xff) next++
          if (next >= buf.length) return null
          const code = buf[next]
          if (code === 0x00 || (code >= 0xd0 && code <= 0xd7)) { pos = next + 1; continue }
          pos = next - 1
          foundNext = true
          break
        }
        pos++
      }
      if (!foundNext) return null
    }
  }
  if (!sawEoi || !hasSos || pos !== buf.length || width < 1 || height < 1 || width > 16384 || height > 16384) return null
  return { format: 'jpeg', width, height }
}

function validateMapImage(buf, label) {
  if (!Buffer.isBuffer(buf) || buf.length < 32 || buf.length > 4 * 1024 * 1024) {
    throw new Error('地图图片体积无效（须在 32 B ~ 4 MiB） · ' + label)
  }
  const parsed = parsePng(buf) || parseWebp(buf) || parseJpeg(buf)
  if (!parsed) {
    throw new Error('地图图片已损坏或不是完整的 WebP/JPEG/PNG 文件 · ' + label)
  }
  return parsed
}

const mapHashRe = /^([a-z0-9][a-z0-9._-]*)\.([a-f0-9]{8})\.(webp|jpg|jpeg|png)$/

function mapHash(buf) {
  return createHash('sha256').update(buf).digest('hex').slice(0, 8)
}

function hashedMapName(name, hash) {
  const m = /^([a-z0-9][a-z0-9._-]*?)(?:\.[a-f0-9]{8})?\.(webp|jpg|jpeg|png)$/.exec(name)
  if (!m) throw new Error('无效地图文件名 · ' + name)
  const out = m[1] + '.' + hash + '.' + m[2]
  if (!schema.mapFile.test(out)) throw new Error('带哈希的地图文件名超长或非法 · ' + out)
  return out
}

function verifyMapHash(name, buf, label) {
  const m = mapHashRe.exec(name)
  const expected = mapHash(buf)
  if (!m || m[2] !== expected) {
    throw new Error('地图文件名哈希与内容不符（须含 8 位内容摘要 .' + expected + '），请运行 node scripts/content.js 更新引用 · ' + (label || name))
  }
  return expected
}

function checkUnreferencedMaps(extra, id, referencedFiles) {
  const dir = path.join(extra, 'maps', id)
  if (!fs.existsSync(dir)) return
  const kept = new Set(referencedFiles)
  const orphans = fs.readdirSync(dir)
    .filter(name => !name.startsWith('.') && fs.statSync(path.join(dir, name)).isFile() && !kept.has(name))
    .sort(compareKeys)
  if (orphans.length) {
    throw new Error('存在未被攻略引用的残留地图文件 · ' + id + '/' + orphans[0] +
      '（如要修订地图，请直接覆盖已引用的哈希文件或删除冗余原图）')
  }
}

function fingerprintMaps(extra, ids, options = {}) {
  const renamed = []
  for (const id of ids) {
    const file = path.join(extra, id + '.json')
    if (!fs.existsSync(file)) continue
    const rec = JSON.parse(read(file))
    let changed = false
    const oldNames = new Set()
    for (const ch of rec.D.chapters || []) {
      for (const st of ch.steps || []) {
        for (const m of st.maps || []) {
          for (const field of ['file', 'thumb']) {
            const name = m[field]
            if (!name) continue
            if (!schema.mapFile.test(name)) throw new Error('无效地图文件名 · ' + id + '/' + name)
            const src = path.join(extra, 'maps', id, name)
            if (!fs.existsSync(src)) throw new Error('缺少攻略引用的地图文件 · ' + id + '/' + name)
            const buf = fs.readFileSync(src)
            validateMapImage(buf, id + '/' + name)
            const expected = hashedMapName(name, mapHash(buf))
            if (name === expected) continue
            if (options.check) {
              throw new Error('地图文件名哈希与内容不符，请运行 node scripts/content.js' +
                (options.private ? ' --private' : '') + ' 更新引用 · ' + id + '/' + name + ' -> ' + expected)
            }
            const target = path.join(extra, 'maps', id, expected)
            if (!fs.existsSync(target) || !fs.readFileSync(target).equals(buf)) {
              fs.writeFileSync(target, buf)
            }
            m[field] = expected
            oldNames.add(name)
            changed = true
            renamed.push({ id, from: name, to: expected })
          }
        }
      }
    }
    if (changed) {
      fs.writeFileSync(file, JSON.stringify(rec, null, 2) + '\n', 'utf8')
      const activeFiles = new Set(collectMapFiles(rec.D))
      for (const oldName of oldNames) {
        if (activeFiles.has(oldName)) continue
        const stale = path.join(extra, 'maps', id, oldName)
        if (fs.existsSync(stale)) fs.unlinkSync(stale)
      }
    }
  }
  return renamed
}

function syncMapAssets(extra, ids, prefix, root, checkOnly) {
  const copied = []
  for (const id of ids) {
    const file = path.join(extra, id + '.json')
    if (!fs.existsSync(file)) continue
    const rec = JSON.parse(read(file))
    const mapFiles = collectMapFiles(rec.D)
    checkUnreferencedMaps(extra, id, mapFiles)
    for (const name of mapFiles) {
      const src = path.join(extra, 'maps', id, name)
      if (!fs.existsSync(src)) throw new Error('缺少攻略引用的地图文件 · ' + id + '/' + name)
      const buf = fs.readFileSync(src)
      validateMapImage(buf, id + '/' + name)
      verifyMapHash(name, buf, id + '/' + name)
      const dest = path.join(root, prefix, 'maps', id, name)
      const same = fs.existsSync(dest) && fs.readFileSync(dest).equals(buf)
      if (!same) {
        if (checkOnly) throw new Error('地图产物缺失或未更新 · ' + prefix + 'maps/' + id + '/' + name)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, buf)
      }
      copied.push(id + '/' + name)
    }
  }
  return copied
}

// 剥离 v2 专有字段，用于向未升级的旧版客户端生成 5/4 列只读兼容包。
function stripV2(d) {
  return {
    id: d.id,
    title: d.title,
    version: d.version,
    scope: d.scope,
    sources: d.sources,
    chapters: d.chapters.map(c => ({
      title: c.title,
      intro: c.intro,
      steps: c.steps.map(s => ({
        title: s.title,
        tip: s.tip,
        items: s.items.map(t => t.slice(0, 5))
      }))
    })),
    collections: d.collections.map(g => ({
      title: g.title,
      note: g.note,
      rows: g.rows.map(r => r.slice(0, 4))
    }))
  }
}

function makeIndex(ids, books) {
  return ['// 公开书目白名单。下方目录由 scripts/content.js 生成，正文按需下载。',
    'exports.publicIds = [' + ids.map(id => "'" + id + "'").join(', ') + ']',
    'exports.books = ' + JSON.stringify(books.map(({ endingKey, ...meta }) => meta), null, 2),
    'exports.read = function () { return null }', ''].join('\n')
}

function publicIds(root) {
  const ids = require(path.resolve(root, 'miniprogram/data/index.js')).publicIds
  if (!Array.isArray(ids) || !ids.every(schema.validId)) throw new Error('缺少有效的公开书目白名单')
  return ids
}

const isBookFile = name => name.endsWith('.json') && name !== 'private-art.json' && !name.startsWith('_')

function* records(dir, ids) {
  const files = ids ? ids.map(id => id + '.json') : fs.readdirSync(dir).filter(isBookFile).sort()
  for (const file of files) yield [file, JSON.parse(read(path.join(dir, file)))]
}

function publicRecords(root) {
  return records(path.join(root, 'content'), publicIds(root))
}

function privateRecords(root) {
  const dir = path.join(root, 'content')
  if (!fs.existsSync(dir)) return []
  const pub = new Set(publicIds(root))
  const files = fs.readdirSync(dir)
    .filter(name => isBookFile(name) && !pub.has(name.slice(0, -5)))
    .sort()
  return files.map(file => [file, JSON.parse(read(path.join(dir, file)))])
}

function allRecords(root) {
  const dir = path.join(root, 'content')
  if (!fs.existsSync(dir)) return []
  const pub = publicIds(root)
  const pubSet = new Set(pub)
  const extras = fs.readdirSync(dir)
    .filter(name => isBookFile(name) && !pubSet.has(name.slice(0, -5)))
    .sort()
    .map(name => name.slice(0, -5))
  return Array.from(records(dir, pub.concat(extras)))
}

function compileExtra(files, local, locks, output, previous = [], prefix = 'static/', catalogExtras = {}) {
  const byId = new Map(previous.map(m => [m.id, m]))
  const changed = new Set()
  for (const [file, record] of files) {
    const { D, tag, theme } = record
    const meta = schema.describe(D, tag, theme || 'green', record)
    if (file !== D.id + '.json') throw new Error('文件名与 id 不一致 · ' + file)
    if (changed.has(D.id)) throw new Error('id 重复 · ' + D.id)
    changed.add(D.id)
    const body = JSON.stringify(D)
    if (Buffer.byteLength(body) > 2 * 1024 * 1024) throw new Error('单册 JSON 超出 2 MiB · ' + file)
    locks[D.id] = lockPositions(D, locks[D.id])
    output.set(prefix + 'books/' + D.id + '.' + meta.rev + '.json', body)
    byId.set(D.id, meta)
  }
  const books = Array.from(byId.values()).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const catalog = { format: 1, rev: schema.revision(books), books }
  if (catalogExtras && catalogExtras.art !== undefined) catalog.art = catalogExtras.art
  schema.checkCatalog(catalog, local)
  const manifest = JSON.stringify(catalog)
  const bytes = Buffer.byteLength(manifest)
  if (bytes > schema.catalogLimit) throw new Error('目录超出 512 KiB，实际 ' + bytes + ' 字节。请精简版本说明和检索别名。')
  output.set(prefix + 'catalog.json', manifest)
  return books
}

// 单册更新保留其他册的已发布版本。公开书库按白名单过滤；私有书库保留既有全部书目与封面 art，禁止静默减册。
function compileRemote(extra, manifest, id, local, locks, output, ids, prefix = 'static/', options = {}) {
  const prevRaw = fs.existsSync(manifest) ? JSON.parse(read(manifest)) : null
  const prevBooks = prevRaw ? schema.checkCatalog(prevRaw, local) : []
  const extras = {}
  const artPath = path.join(extra, 'private-art.json')
  if (options.private) {
    if (fs.existsSync(artPath)) extras.art = JSON.parse(read(artPath))
    else if (prevRaw && prevRaw.art !== undefined) extras.art = prevRaw.art
  }
  let books
  if (id !== undefined) {
    if (!schema.validId(id)) throw new Error('请指定有效的 --book 游戏 id')
    if (ids && !ids.includes(id)) throw new Error('未列入目标书目列表 · ' + id)
    const name = id + '.json'
    const file = path.join(extra, name)
    if (!fs.existsSync(file)) throw new Error('缺少源文件 · ' + file)
    if (prevRaw) {
      const kept = options.private ? prevBooks : prevBooks.filter(m => !ids || ids.includes(m.id))
      books = compileExtra([[name, JSON.parse(read(file))]], local, locks, output, kept, prefix, extras)
    } else {
      books = compileExtra(records(extra, ids), local, locks, output, [], prefix, extras)
    }
  } else {
    if (!fs.existsSync(extra)) {
      if (ids || fs.existsSync(manifest)) throw new Error('找不到 content 目录，保留现有静态书库。')
      return []
    }
    books = compileExtra(records(extra, ids), local, locks, output, [], prefix, extras)
  }
  if (prevRaw && !options.allowRemove && books.length < prevBooks.length) {
    throw new Error('禁止未经批准减少书册数量：原目录 ' + prevBooks.length + ' 册，本次仅 ' + books.length +
      ' 册。如确需下架请加 --allow-remove。')
  }
  if (prevRaw && prevRaw.art !== undefined && !options.allowDropArt && extras.art === undefined) {
    throw new Error('禁止未经批准丢失封面 art 数据，请保留 content/private-art.json。')
  }
  return books
}

function prepareSources(extra, ids, locks, options) {
  if (!fs.existsSync(extra)) return []
  const updated = []
  for (const id of ids) {
    const file = path.join(extra, id + '.json')
    if (!fs.existsSync(file)) continue
    const record = JSON.parse(read(file))
    const { explicit, missing, explicitSteps, missingSteps } = inspectKeys(record.D)
    const totalMissing = missing + missingSteps
    const legacyAfter = hasLegacyMapAfter(record.D)
    const shouldAssign = options.assignIds || explicit > 0 || explicitSteps > 0 || (locks[id] && locks[id].version === 2)
    if (!shouldAssign || (totalMissing === 0 && !legacyAfter)) continue
    if (options.check) {
      throw new Error(id + (totalMissing > 0
        ? ' 存在 ' + totalMissing + ' 处未分配稳定编号的新步骤或新条目'
        : ' 存在仍使用下标 after 的地图引用') + '，请先运行 node scripts/content.js' +
        (options.private ? ' --private' : '') + ' 自动更新。')
    }
    const res = assignIds(record.D, locks[id])
    if (res.changed) {
      fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n', 'utf8')
      const entry = { id, count: res.assigned.length, steps: res.assignedSteps.length }
      if (res.migratedMaps > 0) entry.maps = res.migratedMaps
      updated.push(entry)
    }
  }
  return updated
}

function build(options = {}) {
  const root = options.root || path.resolve(__dirname, '..')
  const extra = path.join(root, 'content')
  const lockPath = path.join(root, 'content.lock.json')
  const locks = Object.assign(Object.create(null), fs.existsSync(lockPath) ? JSON.parse(read(lockPath)) : {})
  const output = new Map()
  const pubIds = publicIds(root)
  const privIds = options.private ? privateRecords(root).map(([, r]) => r.D.id) : []
  const ids = options.private ? privIds : pubIds
  const prefix = options.private ? 'static/private/' : 'static/'
  const manifestPath = path.join(root, prefix + 'catalog.json')
  const targetIds = options.book !== undefined ? [options.book] : ids
  const scopedIds = targetIds.filter(id => ids.includes(id))
  const assigned = prepareSources(extra, scopedIds, locks, options)
  const renamedMaps = fingerprintMaps(extra, scopedIds, options)
  if (options.private && !ids.length) {
    return { local: [], remote: [], bytes: 0, catalogBytes: 0, assigned, renamedMaps }
  }
  const local = []
  const remote = compileRemote(extra, manifestPath, options.book, local, locks, output, ids, prefix, options)
  const maps = syncMapAssets(extra, scopedIds, prefix, root, options.check)
  if (options.compatV1) {
    const v1Prefix = options.private ? 'static/private/v1/' : 'static/v1/'
    const v1Files = Array.from(records(extra, targetIds.filter(id => ids.includes(id))))
      .map(([name, rec]) => [name, { ...rec, D: stripV2(rec.D) }])
    compileExtra(v1Files, [], Object.create(null), output, [], v1Prefix)
  }
  if (!options.private && !options.remote && options.book === undefined) {
    output.set('miniprogram/data/index.js', makeIndex(ids, remote))
  }
  output.set('content.lock.json', JSON.stringify(locks, null, 2) + '\n')
  for (const [name, body] of output) {
    const dest = path.join(root, name)
    if (fs.existsSync(dest) && read(dest).replace(/\r\n/g, '\n') === body) continue
    if (options.check) throw new Error('产物缺失或未更新 · ' + name)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, body, 'utf8')
  }
  const bytes = [...output].reduce((n, [p, s]) => n + (p.startsWith('miniprogram/') ? Buffer.byteLength(s) : 0), 0)
  return { local, remote, bytes, catalogBytes: Buffer.byteLength(output.get(prefix + 'catalog.json') || ''), assigned, renamedMaps, maps }
}

function simulate(count) {
  const files = Array.from(publicRecords(path.resolve(__dirname, '..')))
  const sample = JSON.parse(read(path.join(__dirname, '../docs/示例攻略.json')))
  if (!Number.isInteger(count) || count < files.length || count > 10000) {
    throw new Error('--simulate 指定书库总册数，范围 ' + files.length + ' 至 10000')
  }
  for (let n = files.length + 1; n <= count; n++) {
    const D = { ...sample.D, id: 'sample-' + n, title: sample.D.title + ' 第 ' + n + ' 册' }
    files.push([D.id + '.json', { ...sample, D }])
  }
  const output = new Map()
  const remote = compileExtra(files, [], Object.create(null), output)
  return {
    count, local: 0, remote: remote.length,
    catalogBytes: Buffer.byteLength(output.get('static/catalog.json')),
    combinedBytes: Buffer.byteLength(JSON.stringify(remote))
  }
}

if (require.main === module) {
  const args = process.argv.slice(2)
  const option = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] || '' : undefined
  if (args.includes('--simulate')) {
    const s = simulate(Number(option('--simulate')))
    console.log('模拟 ' + s.count + ' 册，内置 ' + s.local + ' 册，远端 ' + s.remote +
      ' 册。静态目录 ' + s.catalogBytes + ' 字节，合并后索引 ' + s.combinedBytes + ' 字节，未写入文件。')
  } else {
    const isPrivate = args.includes('--private')
    const result = build({
      check: args.includes('--check'),
      remote: args.includes('--remote'),
      private: isPrivate,
      assignIds: args.includes('--assign-ids'),
      compatV1: args.includes('--compat-v1'),
      allowRemove: args.includes('--allow-remove'),
      allowDropArt: args.includes('--allow-drop-art'),
      book: option('--book')
    })
    for (const item of result.assigned || []) {
      const parts = []
      if (item.steps) parts.push(item.steps + ' 个步骤编号')
      if (item.count) parts.push(item.count + ' 个条目编号')
      console.log('已为 ' + item.id + ' 自动分配 ' + parts.join('、') + '。')
    }
    if (result.bytes) {
      console.log('小程序公开目录索引 ' + result.bytes + ' 字节。')
    }
    const label = isPrivate ? '私有书库' : '公开书库'
    console.log(label + ' ' + result.remote.length + ' 册，静态目录 ' + result.catalogBytes + ' 字节。')
    if (args.includes('--book')) {
      const m = result.remote.find(m => m.id === option('--book'))
      const dir = isPrivate ? 'static/private/books/' : 'static/books/'
      console.log('本册路径 ' + dir + m.id + '.' + m.rev + '.json')
    }
  }
}
module.exports = {
  build, extract, assignIds, stripV2, collectMapFiles, validateMapImage, checkUnreferencedMaps, mapHash, hashedMapName, verifyMapHash,
  packInts, unpackInts, packKeys, unpackKeys, lockPositions,
  compileExtra, compileRemote, publicRecords, privateRecords, allRecords, simulate
}
