/**
 * Augment the generated Env with secrets that wrangler types doesn't include.
 */
declare namespace Cloudflare {
	interface Env {
		JWT_SECRET: string;
		PREVIEW_SECRET: string;
		CF_API_TOKEN: string;
		CF_ACCOUNT_ID: string;
	}
}
