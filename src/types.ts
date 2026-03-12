/** Decoded JWT payload for an authenticated user. */
export interface UserToken {
	/** The user identifier. */
	sub: string;
	/** Token expiry as a Unix timestamp in seconds. */
	exp: number;
}

/** A time-limited preview access token. */
export interface PreviewToken {
	/** The user identifier this token was issued for. */
	userId: string;
	/** Token expiry as a Unix timestamp in seconds. */
	expiresAt: number;
}

/** A set of project source files keyed by path. */
export interface ProjectFiles {
	/** Map of file paths to their string contents. */
	files: Record<string, string>;
}

/** Request body for deploying a project. */
export interface DeployRequest {
	/** The project identifier. */
	projectId: string;
	/** The name for the deployed worker. */
	appName: string;
	/** If `true`, deploy as a preview with a unique timestamped name. */
	preview?: boolean;
}

/** Result returned after a successful deployment. */
export interface DeployResult {
	/** The public URL of the deployed worker. */
	url: string;
	/** The script name in the dispatch namespace. */
	workerName: string;
}

/**
 * Controls how preview URLs are protected.
 *
 * @remarks
 * - `link_sharing` - Anyone with the HMAC capability URL can view the preview.
 * - `authenticated` - The HMAC URL is required **and** the viewer must have a
 *   valid `preview_session` cookie (set when logged into the platform).
 */
export type PreviewAccessMode = "link_sharing" | "authenticated";
