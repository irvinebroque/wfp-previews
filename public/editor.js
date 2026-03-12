/* global require, monaco */

// ============================================================
// Utility: HTML escaping for safe DOM interpolation
// ============================================================
function esc(s) {
	const d = document.createElement('div');
	d.textContent = s;
	return d.innerHTML;
}

// ============================================================
// State
// ============================================================
let currentUser = null;
let files = {}; // path -> content
let assetPaths = new Set(); // paths that are static assets (not code modules)
let activeFile = null;
let editor = null;
let previewUrl = null;
let saveTimeout = null;
let models = {}; // path -> monaco model

// ============================================================
// File type helpers
// ============================================================
function isCodeFile(path) {
	return (
		path.endsWith('.js') ||
		path.endsWith('.mjs') ||
		path.endsWith('.json') ||
		path.endsWith('.ts') ||
		path.endsWith('.tsx') ||
		path.endsWith('.jsx')
	);
}

function isAsset(path) {
	return assetPaths.has(path);
}

// ============================================================
// Auth check
// ============================================================
async function checkAuth() {
	const res = await fetch('/api/auth/me');
	if (!res.ok) {
		window.location.href = '/';
		return;
	}
	const data = await res.json();
	currentUser = data.userId;
	document.getElementById('user-info').textContent = currentUser;
}

// ============================================================
// Monaco Editor setup
// ============================================================
function initMonaco() {
	return new Promise((resolve) => {
		require.config({
			paths: { vs: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs' },
		});
		require(['vs/editor/editor.main'], function () {
			monaco.editor.defineTheme('wfp-dark', {
				base: 'vs-dark',
				inherit: true,
				rules: [],
				colors: {
					'editor.background': '#0a0a0a',
					'editorGutter.background': '#0f0f0f',
				},
			});

			editor = monaco.editor.create(document.getElementById('editor-container'), {
				value: '// Select a file from the sidebar',
				language: 'typescript',
				theme: 'wfp-dark',
				minimap: { enabled: false },
				fontSize: 13,
				lineNumbers: 'on',
				scrollBeyondLastLine: false,
				automaticLayout: true,
				tabSize: 2,
			});

			editor.onDidChangeModelContent(() => {
				if (!activeFile) return;
				files[activeFile] = editor.getValue();
				scheduleSave();
			});

			resolve();
		});
	});
}

// ============================================================
// File language detection
// ============================================================
function langForFile(path) {
	if (path.endsWith('.ts') || path.endsWith('.tsx')) return 'typescript';
	if (path.endsWith('.js') || path.endsWith('.jsx')) return 'javascript';
	if (path.endsWith('.json')) return 'json';
	if (path.endsWith('.html')) return 'html';
	if (path.endsWith('.css')) return 'css';
	if (path.endsWith('.md')) return 'markdown';
	return 'plaintext';
}

// ============================================================
// File list rendering (XSS-safe)
// ============================================================
function fileIcon(p) {
	const asset = assetPaths.has(p);
	if (p.endsWith('.html')) return '<span class="icon" style="color:#e44d26">&lt;&gt;</span>';
	if (p.endsWith('.css')) return '<span class="icon" style="color:#264de4">#</span>';
	if (p.endsWith('.json')) return '<span class="icon">{}</span>';
	if (p.endsWith('.js') || p.endsWith('.mjs')) {
		return asset
			? '<span class="icon" style="color:#4ade80">A</span>'
			: '<span class="icon">JS</span>';
	}
	if (p.endsWith('.ts') || p.endsWith('.tsx')) return '<span class="icon">TS</span>';
	if (asset) return '<span class="icon" style="color:#4ade80">A</span>';
	return '<span class="icon">#</span>';
}

function renderFileList() {
	const list = document.getElementById('file-list');
	// Sort: code files first, then assets
	const codePaths = Object.keys(files).filter((p) => !assetPaths.has(p)).sort();
	const assetPathsSorted = Object.keys(files).filter((p) => assetPaths.has(p)).sort();
	const allPaths = [...codePaths, ...assetPathsSorted];

	// Build DOM elements safely (no innerHTML with user-controlled data)
	list.innerHTML = '';
	for (const p of allPaths) {
		const div = document.createElement('div');
		div.className = 'file-item' + (p === activeFile ? ' active' : '') + (assetPaths.has(p) ? ' asset' : '');
		div.dataset.path = p;

		// Icon is safe (generated from known strings based on extension)
		const iconSpan = document.createElement('span');
		iconSpan.innerHTML = fileIcon(p);

		// File name is set via textContent (XSS-safe)
		const nameSpan = document.createElement('span');
		nameSpan.textContent = p;

		div.appendChild(iconSpan);
		div.appendChild(nameSpan);
		div.addEventListener('click', () => openFile(p));
		list.appendChild(div);
	}
}

function renderTabs() {
	const tabs = document.getElementById('editor-tabs');
	if (!activeFile) {
		tabs.innerHTML = '';
		return;
	}
	// Use textContent for tab name (XSS-safe)
	const tab = document.createElement('div');
	tab.className = 'editor-tab active';
	tab.textContent = activeFile;
	tabs.innerHTML = '';
	tabs.appendChild(tab);
}

function openFile(path) {
	activeFile = path;
	renderFileList();
	renderTabs();

	if (!models[path]) {
		const lang = langForFile(path);
		models[path] = monaco.editor.createModel(files[path] || '', lang);
	}
	editor.setModel(models[path]);
}

// ============================================================
// Save & build (debounced)
// ============================================================
function scheduleSave() {
	clearTimeout(saveTimeout);
	setStatus('saving', 'Saving...');
	saveTimeout = setTimeout(doSave, 600);
}

async function doSave() {
	if (!activeFile) return;
	try {
		setStatus('saving', 'Saving & applying...');
		// Route to the correct API endpoint based on file type
		const endpoint = isAsset(activeFile) ? '/api/project/asset-file' : '/api/project/file';
		const res = await fetch(endpoint, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ path: activeFile, content: files[activeFile] }),
		});
		const data = await res.json();
		if (data.success) {
			setStatus('ok', `Applied (v${data.version})`);
			document.getElementById('build-status').textContent = '';
			refreshPreview();
		} else {
			setStatus('error', `Save failed: ${data.error || 'unknown error'}`);
		}
	} catch (e) {
		setStatus('error', `Save error: ${e.message}`);
	}
}

