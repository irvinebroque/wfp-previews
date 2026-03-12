/**
 * Typed HTTP response classes for the asset serving pipeline.
 *
 * @remarks
 * Ported from {@link https://github.com/TimoWilhelm/cloudflare-asset-worker | cloudflare-asset-worker}.
 * Each class carries a static `status` property so handler code can reference
 * the status as a type-level constant (e.g. `OkResponse.status`).
 */

/** 200 OK */
export class OkResponse extends Response {
	static readonly status = 200;
	constructor(body?: BodyInit | null, init?: ResponseInit) {
		super(body, { ...init, status: OkResponse.status });
	}
}

/** 301 Moved Permanently */
export class MovedPermanentlyResponse extends Response {
	static readonly status = 301;
	constructor(location: string, init?: ResponseInit) {
		super(undefined, {
			...init,
			status: MovedPermanentlyResponse.status,
			headers: { ...init?.headers, Location: location },
		});
	}
}

/** 302 Found */
export class FoundResponse extends Response {
	static readonly status = 302;
	constructor(location: string, init?: ResponseInit) {
		super(undefined, {
			...init,
			status: FoundResponse.status,
			headers: { ...init?.headers, Location: location },
		});
	}
}

/** 303 See Other */
export class SeeOtherResponse extends Response {
	static readonly status = 303;
	constructor(location: string, init?: ResponseInit) {
		super(undefined, {
			...init,
			status: SeeOtherResponse.status,
			headers: { ...init?.headers, Location: location },
		});
	}
}

/** 304 Not Modified */
export class NotModifiedResponse extends Response {
	static readonly status = 304;
	constructor(body?: BodyInit | null, init?: ResponseInit) {
		super(body, { ...init, status: NotModifiedResponse.status });
	}
}

/** 307 Temporary Redirect */
export class TemporaryRedirectResponse extends Response {
	static readonly status = 307;
	constructor(location: string, init?: ResponseInit) {
		super(undefined, {
			...init,
			status: TemporaryRedirectResponse.status,
			headers: { ...init?.headers, Location: location },
		});
	}
}

/** 308 Permanent Redirect */
export class PermanentRedirectResponse extends Response {
	static readonly status = 308;
	constructor(location: string, init?: ResponseInit) {
		super(undefined, {
			...init,
			status: PermanentRedirectResponse.status,
			headers: { ...init?.headers, Location: location },
		});
	}
}

/** 404 Not Found */
export class NotFoundResponse extends Response {
	static readonly status = 404;
	constructor(body?: BodyInit | null, init?: ResponseInit) {
		super(body, { ...init, status: NotFoundResponse.status });
	}
}

/** 405 Method Not Allowed */
export class MethodNotAllowedResponse extends Response {
	static readonly status = 405;
	constructor(init?: ResponseInit) {
		super(undefined, { ...init, status: MethodNotAllowedResponse.status });
	}
}

/** 500 Internal Server Error */
export class InternalServerErrorResponse extends Response {
	static readonly status = 500;
	constructor(error?: unknown, init?: ResponseInit) {
		const body = error instanceof Error ? `Internal Server Error: ${error.message}` : "Internal Server Error";
		super(body, { ...init, status: InternalServerErrorResponse.status });
	}
}

/**
 * 404 with no asset intent — signals to the router that no asset
 * matched and the user worker should be invoked instead.
 */
export class NoIntentResponse extends Response {
	static readonly status = 404;
	constructor(init?: ResponseInit) {
		super(undefined, { ...init, status: NoIntentResponse.status });
	}
}
