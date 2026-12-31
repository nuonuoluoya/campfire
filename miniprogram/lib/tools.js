// 保留原攻略的章节参考数据与旧存档统计列顺序。其他书册沿用分支复查。
const limits=Object.assign(Object.create(null),{
 first:[[52,14,31,10,3,32],[118,28,78,29,9,77],[205,45,123,44,15,108],[301,63,171,58,26,150],[395,73,245,68,33,212]],
 second:[[16,3,19,4,2,29],[57,14,61,15,4,84,9],[120,27,104,26,6,134,20],[169,39,157,39,10,168,21],[218,49,196,45,12,223,21],[288,63,239,58,15,294,22],[320,68,256,62,18,325,22],[332,69,300,67,20,435,22],[452,87,342,80,25,435,26],[452,87,410,87,26,566,26]]
})
const fields=['BP','委托','战斗手册','料理','书籍','宝箱','鱼种']
const advice=['检查回报与额外加分条件。','检查布告栏以外的委托和回报。','留意召唤物、增援与同名变体。','吃过后确认已登录手册。','核对报刊和限时赠书。','重查岔路、楼层切换与魔兽箱。','换钓点和鱼饵，提前钓到也正常。']
const hasBranchReview=id=>!limits[id]

// 主线结局有时早于扩展剧情或新周目。只对已核对的书册版本启用，改版后仍可手动标记。
const endings = {
  yijian: { '48dc73e0':'r52-6', '948b7688':'r52-6', 'd98f17e0':'r52-6', '51587c91':'r52-6', '11d8cdcc':'r52-6', 'ef879f9a':'r52-6', '6e527f99':'r52-6', '46632c6e':'r52-6' },
  first:  { f78d1284:'r32-3', '2c731b5f':'r32-3', d3299bf1:'r32-3', '693f529e':'r32-3', ca2ce98c:'r32-3' },
  second: { '944eb363':'r42-4', b0a95cf6:'r42-4', 'b6c69f2e':'r42-4', fc6933fa:'r42-4', f269d6ee:'r42-4', '73bbafd9':'r42-4' },
  kcd2:   { '0565b3a4':'r41-1', '6d81f002':'r41-1' },
  bg3:    { '1f3f494b':'r48-1', '52622c23':'r48-1' },
  witcher:{ '9b541733':'r23-2', '19680ce1':'r23-2' },
  rdr2:   { '3126cba2':'r26-1', '618637ea':'r26-1' },
  ds1:    { fde0bca4:'r15-1', d13b4a6b:'r15-1' },
  ds2:    { '25555947':'r16-1', '2cc4f716':'r16-1' },
  wukong: { '449da48d':'r39-1', '04ff7a1e':'r39-1' },
  phantom:{ af64afce:'r39-0', '2084e218':'r39-0' },
  re4:    { af389473:'r45-2', '05d7c89b':'r45-2' }
}
const endingKey=meta=>(endings[meta.id] || {})[meta.rev]
const elements=['地','水','火','风','时','空','幻']
function attributes(str) {
  return elements.map(e=>{
    const m=str.match(new RegExp(e+'\\s*(\\d+)'))
    return m ? Number(m[1]) : 0
  })
}
function describe(values) {
  return values.map((x,i)=>x?elements[i]+x:'').filter(Boolean).join(' · ')
}
function calculate(book,s,index,values,own) {
  const high=book.steps[s.high].c
  const spells=book.magic.rows.filter(r=>r.c<=high)
  if(!spells.length) return null
  const goal=attributes(spells[index].action)
  const lack=goal.map((x,i)=>Math.max(0,x-values[i]))
  const jewels=book.quartz.rows.filter(r=>r.c<=high && (!own||s.done[r.key])).map(r=>{
    const add=attributes(r.more)
    return {key:r.key,title:r.title,desc:describe(add),score:add.reduce((sum,x,i)=>sum+Math.min(x,lack[i]),0)}
  }).filter(r=>r.score).sort((a,b)=>b.score-a.score).slice(0,8)
  return { names:spells.map(r=>r.title), index, need:describe(goal), lack:describe(lack), jewels, own,
    values:elements.map((e,i)=>({e,v:values[i]||''})) }
}
module.exports={hasBranchReview,endingKey,chapterReference:{limits,fields,advice},attributes,calculate}
