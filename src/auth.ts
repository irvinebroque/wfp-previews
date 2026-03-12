/**
 * Mock authentication module.
 *
 * @remarks
 * Hardcoded credentials for development: `demo` / `demo`.
 * JWT tokens are signed via HMAC-SHA256 using the `JWT_SECRET` env var.
 * Auth JWTs carry `aud: "auth"`, preview session JWTs carry `aud: "preview"`.
 */

import { encoder, constantTimeEqual } from "./utils";

/** Map of username to password for mock authentication. */
const MOCK_USERS: Record<string, string> = {
	demo: "demo",
	alice: "password123",
	bob: "password456",
};

/** Cookie name used to store the JWT token. */
const JWT_COOKIE = "wfp_token";

/**
 * Cookie name for preview session authentication.
 *
 * @remarks
 * This cookie is set on the parent domain (e.g. `.quadratono.com`) so it is
 * sent to both the editor (`app.quadratono.com`) and preview subdomains
 * (`*.preview.quadratono.com`). It carries a short-lived signed JWT that
 * only asserts "this user is logged in" — no other claims.
 */
const PREVIEW_SESSION_COOKIE = "preview_session";

/** Token time-to-live in seconds (8 hours). */
const TOKEN_TTL_SECONDS = 60 * 60 * 8;

/** Preview session cookie TTL in seconds (1 hour — refreshed on each page load). */
const PREVIEW_SESSION_TTL_SECONDS = 60 * 60;

/**
 * Encodes a buffer as a base64url string.
 *
 * @param buf - The buffer to encode
 * @returns The base64url-encoded string
 */
function base64UrlEncode(buf: ArrayBuffer | Uint8Array): string {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Decodes a base64url string to a Uint8Array.
 *
 * @param str - The base64url-encoded string
 * @returns The decoded bytes
 */
function base64UrlDecode(str: string): Uint8Array {
	str = str.replace(/-/g, "+").replace(/_/g, "/");
	while (str.length % 4) str += "=";
	const binary = atob(str);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/**
 * Imports the HMAC-SHA256 signing key from a secret string.
 *
 * @param secret - The raw secret string
 * @returns The CryptoKey for HMAC sign/verify operations
 */
async function getSigningKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
		"sign",
		"verify",
	]);
}

/**
 * Internal helper that signs a JWT with the given claims.
 *
 * @param userId - The user identifier to embed as the `sub` claim
 * @param secret - The HMAC secret used for signing
 * @param ttlSeconds - Token time-to-live in seconds
 * @param audience - The `aud` claim value (e.g. `"auth"` or `"preview"`)
 * @returns The signed JWT string
 */
async function signJwtInternal(
	userId: string,
	secret: string,
	ttlSeconds: number,
	audience: string
): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = { alg: "HS256", typ: "JWT" };
	const payload = { sub: userId, aud: audience, iat: now, exp: now + ttlSeconds };

	const headerB64 = base64UrlEncode(encoder.encode(JSON.stringify(header)));
	const payloadB64 = base64UrlEncode(encoder.encode(JSON.stringify(payload)));

	const key = await getSigningKey(secret);
	const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(`${headerB64}.${payloadB64}`));
	const sigB64 = base64UrlEncode(new Uint8Array(sig));

	return `${headerB64}.${payloadB64}.${sigB64}`;
}

/**
 * Signs a JWT for the given user ID.
 *
 * @param userId - The user identifier to embed as the `sub` claim
 * @param secret - The HMAC secret used for signing
 * @returns The signed JWT string (with `aud: "auth"`)
 */
export async function signJwt(userId: string, secret: string): Promise<string> {
	return signJwtInternal(userId, secret, TOKEN_TTL_SECONDS, "auth");
}

/**
 * Verifies a JWT and returns the payload claims.
 *
 * @remarks
 * Validates the HMAC-SHA256 signature, checks token expiry, verifies the
 * header algorithm is `HS256`, and optionally validates the `aud` claim.
 *
 * @param token - The JWT string to verify
 * @param secret - The HMAC secret used for verification
 * @param expectedAud - If provided, the `aud` claim must match this value
 * @returns The `sub` and `exp` claims, or `null` if verification fails or the token is expired
 */
export async function verifyJwt(
	token: string,
	secret: string,
	expectedAud?: string
): Promise<{ sub: string; exp: number } | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;

		const [headerB64, payloadB64, sigB64] = parts;

		// Validate the header algorithm before checking the signature.
		const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)));
		if (header.alg !== "HS256") return null;

		const key = await getSigningKey(secret);
		const valid = await crypto.subtle.verify(
			"HMAC",
			key,
			base64UrlDecode(sigB64),
			encoder.encode(`${headerB64}.${payloadB64}`)
		);
		if (!valid) return null;

		const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64)));
		if (payload.exp < Math.floor(Date.now() / 1000)) return null;

		// Validate the audience claim when an expected value is provided.
		if (expectedAud !== undefined && payload.aud !== expectedAud) return null;

		return { sub: payload.sub, exp: payload.exp };
	} catch {
		return null;
	}
}

/**
 * Checks whether the given credentials match a known mock user.
 *
 * @remarks
 * This is a mock implementation for demonstration purposes.
 * Replace this with your own authentication strategy (e.g. OAuth, SSO, passkeys).
 * Uses constant-time comparison to prevent timing side-channel attacks.
 *
 * @param username - The username to check
 * @param password - The password to check
 * @returns `true` if the credentials are valid
 */
