import React, {useEffect,useState} from 'react'
import {useAccess} from '../access/AccessContext.jsx'
import {navigate} from '../router.js'
export const TOOL_INDEX = [
 {label:'Overview',to:'home',hint:'Team record and next action',icon:'dashboard'},
 {label:'Events & Data',to:'events',hint:'Discover events and official results',icon:'calendar',public:true},
 {label:'Match Day',to:'match-day',hint:'Next match, schedule and standings',icon:'zap'},
 {label:'Automatic Scouting',to:'intelligence?tab=teams',feature:'scouting',hint:'Event roster and partner recommendations',icon:'clipboard'},
 {label:'Scout Notes',to:'intelligence?tab=notes',feature:'scouting',hint:'Private observations and coverage',icon:'clipboard'},
 {label:'Team Lab',to:'intelligence?tab=lab',hint:'Team performance, history and comparisons',icon:'users'},
 {label:'Analytics',to:'intelligence?tab=analytics',feature:'metaModel',hint:'Season rankings and model evidence',icon:'grid'},
 {label:'Opponents & Counters',to:'intelligence?tab=strategy',feature:'counters',hint:'Opponent evidence and counter strategies',icon:'users'},
 {label:'Field Simulator',to:'simulation?tab=field',feature:'fieldSimulator',hint:'Override field and whiteboard',icon:'grid'},
 {label:'Match Simulation',to:'simulation?tab=match',feature:'simulation',hint:'Compare two score distributions',icon:'grid'},
 {label:'Monte Carlo Strategy Lab',to:'simulation?tab=strategy',feature:'simulation',hint:'Tactical comparisons and saved strategies',icon:'grid'},
 {label:'Alliance Strategy',to:'simulation?tab=alliance',feature:'allianceStrategy',hint:'Partner fit and saved alliance scenarios',icon:'users'},
 {label:'Tournament Outlook',to:'tournaments',feature:'simulation',hint:'Seed forecasts, What-If and draft scenarios',icon:'trophy'},
 {label:'Alliance Briefing',to:'match-day?view=brief',feature:'matchIntelligence',hint:'Confirmed responsibilities and driver plan',icon:'users'},
 {label:'Kiosk mode',to:'kiosk',hint:'Competition queue and match countdown',icon:'panel'},
 {label:'Rules & Q&A',to:'events?section=rules',public:true,hint:'Official manual and Q&A references',icon:'book'},
 {label:'Settings & Access',to:'settings',public:true,hint:'Workspace, preferences and sessions',icon:'settings'},
 {label:'Owner Control Center',to:'owner',owner:true,hint:'Authorized platform administration',icon:'settings'},
 {label:'Archive & Imports',to:'events?section=archive',owner:true,hint:'Owner data ingestion and provenance',icon:'clipboard'}
]
const KEY='override-lab:tool-pins'
export const readList=key=>{try{const value=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(value)?value.filter(v=>typeof v==='string'):[]}catch{return[]}}
export function useToolPins(){
 const [pins,setPins]=useState(()=>readList(KEY))
 useEffect(()=>{const sync=()=>setPins(readList(KEY));window.addEventListener('override-lab:pins',sync);window.addEventListener('storage',sync);return()=>{window.removeEventListener('override-lab:pins',sync);window.removeEventListener('storage',sync)}},[])
 const toggle=to=>{const old=readList(KEY),next=old.includes(to)?old.filter(p=>p!==to):[...old,to];try{localStorage.setItem(KEY,JSON.stringify(next))}catch{}setPins(next);window.dispatchEvent(new Event('override-lab:pins'))}
 return [pins,toggle]
}
export function toolAllowed(tool,access){return tool.owner?access.isOwner:(!tool.feature||access.can(tool.feature))&&((access.isOwner||access.isTeam)||tool.public)}
export default function ToolFavorites({event,manage=false}){
 const access=useAccess(),[pins,toggle]=useToolPins()
 const tools=TOOL_INDEX.filter(tool=>toolAllowed(tool,access)&&(manage||pins.includes(tool.to)))
 const go=path=>navigate(path+(event?(path.includes('?')?'&':'?')+'event='+encodeURIComponent(event):''))
 return <section className="tool-favorites" aria-label={manage?'Pin favorite tools':'Favorite tools'}>
 <div className="section-heading"><div><h2>{manage?'Your tool shortcuts':'Pinned tools'}</h2><p>Personal navigation shortcuts saved on this device.</p></div></div>
 {!tools.length&&<p className="small dim">Pin a tool in Search or in Settings → Preferences to keep it here.</p>}
 <div className="favorite-grid">{tools.map(tool=><article key={tool.to}><button className="favorite-open" onClick={()=>go(tool.to)}><strong>{tool.label}</strong><small>{tool.hint}</small></button><button className="favorite-pin" aria-label={(pins.includes(tool.to)?'Unpin ':'Pin ')+tool.label} aria-pressed={pins.includes(tool.to)} onClick={()=>toggle(tool.to)}>{pins.includes(tool.to)?'★':'☆'}</button></article>)}</div>
 </section>
}

