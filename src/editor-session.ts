/**
 * EditorSession Durable Object.
 *
 * @remarks
 * Stores a user's source files and static assets, and serves a live preview
 * via Worker Loader. Code files are loaded as modules into the Worker Loader
 * isolate. Static assets are served through an {@link AssetServer} entrypoint
 * passed as `env.ASSETS` to the loaded worker.
 */
import { DurableObject } from "cloudflare:workers";
import { getMimeType } from "./assets/mime";
import { sha256Hex, isValidFilePath, MAX_UPLOAD_BYTES, COMPAT_DATE } from "./utils";
import type { AssetConfigInput } from "./assets/config";
import type { PreviewAccessMode } from "./types";

export class EditorSession extends DurableObject<Env> {
	private buildVersion = 0;

	/** Restores the persisted build version from Durable Object storage on startup. */
	async onStart(): Promise<void> {
		this.buildVersion = ((await this.ctx.storage.get("buildVersion")) as number) ?? 0;
	}

	// ---- Code file storage ----

	/**
	 * Retrieves all stored source files.
	 *
	 * @returns A map of file paths to their contents
	 */
	async getFiles(): Promise<Record<string, string>> {
		const files: Record<string, string> = {};
		const stored = await this.ctx.storage.list<string>({ prefix: "file:" });
		for (const [key, value] of stored) {
			files[key.slice(5)] = value;
		}
		return files;
	}

	/**
	 * Replaces all stored files with the given set.
	 *
	 * @remarks
	 * Clears any existing files before writing the new ones.
	 *
	 * @param files - Map of file paths to their contents
	 */
	async setFiles(files: Record<string, string>): Promise<void> {
		const existing = await this.ctx.storage.list({ prefix: "file:" });
		if (existing.size > 0) {
			await this.ctx.storage.delete([...existing.keys()]);
		}
		const entries: Record<string, string> = {};
		for (const [path, content] of Object.entries(files)) {
			entries[`file:${path}`] = content;
		}
		await this.ctx.storage.put(entries);
	}

	/**
	 * Creates or updates a single file.
	 *
	 * @param path - The file path
	 * @param content - The file contents
	 */
	async updateFile(path: string, content: string): Promise<void> {
		await this.ctx.storage.put(`file:${path}`, content);
	}

	/**
	 * Deletes a single file.
	 *
	 * @param path - The file path to delete
	 */
	async deleteFile(path: string): Promise<void> {
		await this.ctx.storage.delete(`file:${path}`);
	}

	// ---- Static asset storage ----

	/**
	 * Stores static assets in content-addressed storage.
	 *
	 * @remarks
	 * Each asset is stored twice: the content blob keyed by its SHA-256 hash,
	 * and a manifest entry mapping the pathname to the hash and content type.
	 * This enables deduplication across identical files.
	 *
	 * @param assets - Map of pathnames (e.g. `/index.html`) to their raw string content
	 */
	async setAssets(assets: Record<string, string>): Promise<void> {
		/** Clear existing asset manifest and content. */
		const existingManifest = await this.ctx.storage.list({ prefix: "asset-manifest:" });
		if (existingManifest.size > 0) {
			await this.ctx.storage.delete([...existingManifest.keys()]);
		}
		const existingContent = await this.ctx.storage.list({ prefix: "asset-content:" });
		if (existingContent.size > 0) {
			await this.ctx.storage.delete([...existingContent.keys()]);
		}
		/** Clear existing content-type reverse mappings. */
		const existingCT = await this.ctx.storage.list({ prefix: "asset-content-type:" });
		if (existingCT.size > 0) {
			await this.ctx.storage.delete([...existingCT.keys()]);
		}

		const entries: Record<string, string> = {};

		for (const [pathname, content] of Object.entries(assets)) {
			/** Normalize pathname to always start with `/`. */
			const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
			const hash = await sha256Hex(content);
			const contentType = getMimeType(normalizedPath);

			entries[`asset-manifest:${normalizedPath}`] = JSON.stringify({ hash, contentType });
			entries[`asset-content:${hash}`] = content;
			entries[`asset-content-type:${hash}`] = contentType;
		}

		await this.ctx.storage.put(entries);
	}