export function authenticateCredentials(username: string, password: string): boolean {
	const expected = MOCK_USERS[username];
	if (expected === undefined) return false;
	return constantTimeEqual(expected, password);
}

/**
 * Extracts and verifies the JWT from the request's cookie header.
 *
 * @param request - The incoming request
 * @param secret - The HMAC secret used for verification
 * @returns The authenticated user ID, or `null` if authentication fails
 */
export async function authenticateRequest(request: Request, secret: string): Promise<string | null> {
	const cookie = request.headers.get("Cookie") || "";
	const match = cookie.match(new RegExp(`(?:^|;\\s*)${JWT_COOKIE}=([^;]+)`));
	if (!match) return null;
	const result = await verifyJwt(match[1], secret, "auth");
	return result?.sub ?? null;
}

/**
 * Builds a `Set-Cookie` header value to set the JWT auth cookie.
 *
 * @param jwt - The JWT token string
 * @param secure - Whether to include the `Secure` flag (for HTTPS)
 * @returns The formatted `Set-Cookie` header value
 */
export function buildAuthCookie(jwt: string, secure: boolean): string {
	const parts = [
		`${JWT_COOKIE}=${jwt}`,
		"Path=/",
		"HttpOnly",
		"SameSite=Lax",
		`Max-Age=${TOKEN_TTL_SECONDS}`,
	];
	if (secure) parts.push("Secure");
	return parts.join("; ");
}

/**
 * Builds a `Set-Cookie` header value to clear the auth cookie.
 *
 * @param secure - Whether to include the `Secure` flag (for HTTPS)
 * @returns The formatted `Set-Cookie` header value
 */
export function buildLogoutCookie(secure: boolean): string {
	const parts = [`${JWT_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
	if (secure) parts.push("Secure");
	return parts.join("; ");
}

/**
 * Builds a `Set-Cookie` header value for the preview session cookie.
 *
 * @remarks
 * Set on the parent domain (e.g. `.quadratono.com`) so it is visible to
 * preview subdomains. Uses `SameSite=None; Secure` when served over HTTPS
 * because the preview iframe is cross-origin relative to the editor.
 * Falls back to `SameSite=Lax` over plain HTTP since `SameSite=None`
 * requires the `Secure` flag per the spec.
 *
 * @param jwt - A signed JWT containing only the `sub` claim
 * @param secure - Whether the response is served over HTTPS
 * @param parentDomain - The parent domain, e.g. `quadratono.com`
 * @returns The formatted `Set-Cookie` header value
 */
export function buildPreviewSessionCookie(jwt: string, secure: boolean, parentDomain: string): string {
	const parts = [
		`${PREVIEW_SESSION_COOKIE}=${jwt}`,
		"Path=/",
		"HttpOnly",
		`Domain=.${parentDomain}`,
		secure ? "SameSite=None" : "SameSite=Lax",
		`Max-Age=${PREVIEW_SESSION_TTL_SECONDS}`,
	];
	if (secure) parts.push("Secure");
	return parts.join("; ");
}

/**
 * Builds a `Set-Cookie` header value that clears the preview session cookie.
 *
 * @remarks
 * Uses `SameSite=None; Secure` over HTTPS, falls back to `SameSite=Lax`
 * over plain HTTP since `SameSite=None` requires `Secure` per the spec.
 *
 * @param secure - Whether the response is served over HTTPS
 * @param parentDomain - The parent domain, e.g. `quadratono.com`
 * @returns The formatted `Set-Cookie` header value
 */
export function buildPreviewSessionLogoutCookie(secure: boolean, parentDomain: string): string {
	const parts = [
		`${PREVIEW_SESSION_COOKIE}=`,
		"Path=/",
		"HttpOnly",
		`Domain=.${parentDomain}`,
		secure ? "SameSite=None" : "SameSite=Lax",
		"Max-Age=0",
	];
	if (secure) parts.push("Secure");
	return parts.join("; ");
}

/**
 * Extracts and verifies the preview session cookie from a request.
 *
 * @param request - The incoming request
 * @param secret - The HMAC secret used for verification
 * @returns The authenticated user ID, or `null` if the cookie is missing/invalid
 */
export async function authenticatePreviewSession(request: Request, secret: string): Promise<string | null> {
	const cookie = request.headers.get("Cookie") || "";
	const match = cookie.match(new RegExp(`(?:^|;\\s*)${PREVIEW_SESSION_COOKIE}=([^;]+)`));
	if (!match) return null;
	const result = await verifyJwt(match[1], secret, "preview");
	return result?.sub ?? null;
}

/**
 * Signs a short-lived preview session JWT.
 *
 * @remarks
 * Uses the same signing mechanism as the main JWT but with a shorter TTL
 * and `aud: "preview"`. The preview session JWT only carries the `sub`
 * claim — it asserts "this user is logged in" and nothing else.
 *
 * @param userId - The user identifier
 * @param secret - The HMAC secret for signing
 * @returns The signed JWT string (with `aud: "preview"`)
 */
export async function signPreviewSessionJwt(userId: string, secret: string): Promise<string> {
	return signJwtInternal(userId, secret, PREVIEW_SESSION_TTL_SECONDS, "preview");
}