// ============================================================
// Preview access mode
// ============================================================
async function loadAccessMode() {
	try {
		const res = await fetch('/api/project/preview-access-mode');
		const data = await res.json();
		document.getElementById('access-mode').value = data.mode || 'link_sharing';
	} catch (e) {
		console.error('Failed to load access mode:', e);
	}
}

async function setAccessMode(mode) {
	try {
		setStatus('saving', 'Updating preview access...');
		const res = await fetch('/api/project/preview-access-mode', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ mode }),
		});
		const data = await res.json();
		if (data.success) {
			setStatus('ok', `Preview access: ${mode === 'authenticated' ? 'Authenticated only' : 'Link sharing'}`);
		} else {
			setStatus('error', `Failed to update: ${data.error}`);
		}
	} catch (e) {
		setStatus('error', `Error: ${e.message}`);
	}
}

// ============================================================
// Preview
// ============================================================
async function loadPreviewUrl() {
	try {
		const res = await fetch('/api/preview-url');
		const data = await res.json();
		previewUrl = data.url;
		document.getElementById('preview-url').value = previewUrl;
	} catch (e) {
		document.getElementById('preview-url').value = 'Error loading preview URL';
	}
}

function refreshPreview() {
	const frame = document.getElementById('preview-frame');
	const input = document.getElementById('preview-url');
	const target = input.value.trim() || previewUrl;
	if (target) {
		const url = new URL(target);
		url.searchParams.set('_t', Date.now().toString());
		frame.src = url.toString();
	}
}

