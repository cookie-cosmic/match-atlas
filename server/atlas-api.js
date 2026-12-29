// Public-beta API. Public data and user accounts are deliberately separate from legacy team workspaces.
import * as store from './atlas-accounts.js'
import { db, get, run, all } from './db.js'
import { sendJson, readBody, matchKey } from './util.js'
import { ownerStatus, atlasOwnerTotpStep } from './access.js'
import { discoverSeasons, selectedSeason, seasonMismatch, programMismatch } from './season.js'
import { listSeasons, seasonSummary, getSeason } from './season-registry.js'
import { validateGameDefinition } from '../shared/game-definition.js'
import { validateTournamentRules, tournamentRules } from '../shared/dominion/rules.js'
import { RobotEvents, robotEventsToken } from './ingest/robotevents.js'
import { teamHistory } from './history.js'
import { teamDossier } from './team-dossier.js'
import { normalizeTournamentMatch } from './dominion.js'
import { buildEventIntelligence } from './event-intelligence.js'
import { buildRatings, isScored } from './engine/ratings.js'
import { simulateAlliances } from './engine/sim.js'
import { reconcileOfficial } from '../shared/dominion/standings.js'
import { simulateTournament } from '../shared/dominion/engine.js'

const {err,validTeam}=store
db.exec(`
CREATE TABLE IF NOT EXISTS atlas_event_cache(season TEXT NOT NULL,sku TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL,PRIMARY KEY(season,sku));
CREATE TABLE IF NOT EXISTS atlas_team_events(season TEXT NOT NULL,team TEXT NOT NULL,payload TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(season,team));
CREATE TABLE IF NOT EXISTS atlas_season_versions(season TEXT NOT NULL,version TEXT NOT NULL,data TEXT NOT NULL,reviewed_at TEXT NOT NULL,PRIMARY KEY(season,version));
`)
const token=()=>robotEventsToken()
const needSource=()=>{if(!token())throw err(503,'Official event data is unavailable: the server data connection is not configured.');return new RobotEvents(token())}
const teamNumber=v=>{const n=String(v||'').trim().toUpperCase();if(!validTeam(n))throw err(400,'Enter a valid VEX team number.');return n}
const skuCode=v=>{const s=String(v||'').trim().toUpperCase();if(!/^(?:RE|VE|VEX)-[A-Z0-9]{1,6}-[0-9]{2}-[0-9]+$/.test(s))throw err(400,'Invalid competition ID.');return s}
const asOf=v=>{const d=Date.parse(v);return Number.isFinite(d)?d:null}
const parse=async req=>{try{const v=JSON.parse(await readBody(req,32*1024));if(!v||typeof v!=='object'||Array.isArray(v))throw 0;return v}catch{throw err(400,'Invalid request body.')}}
const limits=new Map()
function rate(key,max) {
 const now=Date.now(),bucket=limits.get(key)
 if(!bucket||bucket.until<=now){if(limits.size>=3000)limits.delete(limits.keys().next().value);limits.set(key,{n:1,until:now+60000});return}
 if(bucket.n>=max)throw err(429,'Too many requests. Try again in a minute.')
 bucket.n++
}
const inflight=new Map()
async function once(key,work) {
 if(inflight.has(key))return inflight.get(key)
 if(inflight.size>=24)throw err(503,'Data queue is busy. Please retry shortly.')
 const p=Promise.resolve().then(work).finally(()=>inflight.delete(key));inflight.set(key,p);return p
}
async function seasonFor(id) {
 const chosen=id||get("SELECT value FROM meta WHERE key='atlas:active-season'")?.value||null
 const season=await selectedSeason(chosen,{token:token()})
 if(!season?.id)throw err(503,'A verified VEX season is required.')
 return season
}
function eventStatus(e,now=Date.now()){
 const start=asOf(e.start||e.start_date),end=asOf(e.end||e.end_date)
 if(start!=null&&start>now)return 'upcoming'
 if(end!=null&&end<now)return 'completed window'
 if(start!=null&&end!=null&&start<=now&&end>=now)return 'active event window'
 return 'schedule unverified'
}
const eventSummary=e=>({sku:e.sku,name:e.name,start:e.start,end:e.end,city:e.location?.city||null,region:e.location?.region||null,country:e.location?.country||null,status:eventStatus(e)})
async function teamEvents(team,season){
 const old=get('SELECT payload,updated_at FROM atlas_team_events WHERE season=? AND team=?',String(season.id),team)
 if(old&&Date.now()-Date.parse(old.updated_at)<5*60*1000)return {...JSON.parse(old.payload),cached:true,updatedAt:old.updated_at}
 try{return await once('te:'+season.id+':'+team,async()=>{
 const rows=await needSource().eventsForTeam(team,season.id),events=rows.filter(e=>e.sku&&!programMismatch(e)&&!seasonMismatch(season,{seasonId:e.season?.id,seasonName:e.season?.name,start:e.start})).map(eventSummary)
 const value={season:{id:season.id,name:season.name},team,events,source:'VEX Events',stale:false}
 const at=new Date().toISOString();run('INSERT INTO atlas_team_events VALUES(?,?,?,?) ON CONFLICT(season,team) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at',String(season.id),team,JSON.stringify(value),at);return {...value,updatedAt:at}
 })}catch(e){if(old)return {...JSON.parse(old.payload),stale:true,updatedAt:old.updated_at};throw e}
}
function normalizeBundle(bundle,sku){
 const matches=(bundle.matches||[]).map(m=>{
 const row={...m,sku,match_key:matchKey({...m,sku})}
 const normalized=normalizeTournamentMatch(row)
 return { ...normalized, status:normalized.completed?'scored':'awaiting official result' }
 })
 return {event:bundle.event, matches, roster:(bundle.teams||[]).map(t=>({number:t.number,name:t.name||null,grade:t.grade||null})),rankings:bundle.rankings||[],skills:bundle.skills||[],awards:bundle.awards||[],intake:bundle.intake||{},source:bundle.source||{provider:'robotevents'}}
}
async function eventData(sku,season){
 const old=get('SELECT payload,updated_at FROM atlas_event_cache WHERE season=? AND sku=?',String(season.id),sku)
 const oldValue=old?JSON.parse(old.payload):null
 const ttl=oldValue&&eventStatus(oldValue.event)==='active event window'?45000:oldValue&&eventStatus(oldValue.event)==='completed window'?12*3600000:5*60000
 if(old&&Date.now()-Date.parse(old.updated_at)<ttl)return {...oldValue,updatedAt:old.updated_at,stale:false}
 try{return await once('event:'+season.id+':'+sku,async()=>{
 const client=needSource(), official=await client.resolveEventId(sku)
 if(programMismatch(official)||seasonMismatch(season,{seasonId:official.season?.id,seasonName:official.season?.name,start:official.start}))throw err(400,'This event belongs to a different competition program or season.')
 const bundle=await client.fetchEventBundle(sku,{rosterOnly:eventStatus(official)==='upcoming',maxMatches:1500})
 const value=normalizeBundle(bundle,sku)
 if(String(value.event.seasonId)!==String(season.id))throw err(409,'Event season identity does not match.')
 // A partial refresh cannot replace a previous more complete official result set.
 if(oldValue&&!oldValue.intake?.truncated && value.intake?.truncated)throw err(503,'Upstream result set is incomplete.')
 const previous=new Map((oldValue?.matches||[]).filter(m=>m.completed).map(m=>[m.key,m]))
 const next=new Map(value.matches.map(m=>[m.key,m]))
 if([...previous.keys()].some(k=>!next.get(k)?.completed))throw err(503,'Refresh would discard previously reported scores; retaining the last successful version.')
 const at=new Date().toISOString();run('INSERT INTO atlas_event_cache VALUES(?,?,?,?) ON CONFLICT(season,sku) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at',String(season.id),sku,JSON.stringify(value),at);return {...value,updatedAt:at,stale:false}
 })}catch(e){if(old)return {...oldValue,updatedAt:old.updated_at,stale:true};throw e}
}
export function eventAnalytics(data,team){
 const matches=data.matches.map(m=>({key:m.key,red:m.red,blue:m.blue,redScore:m.redScore,blueScore:m.blueScore,scored:m.completed,scheduled:m.scheduled,division:m.division}))
 return buildEventIntelligence({roster:data.roster,matches,team,profiles:{}})
}
const asRow=m=>({match_key:m.key,division:m.division,round:m.round,instance:m.instance,matchnum:m.matchnum,scheduled:m.scheduled,red1:m.red[0],red2:m.red[1],red3:m.red[2],blue1:m.blue[0],blue2:m.blue[1],blue3:m.blue[2],red_score:m.completed?m.redScore:null,blue_score:m.completed?m.blueScore:null})
export function forecastMatch(data,key) {
 const target=data.matches.find(m=>m.key===key)
 if(!target)throw err(404,'Match not found in the official schedule.')
 const time=asOf(target.scheduled)
 if(target.completed&&time==null)throw err(422,'Historical match timing is unavailable; no hindsight forecast can be produced.')
 const earlier=data.matches.filter(m=>m.completed && m.key!==target.key && asOf(m.scheduled)!=null && (time==null ? asOf(m.scheduled)<Date.now():asOf(m.scheduled)<time) && m.division===target.division)
 if(earlier.length<4)throw err(422,'Not enough earlier scored matches to support a forecast.')
 const numbers=[...new Set(earlier.flatMap(m=>[...m.red,...m.blue]))].sort()
 if([...target.red,...target.blue].some(t=>!numbers.includes(t))||target.red.length!==2||target.blue.length!==2)throw err(422,'All four teams need earlier score evidence.')
 const ratings=buildRatings({sku:data.event.sku,matches:earlier.map(asRow),teams:numbers.map(number=>({number}))})
 const simulation=simulateAlliances({teamsA:target.red,teamsB:target.blue,ratings,n:2000})
 return {match:target.key,red:target.red,blue:target.blue,model:simulation,earlierMatches:earlier.length,basis:'Regularized event contribution model over matches with an earlier scheduled time; actual publication timestamps are unavailable, so historical results are an approximate replay, not a certified contemporaneous forecast.',actual:target.completed?{red:target.redScore,blue:target.blueScore}:null}
}
export function historicalAnalysis(data,team) {
 const a=eventAnalytics(data,team)
 return {kind:'historical',event:data.event,teams:a.teams,reviews:a.reviews,rankings:data.rankings,skills:data.skills,awards:data.awards,completed:data.matches.filter(m=>m.completed).length,remaining:data.matches.filter(m=>!m.completed).length,basis:'Published event results. No hypothetical result is substituted for an official outcome.'}
}
export async function tournamentOutlook(data,season,team) {
 if(eventStatus(data.event)==='completed window' || data.matches.every(m=>m.completed))return historicalAnalysis(data,team)
 const divs=[...new Set(data.matches.filter(m=>[...m.red,...m.blue].includes(team)).map(m=>m.division))]
 if(divs.length!==1)throw err(422,'A single verified team division is needed for tournament forecasts.')
 const matches=data.matches.filter(m=>m.division===divs[0]&&m.round===2)
 const completed=matches.filter(m=>m.completed)
 const teams=[...new Set(matches.flatMap(m=>[...m.red,...m.blue]))].sort()
 const rules=tournamentRules(season,data.event.start_date)
 if(!rules||data.intake?.truncated||!matches.length||completed.length<4||matches.some(m=>!m.participationKnown)||teams.length>100||!/^tournament$/i.test(data.event.eventType||''))throw err(422,'Reviewed tournament rules, complete participation and enough scores are required. Official standings remain available.')
 const rankings=data.rankings.filter(r=>r.division===divs[0])
 const base=reconcileOfficial(teams,matches,rankings,rules)
 const ratings=buildRatings({sku:data.event.sku,matches:completed.map(asRow),teams:teams.map(number=>({number}))})
 const profiles=Object.fromEntries(teams.map(t=>{const p=ratings.teams.get(t),n=p?.matches||0,spread=Math.max(ratings.sigmaMargin/2,p?.sdPoints||0,1);return [t,{mean:Math.max(0,p?.mu??ratings.eventMean),uncertainty:spread/Math.sqrt(n+2.5),variation:spread,awp:.5}]}))
 // Only bounded Quick runs are served. This is an experimental model, with explicit
 // uniform autonomous and AWP priors rather than invented robot capabilities.
 const result=await simulateTournament({rules,teams,matches,base:base.rows,profiles,team,target:Math.min(8,teams.length),trials:1000,seed:424242,elimination:false,autoPrior:{red:1/3,blue:1/3,tie:1/3},draft:{policy:'strength',unavailable:[],declineProbability:0}})
 return {kind:'forecast',event:data.event,division:divs[0],team:result.teams.find(t=>t.team===team),top:result.teams.slice(0,20),trials:result.trials,basis:result.evidence}
}
function counterSummary(profile){
 if(!profile||!profile.matches)return {available:false,items:[],basis:'No scored match data; tactical claims are withheld.'}
 const items=[]
 if(profile.sd!=null&&profile.avgScore!=null)items.push({title:'Prepare for score variability',detail:`Alliance score average ${profile.avgScore}; sample spread ${profile.sd}. Prepare a reliable plan and a backup for higher-scoring alliances.`,evidence:`${profile.matches} recorded matches; alliance-level scores.`})
 if(profile.avgMargin!=null)items.push({title:'Understand scoring margin',detail:`Average alliance margin ${profile.avgMargin} points. Compare partners and opposing alliances rather than assuming individual robot output.`,evidence:'Published match score pairs.'})
 return {available:items.length>0,items,basis:'Official alliance-level data cannot identify individual mechanisms or capabilities. No unsupported tactical claim is made.'}
}
function publicTeamCacheKey(team,season){return 'profile:'+season.id+':'+team}
async function profileData(team,season){return once(publicTeamCacheKey(team,season),async()=>{ const profile=await teamHistory(team,{seasonId:season.id,token:token()});return {profile,dossier:teamDossier(team,season)} })}

