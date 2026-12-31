const { revision } = require('../data/schema')
const labels = { must: '必做', get: '值得做', skip: '可跳过' }
const pad = n => n<10 ? '0'+n : String(n)
const clone = obj => JSON.parse(JSON.stringify(obj))
const fresh = () => ({ at:0, high:0, done:{}, notes:{}, stats:{} })
const count = (rows,s) => rows.reduce((n,r)=>n + (s.done[r.key] ? 1 : 0),0)
const pct = (n,t) => t ? Math.min(100, n * 100 / t) : 0
const mismatch = msg => Object.assign(new Error(msg), { code: 'BOOK_MISMATCH' })
// 条宽保留实际比例。只有空进度和全部完成能显示为 0% 和 100%。
function pctText(value) {
  const rounded = Math.round(value * 100) / 100
  if (rounded === 0 && value > 0) return '<0.01%'
  if (rounded === 100 && value < 100) return '>99.99%'
  return rounded + '%'
}
const eligible = r => r.type !== 'skip'
const normalize = text => (text.normalize ? text.normalize('NFKC') : text).toLowerCase().replace(/\s+/g,'')
function matches(text, q) {
  if (!q) return true
  const t = normalize(text)
  return q.trim().split(/\s+/).every(token=>t.includes(normalize(token)))
}
function indexBook(d) {
  const steps = [], all = [], byKey = Object.create(null), stepById = Object.create(null)
  const retired = Object.create(null), remap = Object.create(null)
  const retiredSteps = Object.create(null), stepRemap = Object.create(null)
  let hasStepIds = false
  const chapters = d.chapters.map((ch,c) => {
    const chapter = { c, title:ch.title, intro:ch.intro, start:steps.length, steps:[], tasks:[] }
    ch.steps.forEach((step,j)=>{
      const n = steps.length
      const explicit = Number.isSafeInteger(step.id) && step.id >= 0
      if(explicit) hasStepIds = true
      const id = explicit ? step.id : n
      if(stepById[id]) throw Error('攻略存在重复步骤编号 · ' + id)
      const rows = step.items.map(([type,cat,title,more,urgent,keyId],i)=>{
        const key = keyId || ('r'+n+'-'+i)
        if(byKey[key]) throw Error('攻略存在重复编号 · ' + key)
        const row = { key,c,n,i,title,cat,more,type,label:labels[type],urgent:!!urgent }
        if(eligible(row)) chapter.tasks.push(row)
        all.push(row)
        return byKey[key] = row
      })
      const maps = Array.isArray(step.maps) ? step.maps.map(m => ({
        id: m.id,
        title: m.title,
        file: m.file,
        thumb: m.thumb || m.file,
        w: m.w || 0,
        h: m.h || 0,
        note: m.note || '',
        after: Number.isInteger(m.after) ? m.after : -1,
        afterKey: typeof m.afterKey === 'string' ? m.afterKey : '',
        pins: Array.isArray(m.pins) ? m.pins.map((p, pi) => ({
          i: pi, x: p.x, y: p.y, label: p.label, key: p.key || '', cat: p.cat || ''
        })) : []
      })) : []
      const node = { id,c,n,j,title:step.title,tip:step.tip||ch.intro,rows,tasks:rows.filter(eligible),maps }
      chapter.steps.push(node)
      steps.push(node)
      stepById[id] = node
    })
    return chapter
  })
  const groups = d.collections.map((g,k)=>({
    k,title:g.title,note:g.note,rows:g.rows.map(([title,action,more,c,keyId],i)=>{
      const key = keyId || ('b'+k+'-'+i)
      if(byKey[key]) throw Error('攻略存在重复编号 · ' + key)
      return byKey[key]={key,k,i,c,title,action,more,cat:g.title}
    })
  }))
  // 关联地图标记与稳定任务/收集编号，支持从任务直达地图标记及完成状态联动。
  steps.forEach(st => {
    st.maps.forEach(m => {
      m.pins.forEach(p => {
        if(!p.key || !byKey[p.key]) return
        const target = byKey[p.key]
        if(!p.cat) p.cat = target.cat || ''
        if(!target.mapRef) target.mapRef = { n: st.n, mapId: m.id, pinIndex: p.i, label: p.label }
      })
    })
  })
  if(Array.isArray(d.retired)) d.retired.forEach(k=>{ retired[k]=true })
  if(d.remap && typeof d.remap==='object') Object.keys(d.remap).forEach(k=>{ remap[k]=d.remap[k] })
  if(Array.isArray(d.retiredSteps)) d.retiredSteps.forEach(id=>{ retiredSteps[id]=true })
  if(d.stepRemap && typeof d.stepRemap==='object') Object.keys(d.stepRemap).forEach(k=>{ stepRemap[Number(k)]=d.stepRemap[k] })
  const maxSteps = Math.max(steps.length, Number.isInteger(d.legacySteps) ? d.legacySteps : 0)
  return {id:d.id,rev:revision(d),title:d.title,version:d.version,scope:d.scope,sources:d.sources,
    chapters,steps,stepById,hasStepIds,groups,byKey,retired,remap,retiredSteps,stepRemap,maxSteps,
    all,tasks:all.filter(eligible),
    magic:groups.find(g=>g.title.includes('魔法')), quartz:groups.find(g=>g.title.includes('回路'))}
}