// ============================================================
// Load project files
// ============================================================
async function loadFiles() {
	try {
		// Load code files and assets in parallel
		const [codeRes, assetsRes] = await Promise.all([
			fetch('/api/project/files'),
			fetch('/api/project/assets'),
		]);
		const codeData = await codeRes.json();
		const assetsData = await assetsRes.json();

		files = codeData.files || {};
		assetPaths = new Set();

		// If both are empty, seed with a starter project
		const assets = assetsData.assets || {};
		if (Object.keys(files).length === 0 && Object.keys(assets).length === 0) {
			// Worker that serves static assets via env.ASSETS
			files = {
				'src/index.js': [
					'export default {',
					'  async fetch(request, env) {',
					'    return env.ASSETS.fetch(request);',
					'  },',
					'};',
				].join('\n'),
			};

			// Starter index.html served as a static asset
			const indexHtml = [
				'<!DOCTYPE html>',
				'<html lang="en">',
				'<head>',
				'  <meta charset="UTF-8" />',
				'  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
				'  <title>My App</title>',
				'  <style>',
				'    * { margin: 0; padding: 0; box-sizing: border-box; }',
				'    body {',
				'      font-family: system-ui, -apple-system, sans-serif;',
				'      display: flex; align-items: center; justify-content: center;',
				'      min-height: 100vh; background: #111; color: #eee;',
				'    }',
				'    h1 { font-size: 2rem; }',
				'  </style>',
				'</head>',
				'<body>',
				'  <h1>Hello, World!</h1>',
				'</body>',
				'</html>',
			].join('\n');

			// Save code files and the static asset in parallel
			await Promise.all([
				fetch('/api/project/files', {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ files }),
				}),
				fetch('/api/project/asset-file', {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ path: '/index.html', content: indexHtml }),
				}),
			]);

			// Add the asset to the local file map
			assets['/index.html'] = indexHtml;
		}

		// Merge assets into the unified file map
		for (const [pathname, content] of Object.entries(assets)) {
			files[pathname] = content;
			assetPaths.add(pathname);
		}

		// Clear old models
		Object.values(models).forEach((m) => m.dispose());
		models = {};

		renderFileList();
		const allPaths = Object.keys(files).sort();
		const firstFile = allPaths[0];
		if (firstFile) openFile(firstFile);
	} catch (e) {
		setStatus('error', `Failed to load files: ${e.message}`);
	}
}

// ============================================================
// Deploy (XSS-safe result rendering)
// ============================================================
function showDeployModal(asPreview) {
	document.getElementById('deploy-modal').classList.add('visible');
	document.getElementById('deploy-modal-title').textContent = asPreview ? 'Deploy Preview' : 'Deploy';
	document.getElementById('deploy-as-preview').checked = asPreview;
	document.getElementById('deploy-result').textContent = '';
	document.getElementById('deploy-name').value = currentUser + '-app';
	document.getElementById('deploy-name').focus();
}

function hideDeployModal() {
	document.getElementById('deploy-modal').classList.remove('visible');
}

async function doDeploy() {
	const appName = document.getElementById('deploy-name').value.trim();
	if (!appName) return;

	const isPreview = document.getElementById('deploy-as-preview').checked;
	const resultEl = document.getElementById('deploy-result');
	resultEl.textContent = 'Deploying...';

	try {
		const res = await fetch('/api/deploy', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ appName, preview: isPreview }),
		});
		const data = await res.json();
		if (data.ok) {
			// Build the link safely using DOM APIs (prevents XSS via data.url)
			resultEl.textContent = '';
			const textNode = document.createTextNode('Deployed! ');
			const link = document.createElement('a');
			link.href = data.url;
			link.target = '_blank';
			link.textContent = data.url;
			resultEl.appendChild(textNode);
			resultEl.appendChild(link);
		} else {
			resultEl.textContent = `Error: ${data.error} ${data.details?.join(', ') || ''}`;
		}
	} catch (e) {
		resultEl.textContent = `Deploy error: ${e.message}`;
	}
}

