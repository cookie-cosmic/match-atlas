// Match Atlas public-beta identity and entitlements. Never equate a followed team
// number with membership in any legacy private workspace.
import { db, get, run, all } from './db.js'
import { createHash, randomUUID, randomBytes, timingSafeEqual } from 'node:crypto'
export const PROJECT_ID = String(process.env.ATLAS_FIREBASE_PROJECT_ID || 'vexx-ana').trim()
// Browser configuration is public metadata, not a service-account credential.
export function publicAuthConfig() {
  let cfg
  try {cfg=JSON.parse(process.env.ATLAS_FIREBASE_WEB_CONFIG||'null')} catch {throw err(503,'Account setup unavailable.')}
  if(!cfg||cfg.projectId!==PROJECT_ID||typeof cfg.apiKey!=='string'||!cfg.apiKey||cfg.authDomain!==PROJECT_ID+'.firebaseapp.com')throw err(503,'Account setup unavailable.')
  return {projectId:PROJECT_ID,apiKey:cfg.apiKey,authDomain:cfg.authDomain,...(typeof cfg.appId==='string'&&cfg.appId?{appId:cfg.appId}:{})}
}
export const FEATURES = Object.freeze({
  prediction: { free: 2, full: 25, period: 'day' },
  scouting: { free: 1, full: 8, period: 'trial' },
  alliance: { free: 1, full: 12, period: 'day' },
  tournament: { free: 1, full: 6, period: 'trial' }
})
export const err = (status, message) => Object.assign(new Error(message), { status })
export const validTeam = input => /^[0-9]{1,5}[A-Z]?$/.test(input || '')
const nowIso = () => new Date().toISOString()
db.exec(`
CREATE TABLE IF NOT EXISTS atlas_accounts(uid TEXT PRIMARY KEY, follow_team TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, disabled_at TEXT, full_until TEXT, request_at TEXT, decision TEXT);
CREATE TABLE IF NOT EXISTS atlas_usage(uid TEXT NOT NULL, feature TEXT NOT NULL, period TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid,feature,period));
CREATE TABLE IF NOT EXISTS atlas_reports(id TEXT PRIMARY KEY, uid TEXT NOT NULL, feature TEXT NOT NULL, basis TEXT NOT NULL, input TEXT NOT NULL, output TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(uid,feature,basis));
CREATE TABLE IF NOT EXISTS atlas_limits(feature TEXT PRIMARY KEY, free_limit INTEGER NOT NULL, full_limit INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS atlas_access_audit(id TEXT PRIMARY KEY, action TEXT NOT NULL, target_uid TEXT NOT NULL, at TEXT NOT NULL, detail TEXT);
CREATE TABLE IF NOT EXISTS atlas_owner_elevations(uid TEXT PRIMARY KEY, token_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, last_step INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS atlas_owner_attempts(uid TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS atlas_owner_attempts_idx ON atlas_owner_attempts(uid,at);
CREATE INDEX IF NOT EXISTS atlas_reports_uid_idx ON atlas_reports(uid,created_at);
CREATE TABLE IF NOT EXISTS atlas_support(id TEXT PRIMARY KEY, uid TEXT NOT NULL, email TEXT NOT NULL, subject TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, resolved_at TEXT);
CREATE INDEX IF NOT EXISTS atlas_support_uid_idx ON atlas_support(uid,created_at);
`)
let firebaseAuth
async function verifier(token) {
  if (!firebaseAuth) {
    const [{ initializeApp, getApps }, { getAuth }] = await Promise.all([import('firebase-admin/app'), import('firebase-admin/auth')])
    const app = getApps().find(x => x.name === 'match-atlas') || initializeApp({ projectId: PROJECT_ID }, 'match-atlas')
    firebaseAuth = getAuth(app)
  }
  return firebaseAuth.verifyIdToken(token)
}
export async function authenticate(header, verify = verifier) {
  const m = /^Bearer ([A-Za-z0-9._-]{20,12000})$/.exec(String(header || ''))
  if (!m) throw err(401, 'Sign in with Google to continue.')
  let claim
  try { claim = await verify(m[1]) } catch { throw err(401, 'Your sign-in could not be verified. Sign in again.') }
  if (!claim?.uid || typeof claim.uid !== 'string' || claim.uid.length > 128 || claim.email_verified !== true || claim.firebase?.sign_in_provider !== 'google.com') throw err(403, 'A verified Google account is required.')
  const at = nowIso(), identity=PROJECT_ID==='vexx-ana'?claim.uid:PROJECT_ID+':'+claim.uid
  run('INSERT OR IGNORE INTO atlas_accounts(uid,created_at,updated_at) VALUES(?,?,?)', identity, at, at)
  const row = get('SELECT * FROM atlas_accounts WHERE uid=?', identity)
  if (row.disabled_at) throw err(403, 'This account has been disabled.')
  const ownerEmail=String(process.env.ATLAS_OWNER_EMAIL||'').trim().toLowerCase()
  const isOwner=Boolean(ownerEmail&&typeof claim.email==='string'&&claim.email.trim().toLowerCase()===ownerEmail)
  if(isOwner&&!row.follow_team&&validTeam(process.env.ATLAS_OWNER_TEAM)) {
    run('UPDATE atlas_accounts SET follow_team=?,updated_at=? WHERE uid=? AND follow_team IS NULL',process.env.ATLAS_OWNER_TEAM,at,row.uid)
    row.follow_team=process.env.ATLAS_OWNER_TEAM
  }
  return {...row,isOwner,email:typeof claim.email==='string'?claim.email:null}
}
export function elevateOwner(uid,code,verifyStep,now=Date.now()) {
  run('DELETE FROM atlas_owner_attempts WHERE at<?',now-15*60000)
  if(get('SELECT COUNT(*) n FROM atlas_owner_attempts WHERE uid=? AND at>=?',uid,now-15*60000).n>=5)throw err(429,'Too many verification attempts. Try later.')
  run('INSERT INTO atlas_owner_attempts VALUES(?,?)',uid,now)
  const step=verifyStep(String(code||''),now),old=get('SELECT last_step FROM atlas_owner_elevations WHERE uid=?',uid)
  if(step==null||old&&step<=old.last_step)throw err(403,'Authenticator verification failed. Wait for a fresh code.')
  const token=randomBytes(32).toString('base64url'),expiresAt=now+15*60000
  run('INSERT INTO atlas_owner_elevations VALUES(?,?,?,?) ON CONFLICT(uid) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at,last_step=excluded.last_step',uid,reportBasis(token),expiresAt,step)
  run('DELETE FROM atlas_owner_attempts WHERE uid=?',uid)
  return {token,expiresAt}
}
export function ownerElevationValid(uid,token,now=Date.now()) {
  if(typeof token!=='string'||token.length!==43)return false
  const row=get('SELECT token_hash,expires_at FROM atlas_owner_elevations WHERE uid=?',uid)
  return Boolean(row&&row.expires_at>now&&timingSafeEqual(Buffer.from(row.token_hash,'hex'),Buffer.from(reportBasis(token),'hex')))
}
export function follow(uid, team) {
  const n = String(team || '').trim().toUpperCase()
  if (!validTeam(n)) throw err(400, 'Use a valid VEX team number.')
  run('UPDATE atlas_accounts SET follow_team=?,updated_at=? WHERE uid=? AND disabled_at IS NULL', n, nowIso(), uid)
  return get('SELECT * FROM atlas_accounts WHERE uid=?', uid)
}
export function usageContext(uid, feature, now = new Date(), isOwner = false) {
  const definition = FEATURES[feature]
  if (!definition) throw err(400, 'Unknown analysis tool.')
  const row = get('SELECT * FROM atlas_accounts WHERE uid=?', uid)
  if (!row || row.disabled_at) throw err(403, 'Account access unavailable.')
  const full = isOwner || Boolean(row.full_until && Date.parse(row.full_until) > now.getTime())
  const overrides = get('SELECT free_limit,full_limit FROM atlas_limits WHERE feature=?', feature)
  const limit = full ? overrides?.full_limit ?? definition.full : overrides?.free_limit ?? definition.free
  const period = full || definition.period === 'day' ? now.toISOString().slice(0,10) : 'one-time'
  const used = get('SELECT used FROM atlas_usage WHERE uid=? AND feature=? AND period=?', uid,feature,period)?.used || 0
  return { limit, used, remaining: Math.max(0,limit-used), period, full }
}
export function self(uid,isOwner=false) {
  const row = get('SELECT * FROM atlas_accounts WHERE uid=?', uid)
  if (!row || row.disabled_at) throw err(403, 'Account access unavailable.')
  return { team: row.follow_team, isOwner, fullUntil: row.full_until, fullAccess: isOwner || Boolean(row.full_until && Date.parse(row.full_until)>Date.now()), requestedAt: row.request_at, decision: row.decision,
    allowances: Object.fromEntries(Object.keys(FEATURES).map(k=>[k,usageContext(uid,k,new Date(),isOwner)])) }
}
export const reportBasis = material => createHash('sha256').update(JSON.stringify(material)).digest('hex')
export function existingReport(uid, feature, basis) {
  const r = get('SELECT id,output,created_at FROM atlas_reports WHERE uid=? AND feature=? AND basis=?',uid,feature,basis)
  return r ? { id:r.id, result:JSON.parse(r.output), createdAt:r.created_at, cached:true } : null
}
export function saveReport(uid, feature, basis, input, output, clock = new Date(), isOwner=false) {
  // No usage is charged for upstream errors or reopening an existing report.
  db.exec('BEGIN IMMEDIATE')
  try {
    const ctx=usageContext(uid,feature,clock,isOwner)
    const existing=existingReport(uid,feature,basis)
    if (existing) { db.exec('COMMIT');return existing }
    if (ctx.remaining<1) throw err(429,'Your free analysis allowance is used. Request Full Access or wait for your daily reset.')
    const id=randomUUID(),at=clock.toISOString()
    run('INSERT INTO atlas_usage(uid,feature,period,used) VALUES(?,?,?,1) ON CONFLICT(uid,feature,period) DO UPDATE SET used=used+1',uid,feature,ctx.period)
    run('INSERT INTO atlas_reports(id,uid,feature,basis,input,output,created_at) VALUES(?,?,?,?,?,?,?)',id,uid,feature,basis,JSON.stringify(input),JSON.stringify(output),at)
    db.exec('COMMIT')
    return { id,result:output,createdAt:at,cached:false }
  } catch(e) { db.exec('ROLLBACK');throw e }
}
export function listReports(uid) { return all('SELECT id,feature,input,created_at FROM atlas_reports WHERE uid=? ORDER BY created_at DESC LIMIT 50',uid).map(r=>({...r,input:JSON.parse(r.input)})) }
export function readReport(uid,id) { const r=get('SELECT id,feature,output,created_at FROM atlas_reports WHERE uid=? AND id=?',uid,id);if(!r)throw err(404,'Report not found.');return {id:r.id,feature:r.feature,result:JSON.parse(r.output),createdAt:r.created_at,cached:true} }
export function requestFull(uid) {
 const row=get('SELECT * FROM atlas_accounts WHERE uid=?',uid)
 if(!row?.follow_team)throw err(400,'Follow your team first.')
 if(row.request_at && row.decision==='pending')return self(uid)
 run('UPDATE atlas_accounts SET request_at=?,decision=?,updated_at=? WHERE uid=?',nowIso(),'pending',nowIso(),uid)
 return self(uid)
}
export function adminList() { return all('SELECT uid,follow_team,created_at,full_until,request_at,decision,disabled_at FROM atlas_accounts ORDER BY request_at DESC LIMIT 500') }
export function adminDecision(uid,action,expires) {
 const account=get('SELECT uid,disabled_at FROM atlas_accounts WHERE uid=?',uid)
 if(!account)throw err(404,'Account not found.')
 if(action==='grant'&&account.disabled_at)throw err(409,'Enable this account before granting access.')
 if(!['grant','deny','revoke','disable','enable'].includes(action))throw err(400,'Unknown account decision.')
 if(action==='grant' && (!Number.isFinite(Date.parse(expires))||Date.parse(expires)<=Date.now()||Date.parse(expires)>Date.now()+400*86400000))throw err(400,'Choose a future expiry within 400 days.')
 const at=nowIso()
 if(action==='grant')run('UPDATE atlas_accounts SET full_until=?,decision=?,updated_at=? WHERE uid=? AND disabled_at IS NULL',new Date(expires).toISOString(),'approved',at,uid)
 else if(action==='deny'||action==='revoke')run('UPDATE atlas_accounts SET full_until=NULL,decision=?,updated_at=? WHERE uid=?',action,at,uid)
 else run('UPDATE atlas_accounts SET disabled_at=?,updated_at=? WHERE uid=?',action==='disable'?at:null,at,uid)
 run('INSERT INTO atlas_access_audit VALUES(?,?,?,?,?)',randomUUID(),action,uid,at,action==='grant'?new Date(expires).toISOString():null)
 return {ok:true}
}
export function adminSetLimit(feature,freeLimit,fullLimit) {
 if(!FEATURES[feature]||![freeLimit,fullLimit].every(x=>Number.isInteger(x)&&x>=0&&x<=100)||fullLimit<freeLimit)throw err(400,'Invalid feature limit.')
 run('INSERT INTO atlas_limits VALUES(?,?,?) ON CONFLICT(feature) DO UPDATE SET free_limit=excluded.free_limit,full_limit=excluded.full_limit',feature,freeLimit,fullLimit)
 return {ok:true}
}