async function activateSeason(body){
 const id=String(body.season||''),season=getSeason(id)
 if(!season)throw err(404,'Season is not in the verified registry.')
 const definition=validateGameDefinition({...body.definition,seasonId:season.id})
 if(definition.tournament)definition.tournament={...validateTournamentRules(definition.tournament),reviewed:true}
 if(body.confirm!==true)throw err(400,'Explicit review confirmation is required.')
 const at=new Date().toISOString()
 db.exec('BEGIN IMMEDIATE')
 try {
 run('INSERT INTO atlas_season_versions VALUES(?,?,?,?)',String(season.id),definition.version,JSON.stringify(definition),at)
 const raw=get('SELECT data FROM season_registry WHERE id=?',season.registryId)
 const updated={...JSON.parse(raw.data),gameDefinition:definition}
 run('UPDATE season_registry SET data=? WHERE id=?',JSON.stringify(updated),season.registryId)
 run("INSERT INTO meta(key,value) VALUES('atlas:active-season',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",String(season.id))
 db.exec('COMMIT')
 }catch(e){db.exec('ROLLBACK');throw e}
 return {ok:true,season:season.id,version:definition.version}
}

export async function handleAtlas(req,res,parts,q,legacyAccess){
 const m=req.method,p=parts[1]||''
 try{
  // A bounded guest-wide request budget protects the single free-tier service.
  if(p==='auth-config'&&m==='GET'){rate('guest:auth-config',120);return sendJson(res,200,store.publicAuthConfig())}
  if(p==='seasons'&&m==='GET'){
    rate('guest:seasons',120);const data=await discoverSeasons();const manual=get("SELECT value FROM meta WHERE key='atlas:active-season'")?.value
    return sendJson(res,200,{...data,...seasonSummary(data.seasons),activeOverride:manual||null})
  }
  if(p==='team'&&m==='GET'){
    rate('guest:team',120);const team=teamNumber(q.get('team')),season=await seasonFor(q.get('season'))
    return sendJson(res,200,await profileData(team,season))
  }
  if(p==='admin'){
    const admin=await store.authenticate(req.headers.authorization)
    if(!admin.isOwner||!ownerStatus().mfa)throw err(403,'Verified owner identity and configured MFA required.')
    if(parts[2]==='elevate'&&m==='POST'){const b=await parse(req);return sendJson(res,200,store.elevateOwner(admin.uid,b.code,atlasOwnerTotpStep))}
    if(!store.ownerElevationValid(admin.uid,req.headers['x-atlas-owner']))throw err(403,'Step-up authenticator verification is required.')
    if(parts[2]==='support'&&m==='GET')return sendJson(res,200,{tickets:store.adminSupport()})
    if(parts[2]==='support'&&m==='POST'){const b=await parse(req);return sendJson(res,200,store.resolveSupport(String(b.id||'')))}
    if(parts[2]==='accounts'&&m==='GET')return sendJson(res,200,{accounts:store.adminList(),limits:all('SELECT * FROM atlas_limits'),defaults:store.FEATURES})
    if(parts[2]==='accounts'&&m==='POST'){const b=await parse(req);return sendJson(res,200,store.adminDecision(String(b.uid||''),b.action,b.expires))}
    if(parts[2]==='limits'&&m==='POST'){const b=await parse(req);return sendJson(res,200,store.adminSetLimit(b.feature,b.freeLimit,b.fullLimit))}
    if(parts[2]==='season'&&m==='POST')return sendJson(res,200,await activateSeason(await parse(req)))
    if(parts[2]==='season'&&m==='GET')return sendJson(res,200,{seasons:listSeasons(),versions:all('SELECT season,version,reviewed_at FROM atlas_season_versions')})
    throw err(404,'Unknown admin operation.')
  }
  const account=await store.authenticate(req.headers.authorization)
  rate('account:'+account.uid,45)
  if(p==='account'&&m==='GET')return sendJson(res,200,store.self(account.uid,account.isOwner))
  if(p==='follow'&&m==='POST'){const b=await parse(req);store.follow(account.uid,teamNumber(b.team));return sendJson(res,200,store.self(account.uid,account.isOwner))}
  if(p==='request-access'&&m==='POST')return sendJson(res,200,store.requestFull(account.uid))
  if(p==='support'&&m==='GET')return sendJson(res,200,{tickets:store.ownSupport(account.uid),email:process.env.ATLAS_SUPPORT_EMAIL||null})
  if(p==='support'&&m==='POST'){const b=await parse(req);return sendJson(res,200,store.submitSupport(account,b.subject,b.message))}
  if(p==='reports'&&m==='GET')return sendJson(res,200,parts[2]?store.readReport(account.uid,parts[2]):{reports:store.listReports(account.uid)})
  const season=await seasonFor(q.get('season'))
  if(p==='events'&&m==='GET'){if(!account.follow_team)throw err(400,'Follow a team to discover events automatically.');return sendJson(res,200,await teamEvents(account.follow_team,season))}
  if(p==='event'&&m==='GET'){rate('event-load:'+account.uid,20);const data=await eventData(skuCode(q.get('sku')),season);return sendJson(res,200,{...data,status:eventStatus(data.event),team:account.follow_team})}
  if(p==='lookup'&&m==='GET'){const data=await profileData(teamNumber(q.get('team')),season);return sendJson(res,200,{...data,counters:counterSummary(data.profile)})}
  if(p==='analysis'&&m==='POST'){
    const feature=parts[2],b=await parse(req)
    if(!store.FEATURES[feature])throw err(404,'Unknown analysis tool.')
    rate('analysis:'+account.uid,8)
    const selected=await seasonFor(b.season||q.get('season')),team=teamNumber(account.follow_team),sku=skuCode(b.sku)
    const data=await eventData(sku,selected)
    const input={season:String(selected.id),sku,team,match:feature==='prediction'?String(b.match||'').slice(0,200):null}
    const basis=store.reportBasis({version:'atlas-model-1',feature,input,seasonVersion:selected.gameDefinition?.version||null,matches:data.matches,roster:data.roster,rankings:data.rankings})
    const existing=store.existingReport(account.uid,feature,basis)
    if(existing)return sendJson(res,200,{...existing,allowances:store.self(account.uid,account.isOwner).allowances})
    if(store.usageContext(account.uid,feature,new Date(),account.isOwner).remaining<1)throw err(429,'Analysis limit reached. Request Full Access or wait for a daily reset.')
    let output
    if(feature==='prediction')output=forecastMatch(data,input.match)
    if(feature==='scouting'||feature==='alliance'){
      if(!data.matches.some(x=>x.completed))throw err(422,'No official scores are available for this event yet.')
      const a=eventAnalytics(data,team)
      output=feature==='scouting'?{event:data.event,teams:a.teams,upcoming:a.upcoming,basis:a.basis}:{event:data.event,recommendations:a.recommendations,basis:a.basis}
    }
    if(feature==='tournament')output=await tournamentOutlook(data,selected,team)
    const r=store.saveReport(account.uid,feature,basis,input,output,new Date(),account.isOwner)
    return sendJson(res,200,{...r,allowances:store.self(account.uid,account.isOwner).allowances})
  }
  throw err(404,'Unknown Match Atlas operation.')
 }catch(e){const status=Number.isInteger(e?.status)&&e.status>=400&&e.status<600?e.status:503;return sendJson(res,status,{error:status===503?'Data or analysis is temporarily unavailable. Retry later; prior reports are preserved.':e.message})}
}
