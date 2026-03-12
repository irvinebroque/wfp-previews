/**
 * Main Worker entry point.
 *
 * @remarks
 * Routes requests based on hostname:
 * - `app.quadratono.com` - Platform UI and API
 * - `*.preview.quadratono.com` - Live editing previews (pre-signed)
 * - `*.apps.quadratono.com` - Deployed user workers (WfP dispatch)
 */

export { EditorSession } from "./editor-session";
export { AssetServer } from "./asset-server";

import {
	authenticateRequest,
	authenticateCredentials,
	authenticatePreviewSession,
	signJwt,
	signPreviewSessionJwt,
	buildAuthCookie,
	buildLogoutCookie,
	buildPreviewSessionCookie,
	buildPreviewSessionLogoutCookie,
} from "./auth";
import { parsePreviewSubdomain, validatePreviewToken, generatePreviewUrl } from "./preview-token";
import { deployToNamespace } from "./deploy";
import { escapeHtml, isValidAppName } from "./utils";
import type { PreviewAccessMode } from "./types";

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const { hostname } = url;

		const isSecure = url.protocol === "https:";

		const previewDomain = env.PREVIEW_DOMAIN;
		const appsDomain = env.APPS_DOMAIN;
		const appDomain = env.APP_DOMAIN;

		if (hostname === appDomain) {
			return handlePlatform(request, url, env, ctx, isSecure);
		}

		if (hostname.endsWith(`.${previewDomain}`)) {
			return handlePreview(request, url, env, hostname, previewDomain);
		}

		if (hostname.endsWith(`.${appsDomain}`)) {
			return handleDeployedApp(request, env, hostname, appsDomain);
		}

		return new Response("Not Found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;

/**
 * Handles requests to the platform UI and API (`app.quadratono.com`).
 *
 * @remarks
 * API requests (`/api/*`) are delegated to {@link handlePlatformApi}.
 * All other requests are served as static assets via the `ASSETS` binding.
 *
 * @param request - The incoming request
 * @param url - Parsed URL of the request
 * @param env - Worker environment bindings
 * @param ctx - Execution context
 * @param isSecure - Whether the request was made over HTTPS
 * @returns The response for the platform request
 */
async function handlePlatform(
	request: Request,
	url: URL,
	env: Env,
	ctx: ExecutionContext,
	isSecure: boolean
): Promise<Response> {
	if (url.pathname.startsWith("/api/")) {
		return handlePlatformApi(request, url, env, isSecure);
	}

	return env.ASSETS.fetch(request);
}

/**
 * Handles all `/api/*` routes for the platform.
 *
 * @remarks
 * Auth endpoints (`/api/auth/*`) are publicly accessible.
 * All other endpoints require a valid JWT in the `wfp_token` cookie.
 * State-changing methods (POST, PUT, DELETE) are protected against CSRF
 * by verifying the request Origin header matches the expected app domain.
 *
 * @param request - The incoming request
 * @param url - Parsed URL of the request
 * @param env - Worker environment bindings
 * @param isSecure - Whether the request was made over HTTPS
 * @returns The API response
 */
async function handlePlatformApi(
	request: Request,
	url: URL,
	env: Env,
	isSecure: boolean
): Promise<Response> {
	/** CSRF protection: reject cross-origin state-changing requests. */
	if (["POST", "PUT", "DELETE"].includes(request.method)) {
		const origin = request.headers.get("Origin");
		if (origin && new URL(origin).hostname !== env.APP_DOMAIN) {
			return Response.json({ error: "Forbidden" }, { status: 403 });
		}
	}

	/** Auth endpoints — no authentication required. */

	if (url.pathname === "/api/auth/login" && request.method === "POST") {
		try {
			const body = (await request.json()) as { username: string; password: string };
			if (!authenticateCredentials(body.username, body.password)) {
				return Response.json({ error: "Invalid credentials" }, { status: 401 });
			}
			const jwt = await signJwt(body.username, env.JWT_SECRET);
			const previewJwt = await signPreviewSessionJwt(body.username, env.JWT_SECRET);
			const domain = env.PARENT_DOMAIN;
			const response = new Response(JSON.stringify({ ok: true, userId: body.username }), {
				headers: { "Content-Type": "application/json" },
			});
			response.headers.append("Set-Cookie", buildAuthCookie(jwt, isSecure));
			response.headers.append("Set-Cookie", buildPreviewSessionCookie(previewJwt, isSecure, domain));
			return response;
		} catch {
			return Response.json({ error: "Bad request" }, { status: 400 });
		}
	}

	if (url.pathname === "/api/auth/logout" && request.method === "POST") {
		const domain = env.PARENT_DOMAIN;
		const response = new Response(JSON.stringify({ ok: true }), {
			headers: { "Content-Type": "application/json" },
		});
		response.headers.append("Set-Cookie", buildLogoutCookie(isSecure));
		response.headers.append("Set-Cookie", buildPreviewSessionLogoutCookie(isSecure, domain));
		return response;
	}

	if (url.pathname === "/api/auth/me" && request.method === "GET") {
		const userId = await authenticateRequest(request, env.JWT_SECRET);
		if (!userId) return Response.json({ authenticated: false }, { status: 401 });
		/** Refresh the preview session cookie on each auth check (editor page load). */
		const previewJwt = await signPreviewSessionJwt(userId, env.JWT_SECRET);
		const domain = env.PARENT_DOMAIN;
		const response = Response.json({ authenticated: true, userId });
		response.headers.append("Set-Cookie", buildPreviewSessionCookie(previewJwt, isSecure, domain));
		return response;
	}

	/** All remaining API routes require authentication. */
	const userId = await authenticateRequest(request, env.JWT_SECRET);
	if (!userId) {
		return Response.json({ error: "Unauthorized" }, { status: 401 });
	}

	if (url.pathname === "/api/preview-url" && request.method === "GET") {
		const previewUrlStr = await generatePreviewUrl(userId, env.PREVIEW_SECRET, env.PREVIEW_DOMAIN);
		return Response.json({ url: previewUrlStr, userId });
	}

	if (url.pathname.startsWith("/api/project/")) {
		/** One project per user for simplicity. */
		const projectId = userId;
		const doId = env.EDITOR_SESSION.idFromName(projectId);
		const stub = env.EDITOR_SESSION.get(doId);

		/** Strip `/api/project` prefix and forward as `/api/...` to the Durable Object. */
		const doPath = url.pathname.replace(/^\/api\/project/, "/api");
		const doUrl = new URL(doPath + url.search, request.url);
		const doRequest = new Request(doUrl.toString(), request);
		return stub.fetch(doRequest);
	}

	if (url.pathname === "/api/deploy" && request.method === "POST") {
		const body = (await request.json()) as {
			appName: string;
			preview?: boolean;
		};

		if (!isValidAppName(body.appName)) {
			return Response.json(
				{ error: "Invalid app name. Use lowercase letters, numbers, and hyphens." },
				{ status: 400 }
			);
		}

		const projectId = userId;
		const doId = env.EDITOR_SESSION.idFromName(projectId);
		const stub = env.EDITOR_SESSION.get(doId);

		/** Retrieve the bundled modules from the Durable Object. */
		const bundleResp = await stub.fetch(new Request("https://internal/api/bundle"));
		if (!bundleResp.ok) {
			const err = (await bundleResp.json()) as { error: string };
			return Response.json({ error: err.error || "No build available" }, { status: 400 });
		}

		const bundle = (await bundleResp.json()) as {
			mainModule: string;
			modules: Record<string, string>;
		};

		/** Retrieve static assets and asset config from the DO if available. */
		const assetsResp = await stub.fetch(new Request("https://internal/api/assets"));
		const assetsData = (await assetsResp.json()) as { assets: Record<string, string> };
		const assets = Object.keys(assetsData.assets).length > 0 ? assetsData.assets : undefined;

		const configResp = await stub.fetch(new Request("https://internal/api/asset-config"));
		const configData = (await configResp.json()) as { config: Record<string, unknown> | null };

		const scriptName = body.preview ? `${body.appName}-preview-${Date.now().toString(36)}` : body.appName;

		const result = await deployToNamespace({
			accountId: env.CF_ACCOUNT_ID,
			apiToken: env.CF_API_TOKEN,
			namespace: "wfp-previews-production",
			scriptName,
			mainModule: bundle.mainModule,
			modules: bundle.modules,
			assets,
			assetConfig: configData.config as import("./assets/config").AssetConfigInput | undefined,
		});

		if (!result.success) {
			return Response.json({ error: "Deploy failed", details: result.errors }, { status: 500 });
		}

		const deployedUrl = `https://${scriptName}.${env.APPS_DOMAIN}`;
		return Response.json({ ok: true, url: deployedUrl, workerName: scriptName });
	}

	return Response.json({ error: "Not found" }, { status: 404 });
}

/**
 * Handles live preview requests (`*.preview.quadratono.com`).
 *
 * @remarks
 * Extracts the `{userId}--{token}` subdomain, validates the HMAC token
 * against `PREVIEW_SECRET`, then forwards the request to the user's
 * {@link EditorSession} Durable Object for live preview execution.
 *
 * @param request - The incoming request
 * @param url - Parsed URL of the request
 * @param env - Worker environment bindings
 * @param hostname - The full hostname from the request
 * @param previewDomain - The base preview domain (e.g. `preview.quadratono.com`)
 * @returns The preview response or an error
 */
async function handlePreview(
	request: Request,
	url: URL,
	env: Env,
	hostname: string,
	previewDomain: string
): Promise<Response> {
	try {
		const subdomain = hostname.slice(0, hostname.length - previewDomain.length - 1);

		const parsed = parsePreviewSubdomain(subdomain);
		if (!parsed) {
			return new Response("Invalid preview URL", { status: 400 });
		}

		const valid = await validatePreviewToken(parsed.userId, parsed.token, env.PREVIEW_SECRET);
		if (!valid) {
			return new Response("Preview link expired or invalid", { status: 403 });
		}

		const projectId = parsed.userId;
		const doId = env.EDITOR_SESSION.idFromName(projectId);
		const stub = env.EDITOR_SESSION.get(doId);

		/** Check if this project requires authenticated preview access. */
		const modeResp = await stub.fetch(new Request("https://internal/api/preview-access-mode"));
		const { mode } = (await modeResp.json()) as { mode: PreviewAccessMode };

		if (mode === "authenticated") {
			const sessionUserId = await authenticatePreviewSession(request, env.JWT_SECRET);
			if (!sessionUserId) {
				return previewUnauthorizedResponse(parsed.userId, env.APP_DOMAIN);
			}
			/**
			 * Verify the session belongs to the project owner.
			 *
			 * @remarks
			 * This prevents user A from viewing user B's authenticated preview
			 * even if user A is logged in.
			 */
			if (sessionUserId !== parsed.userId) {
				return previewUnauthorizedResponse(parsed.userId, env.APP_DOMAIN);
			}
		}

		const previewUrl = new URL(url.pathname + url.search, "https://preview.internal");
		return stub.fetch(new Request(previewUrl.toString(), request));
	} catch (e) {
		console.error("[preview] error:", e instanceof Error ? e.message : String(e));
		return new Response("An error occurred while loading the preview.", { status: 500 });
	}
}

/**
 * Returns an HTML response telling the user they must log in to view this preview.
 *
 * @remarks
 * All interpolated values are HTML-escaped to prevent XSS.
 *
 * @param ownerId - The project owner's user ID
 * @param appDomain - The platform editor domain for the login link
 * @returns A 401 HTML response
 */
function previewUnauthorizedResponse(ownerId: string, appDomain: string): Response {
	const loginUrl = `https://${appDomain}/`;
	const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Preview — Login Required</title>
<style>
	body {
		font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
		background: #0a0a0a; color: #e0e0e0;
		display: flex; align-items: center; justify-content: center;
		min-height: 100vh; margin: 0;
	}
	.card {
		background: #1a1a1a; border: 1px solid #333; border-radius: 8px;
		padding: 2rem; max-width: 400px; text-align: center;
	}
	h1 { font-size: 1.2rem; margin-bottom: 0.5rem; }
	p { color: #888; font-size: 0.9rem; margin-bottom: 1rem; }
	a {
		display: inline-block; padding: 0.5rem 1.5rem;
		background: #f48120; color: #fff; border-radius: 4px;
		text-decoration: none; font-size: 0.85rem;
	}
	a:hover { background: #e0741c; }
</style>
</head>
<body>
<div class="card">
	<h1>Login Required</h1>
	<p>This preview is protected. Log in as <strong>${escapeHtml(ownerId)}</strong> to view it.</p>
	<a href="${escapeHtml(loginUrl)}">Log in</a>
</div>
</body>
</html>`;
	return new Response(html, {
		status: 401,
		headers: { "Content-Type": "text/html; charset=utf-8" },
	});
}

/**
 * Handles deployed app requests (`*.apps.quadratono.com`).
 *
 * @remarks
 * Extracts the subdomain as the script name and dispatches the request
 * via the Workers for Platforms `DISPATCHER` binding.
 * Error messages are generic to avoid leaking internal details.
 *
 * @param request - The incoming request
 * @param env - Worker environment bindings
 * @param hostname - The full hostname from the request
 * @param appsDomain - The base apps domain (e.g. `apps.quadratono.com`)
 * @returns The deployed worker's response or an error
 */
async function handleDeployedApp(
	request: Request,
	env: Env,
	hostname: string,
	appsDomain: string
): Promise<Response> {
	const subdomain = hostname.slice(0, hostname.length - appsDomain.length - 1);

	if (!subdomain) {
		return new Response("No app specified", { status: 400 });
	}

	try {
		const userWorker = env.DISPATCHER.get(subdomain);
		return await userWorker.fetch(request);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		if (msg.startsWith("Worker not found")) {
			return new Response("App not found", {
				status: 404,
				headers: { "Content-Type": "text/plain" },
			});
		}
		console.error("[deployed-app] error:", msg);
		return new Response("An error occurred while loading the preview.", { status: 500 });
	}
}
