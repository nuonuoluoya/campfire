const vault = require('../../lib/vault')
const library = require('../../lib/library')
const book = require('../../lib/book')
const tools = require('../../lib/tools')
const { apiBase, cloudEnv, catalogUrl } = require('../../config')
const backend = apiBase || cloudEnv
const publicLibrary = !!(apiBase && library.hasPublic)
const { clone, pad, count, pct, pctText, matches } = book
const tab = (panel, label, icon) => ({panel,label,icon})
const shelfTabs = [tab('shelf','世界','Globe'),tab('trail','足迹','Route'),tab('settings','我的','Feather')]
const guideTabs = [tab('route','路标','Signpost'),tab('collection','收集','BookOpen'),tab('saves','存档','Save')]
const parent = {list:'collection',toc:'route',find:'route',audit:'collection',magic:'collection',info:'saves'}
const titles = {trail:'旅途足迹',settings:'我的行囊',toc:'章节目录',find:'查找本册',audit:'分支复查',magic:'回路试配',info:'版本与出处',list:'收集手册'}
const toast = title=>wx.showToast({title,icon:'none',duration:2000})
const dataset = e=>e.currentTarget.dataset
const stamp = t=>{
  const d=new Date(t)
  return isNaN(d.getTime()) ? String(t) : d.getFullYear()+'.'+pad(d.getMonth()+1)+'.'+pad(d.getDate())+'  '+pad(d.getHours())+':'+pad(d.getMinutes())
}
const confirm = (title,content,confirmText,done)=>wx.showModal({ title,content,confirmText,confirmColor:'#883e2e',
  success:res=>{ if(res.confirm) done() } })
const top = ()=>wx.pageScrollTo({scrollTop:0,duration:0})
const prefsKey='journey:settings:1'
// 兼容旧档中已经达成的全册进度。显式取消通关后，即使路标全勾也留在进行中。
const isCleared=(flag,n,total)=>flag===undefined ? total>0 && n>=total : flag===true

function layout(size) {
  const w=wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
  const menu=wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect()
  const cap=w.statusBarHeight||0
  const navHeight=menu&&menu.height ? Math.max(44,(menu.top-cap)*2+menu.height) : 46
  const {windowWidth:width,windowHeight:height}=size||w
  return {cap,navHeight,wide:width>=960 && width>height}
}

