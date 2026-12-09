// Edge-cache backstop for live pages (Issue 7B, extended 2026-11-12
// for the all-live site).
//
// DIAGNOSIS (2026-11-09, measured from this VM): the `routeRules` in
// astro.config.mjs ARE correct and complete, and the currently deployed
// Worker DOES serve repeats from the edge (cold MISS TTFB 3.25–3.6 s →
// immediate repeat HIT TTFB ~0.35 s). But the caching has two silent
// single points of failure, both invisible in the response headers:
//
//   1. The cache provider only emits `Cloudflare-CDN-Cache-Control`
//      when a route rule matched (or Astro.cache.set carried a maxAge —
//      it cannot: CacheHint is tags + lastModified only). When NO rule
//      matches, the Cloudflare adapter injects
//      `Cloudflare-CDN-Cache-Control: no-store` (see
//      @astrojs/cloudflare/dist/utils/response.js) and the edge NEVER
//      caches the page — every visit pays the full Worker render
//      (~2–3.5 s: slow VPS API + settings fetch). A stale deploy, a
//      renamed route, or a rule dropped from the manifest fails exactly
//      this way, with nothing in the headers to tell you.
//   2. The provider never sets a plain `Cache-Control`, so Astro's
//      fallback stamps `Cache-Control: no-cache` on every detail page
//      (Last-Modified is present from the live entry's cacheHint).
//      The edge still caches (the CDN header governs it), but browsers
//      must revalidate on EVERY navigation — a wasted round trip on
//      every back/forward and repeat visit.
//
// This middleware closes both gaps for ALL content pages, and only for
// them: it sets an explicit plain `Cache-Control` (same values as the
// edge policy, so browser and edge staleness agree and tag purges still
// bound staleness) and, as a belt-and-braces, a
// `Cloudflare-CDN-Cache-Control` with the same values. It runs BEFORE
// Astro's cache-header step, so when a route rule did match, the
// provider overwrites the CDN header with its own identical directive;
// when no rule matched, this value stands instead of the adapter's
// no-store.
//
// Policies (keep in sync with the routeRules in astro.config.mjs):
//   ALL content pages — fresh 3600 s (1 h), stale-while-revalidate
//     300 s. Freshness comes from the tag purge (POST
//     /api/cache/invalidate, fired by the V2 admin on every content
//     save), NOT from a short TTL — see docs/BUILD_GUARD.md Rule 8.
//     The long TTL is what makes repeat visits edge hits instead of
//     ~5 s cold Worker renders (measured 2026-11-12).
//
// Deliberately NOT applied to: /api/* (settings is cached 60s at its
// own route — see src/pages/api/settings.ts — and /api/contact is a
// POST), /sitemap.xml and /robots.txt (they set their own Cache-Control
// of 3600 s), non-GET, non-200, non-HTML, or responses carrying
// Set-Cookie. Since the 2026-11-12 switch to output "server" there are
// no prerendered pages left: every content page goes through the Worker
// and through this middleware.
//
// Server islands (Phase 1 streaming, PR #78) — /_server-islands/*:
// an island response is the rendered HTML of one deferred section, and
// its URL is stable for as long as the shell that links it stays edge-
// cached (the shell is cached 1 h, and the encrypted props in the URL
// are minted per shell render). So the same policy as pages applies:
// fresh 3600 s + SWR 300 s, so a repeat visit inside the hour gets the
// island from the edge instead of a fresh Worker render — otherwise
// every warm visit would pay a Worker render per section and time-to-
// full-content would regress vs the fully-cached page it replaces.
// The island id is opaque (the middleware cannot tell which component
// it maps to), so every island carries ALL content tags in Cache-Tag:
// any content save purges every island (coarse but correct — an island
// is never served stale past a save). A fallback render (live API
// unreachable, static rows) is no-store, exactly like a page.

import { defineMiddleware } from "astro:middleware";
import { runWithLiveFallbackTracking } from "./lib/live-fallback";

const DETAIL_ROUTE_RE =
	/^\/(bn\/)?(posts|projects|case-studies|ventures|releases)\/[^/]+\/?$/;

