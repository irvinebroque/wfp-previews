/**
 * Shared utilities used across the wfp-previews worker.
 */

/** Reusable TextEncoder instance (avoids allocating on every call). */
export const encoder = new TextEncoder();

/** Compatibility date used for Worker Loader and deployments. */
export const COMPAT_DATE = "2026-03-10";

/** Maximum allowed size in bytes for file/asset upload request bodies. */
export const MAX_UPLOAD_BYTES = 256 * 1024; // 256 KiB

/**
 * Escapes a string for safe interpolation into HTML.
 *
 * @param s - The untrusted string
 * @returns The HTML-safe string
 */
export function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/**
 * Constant-time string comparison to prevent timing attacks.
 *
 * @param a - First string
 * @param b - Second string
 * @returns `true` if the strings are equal
 */
export function constantTimeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let result = 0;
	for (let i = 0; i < a.length; i++) {
		result |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}
	return result === 0;
}

/**
 * Computes a hex-encoded SHA-256 hash of a string.
 *
 * @param content - The string to hash
 * @returns The hex-encoded SHA-256 hash
 */
export async function sha256Hex(content: string): Promise<string> {
	const data = encoder.encode(content);
	const hashBuffer = await crypto.subtle.digest("SHA-256", data);
	const arr = new Uint8Array(hashBuffer);
	return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Validates that a file path is safe and well-formed.
 *
 * @param path - The file path to validate
 * @returns `true` if the path is valid
 */
export function isValidFilePath(path: string): boolean {
	if (!path || typeof path !== "string") return false;
	if (path.length > 256) return false;
	if (path.includes("..") || path.includes("\0")) return false;
	if (/^\//.test(path) && !/^\/[a-zA-Z0-9]/.test(path)) return false;
	return /^[a-zA-Z0-9._\-/]+$/.test(path);
}

/**
 * Validates that an app name is a safe DNS label.
 *
 * @param name - The app name to validate
 * @returns `true` if the name is a valid DNS-safe identifier
 */
export function isValidAppName(name: string): boolean {
	return /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(name) || /^[a-z0-9]$/.test(name);
}