Page({
  data:{
    panel:'shelf',mainTab:'shelf',home:true,nav:shelfTabs,cap:0,navHeight:48,wide:false,
    filters:['全部','进行中','已完成'],filter:0,search:false,query:'',books:[],moreBooks:false,
    series:0,genre:0,order:0,orders:['最近游玩','默认顺序','按名称'],offset:0,
    status:'',busy:false,blocked:false,readOnly:false,cloud:!!backend,slot:1,dark:false,large:false,compact:false,
    theme:'red',guide:null,conflict:false,taskFilters:['全部','必做','值得做','易错过'],
    taskFilter:0,pending:false,expanded:'',q:'',region:0,listPending:false,fold:-1,
    options:[1,2,3]
  },
  onLoad() {
    let saved={}
    try {saved=wx.getStorageSync(prefsKey)||{}} catch(e){}
    this.setData({...layout(),dark:!!saved.dark,large:!!saved.large,compact:!!saved.compact,
      slot:!backend&&[1,2,3].includes(saved.slot) ? saved.slot : 1})
    this.bar()
    this.catalog=library.local()
    this.libraryTurn=0
    this.limit=12
    this.unsubscribe=vault.subscribe(status=>{
      const unavailable=status==='无法连接云端'
      if((unavailable && !this.data.readOnly) || status==='请重新验证身份' || (this.authorized && !vault.fullAccess())){
        this.authorized=false
        this.libraryTurn++
        this.catalog=library.publicBooks()
        const readOnly=unavailable && !!this.cachedPublic
        this.setData({blocked:!readOnly && (unavailable || status==='请重新验证身份'),readOnly,status,
          series:0,genre:0,query:'',filter:0,notice:''})
        this.switchTo('shelf')
        return
      }
      this.setData({status,conflict:!!this.b && vault.conflicts().includes(this.b.id)})
    })
    this.start()
  },
  onResize({size}){
    const next=layout(size)
    const updateDirectory=this.data.panel==='route' && this.data.wide!==next.wide
    if(updateDirectory && next.wide) next.fold=this.b.steps[this.s.at].c
    this.setData(next)
    if(updateDirectory) this.render()
  },
  onUnload() {
    this.closed=true
    clearTimeout(this.pollTimer)
    if(this.unsubscribe) this.unsubscribe()
  },
  onHide(){
    clearTimeout(this.pollTimer)
    this.hidden=true
    if(backend && !this.data.readOnly) this.setData({verifying:true})
    vault.flush()
  },
  async onShow(){
    if(!this.hidden) return
    this.hidden=false
    const visit=this.visit=(this.visit||0)+1
    await this.starting
    if(this.closed || this.hidden || visit!==this.visit) return
    if(this.data.readOnly || this.data.blocked) await this.start()
    else await this.refresh(true)
    if(!this.closed && !this.hidden && visit===this.visit){
      this.setData({verifying:false})
      this.schedulePoll()
    }
  },
  schedulePoll(){
    clearTimeout(this.pollTimer)
    if(!backend || this.hidden || this.closed || this.data.blocked || this.data.readOnly) return
    this.pollTimer=setTimeout(async()=>{
      if(!this.data.busy) await this.refresh(false,true)
      this.schedulePoll()
    },30000)
  },
  async refresh(renew=false,poll=false){
    if(!backend || this.closed || this.hidden) return
    if(this.data.readOnly || this.data.blocked) return this.start()
    await vault.sync(renew,poll)
    if(this.closed || this.hidden || this.data.blocked || this.data.readOnly) return
    const granted=apiBase && !this.authorized && vault.fullAccess()
    if(granted) this.authorized=true
    if(granted || (!poll && this.data.home && (this.authorized || publicLibrary))) await this.refreshLibrary()
    else if(this.data.home) this.shelf()
  },
  start(){
    if(!this.data.busy) this.starting=this.connect()
    return this.starting
  },
  async connect(){
    const offline=this.data.readOnly
    this.libraryTurn++
    this.authorized=false
    this.catalog=library.publicBooks()
    this.setData({busy:true,blocked:false,notice:''})
    const login=vault.init(backend,this.data.slot,{
      current:()=>!this.closed && !this.data.readOnly && this.b,
      apply:pack=>this.applyPack(pack),
      reconnect:()=>{
        if(this.hidden || this.closed) return
        if(this.data.busy){ this.reconnectPending=true; return }
        if(this.data.blocked || this.data.readOnly) this.start()
        else this.refresh()
      }
    })
    this.shelf()
    const [ok,publicData]=await Promise.all([login,publicLibrary && library.publicCatalog(catalogUrl)])
    if(this.closed) return
    if(publicData){
      this.cachedPublic=publicData.cached
      this.catalog=publicData.books
      this.setData({notice:publicData.warning})
    }
    const readOnly=!ok && !!this.cachedPublic && vault.status()==='无法连接云端'
    if(offline && !readOnly) this.switchTo('shelf')
    this.setData({readOnly})
    if(ok && apiBase){
      this.authorized=vault.fullAccess()
      if(this.authorized) await this.refreshLibrary(publicData)
    }else if(ok && catalogUrl){
      this.catalog=await library.catalog(catalogUrl)
    }
    this.setData({busy:false,blocked:!readOnly && (!ok || this.data.blocked),status:vault.status()})
    this.shelf()
    this.schedulePoll()
    this.retryConnection()
  },
  retryConnection(){
    if(!this.reconnectPending || this.closed || this.hidden) return
    this.reconnectPending=false
    this.refresh()
  },
  async refreshLibrary(initial){
    if(this.data.readOnly || this.data.blocked) return this.start()
    const turn=++this.libraryTurn
    const info=publicLibrary && (initial && initial.books ? initial : await library.publicCatalog(catalogUrl))
    if(this.closed || turn!==this.libraryTurn) return
    if(info) this.cachedPublic=info.cached
    const visible=info ? info.books : library.local()
    try{
      const rows=this.authorized ? await library.accountCatalog(vault.readLibrary,visible) : visible
      if(this.closed || turn!==this.libraryTurn) return
      this.catalog=rows
      this.setData({notice:info ? info.warning : ''})
    }catch(err){
      if(!this.authorized || this.closed || turn!==this.libraryTurn) return
      this.catalog=visible.concat(this.catalog.filter(m=>!visible.some(pub=>pub.id===m.id)))
      this.setData({notice:'书库更新失败 · 重试'})
    }
    if(this.data.home) this.shelf()
  },
  bar(){
    if(wx.setNavigationBarColor) wx.setNavigationBarColor({frontColor:this.data.dark?'#ffffff':'#000000',
      backgroundColor:this.data.dark?'#1c2328':'#fbf8f1'})
  },
  remember(){
    const {slot,dark,large,compact}=this.data
    try {wx.setStorageSync(prefsKey,{slot,dark,large,compact})} catch(e){toast('偏好未能保存')}
  },
  preference(e){
    const key=dataset(e).key
    this.setData({[key]:!this.data[key]})
    this.remember()
    if(key==='dark') this.bar()
  },
  changeSlot(e){
    if(backend || this.data.busy) return
    this.setData({slot:+dataset(e).slot,filter:0,query:'',search:false,series:0,genre:0,offset:0})
    this.remember()
    this.start()
  },
  shelf(){
    const {filter,query,panel,series,genre,order}=this.data
    const choices=key=>Array.from(new Set(this.catalog.map(m=>m[key]).filter(Boolean))).sort((a,b)=>a.localeCompare(b,'zh-CN'))
    const seriesNames=['全部系列',...choices('series')]
    const genres=['全部类型',...choices('genre')]
    const history=this.data.readOnly ? [] : vault.list()
    const saves=new Map(history.map(m=>[m.id,m]))
    const rows=this.catalog.map((m,i)=>{
      const save=saves.get(m.id)
      const n=save?save.count:0
      return {id:m.id,title:m.title,theme:m.theme,tag:m.tag,chapters:m.chapters,steps:m.steps,total:m.total,
        genre:m.genre||'', series:m.series||'',suffix:m.id==='first'?'the 1st':m.id==='second'?'the 2nd':'',
        hit:matches([m.title,m.tag,m.id,m.genre,m.series,...(m.aliases||[])].join(' '),query),
        extra:i>=3,serial:['壹','贰','叁'][i]||String(i+1),started:!!save,pct:pct(n,m.total),
        done:!!save && isCleared(save.cleared,n,save.total),
        count:n,updated:save?save.updated:0,stamp:save?stamp(save.updated):'',at:save?save.at+1:1}
    })
    const played=rows.filter(m=>m.started).sort((a,b)=>b.updated-a.updated)
    const list=panel==='trail'?played:rows.filter(m=>
      (!filter || (filter===1?m.started&&!m.done:m.done)) && m.hit &&
      (!series || m.series===seriesNames[series]) && (!genre || m.genre===genres[genre]))
    if(panel==='shelf'){
      if(order===0) list.sort((a,b)=>b.updated-a.updated)
      if(order===2) list.sort((a,b)=>a.title.localeCompare(b.title,'zh-CN'))
    }
    const offset=this.data.offset>=list.length?0:this.data.offset
    const end=offset+this.limit
    this.setData({books:list.slice(offset,end),moreBooks:list.length>end && this.limit<24,
      offset,nextBatch:list.length>end && this.limit>=24,seriesNames,genres,
      notice:apiBase?this.data.notice:library.warning(),
      played:played.length,finished:played.filter(m=>m.done).length,matched:list.length,
      checked:played.reduce((a,m)=>a+m.count,0),bookTotal:rows.length})
  },
  bookFilter(e){ this.limit=12; this.setData({filter:+dataset(e).i,offset:0}); this.shelf() },
  searchShelf(){
    this.setData({search:!this.data.search,query:'',filter:0,series:0,genre:0,offset:0})
    this.limit=12
    this.shelf()
  },
  queryShelf(e){ this.limit=12; this.setData({query:e.detail.value,offset:0}); this.shelf() },
  classify(e){this.limit=12;this.setData({[dataset(e).key]:+e.detail.value,offset:0});this.shelf()},
  showMore(){ this.limit=Math.min(24,this.limit+12); this.shelf() },
  turnShelf(e){
    this.limit=24
    this.setData({offset:Math.max(0,this.data.offset+24*Number(dataset(e).d))})
    this.shelf()
    top()
  },
  onReachBottom(){ if(this.data.home && this.data.panel!=='settings' && this.data.moreBooks) this.showMore() },
  async openBook(e){
    if(this.data.busy || this.data.blocked) return
    const id=dataset(e).id
    const meta=this.catalog.find(m=>m.id===id)
    const readOnly=this.data.readOnly
    if(!meta || (readOnly && !library.approved(id))) return
    this.setData({busy:true})
    try{
      const d=await (apiBase ? library.accountBook(meta,vault.readLibrary) : library.load(id))
      if(this.closed || this.data.blocked || readOnly!==this.data.readOnly || !this.catalog.some(m=>m.id===id && m.rev===meta.rev)) return
      const b=book.indexBook(d)
      b.ending=meta.endingKey && b.tasks.some(t=>t.key===meta.endingKey) ? meta.endingKey : tools.endingKey(meta)
      const pack=readOnly ? null : await vault.open(id,b)
      if(this.closed || this.data.blocked || readOnly!==this.data.readOnly || !this.catalog.some(m=>m.id===id && m.rev===meta.rev)) return
      this.b=b
      this.applyPack(pack)
      if(readOnly) this.s.high=b.steps.length-1
      this.origin=this.data.panel
      this.setData({guide:{id,title:d.title,magic:!!(b.magic&&b.quartz),branchReview:tools.hasBranchReview(id)},
        theme:meta.theme,taskFilter:0,pending:false,
        conflict:vault.conflicts().includes(id),listPending:false,resuming:!!pack})
      if(!readOnly && !pack && !this.save()) throw Error('未能创建进度，请检查本机空间')
      this.switchTo('route')
      if(vault.list().some(m=>m.id===id && m.deferred)) await this.refresh()
    }catch(err){
      this.b=null
      if(this.authorized || library.approved(id)) this.setData({notice:'刷新书库'})
      toast(err.message||'这册暂时打不开')
    }
    finally { this.setData({busy:false}); this.retryConnection() }
  },
  applyPack(pack){
    const b=this.b
    if(pack){
      book.clean(b,pack.state)
      pack.snapshots.forEach(x=>book.clean(b,x.state))
    }
    const moved=this.s && (this.s.at!==(pack ? pack.state.at : 0) || this.s.high!==(pack ? pack.state.high : 0))
    const {state=book.fresh(),snapshots=[],...extra}=pack||{}
    if(!pack) state.cleared=false
    else if(state.cleared===undefined && count(b.tasks,state)===b.tasks.length) state.cleared=true
    this.s=state
    this.snapshots=snapshots
    this.extra=extra
    if(this.data.home) return
    if(moved){
      const c=b.steps[state.at].c
      this.pageNo=0
      this.setData({fold:c,auditC:c,region:0,expanded:'',resuming:false})
    }
    this.render()
    if(moved && this.data.panel==='route') top()
  },
  save(replacing=false){
    const {b,s,snapshots}=this
    const body={state:s,snapshots,...this.extra}
    const ok=vault.save(b.id,body,{at:s.at,count:count(b.tasks,s),total:b.tasks.length},replacing)
    if(!ok) toast(vault.status()+'，修改未保存')
    return ok
  },
  change(apply,replacing=false){
    if(this.data.readOnly) return false
    const old=this.s, oldCopies=this.snapshots
    this.s=clone(old)
    this.snapshots=oldCopies.slice()
    apply(this.s)
    if(this.save(replacing)) return true
    this.s=old
    this.snapshots=oldCopies
    return false
  },
  navigate(e){ this.switchTo(dataset(e).to) },
  back(){
    if(this.data.busy) return
    const {panel,home}=this.data
    if(parent[panel]) this.switchTo(this.returnTo||parent[panel])
    else this.switchTo(home?'shelf':this.origin||'shelf')
  },
  switchTo(panel){
    const home=shelfTabs.some(t=>t.panel===panel)
    const was=this.data.panel
    this.returnTo=parent[panel] && !parent[was] && was!=='shelf' ? was : parent[panel]
    if(panel==='list') this.returnTo='collection'
    if(home) {
      if(this.b) vault.flush()
      this.b=this.s=this.snapshots=this.extra=null
      this.limit=12
    }
    const mainTab=parent[panel]||panel
    const extra={panel,mainTab,home,nav:home?shelfTabs:guideTabs,
      header:titles[panel]||(home?'像素罗盘':this.b.title),expanded:'',q:'',region:0}
    if(home) Object.assign(extra,{theme:'red',guide:null,conflict:false,offset:0,fold:-1,legacyNotes:false,copies:[],backups:[],rows:[],results:[],chapters:[],places:[],groups:[],gaps:[],forks:[],calc:null,reminder:'',
      chap:'',stepTitle:'',tip:'',tocAnchor:'',scope:'',version:'',sources:[],groupTitle:'',groupNote:'',regions:[]})
    if(panel==='toc' || (panel==='route' && this.data.wide)) extra.fold=this.b.steps[this.s.at].c
    if(panel==='audit') extra.auditC=this.b.steps[this.s.at].c
    if(panel==='magic'){ this.values=[0,0,0,0,0,0,0];this.spell=0;this.own=false;this.previous=[] }
    this.pageNo=0
    this.setData(extra)
    this.render()
    top()
  },
  render(){
    if(this.data.home) return this.shelf()
    const {b,s}=this
    const step=b.steps[s.at], chapter=b.chapters[step.c], high=b.steps[s.high].c
    const checked=count(b.tasks,s), total=b.tasks.length, progress=pct(checked,total)
    const view={checked,total,progress,progressLabel:pctText(progress),cleared:isCleared(s.cleared,checked,total),chap:chapter.title,
      stepTitle:step.title,at:s.at,high}
    const done=r=>!!s.done[r.key]
    const {panel,wide,pending,taskFilter,fold,listPending,q,region}=this.data
    const sidebar=wide && panel==='route'
    if(panel==='collection' || panel==='saves'){
      const groups=b.groups.map(g=>({k:g.k,title:g.title,n:count(g.rows,s),total:g.rows.length,
        avail:g.rows.filter(r=>r.c<=high).length}))
      view.itemCount=groups.reduce((n,g)=>n+g.n,0)
      view.items=groups.reduce((n,g)=>n+g.total,0)
      view.fullCollection=view.items>0 && view.itemCount===view.items
      if(panel==='collection'){
        view.groups=groups
        view.collectionProgress=pct(view.itemCount,view.items)
        view.collectionProgressLabel=pctText(view.collectionProgress)
      }
    }
    if(sidebar || panel==='toc'){
      view.chapters=book.passport(b,s)
      view.earned=view.chapters.filter(ch=>ch.complete).length
      view.places=fold===-1 ? [] : b.chapters[fold].steps.map(st=>({
        n:st.n,number:pad(st.j+1),title:st.n>s.high?'未翻阅':st.title,lock:st.n>s.high,nDone:count(st.tasks,s),total:st.tasks.length
      }))
    }
    if(panel==='route'){
      const types=['','must','get','urgent']
      const filtered=step.rows.filter(r=>(!taskFilter || (taskFilter===3 ? r.urgent : r.type===types[taskFilter])) &&
        (!pending||!done(r)))
      const next=step.tasks.find(r=>!done(r)&&r.urgent)||step.tasks.find(r=>!done(r))
      Object.assign(view,{currentChapter:step.c,tip:step.tip,rows:filtered.map(r=>({...r,done:done(r),ending:r.key===b.ending})),
        tocAnchor:sidebar && fold!==-1 ? (fold===step.c && step.j>4?'step-'+s.at:'chapter-'+fold) : '',
        reminder:next?next.title:'本步已核对',
        stepDone:count(step.tasks,s),stepTotal:step.tasks.length,
        last:s.at===b.steps.length-1,chapterEnd:step.j===chapter.steps.length-1,
        missed:b.all.filter(r=>r.n<=s.high&&r.urgent&&!done(r)).length})
    }else if(panel==='list' || panel==='find'){
      let list=[]
      if(panel==='list'){
        const group=b.groups[this.group]
        view.groupTitle=group.title
        view.groupNote=group.note
        view.groupCount=count(group.rows,s)
        view.groupTotal=group.rows.length
        view.groupProgress=pct(view.groupCount,view.groupTotal)
        view.groupProgressLabel=pctText(view.groupProgress)
        view.regions=['全部已开放章节'].concat(b.chapters.slice(0,high+1).map(ch=>ch.title))
        list=group.rows.filter(r=>r.c<=high&&(!region||r.c===region-1)&&(!listPending||!done(r)))
      }else if(q.trim()) list=book.visible(b,s)
      list=list.filter(r=>matches([r.cat,r.title,r.action,r.more].join(' '),q))
      const size=20
      view.matches=list.length
      view.pages=Math.ceil(list.length/size)
      this.pageNo=Math.max(0,Math.min(view.pages-1,this.pageNo))
      view.pageNumber=this.pageNo+1
      view.results=list.slice(this.pageNo*size,(this.pageNo+1)*size).map(r=>{
        const source=r.n!=null ? b.steps[r.n].title : b.chapters[r.c].title
        return {...r,done:done(r),ending:r.key===b.ending,source,more:r.more || (panel==='list'?source:'')}
      })
    }else if(panel==='audit'){
      const c=this.data.auditC
      view.regions=b.chapters.slice(0,high+1).map(ch=>ch.title)
      view.gaps=b.all.filter(r=>r.c===c&&r.n<=s.high&&r.type!=='skip'&&!done(r))
        .sort((a,b)=>Number(b.urgent)-Number(a.urgent)).map(r=>({...r,source:b.steps[r.n].title}))
      view.forks=b.all.filter(r=>r.n<=s.high && (r.cat==='分档'||/「.+」档/.test(r.title)))
        .map(r=>({key:r.key,n:r.n,title:r.title,source:b.steps[r.n].title}))
    }else if(panel==='saves'){
      view.legacyNotes=Object.keys(s.notes).length>0
      view.copies=this.snapshots.map(x=>({id:x.stamp,name:x.name,stamp:stamp(x.stamp),title:b.steps[x.state.at].title}))
      view.backups=vault.backups(b.id).map(x=>({id:x.stamp,stamp:stamp(x.stamp),label:x.side==='cloud'?'云端':'本机'}))
    }else if(panel==='info'){
      Object.assign(view,{scope:b.scope,version:b.version,sources:b.sources.map((v,i)=>({i,name:v[0],note:v[2]}))})
    }else if(panel==='magic'){
      view.calc=tools.calculate(b,s,this.spell,this.values,this.own)
      view.canUndo=this.previous.length>0
    }
    this.setData(view)
  },
  foldChapter(e){
    const c=+dataset(e).c
    this.setData({fold:this.data.fold===c?-1:c})
    this.render()
  },
  jump(e){
    const n=+dataset(e).n
    if(!this.b.steps[n]) return
    if(this.data.readOnly){
      this.s.at=n
      this.setData({taskFilter:0,resuming:false})
      this.switchTo('route')
      return
    }
    const previous=this.s
    const go=()=>{
      if(previous!==this.s) return toast('进度已更新，请重新确认')
      if(this.change(s=>{s.at=n;s.high=Math.max(n,s.high)})){
        this.setData({taskFilter:0,resuming:false})
        this.switchTo('route')
      }
    }
    const guard=book.departure(this.b,this.s,n)
    if(guard) confirm('离开前核对',guard,'继续翻页',go)
    else go()
  },
  taskFilter(e){ this.setData({taskFilter:+dataset(e).i,expanded:''}); this.render() },
  toggle(e){
    const key=dataset(e).key
    if(key==='listPending') this.pageNo=0
    this.setData({[key]:!this.data[key],expanded:''})
    this.render()
  },
  resetFilters(){ this.setData({pending:false,taskFilter:0}); this.render() },
  details(e){ const k=dataset(e).key; this.setData({expanded:this.data.expanded===k?'':k}) },
  toggleClear(){
    const previous=this.s,cleared=this.data.cleared
    confirm(cleared?'取消通关标记？':'标记为已通关？',
      cleared?'本册将回到「进行中」，保留所有勾选和存档。':'本册将归入「已完成」，路标和收集进度保持不变。',
      cleared?'取消标记':'标记通关',()=>{
        if(this.closed || this.s!==previous) return toast('进度已更新，请重新确认')
        if(this.change(s=>{s.cleared=!cleared})) this.render()
      })
  },
  mark(e){
    this.setData({resuming:false})
    const k=dataset(e).key,r=this.b.byKey[k]
    const ch=this.b.chapters[r.c]
    const ok=this.change(s=>{
      if(s.done[k]) delete s.done[k]
      else s.done[k]=true
      if(k===this.b.ending) s.cleared=!!s.done[k]
    })
    if(ok && k===this.b.ending) toast(this.s.cleared?'已标记通关':'已取消通关标记')
    else if(ok && r.n==null && this.s.done[k] && this.b.groups.every(g=>g.rows.every(row=>this.s.done[row.key])))
      toast('达成成就 · 全收集')
    else if(ok && r.n!=null && r.type!=='skip' && this.s.done[k] && book.passport(this.b,this.s)[ch.c].complete)
      toast('已盖章 · '+ch.title)
    this.render()
  },
  openGroup(e){this.group=+dataset(e).k;this.switchTo('list')},
  query(e){this.pageNo=0;this.setData({q:e.detail.value,expanded:''});this.render()},
  region(e){this.pageNo=0;this.setData({region:+e.detail.value});this.render()},
  flip(e){this.pageNo+=+dataset(e).d;this.render();top()},
  auditChapter(e){this.setData({auditC:+e.detail.value});this.render()},
  pickSpell(e){this.spell=+e.detail.value;this.render()},
  element(e){
    const value=e.detail.value.replace(/\D/g,'').slice(0,3)
    this.values[+dataset(e).i]=+value
    this.previous=[]
    this.render()
    return value
  },
  jewel(e){
    const addition=tools.attributes(this.b.byKey[dataset(e).key].more)
    this.previous.push(this.values)
    this.values=this.values.map((x,i)=>x+addition[i])
    this.render()
  },
  undo(){ if(this.previous.length) this.values=this.previous.pop();this.render() },
  mine(){this.own=!this.own;this.render()},
  snapshot(){
    if(this.snapshots.length>=3) return toast('请先删除一份分支存档')
    const title=this.b.steps[this.s.at].title
    const previous=this.s
    wx.showModal({title:'留下分支存档',editable:true,placeholderText:title,confirmText:'保存',confirmColor:'#883e2e',
      success:res=>{
        if(!res.confirm) return
        if(previous!==this.s) return toast('进度已更新，请重新确认')
        const name=(res.content||'').trim().slice(0,80)||title.slice(0,80)
        if(this.change(s=>this.snapshots.unshift({name,stamp:Date.now(),state:clone(s)}))) this.render()
      }})
  },
  removeCopy(e){
    const snap=this.snapshots[+dataset(e).i]
    confirm('删除分支存档','将删除「'+snap.name+'」，当前进度不受影响。','删除',()=>{
      const i=this.snapshots ? this.snapshots.indexOf(snap) : -1
      if(i<0) return toast('分支已更新，请重新确认')
      this.change(()=>this.snapshots.splice(i,1))
      this.render()
    })
  },
  restore(e){
    const snap=this.snapshots[+dataset(e).i]
    wx.showActionSheet({itemList:['恢复此分支','保留已收集物品，再恢复'],success:res=>{
      if(!this.snapshots || !this.snapshots.includes(snap)) return toast('分支已更新，请重新确认')
      const dest=clone(snap.state)
      if(res.tapIndex===1){
        Object.keys(this.s.done).filter(k=>k.startsWith('b')).forEach(k=>{dest.done[k]=true})
        dest.high=Math.max(dest.high,this.s.high)
      }
      this.replace(dest,'恢复「'+snap.name+'」')
    }})
  },
  replace(dest,title){
    const room=this.snapshots.length<3
    const previous=this.s
    confirm(title,'将替换当前进度。'+(room?'替换前会自动备份当前进度。':'分支位已满，当前进度不会备份。'),'确认替换',()=>{
      if(previous!==this.s) return toast('进度已更新，请重新确认')
      if(this.change(s=>{
        if(room) this.snapshots.unshift({name:'替换前备份',stamp:Date.now(),state:s})
        this.s=dest
      },true)){
        this.setData({taskFilter:0,pending:false,resuming:false})
        this.switchTo('route')
      }
    })
  },
  importFile(){
    if(!wx.chooseMessageFile) return toast('当前客户端不支持选取文件')
    const previous=this.s
    wx.chooseMessageFile({count:1,type:'file',extension:['json'],success:res=>{
      const file=res.tempFiles[0]
      if(!file || file.size>4000000) return toast('不是可用的存档文件')
      wx.getFileSystemManager().readFile({filePath:file.path,encoding:'utf8',success:r=>{
        if(previous!==this.s) return toast('进度已更新，请重新确认')
        try { this.replace(book.imported(this.b,r.data),'导入这份进度？') }
        catch(err){toast(err instanceof SyntaxError?'文件格式不正确':err.message)}
      },fail:()=>toast('无法读取文件')})
    }})
  },
  exportFile(){
    const data=JSON.stringify({book:this.b.id,format:1,stamp:new Date().toISOString(),state:this.s})
    const fileName=this.b.id+'-像素罗盘.json'
    if(wx.downloadJSON) return wx.downloadJSON(fileName,data)
    if(!wx.shareFileMessage) return toast('当前客户端不支持分享文件')
    const fs=wx.getFileSystemManager(),filePath=wx.env.USER_DATA_PATH+'/journey-export.json'
    fs.writeFile({filePath,data,encoding:'utf8',success:()=>{
      wx.shareFileMessage({filePath,fileName,complete:()=>fs.unlink({filePath,fail:()=>{}})})
    },fail:()=>toast('无法写入文件')})
  },
  async sync(){
    await this.refresh()
    if(!this.closed) toast(this.data.notice||vault.status())
  },
  resolve(e){
    const side=dataset(e).side,b=this.b,previous=this.s
    confirm('选择保留的进度','保留'+(side==='cloud'?'云端':'本机')+'进度和分支，另一份将备份到本机。','确认',async()=>{
      if(this.b!==b || this.data.busy) return
      if(previous!==this.s) return toast('进度已更新，请重新确认')
      this.setData({busy:true})
      try{
        await vault.resolve(b.id,side)
      }catch(err){ toast(err.message||'同步失败') }
      finally{if(!this.closed) this.setData({busy:false})}
    })
  },
  recover(e){
    const id=+dataset(e).id,b=this.b,previous=this.s
    confirm('恢复同步备份','恢复这份进度及全部分支，当前版本会先备份到本机。','恢复',()=>{
      if(this.b!==b || this.data.busy) return
      if(previous!==this.s) return toast('进度已更新，请重新确认')
      try{vault.recover(b.id,id)}
      catch(err){toast(err.message||'恢复失败')}
    })
  },
  copyLink(e){wx.setClipboardData({data:this.b.sources[+dataset(e).i][1]})}
})
