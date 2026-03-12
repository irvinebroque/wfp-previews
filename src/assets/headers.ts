/**
 * HTTP response header utilities for asset serving.
 *
 * @remarks
 * Ported from {@link https://github.com/TimoWilhelm/cloudflare-asset-worker | cloudflare-asset-worker}.
 * Handles ETag, Content-Type, Cache-Control, and custom `_headers` rules.
 */

import { generateRulesMatcher, replacer } from "./rules-engine";
import type { AssetConfig } from "./config";
import type { AssetIntentWithResolver } from "./handler";

/** Browser cache directive: always revalidate with the server. */
const CACHE_CONTROL_BROWSER = "public, max-age=0, must-revalidate";

/**
 * Builds response headers for an asset request.
 *
 * @param intent - The resolved asset intent with eTag and resolver info
 * @param contentType - The MIME type of the asset
 * @param cacheStatus - Whether the asset was served from cache (`HIT` or `MISS`)
 * @param request - The original HTTP request
 * @param configuration - The normalized asset configuration
 * @returns Headers object with ETag, Content-Type, Cache-Control, and cache status
 */
export function getAssetHeaders(
	{ eTag, resolver }: AssetIntentWithResolver,
	contentType: string | undefined,
	cacheStatus: string,
	request: Request,
	configuration: Required<AssetConfig>,
): Headers {
	const headers = new Headers({ ETag: `"${eTag}"` });

	if (contentType !== undefined) {
		headers.append("Content-Type", contentType);
	}

	if (!request.headers.has("Authorization") && !request.headers.has("Range")) {
		headers.append("Cache-Control", CACHE_CONTROL_BROWSER);
	}

	headers.append("X-Asset-Cache-Status", cacheStatus);

	if (configuration.debug && resolver === "not-found") {
		headers.append(
			"X-Asset-Additional-Response-Log",
			"`Sec-Fetch-Mode: navigate` header present - using `not_found_handling` behavior",
		);
	}

	return headers;
}

/**
 * Attaches custom headers from `_headers` configuration rules to the response.
 *
 * @param request - The original HTTP request (used for rule matching)
 * @param response - The response to modify
 * @param configuration - The normalized asset configuration with header rules
 * @returns The response with custom headers applied
 */
export function attachCustomHeaders(
	request: Request,
	response: Response,
	configuration: Required<AssetConfig>,
): Response {
	const matcher = generateRulesMatcher(configuration.headers.rules, ({ set = {}, unset = [] }, replacements) => {
		const replacedSet: Record<string, string> = {};
		for (const [key, value] of Object.entries(set)) {
			replacedSet[key] = replacer(value, replacements);
		}
		return { set: replacedSet, unset };
	});

	const matches = matcher({ request });
	const setMap = new Set<string>();

	for (const { set = {}, unset = [] } of matches) {
		for (const key of unset) {
			response.headers.delete(key);
		}
		for (const [key, value] of Object.entries(set)) {
			if (setMap.has(key.toLowerCase())) {
				response.headers.append(key, value);
			} else {
				response.headers.set(key, value);
				setMap.add(key.toLowerCase());
			}
		}
	}

	return response;
}
