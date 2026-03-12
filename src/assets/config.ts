/**
 * Asset serving configuration and normalization.
 *
 * @remarks
 * Ported from {@link https://github.com/TimoWilhelm/cloudflare-asset-worker | cloudflare-asset-worker}.
 * Defines the asset config schema used by both the preview (Worker Loader)
 * and deploy (WfP static assets) paths.
 */

/** Maximum number of static redirect rules. */
export const MAX_STATIC_REDIRECTS = 2000;

/** Maximum number of dynamic redirect rules. */
export const MAX_DYNAMIC_REDIRECTS = 100;

/** User-provided asset configuration (no `lineNumber` on redirects). */
export interface AssetConfigInput {
	/** How to handle `.html` extension and trailing slashes. */
	html_handling?: "auto-trailing-slash" | "force-trailing-slash" | "drop-trailing-slash" | "none";
	/** What to serve when no asset matches the request path. */
	not_found_handling?: "single-page-application" | "404-page" | "none";
	/** Custom redirect rules. */
	redirects?: {
		static?: Record<string, { status: number; to: string }>;
		dynamic?: Record<string, { status: number; to: string }>;
	};
	/** Custom response header rules keyed by URL glob pattern. */
	headers?: {
		rules: Record<string, { set?: Record<string, string>; unset?: string[] }>;
	};
	/** Whether static routing rules are defined (affects `canFetch` behavior). */
	has_static_routing?: boolean;
	/** Whether to include debug headers in responses. */
	debug?: boolean;
}

/** Internal asset configuration with auto-generated `lineNumber` on static redirects. */
export interface AssetConfig {
	html_handling?: "auto-trailing-slash" | "force-trailing-slash" | "drop-trailing-slash" | "none";
	not_found_handling?: "single-page-application" | "404-page" | "none";
	redirects?: {
		static: Record<string, { status: number; to: string; lineNumber: number }>;
		dynamic: Record<string, { status: number; to: string }>;
	};
	headers?: {
		rules: Record<string, { set?: Record<string, string>; unset?: string[] }>;
	};
	has_static_routing?: boolean;
	debug?: boolean;
}

/**
 * Normalizes user-provided configuration into a fully-resolved internal config.
 *
 * @remarks
 * Fills in defaults, validates redirect limits, and auto-generates
 * `lineNumber` values for static redirects from insertion order.
 *
 * @param input - Optional user-provided configuration
 * @returns Complete configuration with all required fields
 * @throws If redirect limits are exceeded
 */
export const normalizeConfiguration = (input?: AssetConfigInput): Required<AssetConfig> => {
	if (input?.redirects?.static) {
		const count = Object.keys(input.redirects.static).length;
		if (count > MAX_STATIC_REDIRECTS) {
			throw new Error(`Too many static redirects: ${count}. Maximum is ${MAX_STATIC_REDIRECTS}.`);
		}
	}
	if (input?.redirects?.dynamic) {
		const count = Object.keys(input.redirects.dynamic).length;
		if (count > MAX_DYNAMIC_REDIRECTS) {
			throw new Error(`Too many dynamic redirects: ${count}. Maximum is ${MAX_DYNAMIC_REDIRECTS}.`);
		}
	}

	const staticRedirects: Record<string, { status: number; to: string; lineNumber: number }> = {};
	if (input?.redirects?.static) {
		let lineNumber = 1;
		for (const [path, rule] of Object.entries(input.redirects.static)) {
			staticRedirects[path] = { status: rule.status, to: rule.to, lineNumber: lineNumber++ };
		}
	}

	return {
		html_handling: input?.html_handling ?? "auto-trailing-slash",
		not_found_handling: input?.not_found_handling ?? "none",
		redirects: {
			static: staticRedirects,
			dynamic: input?.redirects?.dynamic ?? {},
		},
		headers: input?.headers ?? { rules: {} },
		has_static_routing: input?.has_static_routing ?? false,
		debug: input?.debug ?? false,
	};
};
