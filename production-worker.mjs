import { MoodchiliarStore } from './worker.mjs'
import { signingHost } from './agreements.mjs'
export class MoodchiliarProfessionalStore extends MoodchiliarStore {}

const hostname = 'sistemamoodchiliar.com'
const headers = {
  'Cache-Control':'no-store',
  'Content-Security-Policy':"default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer'
}
let keyCache
const decode = input => Uint8Array.from(atob(input.replaceAll('-','+').replaceAll('_','/')),character=>character.charCodeAt(0))
const parse = input => JSON.parse(new TextDecoder().decode(decode(input)))

async function signingKeys(issuer) {
  if (keyCache?.issuer===issuer && keyCache.expiry>Date.now()) return keyCache.keys
  const response=await fetch(issuer+'/cdn-cgi/access/certs')
  if (!response.ok) throw new Error('Cloudflare Access keys unavailable')
  const {keys}=await response.json()
  keyCache={issuer,keys,expiry:Date.now()+60_000}
  return keys
}
export async function allowed(request,env) {
  const issuer=env.ACCESS_ISSUER
  const audience=env.ACCESS_AUD
  const emails = new Set((env.ACCESS_EMAILS || '').split(',').map(email=>email.trim().toLowerCase()).filter(Boolean))
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer || '') || !audience) return false
  const token=request.headers.get('Cf-Access-Jwt-Assertion')
  if (!token || token.length>16_384) return false
  try {
    const parts=token.split('.')
    if (parts.length!==3) return false
    const [protectedHeader,payload,signature]=parts
    const algorithm=parse(protectedHeader)
    if (algorithm.alg!=='RS256' || typeof algorithm.kid!=='string') return false
    const claims=parse(payload)
    const now=Date.now()/1000
    if (claims.iss!==issuer || !Array.isArray(claims.aud) || !claims.aud.includes(audience) ||
        typeof claims.exp!=='number' || claims.exp<=now ||
        (typeof claims.nbf==='number' && claims.nbf>now) ||
        typeof claims.email!=='string' || !emails.has(claims.email.toLowerCase())) return false
    const key=(await signingKeys(issuer)).find(item=>item.kid===algorithm.kid && item.kty==='RSA')
    if (!key) return false
    const verifier=await crypto.subtle.importKey('jwk',key,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify'])
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5',verifier,decode(signature),new TextEncoder().encode(protectedHeader+'.'+payload))
  } catch { return false }
}

export default {
  async fetch(request,env) {
    const url=new URL(request.url)
    if (url.hostname===signingHost) {
      if (request.method==='POST' && ['/api/review','/api/sign'].includes(url.pathname)) {
        return env.PROFESSIONAL_STORE.getByName('professional').fetch(request)
      }
      if (request.method!=='GET' || !['/firma','/firma.html','/firma.js','/firma.css','/trazo.js'].includes(url.pathname))
        return new Response('No disponible.',{status:404,headers})
      // Workers Assets serves firma.html at /firma. Keep the original fragment on the client.
      const asset=await env.ASSETS.fetch(url.pathname==='/firma.html' ? new URL('/firma',url).href : request)
      const result=new Response(asset.body,asset)
      for (const [key,value] of Object.entries(headers)) result.headers.set(key,value)
      return result
    }
    if (url.hostname!==hostname) return new Response('No disponible.',{status:404,headers})
    if (!env.ACCESS_ISSUER || !env.ACCESS_AUD) return new Response('El panel profesional está pendiente de habilitar el acceso por correo.',{status:503,headers})
    if (!await allowed(request,env)) return new Response('Acceso restringido a los correos autorizados.',{status:403,headers})
    if (url.pathname==='/api' || url.pathname.startsWith('/api/')) {
      return env.PROFESSIONAL_STORE.getByName('professional').fetch(request)
    }
    const asset=await env.ASSETS.fetch(request)
    const result=new Response(asset.body,asset)
    for (const [key,value] of Object.entries(headers)) result.headers.set(key,value)
    return result
  }
}
