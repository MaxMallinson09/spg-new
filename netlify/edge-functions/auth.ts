/// <reference types="@netlify/edge-functions" />

import type { Config, Context } from '@netlify/edge-functions'

/**
 * Auth0 gate for the whole site.
 *
 * The login flow runs here, at the edge, rather than in the React bundle. That
 * ordering is the entire point: if the bundle contained the login UI, the
 * bundle would have to be served to anonymous visitors, and "signed in" would
 * only ever hide the interface rather than restrict access to it.
 *
 * The session is the Auth0 ID token in an HttpOnly cookie, re-verified against
 * the tenant's JWKS on every request. Nothing signs it but Auth0, so the cookie
 * cannot be forged, and page JavaScript cannot read it.
 */

const SESSION_COOKIE = 'pb_session'
const VERIFIER_COOKIE = 'pb_verifier'
const STATE_COOKIE = 'pb_state'
const NONCE_COOKIE = 'pb_nonce'
const RETURN_COOKIE = 'pb_return'

const LOGIN_PATH = '/auth/login'
const CALLBACK_PATH = '/auth/callback'
const LOGOUT_PATH = '/auth/logout'
const ME_PATH = '/auth/me'
const SERVER_FN_PATH = '/_serverFn'

const FLOW_COOKIE_MAX_AGE = 600 // 10 minutes to complete a login round trip
const JWKS_TTL_MS = 10 * 60 * 1000
const JWKS_REFRESH_COOLDOWN_MS = 30 * 1000
const AUTH_FETCH_TIMEOUT_MS = 5000
const MAX_TOKEN_LENGTH = 16 * 1024

type Jwk = { kid: string; kty: string; n: string; e: string; alg?: string; use?: string }

// Per-isolate cache. A declaration only; nothing executes at module scope.
let jwksCache: { domain: string; fetchedAt: number; keys: Jwk[] } | null = null
let jwksPending: { domain: string; promise: Promise<Jwk[]> } | null = null
let jwksLastAttempt: { domain: string; at: number } | null = null

function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  const padding = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4))
  const binary = atob(input.replace(/-/g, '+').replace(/_/g, '/') + padding)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function randomToken(byteLength = 32): string {
  const buffer = new Uint8Array(byteLength)
  crypto.getRandomValues(buffer)
  return base64UrlEncode(buffer)
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64UrlEncode(new Uint8Array(digest))
}

function cachedKeys(domain: string): Jwk[] {
  return jwksCache?.domain === domain && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS
    ? jwksCache.keys : []
}

async function fetchJwks(domain: string): Promise<Jwk[]> {
  // Coalesce concurrent requests and limit refreshes for attacker-chosen kids,
  // including failed fetches. This is per isolate, not a global rate limiter.
  if (jwksPending?.domain === domain) return jwksPending.promise
  if (jwksLastAttempt?.domain === domain && Date.now() - jwksLastAttempt.at < JWKS_REFRESH_COOLDOWN_MS) {
    return cachedKeys(domain)
  }
  jwksLastAttempt = { domain, at: Date.now() }
  const promise = (async () => {
    try {
      const response = await fetch(`https://${domain}/.well-known/jwks.json`, {
        signal: AbortSignal.timeout(AUTH_FETCH_TIMEOUT_MS),
      })
      if (!response.ok) return cachedKeys(domain)
      const body = await response.json()
      if (!body || !Array.isArray(body.keys)) return cachedKeys(domain)
      const keys: Jwk[] = body.keys.filter((key: Jwk | null) => key &&
        typeof key.kid === 'string' && key.kty === 'RSA' &&
        typeof key.n === 'string' && typeof key.e === 'string' &&
        (key.alg === undefined || key.alg === 'RS256') &&
        (key.use === undefined || key.use === 'sig'))
      jwksCache = { domain, fetchedAt: Date.now(), keys }
      return keys
    } catch {
      // A still-fresh cache can survive an upstream outage; expired keys cannot.
      return cachedKeys(domain)
    }
  })()
  jwksPending = { domain, promise }
  try {
    return await promise
  } finally {
    if (jwksPending?.promise === promise) jwksPending = null
  }
}