const knownStateKeys = ['at','high','atId','highId','bookRev','cleared','done','notes','stats']

function migrateState(book,s,options={}) {
  const { preserveExtra=false, stamp=false } = options
  const dict = x=>x && typeof x==='object' && !Array.isArray(x)
  const int = n=>Number.isSafeInteger(n) && n>=0 && n<10000000
  const limit = book.maxSteps || book.steps.length
  const last = book.steps.length - 1
  if(!dict(s) || !int(s.at) || !int(s.high) || s.at>s.high ||
     !dict(s.done)||!dict(s.notes)||!dict(s.stats)) throw mismatch('存档与这册攻略不匹配')
  if(s.atId!==undefined && !int(s.atId)) throw mismatch('存档与这册攻略不匹配')
  if(s.highId!==undefined && !int(s.highId)) throw mismatch('存档与这册攻略不匹配')
  if(s.bookRev!==undefined && (typeof s.bookRev!=='string' || !/^[a-f0-9]{8}$/.test(s.bookRev))) {
    throw mismatch('存档与这册攻略不匹配')
  }
  const resolveStep = sid => {
    if(book.stepById && book.stepById[sid]) return book.stepById[sid]
    if(book.stepRemap && book.stepRemap[sid]!==undefined) return book.stepById[book.stepRemap[sid]]
    return null
  }
  const knownStep = sid => !!(
    (book.stepById && book.stepById[sid]) ||
    (book.retiredSteps && book.retiredSteps[sid]) ||
    (book.stepRemap && book.stepRemap[sid]!==undefined)
  )
  let atStep, highStep
  if(s.atId!==undefined){
    if(!knownStep(s.atId) && s.atId>=limit) throw mismatch('存档与这册攻略不匹配')
    atStep = resolveStep(s.atId) || book.steps[Math.min(s.at,last)]
  }else{
    if(s.at>=limit && !knownStep(s.at)) throw mismatch('存档与这册攻略不匹配')
    atStep = book.hasStepIds ? (resolveStep(s.at) || book.steps[Math.min(s.at,last)]) : book.steps[Math.min(s.at,last)]
  }
  if(s.highId!==undefined){
    if(!knownStep(s.highId) && s.highId>=limit) throw mismatch('存档与这册攻略不匹配')
    highStep = resolveStep(s.highId) || book.steps[Math.min(s.high,last)]
  }else{
    if(s.high>=limit && !knownStep(s.high)) throw mismatch('存档与这册攻略不匹配')
    highStep = book.hasStepIds ? (resolveStep(s.high) || book.steps[Math.min(s.high,last)]) : book.steps[Math.min(s.high,last)]
  }
  const res=fresh()
  res.at=atStep.n
  let high=Math.max(res.at, highStep.n)
  // 旧档无 highId 时，若旧步骤顺序调整，确保原已翻阅范围内的步骤仍保持开放。
  if(s.highId===undefined && book.hasStepIds){
    for(let sid=0; sid<=s.high && sid<limit; sid++){
      const moved=resolveStep(sid)
      if(moved && moved.n>high) high=moved.n
    }
  }
  res.high=Math.min(high, last)
  if(s.cleared!==undefined){
    if(typeof s.cleared!=='boolean') throw Error('通关标记格式有误')
    res.cleared=s.cleared
  }
  for(const k of Object.keys(s.done)){
    if(s.done[k]!==true) throw mismatch('存在不匹配的任务编号')
    if(book.byKey[k]) res.done[k]=true
    else if(book.remap && book.remap[k]) res.done[book.remap[k]]=true
    else if(!book.retired || !book.retired[k]) throw mismatch('存在不匹配的任务编号')
  }
  for(const k of Object.keys(s.notes)){
    const v=s.notes[k]
    if(!/^\d+$/.test(k)||typeof v!=='string'||v.length>4000) throw Error('笔记格式不匹配')
    const sid=Number(k)
    if(book.stepById && book.stepById[sid]){
      res.notes[k]=v
    }else if(book.stepRemap && book.stepRemap[sid]!==undefined){
      const target=String(book.stepRemap[sid])
      if(res.notes[target]===undefined) res.notes[target]=v
      else if(res.notes[target]!==v) res.notes[target]=(res.notes[target]+'\n'+v).slice(0,4000)
    }else if((book.retiredSteps && book.retiredSteps[sid]) || sid<limit){
      res.notes[k]=v
    }else{
      throw mismatch('笔记格式不匹配')
    }
  }
  for(const k of Object.keys(s.stats)){
    const v=s.stats[k]
    if(!/^\d+:\d+$/.test(k)||!/^\d{1,5}$/.test(String(v))) throw Error('对账记录有误')
    res.stats[k]=String(v)
  }
  if((stamp && book.hasStepIds) || s.atId!==undefined) res.atId=book.steps[res.at].id
  if((stamp && book.hasStepIds) || s.highId!==undefined) res.highId=book.steps[res.high].id
  if(((stamp && book.hasStepIds) || s.bookRev!==undefined) && book.rev) res.bookRev=book.rev
  if(preserveExtra){
    for(const k of Object.keys(s)){
      if(!knownStateKeys.includes(k)) res[k]=clone(s[k])
    }
  }
  return res
}