	/**
	 * Creates or updates a single static asset.
	 *
	 * @param pathname - The asset pathname (e.g. `/index.html`)
	 * @param content - The raw string content
	 */
	async updateAsset(pathname: string, content: string): Promise<void> {
		const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
		const hash = await sha256Hex(content);
		const contentType = getMimeType(normalizedPath);
		await this.ctx.storage.put({
			[`asset-manifest:${normalizedPath}`]: JSON.stringify({ hash, contentType }),
			[`asset-content:${hash}`]: content,
			[`asset-content-type:${hash}`]: contentType,
		});
	}

	/**
	 * Deletes a single static asset by pathname.
	 *
	 * @remarks
	 * After removing the manifest entry, checks whether any other manifest
	 * entry still references the same content hash. If not, the orphaned
	 * content blob and its content-type mapping are deleted too.
	 *
	 * @param pathname - The asset pathname to delete
	 */
	async deleteAsset(pathname: string): Promise<void> {
		const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;

		/** Read the manifest entry so we know the content hash. */
		const raw = await this.ctx.storage.get<string>(`asset-manifest:${normalizedPath}`);
		await this.ctx.storage.delete(`asset-manifest:${normalizedPath}`);

		if (raw) {
			const { hash } = JSON.parse(raw) as { hash: string };

			/** Check if any other manifest entry still references this hash. */
			const remaining = await this.ctx.storage.list<string>({ prefix: "asset-manifest:" });
			let stillReferenced = false;
			for (const value of remaining.values()) {
				const entry = JSON.parse(value) as { hash: string };
				if (entry.hash === hash) {
					stillReferenced = true;
					break;
				}
			}

			if (!stillReferenced) {
				await this.ctx.storage.delete([`asset-content:${hash}`, `asset-content-type:${hash}`]);
			}
		}
	}

	/**
	 * Retrieves the asset manifest (pathname -> hash + contentType).
	 *
	 * @returns The complete asset manifest
	 */
	async getAssetManifest(): Promise<Record<string, { hash: string; contentType: string }>> {
		const manifest: Record<string, { hash: string; contentType: string }> = {};
		const stored = await this.ctx.storage.list<string>({ prefix: "asset-manifest:" });
		for (const [key, value] of stored) {
			const pathname = key.slice("asset-manifest:".length);
			manifest[pathname] = JSON.parse(value);
		}
		return manifest;
	}

	/**
	 * Retrieves a raw asset by its content hash.
	 *
	 * @param hash - The SHA-256 content hash
	 * @returns The raw content string, or `null` if not found
	 */
	async getAssetByHash(hash: string): Promise<string | null> {
		return (await this.ctx.storage.get<string>(`asset-content:${hash}`)) ?? null;
	}

	/**
	 * Retrieves all raw asset files as a pathname -> content map.
	 *
	 * @remarks
	 * Uses a single batched storage read for all content hashes instead of
	 * sequential reads, reducing round-trips to Durable Object storage.
	 *
	 * @returns Map of pathnames to their raw content
	 */
	async getAssetFiles(): Promise<Record<string, string>> {
		const manifest = await this.getAssetManifest();
		const entries = Object.entries(manifest);
		if (entries.length === 0) return {};

		/** Collect all unique hash keys for a single batched read. */
		const hashKeys = [...new Set(entries.map(([, { hash }]) => `asset-content:${hash}`))];
		const contentMap = await this.ctx.storage.get<string>(hashKeys);

		const result: Record<string, string> = {};
		for (const [pathname, { hash }] of entries) {
			const content = contentMap.get(`asset-content:${hash}`);
			if (content !== undefined) {
				result[pathname] = content;
			}
		}
		return result;
	}

	// ---- Asset config storage ----

	/**
	 * Stores the asset configuration for this project.
	 *
	 * @param config - The asset configuration (html_handling, not_found_handling, etc.)
	 */
	async setAssetConfig(config: AssetConfigInput): Promise<void> {
		await this.ctx.storage.put("asset-config", JSON.stringify(config));
	}

	/**
	 * Retrieves the stored asset configuration.
	 *
	 * @returns The asset configuration, or `undefined` if none is set
	 */
	async getAssetConfig(): Promise<AssetConfigInput | undefined> {
		const raw = await this.ctx.storage.get<string>("asset-config");
		return raw ? JSON.parse(raw) : undefined;
	}