async function getSigningKey(domain: string, kid: string): Promise<CryptoKey | null> {
  let jwk = cachedKeys(domain).find((key) => key.kid === kid)
  if (!jwk) jwk = (await fetchJwks(domain)).find((key) => key.kid === kid)
  if (!jwk) return null
  return crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  )
}

type Claims = {
  sub?: string
  name?: string
  nickname?: string
  email?: string
  picture?: string
  exp?: number
  iat?: number
  nbf?: number
  azp?: string
  nonce?: string
  iss?: string
  aud?: string | string[]
}

async function verifyIdToken(token: string, domain: string, clientId: string, expectedNonce?: string): Promise<Claims | null> {
  try {
    if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) return null
    const parts = token.split('.')
    if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null
    const [encodedHeader, encodedPayload, encodedSignature] = parts
    const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(encodedHeader)))
    const claims: Claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(encodedPayload)))
    if (!header || typeof header !== 'object' || Array.isArray(header) ||
        !claims || typeof claims !== 'object' || Array.isArray(claims)) return null

    // Reject malformed or irrelevant tokens before any network or RSA work.
    // The signature must still verify before any claim is trusted.
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || header.kid.length > 256) return null
    const now = Math.floor(Date.now() / 1000)
    if (typeof claims.sub !== 'string' || !claims.sub) return null
    if (typeof claims.nonce !== 'string' || !claims.nonce) return null
    if (expectedNonce !== undefined && claims.nonce !== expectedNonce) return null
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= now) return null
    if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat) || claims.iat > now + 300) return null
    if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf > now + 300)) return null
    if (claims.iss !== `https://${domain}/`) return null
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    if (!audience.every((item) => typeof item === 'string') || !audience.includes(clientId)) return null
    if ((audience.length > 1 || claims.azp !== undefined) && claims.azp !== clientId) return null

    const signature = base64UrlDecode(encodedSignature)
    const key = await getSigningKey(domain, header.kid)
    if (!key) return null
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5', key, signature,
      new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
    )
    return valid ? claims : null
  } catch {
    // Invalid encodings, JSON shapes, keys and signatures are unauthenticated
    // requests, never unhandled edge-function failures.
    return null
  }
}

/**
 * Only root-relative paths on this exact origin. Parsing with URL is important:
 * browsers normalize edge cases such as backslashes before following a
 * Location header, so string-prefix checks alone are not a safe redirect
 * boundary.
 */
function safeReturnPath(value: string | null | undefined, origin: string): string {
  if (!value || !value.startsWith('/')) return '/'
  try {
    const target = new URL(value, origin)
    // Normalization can turn /a/..//host into //host. Reusing that as a
    // Location would be an external redirect despite target.origin matching.
    if (target.origin !== origin || target.pathname.startsWith('//')) return '/'
    return `${target.pathname}${target.search}${target.hash}`
  } catch {
    return '/'
  }
}

function safePictureUrl(value: string | undefined): string | null {
  if (typeof value !== 'string' || !value || value.length > 2048) return null
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

function clearFlowCookies(context: Context, secure: boolean) {
  for (const name of [VERIFIER_COOKIE, STATE_COOKIE, NONCE_COOKIE, RETURN_COOKIE]) {
    context.cookies.set({ name, value: '', path: '/', httpOnly: true, secure, sameSite: 'Lax', maxAge: 0 })
  }
}

function edgeSecurityHeaders(secure: boolean): Record<string, string> {
  return {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    ...(secure ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}),
  }
}

function redirect(location: string, secure: boolean): Response {
  return new Response(null, {
    status: 302,
    headers: { location, ...edgeSecurityHeaders(secure) },
  })
}