// Archives + Know Me + Skills + Education + Services (EN + BN). The homepage
// pattern also matches "/bn" and "/bn/". (MARKETPLACE COPY: no
// "platforms" here — the Platforms pages do not exist on this copy.)
// PR #25: `skills|education` were missing here while the routeRules in
// astro.config.mjs DO list them (0039, PR #22) — so those two pages
// shipped with NO browser Cache-Control (the adapter falls back to
// `no-cache`). Every client-side navigation to them revalidated and
// re-rendered in the Worker instead of serving from the browser cache
// like every other archive — Astro's own prefetch stores the page but
// `no-cache` forces a revalidation on use — so the old page stayed
// visible through the whole fetch and the view-transition cross-fade
// ghosted the two pages together. Keep this regex in sync with the
// routeRules; a route missing here silently loses browser caching.
const LIST_ROUTE_RE =
	/^\/(bn\/)?(posts|projects|case-studies|ventures|releases|know-me|skills|education|experience|services)\/?$/;
const HOME_ROUTE_RE = /^\/(bn\/?)?$/;

// Keep in sync with the routeRules in astro.config.mjs (all content
// routes: 1 h fresh, 5 min SWR — see Rule 8).
const DETAIL_CACHE_CONTROL = "public, max-age=3600, stale-while-revalidate=300";
// Keep in sync with the routeRules in astro.config.mjs (same policy).
const LIST_CACHE_CONTROL = "public, max-age=3600, stale-while-revalidate=300";

// Server-island responses (Phase 1, PR #78): same 1 h + 5 min SWR
// policy as the pages that embed them. Tags = every content tag the
// admin purge can send (CONTENT_CACHE_TAGS in apps/api + the homepage
// "home" tag) — see the header comment for why all islands carry all
// tags.
const ISLAND_ROUTE_RE = /^\/_server-islands\//;
const ISLAND_CACHE_CONTROL = "public, max-age=3600, stale-while-revalidate=300";
const ISLAND_CACHE_TAGS = [
	"home",
	"projects",
	"posts",
	"case-studies",
	"ventures",
	"releases",
	"services",
	"skills",
	"education",
	"experience",
	"clients",
	"technologies",
	"platforms",
].join(", ");

export const onRequest = defineMiddleware(async (context, next) => {
	// PR #21: wrap the page render in fallback tracking. Any live-data
	// load that fell back to the static rows (content.ts mergeWithLive,
	// the detail pages' build-entry fallback, the settings fetch) marks
	// the request; a marked render must NEVER be cached — one transient
	// failure (e.g. a request landing during a deploy) used to poison
	// the edge cache with a 4-project/old-content snapshot for the
	// full 1 h TTL, and the tag purge (which only fires on saves)
	// never cleared it.
	const { result: response, fallback } =
		await runWithLiveFallbackTracking(() => next());
	if (context.request.method !== "GET") return response;
	const pathname = new URL(context.request.url).pathname;
	const isIsland = ISLAND_ROUTE_RE.test(pathname);
	const policy = isIsland
		? ISLAND_CACHE_CONTROL
		: DETAIL_ROUTE_RE.test(pathname)
			? DETAIL_CACHE_CONTROL
			: LIST_ROUTE_RE.test(pathname) || HOME_ROUTE_RE.test(pathname)
				? LIST_CACHE_CONTROL
				: null;
	if (!policy) return response;
	if (response.status !== 200) return response;
	if (!(response.headers.get("content-type") ?? "").includes("text/html")) {
		return response;
	}
	if (response.headers.has("set-cookie")) return response;
	if (fallback) {
		// Static-fallback render: disable Astro caching for this
		// response (context.cache.set(false) makes applyCacheHeaders a
		// no-op, so no Cache-Tag / CDN header is emitted) and force
		// no-store, so the edge never stores it and the next request
		// retries live. The content is still served (fail-safe, never
		// a 500) — it is just never cached as if it were live.
		context.cache.set(false);
		response.headers.set("Cache-Control", "no-store");
		response.headers.set("Cloudflare-CDN-Cache-Control", "no-store");
		return response;
	}
	// Plain Cache-Control for browsers (kills the `no-cache` fallback).
	if (!response.headers.has("cache-control")) {
		response.headers.set("Cache-Control", policy);
	}
	// Edge directive backstop (see header comment). The cache provider
	// overwrites this with the same values when a route rule matched.
	if (!response.headers.has("cloudflare-cdn-cache-control")) {
		response.headers.set("Cloudflare-CDN-Cache-Control", policy);
	}
	// Server islands carry no route rule, so the cache provider never
	// emits a Cache-Tag for them — set it here so a content purge
	// clears island responses too (all tags: see the constants above).
	if (isIsland && !response.headers.has("cache-tag")) {
		response.headers.set("Cache-Tag", ISLAND_CACHE_TAGS);
	}
	return response;
});
