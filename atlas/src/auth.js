// The public browser configuration is selected by the trusted Match Atlas API.
// Hosting and Authentication can belong to different Firebase projects.
// No credentials or feature flags are trusted from localStorage.
let modules,initPromise
export async function initAuth(onChange) {
  if(!initPromise)initPromise=(async()=>{
    const [app,auth]=await Promise.all([import('firebase/app'),import('firebase/auth')])
    const apiBase=(import.meta.env.VITE_ATLAS_API_BASE||(/\.web\.app$|\.firebaseapp\.com$/.test(location.hostname)?'https://override-lab.onrender.com':'')).replace(/\/$/,'')
    const response=await fetch(apiBase+'/api/atlas/auth-config',{cache:'no-store'})
    if(!response.ok)throw new Error('Google account setup is unavailable on this host.')
    const cfg=await response.json()
    if(!/^[a-z][a-z0-9-]{4,29}$/.test(cfg.projectId||'')||!cfg.apiKey||cfg.authDomain!==cfg.projectId+'.firebaseapp.com')throw new Error('Firebase account configuration is unavailable.')
    const instance=app.getApps().length?app.getApp():app.initializeApp(cfg)
    const authInstance=auth.getAuth(instance)
    modules={auth,instance:authInstance}
    return modules
  })()
  const m=await initPromise
  if(onChange)m.auth.onAuthStateChanged(m.instance,onChange)
  return m
}
export async function login(){const m=await initAuth();return m.auth.signInWithPopup(m.instance,new m.auth.GoogleAuthProvider())}
export async function logout(){const m=await initAuth();return m.auth.signOut(m.instance)}
export async function idToken(){const m=await initAuth();return m.instance.currentUser?m.instance.currentUser.getIdToken():null}
