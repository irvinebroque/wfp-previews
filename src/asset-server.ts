/**
 * AssetServer WorkerEntrypoint — provides a fake `ASSETS` Fetcher binding
 * for dynamically loaded workers via Worker Loader.
 *
 * @remarks
 * This entrypoint is passed to the loaded worker's `env.ASSETS` via a
 * `ctx.exports` loopback binding. When the user's code calls
 * `env.ASSETS.fetch(request)`, it arrives here. We load asset files from
 * the user's EditorSession Durable Object storage and serve them using the
 * same html_handling / not_found_handling logic as the real Cloudflare
 * asset worker.
 *
 * The `ctx.props` object identifies which session to load assets from:
 * ```
 * { sessionId: string }
 * ```
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { handleRequest } from "./assets/handler";
import { normalizeConfiguration, type AssetConfigInput } from "./assets/config";
import type { Exists, GetByETag } from "./assets/handler";

/** Props passed via `ctx.exports.AssetServer({ props: ... })`. */
interface AssetServerProps {
	/** The EditorSession Durable Object hex ID (used with `idFromString`). */
	sessionId: string;
	/** Optional asset configuration from the user's project. */
	assetConfig?: AssetConfigInput;
}

export class AssetServer extends WorkerEntrypoint<Env> {
	/**
	 * Serves a static asset request using files from the EditorSession DO.
	 *
	 * @param request - The incoming asset request from the user's worker code
	 * @returns The asset response with proper html_handling, caching, and headers
	 */
	async fetch(request: Request): Promise<Response> {
		const props = this.ctx.props as AssetServerProps;
		const doId = this.env.EDITOR_SESSION.idFromString(props.sessionId);
		const stub = this.env.EDITOR_SESSION.get(doId);

		/** Load the asset manifest (pathname -> contentHash) from the DO. */
		const manifestResp = await stub.fetch(new Request("https://internal/api/asset-manifest"));
		if (!manifestResp.ok) {
			return new Response("Asset manifest not available", { status: 503 });
		}
		const manifest = (await manifestResp.json()) as {
			assets: Record<string, { hash: string; contentType: string }>;
		};

		const configuration = normalizeConfiguration(props.assetConfig);

		const exists: Exists = async (pathname: string) => {
			const entry = manifest.assets[pathname];
			return entry?.hash;
		};

		const getByETag: GetByETag = async (eTag: string) => {
			/** Fetch the raw asset content from the DO by its content hash. */
			const assetResp = await stub.fetch(new Request(`https://internal/api/asset/${eTag}`));
			if (!assetResp.body) {
				return {
					readableStream: new ReadableStream(),
					contentType: undefined,
					cacheStatus: "MISS" as const,
				};
			}
			const contentType = assetResp.headers.get("Content-Type") || undefined;
			return {
				readableStream: assetResp.body,
				contentType,
				cacheStatus: "MISS" as const,
			};
		};

		return handleRequest(request, configuration, exists, getByETag);
	}
}