function stampState(book,s) {
  if(book.hasStepIds){
    s.atId=book.steps[s.at].id
    s.highId=book.steps[s.high].id
    if(book.rev) s.bookRev=book.rev
  }
  return s
}

function migrateBody(book,body,options={}) {
  if(!body || typeof body!=='object' || Array.isArray(body) || !Array.isArray(body.snapshots) || body.snapshots.length>3) {
    throw mismatch('存档与这册攻略不匹配')
  }
  const extra=clone(body)
  extra.state=migrateState(book,body.state,options)
  extra.snapshots=body.snapshots.map(x=>({ ...clone(x), state:migrateState(book,x.state,options) }))
  return extra
}

function clean(book,s) {
  return migrateState(book,s)
}
function imported(book,str) {
  const file=JSON.parse(str.replace(/^\uFEFF/,''))
  if(file.book!==book.id || file.format!==1) throw Error('请选用这款游戏导出的像素罗盘 JSON 文件')
  return clean(book,file.state)
}
function departure(book,s,to) {
  if(to<=s.at) return ''
  const cur=book.steps[s.at], next=book.steps[to], lines=[]
  if(to===s.at+1 && cur.c===next.c) return ''
  if(to>s.high+1) lines.push('将展开目标步骤及之前的目录与收集索引。')
  const important=cur.tasks.filter(r=>!s.done[r.key] && (r.urgent || r.type==='must'))
  if(important.length) lines.push('本步还有 '+important.length+' 项必做或易错过的事。\n'+important.slice(0,2).map(r=>'· '+r.title).join('\n'))
  if(cur.c!==next.c){
    const tasks=book.chapters[cur.c].tasks, todo=tasks.length-count(tasks,s)
    if(todo) lines.push('本章还有 '+todo+' 项未核对。')
  }
  return lines.join('\n\n')
}
function visible(book,s) {
  const high=book.steps[s.high].c
  return book.all.filter(r=>r.n<=s.high).concat(...book.groups.map(g=>g.rows.filter(r=>r.c<=high)))
}
function passport(book,s) {
  const high=book.steps[s.high].c
  return book.chapters.map(ch=>{
    const n=count(ch.tasks,s),total=ch.tasks.length,lock=ch.c>high
    return {c:ch.c,start:ch.start,lock,number:pad(ch.c+1),title:lock?'尚未抵达':ch.title,
      n,total,complete:!lock&&n===total&&ch.start+ch.steps.length-1<=s.high}
  })
}

