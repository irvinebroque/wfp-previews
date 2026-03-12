/**
 * URL pattern matching engine for `_redirects` and `_headers` rules.
 *
 * @remarks
 * Ported from {@link https://github.com/TimoWilhelm/cloudflare-asset-worker | cloudflare-asset-worker}.
 * Supports static redirects (hash-map lookup), dynamic redirects with
 * `:placeholder` and `*` (splat) capture groups, and glob-only patterns
 * for static routing rules.
 */

import type { AssetConfig } from "./config";

const ESCAPE_REGEX_CHARACTERS = /[-/\\^$*+?.()|[\]{}]/g;
const escapeRegex = (s: string) => s.replaceAll(ESCAPE_REGEX_CHARACTERS, String.raw`\$&`);

const HOST_PLACEHOLDER_REGEX = /(?<=^https:\\\/\\\/[^/]*?):([A-Za-z]\w*)(?=\\)/g;
const PLACEHOLDER_REGEX = /:([A-Za-z]\w*)/g;

/** Map of placeholder names to their captured values. */
export type Replacements = Record<string, string>;

/**
 * Replaces `:placeholder` tokens in a string with their captured values.
 *
 * @param str - The string containing `:placeholder` tokens
 * @param replacements - Map of placeholder names to replacement values
 * @returns The string with all placeholders replaced
 */
export const replacer = (str: string, replacements: Replacements): string => {
	for (const [name, value] of Object.entries(replacements)) {
		str = str.replaceAll(`:${name}`, value);
	}
	return str;
};

/**
 * Generates a RegExp from a glob pattern (supports `*` wildcards only).
 *
 * @param rule - The glob pattern string
 * @returns A RegExp that matches the pattern
 */
export const generateGlobOnlyRuleRegExp = (rule: string): RegExp => {
	rule = rule
		.split("*")
		.map((s) => escapeRegex(s))
		.join(".*");
	return new RegExp("^" + rule + "$");
};

/**
 * Generates a RegExp from a rule pattern with glob and placeholder support.
 *
 * @remarks
 * Supports `*` wildcards (captured as `:splat`) and `:placeholder` tokens.
 * Host placeholders separate at `/` and `.`; path placeholders separate at `/`.
 *
 * @param rule - The rule pattern string
 * @returns A RegExp with named capture groups for placeholders
 */
export const generateRuleRegExp = (rule: string): RegExp => {
	rule = rule
		.split("*")
		.map((s) => escapeRegex(s))
		.join("(?<splat>.*)");

	const hostMatches = rule.matchAll(HOST_PLACEHOLDER_REGEX);
	for (const m of hostMatches) {
		rule = rule.split(m[0]).join(`(?<${m[1]}>[^/.]+)`);
	}

	const pathMatches = rule.matchAll(PLACEHOLDER_REGEX);
	for (const m of pathMatches) {
		rule = rule.split(m[0]).join(`(?<${m[1]}>[^/]+)`);
	}

	return new RegExp("^" + rule + "$");
};

/**
 * Creates a matcher function for a set of URL pattern rules.
 *
 * @param rules - Map of URL patterns to match values
 * @param replacerFn - Optional function to transform matches with captured replacements
 * @returns A function that takes a request and returns matching rule values
 */
export const generateRulesMatcher = <T>(
	rules?: Record<string, T>,
	replacerFn: (match: T, replacements: Replacements) => T = (match) => match,
) => {
	if (!rules) return () => [] as T[];

	const compiled: [{ crossHost: boolean; regExp: RegExp }, T][] = Object.entries(rules)
		.map(([rule, match]): [{ crossHost: boolean; regExp: RegExp }, T] | undefined => {
			const crossHost = rule.startsWith("https://");
			try {
				return [{ crossHost, regExp: generateRuleRegExp(rule) }, match];
			} catch {
				console.warn(`Failed to compile rule ${rule}`);
				return undefined;
			}
		})
		.filter((v): v is [{ crossHost: boolean; regExp: RegExp }, T] => v !== undefined);

	return ({ request }: { request: Request }): T[] => {
		const { pathname, hostname } = new URL(request.url);
		return compiled
			.map(([{ crossHost, regExp }, match]) => {
				const test = crossHost ? `https://${hostname}${pathname}` : pathname;
				const result = regExp.exec(test);
				return result ? replacerFn(match, result.groups || {}) : undefined;
			})
			.filter((v): v is T => v !== undefined);
	};
};

/**
 * Matches static redirects from configuration, preferring earlier-defined rules.
 *
 * @param configuration - The normalized asset configuration
 * @param host - The request hostname
 * @param pathname - The request pathname
 * @returns The matching redirect rule or `undefined`
 */
export const staticRedirectsMatcher = (
	configuration: Required<AssetConfig>,
	host: string,
	pathname: string,
) => {
	const withHost = configuration.redirects.static[`https://${host}${pathname}`];
	const withoutHost = configuration.redirects.static[pathname];
	if (withHost && withoutHost) {
		return withHost.lineNumber < withoutHost.lineNumber ? withHost : withoutHost;
	}
	return withHost || withoutHost;
};

/**
 * Creates a matcher for dynamic redirect rules with placeholder support.
 *
 * @param configuration - The normalized asset configuration
 * @returns A matcher function for dynamic redirects
 */
export const generateRedirectsMatcher = (configuration: Required<AssetConfig>) =>
	generateRulesMatcher<{ status: number; to: string }>(
		configuration.redirects.dynamic,
		({ status, to }, replacements) => {
			const target = replacer(to, replacements).trim();
			const protoPattern = /^(\w+:\/\/)/;
			return protoPattern.test(target) ? { status, to: target } : { status, to: target.replaceAll(/\/+/g, "/") };
		},
	);