// ============================================================
// New file
// ============================================================
function showNewFileModal() {
	document.getElementById('new-file-modal').classList.add('visible');
	document.getElementById('new-file-path').value = '';
	document.getElementById('new-file-path').focus();
}

function hideNewFileModal() {
	document.getElementById('new-file-modal').classList.remove('visible');
}

async function createNewFile() {
	let path = document.getElementById('new-file-path').value.trim();
	if (!path) return;

	// Determine if this is a code file or a static asset
	const code = isCodeFile(path);
	if (!code) {
		// Assets use leading-slash pathnames
		if (!path.startsWith('/')) path = '/' + path;
		assetPaths.add(path);
	}

	files[path] = '';
	renderFileList();
	openFile(path);
	hideNewFileModal();

	// Save to the appropriate endpoint
	const endpoint = code ? '/api/project/file' : '/api/project/asset-file';
	await fetch(endpoint, {
		method: 'PUT',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ path, content: '' }),
	});
}

// ============================================================
// Status bar
// ============================================================
function setStatus(type, text) {
	const dot = document.getElementById('status-dot');
	const el = document.getElementById('status-text');
	el.textContent = text;
	dot.className = 'status-dot ' + (type === 'ok' ? 'green' : type === 'error' ? 'red' : 'yellow');
}

// ============================================================
// Logout
// ============================================================
async function logout() {
	await fetch('/api/auth/logout', { method: 'POST' });
	window.location.href = '/';
}

// ============================================================
// Init
// ============================================================
async function init() {
	await checkAuth();
	// Load monaco and preview URL in parallel (independent of each other)
	await Promise.all([initMonaco(), loadPreviewUrl(), loadAccessMode()]);
	await loadFiles();
	refreshPreview();

	// Refresh preview URL every 15 minutes (tokens rotate hourly, refresh early)
	setInterval(loadPreviewUrl, 15 * 60 * 1000);

	// Event listeners
	document.getElementById('access-mode').addEventListener('change', (e) => {
		setAccessMode(e.target.value);
	});
	document.getElementById('btn-logout').addEventListener('click', logout);
	document.getElementById('btn-deploy').addEventListener('click', () => showDeployModal(false));
	document.getElementById('btn-deploy-preview').addEventListener('click', () => showDeployModal(true));
	document.getElementById('deploy-cancel').addEventListener('click', hideDeployModal);
	document.getElementById('deploy-confirm').addEventListener('click', doDeploy);
	document.getElementById('btn-new-file').addEventListener('click', showNewFileModal);
	document.getElementById('new-file-cancel').addEventListener('click', hideNewFileModal);
	document.getElementById('new-file-confirm').addEventListener('click', createNewFile);
	document.getElementById('btn-refresh-preview').addEventListener('click', refreshPreview);
	document.getElementById('preview-url').addEventListener('keydown', (e) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			refreshPreview();
		}
	});

	// Close modals on overlay click
	document.getElementById('deploy-modal').addEventListener('click', (e) => {
		if (e.target === e.currentTarget) hideDeployModal();
	});
	document.getElementById('new-file-modal').addEventListener('click', (e) => {
		if (e.target === e.currentTarget) hideNewFileModal();
	});

	// Keyboard shortcuts
	document.addEventListener('keydown', (e) => {
		// Ctrl/Cmd+S to save
		if ((e.metaKey || e.ctrlKey) && e.key === 's') {
			e.preventDefault();
			clearTimeout(saveTimeout);
			doSave();
		}
		// Escape to close modals
		if (e.key === 'Escape') {
			hideDeployModal();
			hideNewFileModal();
		}
	});
}

init();
