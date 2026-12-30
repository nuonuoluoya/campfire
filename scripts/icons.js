const fs = require('node:fs')
const path = require('node:path')
const dir = path.join(__dirname,'../../行旅手记')
const src = fs.readFileSync(path.join(dir,fs.readdirSync(dir).find(f=>/^01-.*\.html$/.test(f))),'utf8')
const root = path.join(__dirname,'../miniprogram')
fs.writeFileSync(path.join(root,'assets/NOTICE.txt'), src.match(/<!-- (ISC License[\s\S]*?) -->/)[1])
function uri(svg) { return "url('data:image/svg+xml;base64," + Buffer.from(svg).toString('base64') + "')" }
const svg = src.match(/<svg class="rose"[\s\S]+?<\/svg>/)[0]
 .replace('class="rose"', 'xmlns="http://www.w3.org/2000/svg"')
 .replace(/currentColor/g,'#754b2c').replace(/var\(--paper\)/g,'#fff8e6')
 .replace(/<g id="needle".*?<\/g>\s*<use.*?rotate\(270\)"\/>/s,
   [0,90,180,270].map(a=>'<g transform="rotate('+a+')" stroke-width=".8"><path d="M0,-24 4,0 H-4Z" fill="#fff8e6"/><path d="M0,-24 4,0 H0Z" fill="'+(a===0?'#a23724':'#754b2c')+'"/><path d="M-14 -14 -2 -5 -5 -2Z" fill="#af8147"/></g>').join(''))
const css = ['.rose{background-image:'+uri(svg)+'}']
for(const m of src.matchAll(/<symbol id="i(\w+)" viewBox="0 0 24 24">(.+?)<\/symbol>/g)) {
 const icon = '<svg xmlns="http://www.w3.org/2000/svg" fill="none" stroke="black" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24">'+m[2]+'</svg>'
 css.push('.i-'+m[1]+'{-webkit-mask-image:'+uri(icon)+'}')
}
fs.writeFileSync(path.join(root,'assets/icons.wxss'),css.join('\n')+'\n')
