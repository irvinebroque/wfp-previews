/**
 * Pre-signed preview URL generation and validation.
 *
 * @remarks
 * Preview URLs take the form:
 * ```
 * https://{userId}--{token}.preview.quadratono.com/
 * ```
 *
 * The token is a truncated HMAC-SHA256 of `userId + ":" + bucket`, where
 * `bucket = floor(now / BUCKET_SIZE)`. Both current and previous bucket
 * are checked during validation so tokens survive across bucket boundaries.
 *
 * The `--` separator is used between userId and token in the subdomain
 * because userIds may contain hyphens.
 */

import { constantTimeEqual, encoder } from "./utils";

/** Number of hex characters to keep from the HMAC output. */
const TOKEN_LENGTH = 32;

/** Duration of each time bucket in seconds (1 hour). */
const BUCKET_SIZE_SECONDS = 60 * 60;

/**
 * Computes an HMAC-SHA256 and returns the result as a hex string.
 *
 * @param secret - The HMAC secret
 * @param data - The data to sign
 * @returns The full hex-encoded HMAC digest
 */
async function hmacHex(secret: string, data: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"]
	);
	const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
	const arr = new Uint8Array(sig);
	let hex = "";
	for (const b of arr) hex += b.toString(16).padStart(2, "0");
	return hex;
}

/**
 * Returns the current time bucket index.
 *
 * @returns The integer bucket index based on the current time
 */
function currentBucket(): number {
	return Math.floor(Date.now() / 1000 / BUCKET_SIZE_SECONDS);
}

/**
 * Generates a preview token for a given user ID.
 *
 * @param userId - The user identifier
 * @param secret - The HMAC secret for signing
 * @returns The truncated hex token
 */
export async function generatePreviewToken(userId: string, secret: string): Promise<string> {
	const bucket = currentBucket();
	const mac = await hmacHex(secret, `${userId}:${bucket}`);
	return mac.slice(0, TOKEN_LENGTH);
}

/**
 * Generates the full preview subdomain: `{userId}--{token}`.
 *
 * @param userId - The user identifier
 * @param secret - The HMAC secret for signing
 * @returns The formatted subdomain string
 */
export async function generatePreviewSubdomain(userId: string, secret: string): Promise<string> {
	const token = await generatePreviewToken(userId, secret);
	return `${userId}--${token}`;
}

/**
 * Generates the full preview URL.
 *
 * @param userId - The user identifier
 * @param secret - The HMAC secret for signing
 * @param previewDomain - The base preview domain (e.g. `preview.quadratono.com`)
 * @returns The complete `https://` preview URL
 */
export async function generatePreviewUrl(
	userId: string,
	secret: string,
	previewDomain: string
): Promise<string> {
	const sub = await generatePreviewSubdomain(userId, secret);
	return `https://${sub}.${previewDomain}`;
}

/**
 * Parses a preview subdomain into its userId and token components.
 *
 * @param subdomain - The subdomain string (e.g. `alice--a1b2c3d4e5f6g7h8`)
 * @returns The parsed userId and token, or `null` if the format is invalid
 */
export function parsePreviewSubdomain(
	subdomain: string
): { userId: string; token: string } | null {
	const idx = subdomain.lastIndexOf("--");
	if (idx < 1) return null;
	const userId = subdomain.slice(0, idx);
	const token = subdomain.slice(idx + 2);
	if (!userId || !token || token.length !== 32) return null;
	return { userId, token };
}

/**
 * Validates a preview token against the current and previous time buckets.
 *
 * @remarks
 * Checking the previous bucket ensures tokens do not immediately expire
 * at bucket boundaries.
 *
 * @param userId - The user identifier
 * @param token - The token to validate
 * @param secret - The HMAC secret for verification
 * @returns `true` if the token is valid for either the current or previous bucket
 */
export async function validatePreviewToken(
	userId: string,
	token: string,
	secret: string
): Promise<boolean> {
	const bucket = currentBucket();

	const mac1 = await hmacHex(secret, `${userId}:${bucket}`);
	if (constantTimeEqual(mac1.slice(0, TOKEN_LENGTH), token)) return true;

	const mac2 = await hmacHex(secret, `${userId}:${bucket - 1}`);
	if (constantTimeEqual(mac2.slice(0, TOKEN_LENGTH), token)) return true;

	return false;
}
