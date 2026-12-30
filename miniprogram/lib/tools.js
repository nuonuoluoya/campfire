// 来自三册原版的累计参考值。按游戏 ID 启用，其他游戏保持通用的漏项复查。
const limits=Object.assign(Object.create(null),{
 first:[[52,14,31,10,3,32],[118,28,78,29,9,77],[205,45,123,44,15,108],[301,63,171,58,26,150],[395,73,245,68,33,212]],
 second:[[16,3,19,4,2,29],[57,14,61,15,4,84,9],[120,27,104,26,6,134,20],[169,39,157,39,10,168,21],[218,49,196,45,12,223,21],[288,63,239,58,15,294,22],[320,68,256,62,18,325,22],[332,69,300,67,20,435,22],[452,87,342,80,25,435,26],[452,87,410,87,26,566,26]]
})
const fields=['BP','委托','战斗手册','料理','书籍','宝箱','鱼种']
const advice=['检查回报与额外加分条件。','检查布告栏以外的委托和回报。','留意召唤物、增援与同名变体。','吃过后确认已登录手册。','核对报刊和限时赠书。','重查岔路、楼层切换与魔兽箱。','换钓点和鱼饵，提前钓到也正常。']
function audit(book,s,c) {
  const goals=(limits[book.id]||[])[c]||[]
  return goals.map((goal,i)=>{
    const k=c+':'+i, value=s.stats[k]||'', diff=goal-Number(value)
    const gap=value===''?'待填':diff===0?'相符':diff>0?'差 '+diff:'多 '+(-diff)
    return {k,label:fields[i],value,goal,gap,tip:value && diff>0 ? advice[i] : ''}
  })
}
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
module.exports={limits,audit,attributes,calculate}
