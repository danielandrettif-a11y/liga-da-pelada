import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { ENTRY_FLOW_DONE_COOKIE, ENTRY_FLOW_PENDING_COOKIE, ENTRY_FLOW_VERSION, isEntryFlowScreen } from '@/lib/entry-flow'
import { PROXY_AUTH_HEADER, signProxyAuthUser } from '@/lib/proxy-auth-header'
import { requestOrigin } from '@/lib/siteUrl'
import { supabaseServerConfig } from '@/lib/supabase/server-config'
import { homeTraceId } from '@/lib/home-performance'

export default async function proxy(request: NextRequest) {
  // O Fastify valida a sessão e o PostgreSQL aplica o escopo da liga nesta leitura.
  if (request.nextUrl.pathname === '/api/backend/callups/active') return NextResponse.next()

  const forwardedHeaders = new Headers(request.headers)
  // Nunca aceitar identidade pré-assinada enviada pelo cliente.
  forwardedHeaders.delete(PROXY_AUTH_HEADER)

  let supabaseResponse = NextResponse.next({
    request: {
      headers: forwardedHeaders,
    },
  })

  const config = supabaseServerConfig(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_INTERNAL_URL)
  const supabase = createServerClient(
    config.url,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookieOptions: { name: config.cookieName },
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({
            request: {
              headers: forwardedHeaders,
            },
          })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const pathname = request.nextUrl.pathname
  const measureHome = pathname === '/' && process.env.MATCH_PERF_DIAGNOSTICS === '1'
  const authStartedAt = performance.now()
  const { data: { user } } = await supabase.auth.getUser()
  const authDuration = performance.now() - authStartedAt
  if (user) {
    const signedUser = signProxyAuthUser(user)
    if (signedUser) {
      forwardedHeaders.set(PROXY_AUTH_HEADER, signedUser)
      const nextResponse = NextResponse.next({
        request: {
          headers: forwardedHeaders,
        },
      })
      if (typeof supabaseResponse.cookies?.getAll === 'function') {
        supabaseResponse.cookies.getAll().forEach((cookie) => {
          nextResponse.cookies.set(cookie)
        })
      }
      supabaseResponse = nextResponse
    }
  }
  const traceId = pathname === '/' ? homeTraceId(request.nextUrl.searchParams.get('home_trace')) : undefined
  if (traceId) console.info(JSON.stringify({
    event: 'match_step', operation: 'load_home', step: 'proxy_auth',
    durationMs: Math.round(authDuration), success: Boolean(user), traceId,
  }))
  let membershipDuration = 0
  const origin = requestOrigin(request)
  const isAdminRoute =
    pathname.startsWith('/admin') ||
    /^\/rodadas\/[^/]+\/nova-partida$/.test(pathname)
  const isAccountRoute = pathname.startsWith('/meu-perfil')
  const isLeagueSelectionRoute = pathname === '/lobby' || pathname.startsWith('/lobby/') || pathname === '/peladas'
  const isPublicRoute = pathname === '/inicio' || pathname === '/estadio'
    || pathname === '/bq-manager/demo'
    || pathname.startsWith('/login') || pathname.startsWith('/cadastro')
    || pathname.startsWith('/c/')
    || pathname.startsWith('/auth/') || pathname.startsWith('/convite/')
    || pathname.startsWith('/redefinir-senha') || pathname.startsWith('/api/')
    || pathname.startsWith('/internal/')
  const loginUrl = new URL('/login', origin)
  loginUrl.searchParams.set('next', `${pathname}${request.nextUrl.search}`)
  let isAdmin = false
  let hasMembership = false
  let needsLeagueChoice = false
  let isBasicLeague = false
  let isQuickLeague = false

  if (pathname === '/' && !user) return NextResponse.redirect(new URL('/inicio', origin))

  if (user) {
    const needsMembershipContext = !isPublicRoute && !isLeagueSelectionRoute && pathname !== '/'
    const membershipStartedAt = performance.now()
    const { data: memberships } = needsMembershipContext
      ? await supabase
        .from('league_members')
        .select('league_id, role, leagues(feature_tier)')
        .eq('user_id', user.id)
        .eq('is_active', true)
      : { data: null }
    membershipDuration = performance.now() - membershipStartedAt
    hasMembership = needsMembershipContext ? Boolean(memberships?.length) : true
    const selectedLeagueId = request.cookies.get('active_league_id')?.value
    const selectedMembership = memberships?.find((item) => item.league_id === selectedLeagueId)
      || (memberships?.length === 1 ? memberships[0] : null)
    needsLeagueChoice = Boolean((memberships?.length || 0) > 1 && !selectedMembership)
    isAdmin = selectedMembership?.role === 'admin'
    if (selectedMembership) {
      const league = Array.isArray(selectedMembership.leagues)
        ? selectedMembership.leagues[0]
        : selectedMembership.leagues
      isBasicLeague = league?.feature_tier === 'basic'
      isQuickLeague = league?.feature_tier === 'quick'
    }

    const entryFlowDone = request.cookies.get(ENTRY_FLOW_DONE_COOKIE)?.value === String(ENTRY_FLOW_VERSION)
    const entryFlowPending = Boolean(request.cookies.get(ENTRY_FLOW_PENDING_COOKIE)?.value)
    const canRedirectToPresentation = !pathname.startsWith('/api/')
      && !pathname.startsWith('/internal/')
      && !pathname.startsWith('/auth/')
      && !pathname.startsWith('/convite/')
      && !pathname.startsWith('/c/')
      && !pathname.startsWith('/login')
      && !pathname.startsWith('/cadastro')
    if (!entryFlowDone) {
      if (entryFlowPending) {
        if (canRedirectToPresentation && !isEntryFlowScreen(pathname)) {
          return NextResponse.redirect(new URL('/inicio?apresentacao=1', origin))
        }
      } else {
        const { data: accountProfile, error: entryFlowError } = await supabase
          .from('account_profiles')
          .select('entry_flow_version')
          .eq('user_id', user.id)
          .maybeSingle()
        // Permite implantação sem interrupção caso o código chegue poucos
        // segundos antes da migration que adiciona a campanha versionada.
        if (!entryFlowError && Number(accountProfile?.entry_flow_version || 0) < ENTRY_FLOW_VERSION && canRedirectToPresentation) {
          const reentryUrl = new URL('/auth/reentry', origin)
          reentryUrl.searchParams.set('next', `${pathname}${request.nextUrl.search}`)
          return NextResponse.redirect(reentryUrl)
        }
        if (!entryFlowError && Number(accountProfile?.entry_flow_version || 0) >= ENTRY_FLOW_VERSION) {
          supabaseResponse.cookies.set(ENTRY_FLOW_DONE_COOKIE, String(ENTRY_FLOW_VERSION), {
            httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 365,
          })
        }
      }
    }
  }

  if (isAdminRoute && !isAdmin) {
    if (user) return NextResponse.redirect(new URL('/lobby', origin))
    return NextResponse.redirect(loginUrl)
  }

  if (!isPublicRoute && !user) return NextResponse.redirect(loginUrl)
  if (pathname !== '/' && !isPublicRoute && !isLeagueSelectionRoute && user && !hasMembership) {
    return NextResponse.redirect(new URL('/lobby', origin))
  }
  if (pathname !== '/' && !isPublicRoute && !isLeagueSelectionRoute && user && needsLeagueChoice) {
    return NextResponse.redirect(new URL('/lobby', origin))
  }
  const isFullFeatureRoute = pathname.startsWith('/cartola') || pathname.startsWith('/bq-manager')
    || pathname.startsWith('/coletiva') || pathname.startsWith('/admin/cartola')
    || pathname.startsWith('/mais/coletivas')
  if (user && isBasicLeague && isFullFeatureRoute) {
    return NextResponse.redirect(new URL('/mais?upgrade_required=1', origin))
  }
  const isQuickRestrictedRoute = isFullFeatureRoute
    || pathname.startsWith('/ranking')
    || pathname.startsWith('/jogadores')
    || pathname.startsWith('/admin/jogadores')
    || pathname.startsWith('/admin/pontuacao')
    || pathname.startsWith('/admin/overall')
    || pathname.startsWith('/admin/administradores')
    || pathname.startsWith('/admin/cadastros')
  if (user && isQuickLeague && isQuickRestrictedRoute) {
    return NextResponse.redirect(new URL('/rodadas', origin))
  }

  if (isAccountRoute && !user) {
    return NextResponse.redirect(loginUrl)
  }

  if (user && (pathname === '/login' || pathname === '/cadastro')) {
    return NextResponse.redirect(new URL('/lobby', origin))
  }

  if (measureHome && user) {
    supabaseResponse.headers.append('Server-Timing',
      `home_auth;dur=${authDuration.toFixed(1)}, home_membership;dur=${membershipDuration.toFixed(1)}`)
  }
  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|api/internal/observability|favicon.ico|manifest.webmanifest|offline.html|sw.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
