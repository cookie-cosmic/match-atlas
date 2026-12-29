export const status = () => !('Notification' in window)||!('serviceWorker' in navigator)?'unsupported':Notification.permission
export async function enable() {
  if(status()==='unsupported') throw new Error('This browser does not support notification alerts.')
  const p=await Notification.requestPermission()
  if(p==='granted') await navigator.serviceWorker.register('/sw.js')
  return p
}
export async function notifyOnce(uid, event, key, title, body) {
  if(status()!=='granted'||!uid) return false
  const id='atlas-notified:'+uid+':'+event+':'+key
  try { if(localStorage.getItem(id))return false } catch {}
  const reg=await navigator.serviceWorker.getRegistration()||await navigator.serviceWorker.register('/sw.js')
  await reg.showNotification(title,{body,icon:'/app-icon-192.png',tag:id})
  try {localStorage.setItem(id,'1')}catch{}
  return true
}