// 存档是 JSON。对象字段顺序不影响相等性，数组顺序需要保留。
function sameValue(a,b) {
  if(a===b) return true
  if(!a || !b || typeof a!=='object' || typeof b!=='object' || Array.isArray(a)!==Array.isArray(b)) return false
  const keys=Object.keys(a)
  return keys.length===Object.keys(b).length &&
    keys.every(k=>Object.prototype.hasOwnProperty.call(b,k) && sameValue(a[k],b[k]))
}

function mergeFields(parts,omit=[],allowDelete=false) {
  const result=Object.create(null)
  const keys=new Set([].concat(...parts.map(Object.keys)))
  for(const key of keys){
    if(omit.includes(key)) continue
    const [base,local,remote]=parts.map(part=>Object.prototype.hasOwnProperty.call(part,key)?part[key]:undefined)
    // 旧客户端可能没有读出扩展字段，不能据此推断用户删除了它。
    if(!allowDelete && base!==undefined && (local===undefined || remote===undefined)) return null
    const changed=!sameValue(local,base)
    if(changed && !sameValue(remote,base) && !sameValue(local,remote)) return null
    const value=changed?local:remote
    if(value!==undefined) result[key]=value
  }
  return result
}

// 分支创建后不可编辑。同一时间戳对应不同内容时，无法判断是哪一份。
function mergeSnapshots([base,local,remote]) {
  const known=new Map()
  const ids=[]
  for(const copies of [base,local,remote]){
    const seen=new Set()
    for(const snap of copies){
      if(!Number.isSafeInteger(snap.stamp) && typeof snap.stamp!=='string') return null
      const id=String(snap.stamp)
      if(seen.has(id) || (known.has(id) && !sameValue(known.get(id),snap))) return null
      known.set(id,snap)
      seen.add(id)
    }
    ids.push(seen)
  }
  const [prior,left,right]=ids
  const added=Array.from(known.values()).filter(x=>!prior.has(String(x.stamp)))
  if(added.every(x=>Number.isSafeInteger(x.stamp))) added.sort((a,b)=>b.stamp-a.stamp)
  const kept=base.filter(x=>left.has(String(x.stamp)) && right.has(String(x.stamp)))
  return added.length+kept.length<=3 ? added.concat(kept) : null
}

function merge(book,base,local,remote) {
  let bodies
  // 合并前先把基线、本机、云端统一迁移到当前攻略坐标系，支持跨版本双端无损合并。
  try {
    bodies=[base,local,remote].map(body=>migrateBody(book,body,{preserveExtra:true,stamp:book.hasStepIds}))
  } catch (_) { return null }
  const [b0,l0,r0]=bodies
  // 外层 state 所属路线不同，勾选和笔记不能跨路线合并。
  const branch=body=>body.companion && body.companion.active
  if(bodies.some(body=>branch(body)!==branch(b0))) return null
  const states=bodies.map(body=>body.state)
  if(states.some(s=>s.high<b0.state.high)) return null
  const maps=['done','notes','stats']
  const body=mergeFields(bodies,['state','snapshots'])
  const state=mergeFields(states,['high','atId','highId','bookRev',...maps])
  const snapshots=mergeSnapshots(bodies.map(b=>b.snapshots))
  if(!body || !state || !snapshots) return null
  state.high=Math.max(l0.state.high,r0.state.high)
  for(const key of maps){
    state[key]=mergeFields(states.map(s=>s[key]),[],true)
    if(!state[key]) return null
  }
  if(book.hasStepIds || states.some(s=>s.atId!==undefined)) state.atId=book.steps[state.at].id
  if(book.hasStepIds || states.some(s=>s.highId!==undefined)) state.highId=book.steps[state.high].id
  if((book.hasStepIds && book.rev) || states.some(s=>s.bookRev!==undefined)) {
    if(book.rev) state.bookRev=book.rev
  }
  return clone({...body,state,snapshots})
}
module.exports = {indexBook,pad,clone,fresh,count,pct,pctText,matches,clean,migrateState,migrateBody,stampState,imported,departure,visible,passport,merge}
