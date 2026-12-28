import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import AxeBuilder from '@axe-core/playwright'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
const out = process.env.ATLAS_SCREENSHOT_DIR || join(tmpdir(),'override-atlas-screenshots');mkdirSync(out,{recursive:true})
const browser = await chromium.launch({...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'}),args:['--no-sandbox']})
const base=(process.env.ATLAS_TEST_URL||'http://127.0.0.1:4695')+'/#/'
const ctx=await browser.newContext({viewport:{width:1440,height:900}})
const page=await ctx.newPage(); const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(()=>{if(!localStorage.getItem('override-lab:session'))localStorage.setItem('override-lab:session','dominion-fixture-1A');localStorage.setItem('override-lab:theme','dark')})
const go=async(route='home')=>{await page.goto(base+route+(route.includes('?')?'&':'?')+'event=SYNTHETIC&season=9001');await page.locator('.atlas-section-title').waitFor({timeout:10000});}
try {
 // Explicit synthetic history fixture; no production request or credentials.
 await page.route('**/api/history?*', route=>route.fulfill({json:{matches:4,wins:2,losses:1,ties:1,avgScore:72,avgOpp:65,avgMargin:7,floor:40,ceiling:104,best:110,cv:.3,season:'Synthetic test season',events:[{name:'Synthetic fixture'}],form:[{own:85,opp:70,won:true},{own:60,opp:60,tied:true},{own:33,opp:70},{own:110,opp:60,won:true}]}}));
 await go(); await page.locator('.atlas-section-title').waitFor();await page.locator('.kpi-grid').waitFor();await page.locator('.atlas-directory summary').waitFor();
 assert.ok(await page.getByText('Season at a glance',{exact:true}).isVisible());
 await page.getByText('63%',{exact:true}).waitFor();assert.ok(await page.getByText('2–1–1',{exact:true}).isVisible());
 assert.equal(await page.locator('.kpi-grid .stat').first().evaluate(el=>getComputedStyle(el).animationName),'atlas-card-in');
 await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await page.locator('.kpi-grid .stat').first().evaluate(el=>getComputedStyle(el).animationName),'none');await page.emulateMedia({reducedMotion:'no-preference'});
 await page.evaluate(()=>document.documentElement.dataset.motion='reduced');assert.equal(await page.locator('.kpi-grid .stat').first().evaluate(el=>getComputedStyle(el).animationName),'none');await page.evaluate(()=>document.documentElement.dataset.motion='full');
 await page.waitForTimeout(650);
 await page.screenshot({path:join(out,'desktop.png'),fullPage:true});
 await page.locator('.atlas-directory summary').click();
 assert.equal(await page.locator('.atlas-directory .favorite-open').count(),17);
 assert.equal(await page.locator('.atlas-directory').getByText('Owner Control Center',{exact:true}).count(),0);
 await page.getByLabel('Find a tool',{exact:true}).fill('Monte Carlo');
 assert.equal(await page.locator('.atlas-directory .favorite-open').count(),1);
 await page.locator('.atlas-directory').getByRole('button',{name:'Pin Monte Carlo Strategy Lab',exact:true}).click();
 await page.getByRole('region',{name:'Favorite tools'}).getByText('Monte Carlo Strategy Lab',{exact:true}).waitFor();
 await page.locator('.atlas-directory').getByRole('button',{name:'Unpin Monte Carlo Strategy Lab',exact:true}).click();
 await page.getByLabel('Find a tool',{exact:true}).fill('');
 await page.getByRole('button',{name:'Scout & teams',exact:true}).click();
 assert.equal(await page.locator('.atlas-directory .favorite-open').count(),5);
 await page.getByRole('button',{name:'All',exact:true}).click();
 await page.screenshot({path:join(out,'directory.png'),fullPage:true});
 let axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();console.log('A11y',axe.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})));assert.equal(axe.violations.length,0);
 await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.waitForTimeout(650);const lightAxe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();console.log('Light theme A11y',JSON.stringify(lightAxe.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}))));assert.equal(lightAxe.violations.length,0);await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.waitForTimeout(650);
 for(const width of [360,390,768,1024,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow '+width)}
 await page.setViewportSize({width:390,height:844});await page.locator('.atlas-directory summary').click();const brief=page.getByRole('button',{name:'Match briefing',exact:true});const bounds=await brief.boundingBox();assert.ok(bounds&&bounds.y+bounds.height<844,'briefing button fits first mobile viewport');await page.screenshot({path:join(out,'mobile.png'),fullPage:true});
 await page.locator('.atlas-directory summary').click();await page.getByLabel('Find a tool',{exact:true}).fill('Monte Carlo');await page.locator('.atlas-directory').getByRole('button',{name:/Monte Carlo Strategy Lab Tactical/}).click();assert.match(page.url(),/simulation\?tab=strategy.*event=SYNTHETIC/);
 await page.evaluate(()=>localStorage.setItem('override-lab:session','dominion-fixture-8H'));await page.reload();await go();await page.locator('.atlas-directory summary').click();assert.equal(await page.locator('.atlas-directory').getByText('Monte Carlo Strategy Lab',{exact:true}).count(),0);
 await page.evaluate(()=>localStorage.setItem('override-lab:session','dominion-owner'));await page.reload();await go();await page.locator('.atlas-directory summary').click();assert.equal(await page.locator('.atlas-directory').getByText('Owner Control Center',{exact:true}).count(),1);
 assert.deepEqual(errors,[]);console.log('Atlas directory, role gating, pins, filters, event context, motion preferences, responsive widths, and no uncaught errors: PASS')
}finally{await browser.close()}