	// ---- Preview access mode ----

	/**
	 * Sets the preview access mode for this project.
	 *
	 * @param mode - Either `link_sharing` (capability URL only) or `authenticated` (requires session cookie)
	 */
	async setPreviewAccessMode(mode: PreviewAccessMode): Promise<void> {
		await this.ctx.storage.put("preview-access-mode", mode);
	}

	/**
	 * Retrieves the preview access mode for this project.
	 *
	 * @returns The current mode, defaulting to `link_sharing` if not set
	 */
	async getPreviewAccessMode(): Promise<PreviewAccessMode> {
		return (await this.ctx.storage.get<PreviewAccessMode>("preview-access-mode")) ?? "link_sharing";
	}

	// ---- Build version ----

	/**
	 * Increments the build version so Worker Loader loads fresh code.
	 *
	 * @returns The new build version and success status
	 */
	async markNewVersion(): Promise<{ success: boolean; version: number }> {
		this.buildVersion++;
		await this.ctx.storage.put("buildVersion", this.buildVersion);
		return { success: true, version: this.buildVersion };
	}

	// ---- Entry point detection ----

	/**
	 * Detects the entry point from the stored files.
	 *
	 * @remarks
	 * Priority order: `src/index.js`, `index.js`.
	 * Falls back to the first `.js` or `.mjs` file found alphabetically.
	 *
	 * @param files - Map of file paths to their contents
	 * @returns The entry point file path
	 * @throws If no JavaScript file is found
	 */
	private detectEntryPoint(files: Record<string, string>): string {
		const candidates = ["src/index.js", "index.js"];
		for (const c of candidates) {
			if (files[c]) return c;
		}
		const allFiles = Object.keys(files).sort();
		const jsFile = allFiles.find((f) => f.endsWith(".js") || f.endsWith(".mjs"));
		if (jsFile) return jsFile;
		throw new Error("No entry point found. Create a src/index.js or index.js file.");
	}

	/**
	 * Builds the modules map for Worker Loader from stored files.
	 *
	 * @remarks
	 * `.js` and `.mjs` files are loaded as ES modules. JSON files are parsed
	 * into `{ json: object }`. All other files are passed as `{ text: content }`.
	 *
	 * Worker Loader does not transpile TypeScript. All code modules must be
	 * valid JavaScript.
	 *
	 * @param files - Map of file paths to their contents
	 * @returns The main module path and a modules map for Worker Loader
	 */
	private buildModules(
		files: Record<string, string>,
	): { mainModule: string; modules: Record<string, string | { text: string } | { json: object }> } {
		const mainModule = this.detectEntryPoint(files);
		const modules: Record<string, string | { text: string } | { json: object }> = {};

		for (const [path, content] of Object.entries(files)) {
			if (path.endsWith(".js") || path.endsWith(".mjs")) {
				modules[path] = content;
			} else if (path.endsWith(".json")) {
				try {
					modules[path] = { json: JSON.parse(content) };
				} catch {
					modules[path] = { text: content };
				}
			} else {
				modules[path] = { text: content };
			}
		}

		return { mainModule, modules };
	}

	// ---- Preview serving ----

	/**
	 * Serves a live preview by loading the user's code into a Worker Loader isolate.
	 *
	 * @remarks
	 * If static assets exist, an `ASSETS` Fetcher binding is provided to the
	 * loaded worker via a loopback service binding to {@link AssetServer}.
	 *
	 * @param request - The incoming preview request
	 * @returns The response from the user's worker code, or an error
	 */
	async servePreview(request: Request): Promise<Response> {
		try {
			const files = await this.getFiles();
			if (Object.keys(files).length === 0) {
				return new Response("No files uploaded yet. Add some code in the editor.", {
					status: 503,
					headers: { "Content-Type": "text/plain" },
				});
			}

			const { mainModule, modules } = this.buildModules(files);
			const loaderId = `${this.ctx.id.toString()}-v${this.buildVersion}`;

			const assetConfig = await this.getAssetConfig();
			/** Pass the hex DO ID so AssetServer can address this exact DO instance. */
			const sessionId = this.ctx.id.toString();

			/** Create a loopback service binding that serves assets from this DO's storage. */
			const assetsBinding = this.ctx.exports.AssetServer({
				props: { sessionId, assetConfig },
			});

			const worker = this.env.LOADER.get(loaderId, () => ({
				mainModule,
				modules,
				compatibilityDate: COMPAT_DATE,
				compatibilityFlags: ["nodejs_compat"],
				env: {
					ASSETS: assetsBinding,
				},
				globalOutbound: null,
			}));

			const entrypoint = worker.getEntrypoint();
			return await entrypoint.fetch(request);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			console.error("[servePreview] error:", msg);
			return new Response(`Preview error: ${msg}`, {
				status: 500,
				headers: { "Content-Type": "text/plain" },
			});
		}
	}

