/**
 * Deploy user code and static assets to a Workers for Platforms dispatch
 * namespace via the Cloudflare API.
 */

import type { AssetConfigInput } from "./assets/config";
import { COMPAT_DATE, encoder, sha256Hex } from "./utils";

/** Options for deploying a user worker to a dispatch namespace. */
export interface DeployOptions {
	/** The Cloudflare account ID. */
	accountId: string;
	/** The Cloudflare API token with Workers write permissions. */
	apiToken: string;
	/** The dispatch namespace name (e.g. `wfp-previews-production`). */
	namespace: string;
	/** The script name within the namespace. */
	scriptName: string;
	/** The entry point module path (e.g. `src/index.js`). */
	mainModule: string;
	/** Map of module paths to their source contents. */
	modules: Record<string, string>;
	/** Optional static assets to deploy alongside the worker code. */
	assets?: Record<string, string>;
	/** Optional asset serving configuration. */
	assetConfig?: AssetConfigInput;
}

/**
 * Uploads a user worker (with optional static assets) to the dispatch namespace.
 *
 * @remarks
 * If `assets` are provided, the deployment follows a 3-step process:
 * 1. Create an upload session with the asset manifest
 * 2. Upload any file contents that Cloudflare doesn't already have
 * 3. Deploy the worker with the completion JWT linking assets
 *
 * If no assets are provided, falls back to a simple single-step PUT.
 *
 * @param opts - The deployment options
 * @returns Whether the deployment succeeded and any error messages
 */
export async function deployToNamespace(opts: DeployOptions): Promise<{ success: boolean; errors: string[] }> {
	const { accountId, apiToken, namespace, scriptName, mainModule, modules, assets, assetConfig } = opts;
	const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/dispatch/namespaces/${namespace}/scripts/${scriptName}`;

	let assetsJwt: string | undefined;

	if (assets && Object.keys(assets).length > 0) {
		const uploadResult = await uploadAssets(accountId, apiToken, namespace, scriptName, assets);
		if (!uploadResult.success) {
			return { success: false, errors: uploadResult.errors };
		}
		assetsJwt = uploadResult.jwt;
	}

	return deployWorker(baseUrl, apiToken, mainModule, modules, assetsJwt, assetConfig);
}

// ---------------------------------------------------------------------------
// Step 1 + 2: Upload assets
// ---------------------------------------------------------------------------

/**
 * Computes a 32-character hex hash for an asset manifest entry.
 *
 * @param content - The raw file content
 * @returns The first 32 hex characters of the SHA-256 hash
 */
async function hashForManifest(content: string): Promise<string> {
	return (await sha256Hex(content)).slice(0, 32);
}

/**
 * Uploads static assets via the WfP 3-step upload flow.
 *
 * @param accountId - Cloudflare account ID
 * @param apiToken - Cloudflare API token
 * @param namespace - Dispatch namespace name
 * @param scriptName - Script name within the namespace
 * @param assets - Map of pathnames to file contents
 * @returns The completion JWT and success status
 */
async function uploadAssets(
	accountId: string,
	apiToken: string,
	namespace: string,
	scriptName: string,
	assets: Record<string, string>,
): Promise<{ success: boolean; jwt?: string; errors: string[] }> {
	/** Build the manifest with hash and size for each file. */
	const manifest: Record<string, { hash: string; size: number }> = {};
	const contentByHash: Record<string, string> = {};

	for (const [pathname, content] of Object.entries(assets)) {
		const hash = await hashForManifest(content);
		const size = encoder.encode(content).byteLength;
		manifest[pathname] = { hash, size };
		contentByHash[hash] = content;
	}

	/** Step 1: Create upload session. */
	const sessionUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/dispatch/namespaces/${namespace}/scripts/${scriptName}/assets-upload-session`;
	const sessionResp = await fetch(sessionUrl, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${apiToken}`,
		},
		body: JSON.stringify({ manifest }),
	});

	const sessionResult = (await sessionResp.json()) as {
		success: boolean;
		result?: { jwt: string; buckets?: string[][] };
		errors?: Array<{ message: string }>;
	};

	if (!sessionResult.success || !sessionResult.result) {
		return {
			success: false,
			errors: sessionResult.errors?.map((e) => e.message) ?? ["Failed to create upload session"],
		};
	}

	let completionJwt = sessionResult.result.jwt;
	const buckets = sessionResult.result.buckets;

	/** Step 2: Upload file contents for each bucket. */
	if (buckets && buckets.length > 0) {
		for (const bucket of buckets) {
			const formData = new FormData();
			for (const hash of bucket) {
				const content = contentByHash[hash];
				if (content !== undefined) {
					const bytes = encoder.encode(content);
					let binaryStr = "";
					for (const b of bytes) binaryStr += String.fromCharCode(b);
					formData.append(hash, btoa(binaryStr));
				}
			}

			const uploadUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/assets/upload?base64=true`;
			const uploadResp = await fetch(uploadUrl, {
				method: "POST",
				headers: { Authorization: `Bearer ${completionJwt}` },
				body: formData,
			});

			const uploadResult = (await uploadResp.json()) as {
				success: boolean;
				result?: { jwt?: string };
				errors?: Array<{ message: string }>;
			};

			if (!uploadResult.success) {
				return {
					success: false,
					errors: uploadResult.errors?.map((e) => e.message) ?? ["Failed to upload assets"],
				};
			}

			/** The last successful upload returns the completion JWT. */
			if (uploadResult.result?.jwt) {
				completionJwt = uploadResult.result.jwt;
			}
		}
	}

	return { success: true, jwt: completionJwt, errors: [] };
}

// ---------------------------------------------------------------------------
// Step 3: Deploy the worker
// ---------------------------------------------------------------------------

/**
 * Deploys the worker script with optional asset completion token.
 *
 * @param url - The full PUT URL for the script
 * @param apiToken - Cloudflare API token
 * @param mainModule - Entry point module name
 * @param modules - Map of module paths to source contents
 * @param assetsJwt - Optional completion JWT from the asset upload flow
 * @param assetConfig - Optional asset serving configuration
 * @returns Whether the deployment succeeded and any error messages
 */
async function deployWorker(
	url: string,
	apiToken: string,
	mainModule: string,
	modules: Record<string, string>,
	assetsJwt?: string,
	assetConfig?: AssetConfigInput,
): Promise<{ success: boolean; errors: string[] }> {
	const formData = new FormData();

	const metadata: Record<string, unknown> = {
		main_module: mainModule,
		compatibility_date: COMPAT_DATE,
		compatibility_flags: ["nodejs_compat"],
	};

	if (assetsJwt) {
		const assetsMetadata: Record<string, unknown> = { jwt: assetsJwt };
		if (assetConfig) {
			assetsMetadata.config = assetConfig;
		}
		metadata.assets = assetsMetadata;
	}

	formData.append(
		"metadata",
		new Blob([JSON.stringify(metadata)], { type: "application/json" }),
		"metadata.json",
	);

	for (const [name, content] of Object.entries(modules)) {
		const type =
			name.endsWith(".js") || name.endsWith(".mjs")
				? "application/javascript+module"
				: name.endsWith(".json")
					? "application/json"
					: "application/javascript+module";
		formData.append(name, new Blob([content], { type }), name);
	}

	const response = await fetch(url, {
		method: "PUT",
		headers: { Authorization: `Bearer ${apiToken}` },
		body: formData,
	});

	const result = (await response.json()) as {
		success: boolean;
		errors: Array<{ message: string }>;
	};

	return {
		success: result.success,
		errors: result.errors?.map((e) => e.message) ?? [],
	};
}