// A discoverable directory backed by the same permission-aware index as Search and Pins.
// This adds an entry point only: it never invents tools, changes feature flags or restores retired routes.
const TOOL_GROUPS = [
  ['Compete', ['home', 'match-day', 'match-day?view=brief', 'kiosk']],
  ['Scout & teams', ['intelligence?tab=teams', 'intelligence?tab=notes', 'intelligence?tab=lab', 'intelligence?tab=analytics', 'intelligence?tab=strategy']],
  ['Strategy', ['simulation?tab=field', 'simulation?tab=match', 'simulation?tab=strategy', 'simulation?tab=alliance', 'tournaments']],
  ['Events & resources', ['events', 'events?section=rules', 'settings', 'owner', 'events?section=archive']]
]
export function ToolDirectory({event}) {
  const access = useAccess()
  const [pins,toggle] = useToolPins()
  const [query,setQuery] = useState('')
  const [group,setGroup] = useState('All')
  const allowed = TOOL_INDEX.filter(tool => toolAllowed(tool,access))
  const q = query.trim().toLowerCase()
  const groups = TOOL_GROUPS.map(([label, paths]) => ({label, tools: allowed.filter(tool => paths.includes(tool.to))})).filter(item=>item.tools.length)
  const visible = groups.filter(item=>group==='All'||item.label===group).map(item=>({...item,tools:item.tools.filter(tool=>!q||`${tool.label} ${tool.hint}`.toLowerCase().includes(q))})).filter(item=>item.tools.length)
  const count = visible.reduce((n,item)=>n+item.tools.length,0)
  function open(path) {
    navigate(path+(event&&!path.includes('event=')?(path.includes('?')?'&':'?')+'event='+encodeURIComponent(event):''))
  }
  return <details className="atlas-directory">
    <summary><div><span className="atlas-kicker">Tool directory</span><strong>Browse all {allowed.length} available tools</strong><small>Find exactly what you need, without hunting through tabs.</small></div><span className="atlas-directory-arrow" aria-hidden="true">⌄</span></summary>
    <div className="atlas-directory-body">
      <label className="atlas-directory-search"><span>Find a tool</span><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search by feature or task…" /></label>
      <div className="atlas-filter" role="group" aria-label="Tool category">
        {['All',...groups.map(item=>item.label)].map(label=><button key={label} type="button" aria-pressed={group===label} onClick={()=>setGroup(label)}>{label}</button>)}
      </div>
      <p className="tiny dim" role="status">{count} {count===1?'tool':'tools'} shown</p>
      {!count&&<p className="small dim">No tools match. Clear your search or choose another category.</p>}
      {visible.map(item=><section key={item.label} className="atlas-directory-group"><h3>{item.label}</h3><div className="favorite-grid">{item.tools.map(tool=><article key={tool.to}><button className="favorite-open" onClick={()=>open(tool.to)}><strong>{tool.label}</strong><small>{tool.hint}</small></button><button className="favorite-pin" aria-label={(pins.includes(tool.to)?'Unpin ':'Pin ')+tool.label} aria-pressed={pins.includes(tool.to)} onClick={()=>toggle(tool.to)}>{pins.includes(tool.to)?'★':'☆'}</button></article>)}</div></section>)}
    </div>
  </details>
}
