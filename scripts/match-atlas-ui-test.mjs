/* Local-only browser regression with deterministic mock data and no production credentials. */
import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
const base=process.env.ATLAS_UI_URL||'http://127.0.0.1:3191'
const output=process.env.ATLAS_UI_OUTPUT||'/tmp/match-atlas-ui'
mkdirSync(output,{recursive:true})
const browser=await chromium.launch({...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),args:['--no-sandbox']})
const longName='Southlake Carroll January Override Tournament: High School Teams Only — Very Long Competition Name for Mobile Regression'
const now=new Date().toISOString()
const season={id:197,name:'VEX V5 Robotics Competition 2026-2027: Override',start:'2026-05-01'}
const event={sku:'VE-V5-26-00001',name:longName,start:'2027-01-16T00:00:00Z',city:'Southlake',status:'upcoming'}
const old={sku:'VE-V5-26-00002',name:'Earlier Official Event',start:'2026-12-18T00:00:00Z',status:'completed window'}
const matches=Array.from({length:5},(_,i)=>({key:'match-'+i,matchnum:i+1,round:2,division:'Main Division',red:['1234A','75019D'],blue:['77777B','99999C'],scheduled:'2027-01-16T15:00:00Z',completed:i<2,redScore:120,blueScore:90}))
const data={event,status:'upcoming',updatedAt:now,matches,roster:[{number:'1234A',name:'A very long name — Competition Robotics',grade:'High School'},{number:'75019D',name:'Paradigm',grade:'High School'},{number:'99999C',name:'Other Team',grade:'High School'}],rankings:[{team:'75019D',rank:1,wins:2,losses:0,ties:0}],skills:[{team:'75019D',rank:5,score:100}],awards:[]}
const account={team:'75019D',isOwner:true,fullAccess:true,allowances:Object.fromEntries(['prediction','scouting','alliance','tournament'].map(x=>[x,{remaining:2,limit:2,period:'daily'}]))}
const profile={profile:{wins:2,losses:0,ties:0,matches:2,winRate:1,avgScore:120,season:season.name,events:[event],form:[{own:120,opp:90,won:true,date:now,eventName:longName}]},dossier:{identity:{name:'Paradigm'},skills:{combined:100},awards:[]}}
async function fixture(page) {
 await page.route('**/src/auth.js*',route=>route.fulfill({contentType:'application/javascript',body:'export async function initAuth(cb){if(cb)queueMicrotask(()=>cb({uid:"fixture",displayName:"Synthetic Owner"}))}; export async function idToken(){return "synthetic"}; export async function login(){}; export async function logout(){}'}))
 await page.route('**/api/atlas/**',route=>{
   const path=new URL(route.request().url()).pathname.split('/api/atlas/')[1]
   let json={}; if(path==='seasons')json={seasons:[season,{id:196,name:'VEX V5 Robotics Competition 2025-2026: Push Back'}]}
   else if(path==='account')json=account
   else if(path==='events')json={events:[event,old]}
   else if(path==='event')json=data
   else if(path==='team'||path==='lookup')json=profile
   else if(path==='reports')json={reports:[]}
   else if(path==='support')json={tickets:[],email:'support@example.invalid'}
   else if(path==='analysis/prediction')json={id:'fixture',result:{model:{pA:.7,pB:.3,scoreA:{p50:90},scoreB:{p50:60}}}}
   return route.fulfill({json})
 })
}
async function inspect(page,width,label){
 const result=await page.evaluate(()=>({
   inner:innerWidth, docWidth:document.documentElement.scrollWidth, bodyWidth:document.body.scrollWidth, scale:visualViewport?.scale??1,
   overflow:[...document.querySelectorAll('.content > *, .appbar, .mobile-app-nav, .pageintro .row, .select-field, select, .card, .tabs')].filter(e=>e.getClientRects().length).map(e=>({tag:e.tagName,cls:e.className,right:Math.round(e.getBoundingClientRect().right),left:Math.round(e.getBoundingClientRect().left)})).filter(x=>x.right>innerWidth+1||x.left<0)
 }))
 assert.ok(result.docWidth<=width+1&&result.bodyWidth<=width+1&&result.inner<=width+1&&result.overflow.length===0, label+': '+JSON.stringify(result))
 assert.equal(result.scale,1,label+' zoom')
}
const errors=[]
try {
 for (const width of [320,360,390,430,768,1024,1440]) {
   const mobile=width<=430,ctx=await browser.newContext({viewport:{width,height:844},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?2:1,colorScheme:'light'})
   const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message))
   await fixture(p);await p.goto(base+'/#/hq')
   await p.getByRole('heading',{name:'Your competition desk.'}).waitFor()
   await p.getByText(longName,{exact:true}).first().waitFor()
   await inspect(p,width,'HQ '+width)
   for (const [route,title] of [['match','Match Day'],['intelligence','Intelligence'],['strategy','Strategy']]) {
      await p.locator(mobile?'.mobile-app-nav':'.side-nav').getByRole('link',{name:mobile?({match:'Match',intelligence:'Scout',strategy:'Strategy'}[route]):title,exact:true}).click()
      await p.getByRole('heading',{name:title,exact:true}).waitFor()
      const picker=p.getByRole('combobox',{name:'Team tournament'})
      await picker.locator('option',{hasText:longName}).waitFor({state:'attached'})
      if(route==='match') await p.locator('.match-queue').waitFor()
      if(route==='intelligence') await p.locator('.roster-table').waitFor()
      if(route==='strategy') await p.getByRole('heading',{name:'Match Predictor'}).waitFor()
      await inspect(p,width,route+' '+width)
      assert.ok(await picker.evaluate(e=>getComputedStyle(e).appearance==='none'&&getComputedStyle(e).backgroundRepeat==='no-repeat'), 'themed picker '+route)
      if(mobile)assert.ok(await picker.evaluate(e=>parseFloat(getComputedStyle(e).fontSize)>=16),'iOS zoom protection')
      if(route==='match'){await p.getByRole('button',{name:'Rankings',exact:true}).click();await p.locator('table').waitFor();await inspect(p,width,'rankings '+width);await p.getByRole('button',{name:'Schedule',exact:true}).click()}
      if(width===390||width===1440)await p.screenshot({path:output+'/'+route+'-'+width+'-light.png',fullPage:true})
      if(route==='strategy'){
        await picker.selectOption(old.sku)
        await p.waitForFunction(sku=>document.querySelector('[data-change="event"]').value===sku,old.sku)
        await p.getByRole('combobox',{name:'Prediction match'}).waitFor()
        await inspect(p,width,'strategy after event change '+width)
      }
   }
   await p.getByRole('button',{name:'Switch to dark mode'}).click()
   await p.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
   assert.equal(await p.locator('body').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(23, 34, 28)')
   await inspect(p,width,'dark strategy '+width)
   for(const selection of await p.locator('select:visible').all()){
     const css=await selection.evaluate(el=>({color:getComputedStyle(el).backgroundColor,repeat:getComputedStyle(el).backgroundRepeat}))
     assert.equal(css.color,'rgb(34, 48, 41)','dark picker background '+width)
     assert.equal(css.repeat,'no-repeat','singular chevron '+width)
   }
   if(width===390||width===1440)await p.screenshot({path:output+'/strategy-'+width+'-dark.png',fullPage:true})
   await p.reload();await p.getByRole('heading',{name:'Strategy',exact:true}).waitFor()
   assert.equal(await p.evaluate(()=>document.documentElement.dataset.theme),'dark')
   await p.getByRole('button',{name:'Switch to light mode'}).click()
   await p.waitForFunction(()=>document.documentElement.dataset.theme==='light')
   await ctx.close()
   console.log('PASS responsive routes, event picker, theme persistence',width)
 }
 assert.deepEqual(errors,[])
}finally{await browser.close()}
