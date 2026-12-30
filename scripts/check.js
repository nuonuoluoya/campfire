// node scripts/check.js [--wechat] [--release]
// 计算实际文件字节并拒绝超出工程预算的改动。微信最终代码包仍由开发者工具确认。
const path = require('node:path')
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
const vm = require('node:vm')
const base=path.resolve(__dirname,'..')
const project=require('../project.config.json')
const config=require('../miniprogram/config')
const root=path.join(base,project.miniprogramRoot)
const budget=1800000
const report={}
const bytes=dir=>fs.readdirSync(dir,{withFileTypes:true}).reduce((sum,f)=>{
  const file=path.join(dir,f.name)
  if(f.isSymbolicLink()) throw Error('前端不应包含符号链接 '+file)
  if(f.isDirectory()) return sum+bytes(file)
  const size=fs.statSync(file).size
  const type=path.extname(file)
  if(type==='.js') new vm.Script(fs.readFileSync(file,'utf8'),{filename:file})
  if(type==='.json') JSON.parse(fs.readFileSync(file,'utf8'))
  const segment=path.relative(root,file).split(path.sep)[0]
  const k=['data','assets','lib','pages'].includes(segment)?segment:'app'
  report[k]=(report[k]||0)+size
  return sum+size
},0)
const total=bytes(root)
console.table(report)
console.log('前端文件共 '+total+' 字节，距 2,000,000 字节还余 '+(2000000-total)+' 字节。')
if(total>budget) throw Error('前端超过 1,800,000 字节工程预算，请检查资源与依赖')
if (!fs.readFileSync(path.join(base,'server/core.js')).equals(fs.readFileSync(path.join(base,'cloudfunctions/journal/core.js'))))
  throw Error('两个后端的存档校验逻辑未同步，请检查差异')
if(process.argv.includes('--wechat')){
  const bin=process.env.WX_COMPILERS || 'D:/微信web开发者工具/resources/app.asar.unpacked/node_modules/wcc-exec'
  function compile(name,files){
    const result=spawnSync(path.join(bin,name+'.exe'),files,{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024})
    if(result.error) throw result.error
    if(result.status!==0||!result.stdout) throw Error(name+' 编译失败，退出码 '+result.status+' '+result.stderr)
    if(name==='wcc') new vm.Script(result.stdout)
    console.log(name+' 编译成功，输出 '+Buffer.byteLength(result.stdout)+' 字节')
  }
  compile('wcc',['./pages/desk/index.wxml'])
  compile('wcsc',['-pc','2','./app.wxss','./pages/desk/index.wxss','./assets/icons.wxss'])
}
if(process.argv.includes('--release')){
  if(!/^wx[a-z0-9]{16}$/i.test(project.appid)) throw Error('上线前先绑定正式 AppID')
  if(!config.apiBase && !config.cloudEnv) throw Error('尚未启用按微信账号隔离的存档服务')
  if(config.apiBase && !/^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9._~-]+)*$/i.test(config.apiBase)) throw Error('自建存档服务必须使用有效的 HTTPS 前缀')
  if(config.catalogUrl && !/^https:\/\//.test(config.catalogUrl)) throw Error('远端目录地址必须使用 HTTPS')
  if(!config.catalogUrl) console.warn('未配置远端目录，上线后只会显示内置攻略。')
}
