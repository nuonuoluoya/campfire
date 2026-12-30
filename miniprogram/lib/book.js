const labels = { must: '必做', get: '值得做', skip: '可跳过' }
const pad = n => n<10 ? '0'+n : String(n)
const clone = obj => JSON.parse(JSON.stringify(obj))
const fresh = () => ({ at:0, high:0, done:{}, notes:{}, stats:{} })
const count = (rows,s) => rows.reduce((n,r)=>n + (s.done[r.key] ? 1 : 0),0)
const pct = (n,t) => t ? Math.min(100, n * 100 / t) : 0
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
  const steps = [], all = [], byKey = Object.create(null)
  const chapters = d.chapters.map((ch,c) => {
    const chapter = { c, title:ch.title, intro:ch.intro, start:steps.length, steps:[], tasks:[] }
    ch.steps.forEach((step,j)=>{
      const n = steps.length
      const rows = step.items.map(([type,cat,title,more,urgent],i)=>{
        const key = 'r'+n+'-'+i
        const row = { key,c,n,title,cat,more,type,label:labels[type],urgent:!!urgent }
        if(eligible(row)) chapter.tasks.push(row)
        all.push(row)
        return byKey[key] = row
      })
      const node = { c,n,j,title:step.title,tip:step.tip||ch.intro,rows,tasks:rows.filter(eligible) }
      chapter.steps.push(node)
      steps.push(node)
    })
    return chapter
  })
  const groups = d.collections.map((g,k)=>({
    k,title:g.title,note:g.note,rows:g.rows.map(([title,action,more,c],i)=>{
      const key='b'+k+'-'+i
      return byKey[key]={key,k,i,c,title,action,more,cat:g.title}
    })
  }))
  return {id:d.id,title:d.title,version:d.version,scope:d.scope,sources:d.sources,
    chapters,steps,groups,byKey,all,tasks:all.filter(eligible),
    magic:groups.find(g=>g.title.includes('魔法')), quartz:groups.find(g=>g.title.includes('回路'))}
}

function clean(book,s) {
  const dict = x=>x && typeof x==='object' && !Array.isArray(x)
  if(!s || !Number.isInteger(s.at) || !Number.isInteger(s.high) ||
     !book.steps[s.at] || !book.steps[s.high] || s.at>s.high ||
     !dict(s.done)||!dict(s.notes)||!dict(s.stats)) throw Error('存档与这册攻略不匹配')
  const res=fresh()
  res.at=s.at
  res.high=s.high
  if(s.cleared!==undefined){
    if(typeof s.cleared!=='boolean') throw Error('通关标记格式有误')
    res.cleared=s.cleared
  }
  for(const k of Object.keys(s.done)){
    if(!book.byKey[k] || s.done[k]!==true) throw Error('存在不匹配的任务编号')
    res.done[k]=true
  }
  for(const k of Object.keys(s.notes)){
    const v=s.notes[k]
    if(!/^\d+$/.test(k)||!book.steps[k]||typeof v!=='string'||v.length>4000) throw Error('笔记格式不匹配')
    res.notes[k]=v
  }
  for(const k of Object.keys(s.stats)){
    const v=s.stats[k]
    if(!/^\d+:\d+$/.test(k)||!/^\d{1,5}$/.test(String(v))) throw Error('对账记录有误')
    res.stats[k]=String(v)
  }
  return res
}
function imported(book,str) {
  const file=JSON.parse(str.replace(/^\uFEFF/,''))
  if(file.book!==book.id || file.format!==1) throw Error('请选用这款游戏导出的像素罗盘 JSON 文件')
  return clean(book,file.state)
}
function departure(book,s,to) {
  if(to<=s.at) return ''
  const cur=book.steps[s.at], next=book.steps[to], lines=[]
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
  const bodies=[base,local,remote]
  // 只用 clean 校验有效性，保留原数据中的未知字段。
  try {
    for(const body of bodies){
      if(!body || !Array.isArray(body.snapshots) || body.snapshots.length>3) return null
      clean(book,body.state)
      for(const copy of body.snapshots) clean(book,copy.state)
    }
  } catch (_) { return null }
  // 外层 state 所属路线不同，勾选和笔记不能跨路线合并。
  const branch=body=>body.companion && body.companion.active
  if(bodies.some(body=>branch(body)!==branch(base))) return null
  const states=bodies.map(body=>body.state)
  if(states.some(s=>s.high<base.state.high)) return null
  const maps=['done','notes','stats']
  const body=mergeFields(bodies,['state','snapshots'])
  const state=mergeFields(states,['high',...maps])
  const snapshots=mergeSnapshots(bodies.map(b=>b.snapshots))
  if(!body || !state || !snapshots) return null
  state.high=Math.max(local.state.high,remote.state.high)
  for(const key of maps){
    state[key]=mergeFields(states.map(s=>s[key]),[],true)
    if(!state[key]) return null
  }
  return clone({...body,state,snapshots})
}
module.exports = {indexBook,pad,clone,fresh,count,pct,pctText,matches,clean,imported,departure,visible,passport,merge}