export function submitSupport(account,subject,message) {
 const title=String(subject||'').trim(), body=String(message||'').trim(), email=account.email
 if(!email||email.length>254||!email.includes('@'))throw err(403,'A verified email is needed for support.')
 if(title.length<4||title.length>120||body.length<10||body.length>2000)throw err(400,'Enter a subject of 4–120 characters and a message of 10–2,000 characters.')
 const at=nowIso(),since=new Date(Date.now()-86400000).toISOString()
 if(get('SELECT COUNT(*) n FROM atlas_support WHERE uid=? AND created_at>=?',account.uid,since).n>=3)throw err(429,'Support ticket limit reached. Please wait 24 hours.')
 const id=randomUUID()
 run('INSERT INTO atlas_support(id,uid,email,subject,message,created_at) VALUES(?,?,?,?,?,?)',id,account.uid,email,title,body,at)
 return {id,status:'open',createdAt:at}
}
export const ownSupport=uid=>all('SELECT id,subject,message,status,created_at,resolved_at FROM atlas_support WHERE uid=? ORDER BY created_at DESC LIMIT 25',uid)
export const adminSupport=()=>all('SELECT id,email,subject,message,status,created_at,resolved_at FROM atlas_support ORDER BY status ASC,created_at DESC LIMIT 200')
export function resolveSupport(id) {
 const row=get('SELECT id FROM atlas_support WHERE id=?',id)
 if(!row)throw err(404,'Support ticket not found.')
 run("UPDATE atlas_support SET status='resolved',resolved_at=? WHERE id=?",nowIso(),id)
 return {ok:true}
}
