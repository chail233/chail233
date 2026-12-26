import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

// Requires the authenticated GitHub CLI. Only query public, user-owned, non-fork repos.
const owner = 'chail233'
const now = Date.now()
const offset = 8 * 3600000
const local = new Date(now + offset)
const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 11, 1) - offset
const months = Array.from({ length: 12 }, (_, i) => {
  const date = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 11 + i, 1))
  return { key: date.toISOString().slice(0,7), label: date.toLocaleString('en-US',{month:'short',timeZone:'UTC'}), count: 0 }
})
const bytes = new Map(), seen = new Set()
const since = new Date(start).toISOString()
function api(query, variables) {
  const args = ['api', 'graphql', '-f', 'query=' + query]
  for (const [k,v] of Object.entries(variables)) if (v != null) args.push('-f', k + '=' + v)
  for (let attempt = 1; ; attempt++) {
    try {
      const result = JSON.parse(execFileSync('gh', args, {encoding:'utf8',maxBuffer:12*1024*1024,timeout:60000}))
      if (result.errors || !result.data) throw Error('Incomplete GitHub API response')
      return result.data
    } catch (e) {
      if(attempt === 3) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000*attempt)
    }
  }
}
const history = `history(first:100, since:$since, after:$cursor) {
  pageInfo {hasNextPage endCursor}
  nodes {oid authoredDate author {user {login}}}
}`
const base = `query($owner:String!, $after:String, $since:GitTimestamp!, $cursor:String) {
  user(login:$owner) {
    repositories(first:25, after:$after, orderBy:{field:NAME,direction:ASC}, ownerAffiliations:OWNER, privacy:PUBLIC, isFork:false) {
      pageInfo {hasNextPage endCursor}
      nodes {name isEmpty
        languages(first:100, orderBy:{field:SIZE,direction:DESC}) {totalSize edges {size node {name}}}
        defaultBranchRef {target {... on Commit {${history}}}}
      }
    }
  }
}`
const more = `query($owner:String!, $name:String!, $since:GitTimestamp!, $cursor:String) {
  repository(owner:$owner,name:$name) {defaultBranchRef {target {... on Commit {${history}}}}}
}`
let after, repos = 0
do {
  const page=api(base,{owner,after,since}).user.repositories
  for (const repo of page.nodes) {
    if (repo.name.toLowerCase() === owner || repo.isEmpty) continue
    repos++
    let remaining=repo.languages.totalSize
    for(const {size,node} of repo.languages.edges) {
      bytes.set(node.name,(bytes.get(node.name)||0)+size)
      remaining-=size
    }
    if(remaining>0) bytes.set('Other',(bytes.get('Other')||0)+remaining)
    let list=repo.defaultBranchRef.target.history
    for(;;){
      for(const item of list.nodes) {
        if(item.author?.user?.login?.toLowerCase()!==owner || seen.has(item.oid)) continue
        const time=Date.parse(item.authoredDate)
        if(time<start || time>now) continue
        seen.add(item.oid)
        const key=new Date(time+offset).toISOString().slice(0,7)
        months.find(m=>m.key===key).count++
      }
      if(!list.pageInfo.hasNextPage) break
      list=api(more,{owner,name:repo.name,since,cursor:list.pageInfo.endCursor}).repository.defaultBranchRef.target.history
    }
  }
  after=page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null
}while(after)
if(!repos || !bytes.size) throw Error('No public language data returned')
const data = {repos, bytes:Object.fromEntries(bytes),months, total:seen.size}
console.log(JSON.stringify(data))
const escapeXML = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const label = (x,y,s,size=17,fill='#cdcfe7',anchor='start',weight=400) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}">${escapeXML(s)}</text>`
function frame(title,summary,parts) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="492" height="296" viewBox="0 0 492 296" role="img">
<title>${escapeXML(title)}</title><desc>${escapeXML(summary)}</desc>
<style>text{font-family:Consolas,"Liberation Mono",monospace}</style>
<rect x="1" y="1" width="490" height="294" rx="12" fill="#0f122b" stroke="#373954" stroke-width="2"/>
${parts.join('\n')}</svg>\n`
}
function languages(d){
  const colors=['#89ecda','#b7a7ff','#ffa78a','#7fb9ff','#f9d880','#ef9ccd','#777b9e']
  const all=Object.entries(d.bytes).filter(([key])=>key!=='Other').sort((a,b)=>b[1]-a[1])
  const total=Object.values(d.bytes).reduce((a,b)=>a+b,0)
  // Retain the three languages named in the bio, even if their rank changes.
  const names=new Set(['Go','TypeScript','C++'].filter(k=>d.bytes[k]))
  for (const [key] of all) if(names.size<6) names.add(key)
  const list=all.filter(([key])=>names.has(key))
  const rest=total-list.reduce((s,[,v])=>s+v,0)
  if(rest)list.push(['Other',rest])
  const items=[label(26,41,'Languages',25,'#f9f6ed','start',700),label(466,40,'by bytes',17,'#acadc9','end')]
  let x=26
  list.forEach(([key,amount],i)=>{
    const pct=amount/total, y=104+i*26, w=440*pct
    items.push(`<rect x="${x.toFixed(2)}" y="61" width="${w.toFixed(2)}" height="12" fill="${colors[i]}"/>
<rect x="27" y="${y-12}" width="11" height="11" fill="${colors[i]}"/>`)
    x+=w
    items.push(label(52,y,key,19,'#e2e2f3'),label(465,y,pct<.0005?'<0.1%':(pct*100).toFixed(1)+'%',18,colors[i],'end'))
  })
  return frame('Languages by code size',list.map(([k,v])=>k+' '+v+' bytes').join(', '),items)
}
function commits(d) {
  const first=d.months[0], last=d.months.at(-1)
  const range=first.label+' '+first.key.slice(0,4)+' – '+last.label+' '+last.key.slice(0,4)
  const items=[label(26,41,'Commits',25,'#f9f6ed','start',700),label(466,40,range,17,'#acadc9','end'),label(24,96,d.total.toLocaleString('en-US'),46,'#8cead9','start',700),label(466,91,'@chail233',18,'#bdb9da','end')]
  const high=Math.max(1,...d.months.map(m=>m.count))
  for(const y of [152,197,242])items.push(`<path d="M24 ${y}H468" stroke="#383a5b" stroke-dasharray="3 5"/>`)
  d.months.forEach(({key,count,label:month},i)=>{
    const x=42+i*37, h=110*count/high, c=i===11?'#ffa886':count===high?'#89ecda':'#a99bf7'
    items.push(`<g><title>${key} · ${count} commits</title>
<rect x="${x-11}" y="${242-h}" width="22" height="${h}" fill="${c}"/></g>`)
    items.push(label(x,233-h,count,15,count?'#f1ecff':'#999abc','middle'),label(x,270,month,15,'#cdcde3','middle'))
  })
  return frame('Commits by month',range+' · '+d.total+' commits. '+d.months.map(m=>m.key+' '+m.count).join(', '),items)
}
for (const [name,content] of [['languages',languages(data)],['commits',commits(data)]]) {
  writeFileSync('assets/'+name+'.svg',content)
}