	// ---- Bundle for deployment ----

	/**
	 * Returns the raw source modules for deployment to Workers for Platforms.
	 *
	 * @returns The main module path and raw source files, or `null` if no files exist
	 */
	async getBundle(): Promise<{
		mainModule: string;
		modules: Record<string, string>;
	} | null> {
		const files = await this.getFiles();
		if (Object.keys(files).length === 0) return null;

		const mainModule = this.detectEntryPoint(files);
		return { mainModule, modules: files };
	}

	// ---- HTTP handler ----

	/**
	 * HTTP request handler for the Durable Object.
	 *
	 * @remarks
	 * Routes:
	 * - `GET /api/files` - List all code files
	 * - `PUT /api/files` - Replace all code files
	 * - `PUT /api/file` - Create or update a single code file
	 * - `DELETE /api/file` - Delete a single code file
	 * - `GET /api/bundle` - Get the raw modules for deployment
	 * - `PUT /api/assets` - Replace all static assets
	 * - `GET /api/assets` - List all static asset files
	 * - `PUT /api/asset-config` - Set the asset configuration
	 * - `GET /api/asset-config` - Get the asset configuration
	 * - `GET /api/asset-manifest` - Get the asset manifest (internal)
	 * - `GET /api/asset/:hash` - Get a raw asset by content hash (internal)
	 * - All other paths are served as a live preview
	 *
	 * @param request - The incoming request
	 * @returns The response
	 */
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);

		/** Reject oversized PUT request bodies early. */
		if (request.method === "PUT") {
			const contentLength = request.headers.get("Content-Length");
			if (contentLength && parseInt(contentLength, 10) > MAX_UPLOAD_BYTES) {
				return Response.json({ error: "Request body too large" }, { status: 413 });
			}
		}

		// ---- Code file routes ----

		if (url.pathname === "/api/files" && request.method === "GET") {
			const files = await this.getFiles();
			return Response.json({ files });
		}

		if (url.pathname === "/api/files" && request.method === "PUT") {
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			if (
				!body ||
				typeof body !== "object" ||
				!("files" in body) ||
				!body.files ||
				typeof body.files !== "object" ||
				Array.isArray(body.files)
			) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			const files = body.files as Record<string, unknown>;
			for (const [key, value] of Object.entries(files)) {
				if (typeof key !== "string" || typeof value !== "string") {
					return Response.json({ error: "Invalid request body" }, { status: 400 });
				}
			}
			/** Check total size of all file contents. */
			let totalSize = 0;
			for (const value of Object.values(files)) {
				totalSize += (value as string).length;
			}
			if (totalSize > MAX_UPLOAD_BYTES) {
				return Response.json({ error: "Request body too large" }, { status: 413 });
			}
			await this.setFiles(files as Record<string, string>);
			const result = await this.markNewVersion();
			return Response.json(result);
		}

		if (url.pathname === "/api/file" && request.method === "PUT") {
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			if (
				!body ||
				typeof body !== "object" ||
				!("path" in body) ||
				!("content" in body) ||
				typeof (body as Record<string, unknown>).path !== "string" ||
				typeof (body as Record<string, unknown>).content !== "string"
			) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			const { path, content } = body as { path: string; content: string };
			if (!isValidFilePath(path)) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			await this.updateFile(path, content);
			const result = await this.markNewVersion();
			return Response.json(result);
		}

		if (url.pathname === "/api/file" && request.method === "DELETE") {
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			if (
				!body ||
				typeof body !== "object" ||
				!("path" in body) ||
				typeof (body as Record<string, unknown>).path !== "string"
			) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			const { path } = body as { path: string };
			if (!isValidFilePath(path)) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			await this.deleteFile(path);
			const result = await this.markNewVersion();
			return Response.json(result);
		}

		if (url.pathname === "/api/bundle" && request.method === "GET") {
			const bundle = await this.getBundle();
			if (!bundle) {
				return Response.json({ error: "No files to build" }, { status: 400 });
			}
			return Response.json(bundle);
		}

		// ---- Static asset routes ----

		if (url.pathname === "/api/assets" && request.method === "PUT") {
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			if (
				!body ||
				typeof body !== "object" ||
				!("assets" in body) ||
				!body.assets ||
				typeof body.assets !== "object" ||
				Array.isArray(body.assets)
			) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			const assets = body.assets as Record<string, unknown>;
			for (const [key, value] of Object.entries(assets)) {
				if (typeof key !== "string" || typeof value !== "string") {
					return Response.json({ error: "Invalid request body" }, { status: 400 });
				}
			}
			await this.setAssets(assets as Record<string, string>);
			const result = await this.markNewVersion();
			return Response.json(result);
		}

		if (url.pathname === "/api/assets" && request.method === "GET") {
			const assets = await this.getAssetFiles();
			return Response.json({ assets });
		}

		if (url.pathname === "/api/asset-file" && request.method === "PUT") {
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			if (
				!body ||
				typeof body !== "object" ||
				!("path" in body) ||
				!("content" in body) ||
				typeof (body as Record<string, unknown>).path !== "string" ||
				typeof (body as Record<string, unknown>).content !== "string"
			) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			const { path, content } = body as { path: string; content: string };
			if (!isValidFilePath(path)) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			await this.updateAsset(path, content);
			const result = await this.markNewVersion();
			return Response.json(result);
		}

		if (url.pathname === "/api/asset-file" && request.method === "DELETE") {
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			if (
				!body ||
				typeof body !== "object" ||
				!("path" in body) ||
				typeof (body as Record<string, unknown>).path !== "string"
			) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			const { path } = body as { path: string };
			if (!isValidFilePath(path)) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			await this.deleteAsset(path);
			const result = await this.markNewVersion();
			return Response.json(result);
		}

		if (url.pathname === "/api/asset-config" && request.method === "PUT") {
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			if (!body || typeof body !== "object" || Array.isArray(body)) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			await this.setAssetConfig(body as AssetConfigInput);
			const result = await this.markNewVersion();
			return Response.json(result);
		}

		if (url.pathname === "/api/asset-config" && request.method === "GET") {
			const config = await this.getAssetConfig();
			return Response.json({ config: config ?? null });
		}

		// ---- Preview access mode routes ----

		if (url.pathname === "/api/preview-access-mode" && request.method === "PUT") {
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			if (
				!body ||
				typeof body !== "object" ||
				!("mode" in body) ||
				typeof (body as Record<string, unknown>).mode !== "string"
			) {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			const { mode } = body as { mode: string };
			if (mode !== "link_sharing" && mode !== "authenticated") {
				return Response.json({ error: "Invalid mode" }, { status: 400 });
			}
			await this.setPreviewAccessMode(mode as PreviewAccessMode);
			return Response.json({ success: true, mode });
		}

		if (url.pathname === "/api/preview-access-mode" && request.method === "GET") {
			const mode = await this.getPreviewAccessMode();
			return Response.json({ mode });
		}

		// ---- Internal asset routes (called by AssetServer) ----

		if (url.pathname === "/api/asset-manifest" && request.method === "GET") {
			const manifest = await this.getAssetManifest();
			return Response.json({ assets: manifest });
		}

		if (url.pathname.startsWith("/api/asset/") && request.method === "GET") {
			const hash = url.pathname.slice("/api/asset/".length);
			const content = await this.getAssetByHash(hash);
			if (content === null) {
				return new Response("Asset not found", { status: 404 });
			}
			/**
			 * Look up content type from the reverse mapping for O(1) lookup.
			 * Fall back to octet-stream if the mapping is missing.
			 */
			const contentType =
				(await this.ctx.storage.get<string>(`asset-content-type:${hash}`)) ?? "application/octet-stream";
			return new Response(content, {
				headers: { "Content-Type": contentType },
			});
		}

		// ---- Everything else: serve as preview ----

		return this.servePreview(request);
	}
}
