// OAuth callback — dedicated route (NOT the generic /api/* proxy).
//
// WHY this route exists (verified live 2026-11-30): GET
// /api/auth/callback/:id through the generic proxy's HONO_API service
// binding returns Hono's 404 {"error":"Not found"} — reproducibly, for
// any provider, query, header or cookie, on both hostnames — while the
// SAME path over direct HTTPS to the API worker is handled by Better
// Auth (302), POST through the proxy reaches Better Auth fine, and
// every other /api/auth/* GET through the proxy works. The binding is
// a black box from outside (wrangler tail is unavailable on this VM),
// so the cause of that one path 404ing through the binding could not
// be observed directly — but the effect is certain: the Google OAuth
// callback could never complete through the proxy, so social sign-in
// could never actually finish (the Nov 30 re-test's "session created"
// was the leftover email/password session; the callback itself 404d).
// This route therefore forwards the callback to the Hono API over
// plain HTTPS to the custom domain instead of the service binding —
// a Worker CAN fetch another Worker's custom-domain URL (only
// *.workers.dev subrequests 1042; the public Astro site already
// fetches this same API origin server-side in production).
//
// Flow preserved exactly: the browser's cookies (the OAuth state
// cookie) ride along, and the API's response — 302 to the callbackURL
// plus the Set-Cookie session — passes through unchanged, so the
// browser lands back on the admin origin with a valid session.
// Next.js routes this specific path ahead of the [...path] catch-all,
// so the generic proxy never sees the callback.
//
// GET is what Google uses; POST is accepted too (Better Auth's
// callback endpoint takes both — a POST is turned into a GET redirect
// by Better Auth itself).
import { getCloudflareContext } from "@opennextjs/cloudflare";

const DEFAULT_HONO_API_URL = "https://api.mahmudulhasanriaz.com";

async function getHonoApiUrl(): Promise<string> {
	// Cloudflare runtime env first (wrangler.jsonc vars), then the
	// build/process env, then the production default — same order the
	// generic proxy uses for its fallback URL.
	try {
		const { env } = await getCloudflareContext({ async: true });
		const v = (env as unknown as Record<string, unknown>)
			.HONO_API_URL;
		if (typeof v === "string" && v.trim()) {
			return v.replace(/\/$/, "");
		}
	} catch {
		// Fall through to process.env / default.
	}
	return (
		process.env.HONO_API_URL ??
		process.env.NEXT_PUBLIC_API_URL ??
		DEFAULT_HONO_API_URL
	).replace(/\/$/, "");
}

const HOP_HEADERS = new Set([
	"host",
	"connection",
	"content-length",
	"transfer-encoding",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailer",
	"upgrade",
]);

function forwardHeaders(request: Request): Headers {
	const headers = new Headers();
	for (const [key, value] of request.headers.entries()) {
		if (!HOP_HEADERS.has(key.toLowerCase())) headers.set(key, value);
	}
	return headers;
}

function responseHeaders(res: Response): Headers {
	const headers = new Headers();
	for (const [key, value] of res.headers.entries()) {
		if (!HOP_HEADERS.has(key.toLowerCase())) headers.set(key, value);
	}
	// Preserve multiple Set-Cookie headers exactly: entries() may join
	// them into one comma-separated value, which corrupts the Expires
	// dates inside cookies. The session cookie (and the state-cookie
	// cleanup) must arrive intact or the sign-in silently fails.
	if (typeof res.headers.getSetCookie === "function") {
		const setCookies = res.headers.getSetCookie();
		if (setCookies.length > 0) {
			headers.delete("set-cookie");
			for (const cookie of setCookies) {
				headers.append("set-cookie", cookie);
			}
		}
	}
	return headers;
}

async function forwardCallback(
	request: Request,
	provider: string,
): Promise<Response> {
	const incomingUrl = new URL(request.url);
	const target = `${await getHonoApiUrl()}/api/auth/callback/${encodeURIComponent(provider)}${incomingUrl.search}`;
	const hasBody = request.method !== "GET" && request.method !== "HEAD";
	try {
		const res = await fetch(target, {
			method: request.method,
			headers: forwardHeaders(request),
			body: hasBody ? request.body : undefined,
			// Required when the body is a stream (undici / workerd).
			// @ts-expect-error duplex is not in the DOM RequestInit type
			duplex: "half",
			signal: AbortSignal.timeout(30_000),
			// Never cache the OAuth round-trip.
			cache: "no-store",
			// Do not follow Better Auth's redirect here: the browser
			// must follow it itself so the Location (admin origin) and
			// the Set-Cookie session land in the browser.
			redirect: "manual",
		});
		return new Response(res.body, {
			status: res.status,
			headers: responseHeaders(res),
		});
	} catch {
		return Response.json(
			{ error: "Hono API unreachable" },
			{ status: 502 },
		);
	}
}

type RouteContext = {
	params: Promise<{ provider: string }>;
};

export async function GET(request: Request, ctx: RouteContext) {
	return forwardCallback(request, (await ctx.params).provider);
}

export async function POST(request: Request, ctx: RouteContext) {
	return forwardCallback(request, (await ctx.params).provider);
}
