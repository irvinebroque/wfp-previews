import { describe, it, expect } from "vitest";
import {
	escapeHtml,
	constantTimeEqual,
	isValidFilePath,
	isValidAppName,
	sha256Hex,
} from "../src/utils";

describe("utils", () => {
	describe("escapeHtml", () => {
		it("escapes angle brackets", () => {
			expect(escapeHtml("<script>alert(1)</script>")).toBe(
				"&lt;script&gt;alert(1)&lt;/script&gt;"
			);
		});

		it("escapes quotes", () => {
			expect(escapeHtml('"hello" & \'world\'')).toBe(
				"&quot;hello&quot; &amp; &#39;world&#39;"
			);
		});

		it("passes through safe strings unchanged", () => {
			expect(escapeHtml("hello world")).toBe("hello world");
		});
	});

	describe("constantTimeEqual", () => {
		it("returns true for equal strings", () => {
			expect(constantTimeEqual("abc", "abc")).toBe(true);
		});

		it("returns false for different strings of same length", () => {
			expect(constantTimeEqual("abc", "abd")).toBe(false);
		});

		it("returns false for strings of different length", () => {
			expect(constantTimeEqual("abc", "abcd")).toBe(false);
		});

		it("returns true for empty strings", () => {
			expect(constantTimeEqual("", "")).toBe(true);
		});
	});

	describe("isValidFilePath", () => {
		it("accepts simple paths", () => {
			expect(isValidFilePath("src/index.js")).toBe(true);
			expect(isValidFilePath("index.html")).toBe(true);
		});

		it("accepts asset paths with leading slash", () => {
			expect(isValidFilePath("/index.html")).toBe(true);
			expect(isValidFilePath("/assets/style.css")).toBe(true);
		});

		it("rejects path traversal", () => {
			expect(isValidFilePath("../etc/passwd")).toBe(false);
			expect(isValidFilePath("src/../index.js")).toBe(false);
		});

		it("rejects null bytes", () => {
			expect(isValidFilePath("src\0/index.js")).toBe(false);
		});

		it("rejects empty strings", () => {
			expect(isValidFilePath("")).toBe(false);
		});

		it("rejects very long paths", () => {
			expect(isValidFilePath("a".repeat(257))).toBe(false);
		});
	});

	describe("isValidAppName", () => {
		it("accepts valid DNS-safe names", () => {
			expect(isValidAppName("my-app")).toBe(true);
			expect(isValidAppName("demo-app")).toBe(true);
			expect(isValidAppName("a")).toBe(true);
			expect(isValidAppName("ab")).toBe(true);
		});

		it("rejects names with uppercase letters", () => {
			expect(isValidAppName("MyApp")).toBe(false);
		});

		it("rejects names with special characters", () => {
			expect(isValidAppName("my app")).toBe(false);
			expect(isValidAppName("my_app")).toBe(false);
		});

		it("rejects names starting with hyphen", () => {
			expect(isValidAppName("-my-app")).toBe(false);
		});

		it("rejects empty strings", () => {
			expect(isValidAppName("")).toBe(false);
		});
	});

	describe("sha256Hex", () => {
		it("produces a 64-character hex string", async () => {
			const hash = await sha256Hex("hello");
			expect(hash).toHaveLength(64);
			expect(hash).toMatch(/^[a-f0-9]{64}$/);
		});

		it("produces consistent results", async () => {
			const a = await sha256Hex("test");
			const b = await sha256Hex("test");
			expect(a).toBe(b);
		});

		it("produces different results for different inputs", async () => {
			const a = await sha256Hex("hello");
			const b = await sha256Hex("world");
			expect(a).not.toBe(b);
		});
	});
});
