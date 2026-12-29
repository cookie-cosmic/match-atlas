import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
process.env.VEX_DATA_DIR=mkdtempSync(join(tmpdir(),'atlas-tests-'))
process.env.ATLAS_OWNER_EMAIL='owner@example.invalid'
process.env.ATLAS_OWNER_TEAM='75019D'
const s=await import('../server/atlas-accounts.js')
const {forecastMatch,historicalAnalysis}=await import('../server/atlas-api.js')
const {atlasOwnerTotpStep,totpAt}=await import('../server/access.js')
const fakeClaim=(uid,email='member@example.invalid')=>({uid,email,email_verified:true,firebase:{sign_in_provider:'google.com'}})
const login=(uid,email)=>s.authenticate('Bearer '+ 'a'.repeat(24),async()=>fakeClaim(uid,email))
test('verified Google account only; owner email exact and case-insensitive',async()=>{
 assert.rejects(s.authenticate('x'),{status:401})
 assert.rejects(s.authenticate('Bearer '+'a'.repeat(24),async()=>({...fakeClaim('bad'),email_verified:false})),{status:403})
 const a=await login('owner','Owner@Example.Invalid'), b=await login('member','owner@example.invalid.other')
 assert.equal(a.isOwner,true);assert.equal(a.follow_team,'75019D');assert.equal(b.isOwner,false);assert.equal(b.follow_team,null)
})
test('follow is personalization, not legacy access',async()=>{
 const a=await login('follower');s.follow(a.uid,'1234a')
 assert.equal(s.self(a.uid).team,'1234A');assert.equal(s.self(a.uid).isOwner,false)
 assert.throws(()=>s.follow(a.uid,'not a team'),{status:400})
})
test('quota atomic, cached copies free, daily windows reset',async()=>{
 const a=await login('quota'),b=await login('other'),day=new Date('2026-12-29T01:00:00Z')
 const basis=s.reportBasis({sku:'synthetic',match:1})
 const r=s.saveReport(a.uid,'prediction',basis,{}, {test:true},day)
 assert.equal(s.saveReport(a.uid,'prediction',basis,{}, {},day).cached,true)
 assert.equal(s.usageContext(a.uid,'prediction',day).remaining,1)
 s.saveReport(a.uid,'prediction','second',{}, {},day)
 assert.throws(()=>s.saveReport(a.uid,'prediction','third',{}, {},day),{status:429})
 assert.equal(s.usageContext(a.uid,'prediction',new Date('2026-12-30T01:00:00Z')).remaining,2)
 assert.equal(s.usageContext(b.uid,'prediction',day).remaining,2)
 assert.throws(()=>s.readReport(b.uid,r.id),{status:404})
})
test('trial persists across calendar date; owner and approved beta have full allowance',async()=>{
 const a=await login('scout')
 s.saveReport(a.uid,'scouting','1',{}, {},new Date('2026-12-29T00:00:00Z'))
 assert.equal(s.usageContext(a.uid,'scouting',new Date('2027-01-01T01:00:00Z')).remaining,0)
 s.adminDecision(a.uid,'grant',new Date(Date.now()+86400000).toISOString())
 assert.equal(s.self(a.uid).fullAccess,true);assert.equal(s.self('owner',true).fullAccess,true)
 s.adminDecision(a.uid,'disable');assert.throws(()=>s.adminDecision(a.uid,'grant',new Date(Date.now()+86400000).toISOString()),{status:409})
 await assert.rejects(login(a.uid),{status:403})
})
test('authenticator step-up expires, cannot be replayed or shared',async()=>{
 process.env.OWNER_TOTP_SECRET='JBSWY3DPEHPK3PXP'
 const at=Date.now(),code=totpAt(process.env.OWNER_TOTP_SECRET,{now:at})
 const result=s.elevateOwner('owner',code,atlasOwnerTotpStep,at)
 assert.equal(s.ownerElevationValid('owner',result.token,at),true)
 assert.equal(s.ownerElevationValid('member',result.token,at),false)
 assert.equal(s.ownerElevationValid('owner',result.token,at+16*60000),false)
 assert.throws(()=>s.elevateOwner('owner',code,atlasOwnerTotpStep,at),{status:403})
})
test('historical forecasts exclude target and future scores',()=>{
 const mk=(n,score,completed=true)=>({key:'match-'+n,division:'A',round:2,instance:1,matchnum:n,scheduled:new Date(Date.UTC(2026,11,20,0,n)).toISOString(),red:['111A','222A'],blue:['333A','444A'],redScore:score,blueScore:20,completed})
 const rows=[mk(1,20),mk(2,30),mk(3,40),mk(4,50),mk(5,60),mk(6,70)]
 const data={event:{sku:'VE-V5-26-123'},matches:rows,roster:['111A','222A','333A','444A'].map(number=>({number})),rankings:[],skills:[],awards:[]}
 const prediction=forecastMatch(data,'match-5')
 assert.equal(prediction.earlierMatches,4)
 rows[4].redScore=999;rows[5].redScore=999
 assert.deepEqual(forecastMatch(data,'match-5').model,prediction.model)
 assert.throws(()=>forecastMatch(data,'match-2'),{status:422})
 assert.equal(historicalAnalysis(data,'111A').completed,6)
})
test('support uses verified sender email and isolates tickets',async()=>{
 const a=await login('supporter','supporter@example.invalid'),b=await login('another-supporter')
 const t=s.submitSupport(a,'Account help','My Google sign in request is failing.')
 assert.equal(s.ownSupport(a.uid).length,1)
 assert.equal(s.ownSupport(b.uid).length,0)
 assert.equal(s.ownSupport(a.uid)[0].email,undefined)
 assert.equal(s.adminSupport().find(x=>x.id===t.id).email,'supporter@example.invalid')
 s.submitSupport(a,'More help','Another legitimate support issue.')
 s.submitSupport(a,'Third issue','A third legitimate support issue.')
 assert.throws(()=>s.submitSupport(a,'Fourth issue','A fourth issue, beyond daily limit.'),{status:429})
 s.resolveSupport(t.id)
 assert.equal(s.ownSupport(a.uid).find(x=>x.id===t.id).status,'resolved')
})

test('public Firebase configuration rejects other projects and excludes private fields',()=>{
 const prior=process.env.ATLAS_FIREBASE_WEB_CONFIG
 try {
  const cfg={projectId:s.PROJECT_ID,authDomain:s.PROJECT_ID+'.firebaseapp.com',apiKey:'public-test',appId:'test-app',private_key:'not-public'}
  process.env.ATLAS_FIREBASE_WEB_CONFIG=JSON.stringify(cfg)
  assert.deepEqual(s.publicAuthConfig(),{projectId:cfg.projectId,authDomain:cfg.authDomain,apiKey:cfg.apiKey,appId:cfg.appId})
  process.env.ATLAS_FIREBASE_WEB_CONFIG=JSON.stringify({...cfg,projectId:'other-project'})
  assert.throws(()=>s.publicAuthConfig(),{status:503})
 }finally{if(prior===undefined)delete process.env.ATLAS_FIREBASE_WEB_CONFIG;else process.env.ATLAS_FIREBASE_WEB_CONFIG=prior}
})