function plainResponse(message: string, status: number, secure: boolean, headers?: Record<string, string>): Response {
  return new Response(message, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      ...edgeSecurityHeaders(secure),
      ...headers,
    },
  })
}

async function secureProtectedResponse(response: Response): Promise<Response> {
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('text/html')) {
    const nonce = randomToken(16)
    const body = await response.text()
    const headers = new Headers(response.headers)
    // Removing stale framing headers prevents truncation/corruption after rewriting HTML.
    headers.delete('content-length')
    headers.delete('content-encoding')
    headers.set(
      'content-security-policy',
      `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'`,
    )
    return new Response(body.replace(/<script(?=[\s>])/gi, `<script nonce="${nonce}"`), {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }
  response.headers.set(
    'content-security-policy',
    "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'",
  )
  return response
}

export default async (request: Request, context: Context) => {
  const url = new URL(request.url)
  const domain = Netlify.env.get('AUTH0_DOMAIN') ?? ''
  const clientId = Netlify.env.get('AUTH0_CLIENT_ID') ?? ''
  const secure = url.protocol === 'https:'

  if (!domain || !clientId) {
    return plainResponse(
      'Auth0 is not configured. Set AUTH0_DOMAIN and AUTH0_CLIENT_ID for this site, then redeploy.',
      503,
      secure,
    )
  }

  const redirectUri = `${url.origin}${CALLBACK_PATH}`

  // This app does not define TanStack server functions. Keep the framework's
  // server-function route disabled even if a server handler is added later.
  if (url.pathname === SERVER_FN_PATH || url.pathname.startsWith(`${SERVER_FN_PATH}/`)) {
    return plainResponse('Not found', 404, secure)
  }

  // ---- Start a login ----
  if (url.pathname === LOGIN_PATH) {
    const verifier = randomToken()
    const state = randomToken(16)
    const nonce = randomToken(16)
    const returnTo = safeReturnPath(url.searchParams.get('returnTo'), url.origin)

    const cookieOptions = { path: '/', httpOnly: true, secure, sameSite: 'Lax' as const, maxAge: FLOW_COOKIE_MAX_AGE }
    context.cookies.set({ name: VERIFIER_COOKIE, value: verifier, ...cookieOptions })
    context.cookies.set({ name: STATE_COOKIE, value: state, ...cookieOptions })
    context.cookies.set({ name: NONCE_COOKIE, value: nonce, ...cookieOptions })
    context.cookies.set({ name: RETURN_COOKIE, value: returnTo, ...cookieOptions })

    const authorize = new URL(`https://${domain}/authorize`)
    authorize.searchParams.set('response_type', 'code')
    authorize.searchParams.set('client_id', clientId)
    authorize.searchParams.set('redirect_uri', redirectUri)
    authorize.searchParams.set('scope', 'openid profile email')
    authorize.searchParams.set('state', state)
    authorize.searchParams.set('nonce', nonce)
    authorize.searchParams.set('code_challenge', await pkceChallenge(verifier))
    authorize.searchParams.set('code_challenge_method', 'S256')
    return redirect(authorize.toString(), secure)
  }

  // ---- Finish a login ----
  if (url.pathname === CALLBACK_PATH) {
    const returnedState = url.searchParams.get('state')
    const expectedState = context.cookies.get(STATE_COOKIE)

    // Only the matching callback may complete or clear the pending flow.
    if (!expectedState || returnedState !== expectedState) {
      return plainResponse('Sign-in failed. Return to the home page to try again.', 401, secure)
    }

    const code = url.searchParams.get('code')
    const verifier = context.cookies.get(VERIFIER_COOKIE)
    const nonce = context.cookies.get(NONCE_COOKIE)
    if (!code || !verifier || !nonce || url.searchParams.has('error')) {
      clearFlowCookies(context, secure)
      return plainResponse('Sign-in failed. Return to the home page to try again.', 401, secure)
    }

    let idToken: string | null = null
    try {
      const tokenResponse = await fetch(`https://${domain}/oauth/token`, {
        method: 'POST',
        signal: AbortSignal.timeout(AUTH_FETCH_TIMEOUT_MS),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        }),
      })
      if (tokenResponse.ok) {
        const tokens = await tokenResponse.json()
        if (typeof tokens?.id_token === 'string') idToken = tokens.id_token
      }
    } catch {
      // Upstream outages and malformed replies must not leave a partial login.
    }
    if (!idToken) {
      clearFlowCookies(context, secure)
      return plainResponse('Sign-in failed: could not exchange the authorization code.', 401, secure)
    }

    const claims = await verifyIdToken(idToken, domain, clientId, nonce)
    if (!claims) {
      clearFlowCookies(context, secure)
      return plainResponse('Sign-in failed: the identity token did not verify.', 401, secure)
    }

    const returnTo = safeReturnPath(context.cookies.get(RETURN_COOKIE), url.origin)
    clearFlowCookies(context, secure)
    context.cookies.set({
      name: SESSION_COOKIE,
      value: idToken,
      path: '/',
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      // Outlive the token by nothing: expiry is re-checked on every request.
      maxAge: Math.max(0, (claims.exp ?? 0) - Math.floor(Date.now() / 1000)),
    })
    return redirect(returnTo, secure)
  }

  // ---- Log out ----
  if (url.pathname === LOGOUT_PATH) {
    if (request.method !== 'POST') {
      return plainResponse('Method not allowed', 405, secure, { allow: 'POST' })
    }
    if (request.headers.get('origin') !== url.origin) {
      return plainResponse('Forbidden', 403, secure)
    }

    context.cookies.set({
      name: SESSION_COOKIE,
      value: '',
      path: '/',
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      maxAge: 0,
    })
    const logout = new URL(`https://${domain}/v2/logout`)
    logout.searchParams.set('client_id', clientId)
    logout.searchParams.set('returnTo', url.origin)
    return plainResponse(logout.toString(), 200, secure)
  }

  // ---- Everything below here requires a valid session ----
  const sessionToken = context.cookies.get(SESSION_COOKIE)
  const session = sessionToken ? await verifyIdToken(sessionToken, domain, clientId) : null

  if (url.pathname === ME_PATH) {
    if (!session) {
      return new Response(JSON.stringify({ authenticated: false }), {
        status: 401,
        headers: { 'content-type': 'application/json', ...edgeSecurityHeaders(secure) },
      })
    }
    return new Response(
      JSON.stringify({
        authenticated: true,
        name: session.name ?? session.nickname ?? session.email ?? null,
        email: session.email ?? null,
        picture: safePictureUrl(session.picture),
      }),
      {
        headers: {
          'content-type': 'application/json',
          ...edgeSecurityHeaders(secure),
          'cache-control': 'no-store, private',
        },
      },
    )
  }

  if (!session) {
    // Documents get sent through the login flow. Anything else (the JS bundle,
    // CSS, fetches) gets a plain 401, because handing back a redirect to HTML
    // would just produce a confusing parse error in the browser.
    const wantsHtml = request.headers.get('accept')?.includes('text/html')
    if (!wantsHtml) {
      return plainResponse('Unauthorized', 401, secure)
    }
    const target = `${LOGIN_PATH}?returnTo=${encodeURIComponent(url.pathname + url.search)}`
    return redirect(target, secure)
  }

  // Recheck authentication on subsequent visits instead of allowing a cached
  // protected document or asset to be reused after logout.
  const response = await secureProtectedResponse(await context.next())
  response.headers.set('cache-control', 'private, no-store')
  response.headers.set('cdn-cache-control', 'no-store')
  response.headers.set('netlify-cdn-cache-control', 'no-store')
  return response
}

export const config: Config = {
  path: '/*',
  onError: 'fail',
}
