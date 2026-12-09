// ==UserScript==
// @name         YouTube Volume Control on Scroll
// @namespace    https://github.com/AlexLucs/Userscripts
// @version      1.5.5
// @description  Control YouTube volume using the mouse wheel over the video player.
// @author       AlexLucs
// @homepageURL  https://github.com/AlexLucs/Userscripts
// @supportURL   https://github.com/AlexLucs/Userscripts/issues
// @updateURL    https://raw.githubusercontent.com/AlexLucs/Userscripts/main/youtube-volume.user.js
// @downloadURL  https://raw.githubusercontent.com/AlexLucs/Userscripts/main/youtube-volume.user.js
// @match        *://www.youtube.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-end
// @noframes
// @license      MIT
// ==/UserScript==
(function () {
	'use strict';

	// Evita execução duplicada no documento principal.
	const INSTALL_MARKER = 'data-vm-youtube-volume-control-installed';
	if (window.top !== window.self || document.documentElement.hasAttribute(INSTALL_MARKER)) return;
	document.documentElement.setAttribute(INSTALL_MARKER, '1');

	// === DEFAULT SETTINGS ===
	const SCRIPT_VERSION = '1.5.5';
	const DEFAULT_SETTINGS = {
		volumeStep: 5,
		enableDefaultVolume: false,
		defaultVolume: 20,
		overlayDuration: 1000,
		overlayFontSize: 36
	};
	const STORAGE_KEY = 'youtubeVolumeSettings';
	const OVERLAY_ID = 'vm-youtube-volume-overlay';
	const SETTINGS_ID = 'vm-youtube-settings';
	const SETTINGS_CLOSE_EVENT = 'vm-youtube-volume-close-settings';
	const PLAYER_SELECTOR = '.html5-video-player';
	const VOLUME_CONTROL_SELECTOR = '.ytp-volume-panel, .ytp-mute-button, .ytp-volume-slider, .ytp-volume-control';
	const THUMBS_OPEN_TIMEOUT_MS = 5000;
	const THUMBS_EXIT_CHECK_DELAY_MS = 160;
	const THUMBS_STATE = Object.freeze({ VOLUME: 'volume', OPENING: 'opening', ACTIVE: 'active' });

	let settings = loadSettings();
	const overlaysByPlayer = new WeakMap();
	let activeOverlay = null;
	let overlayTimer = null;
	let overlayHideTimer = null;
	let lastDefaultVideoId = null;
	let defaultVolumeToken = 0;
	let defaultVolumeRetryTimer = null;
	let fullscreenThumbsState = THUMBS_STATE.VOLUME;
	let fullscreenThumbsObserver = null;
	let fullscreenThumbsActivatedAt = 0;
	let fullscreenThumbsSyncTimer = null;
	let fullscreenThumbsSyncFrame = null;
	let activeInlineEditor = null;

	// === SETTINGS STORAGE ===
	function clamp(value, min, max) {
		const number = Number(value);
		if (!Number.isFinite(number)) return min;
		return Math.max(min, Math.min(max, Math.round(number)));
	}

	function loadSettings() {
		try {
			const saved = GM_getValue(STORAGE_KEY, {});
			if (!saved || typeof saved !== 'object') {
				return { ...DEFAULT_SETTINGS };
			}
			return {
				volumeStep: clamp(saved.volumeStep ?? DEFAULT_SETTINGS.volumeStep, 1, 50),
				enableDefaultVolume: Boolean(saved.enableDefaultVolume ?? DEFAULT_SETTINGS.enableDefaultVolume),
				defaultVolume: clamp(saved.defaultVolume ?? DEFAULT_SETTINGS.defaultVolume, 0, 100),
				overlayDuration: clamp(saved.overlayDuration ?? DEFAULT_SETTINGS.overlayDuration, 250, 3000),
				overlayFontSize: clamp(saved.overlayFontSize ?? DEFAULT_SETTINGS.overlayFontSize, 14, 96)
			};
		} catch {
			return { ...DEFAULT_SETTINGS };
		}
	}

	function saveSettings(newSettings) {
		const sanitized = {
			volumeStep: clamp(newSettings.volumeStep, 1, 50),
			enableDefaultVolume: Boolean(newSettings.enableDefaultVolume),
			defaultVolume: clamp(newSettings.defaultVolume, 0, 100),
			overlayDuration: clamp(newSettings.overlayDuration, 250, 3000),
			overlayFontSize: clamp(newSettings.overlayFontSize, 14, 96)
		};
		try {
			GM_setValue(STORAGE_KEY, sanitized);
			settings = sanitized;
			if (activeOverlay) {
				applyOverlayTypography(activeOverlay);
			}
			return true;
		} catch {
			return false;
		}
	}

	// === FULLSCREEN THUMBS / "MORE VIDEOS" STATE ===
	function isPlayerFullscreen(player) {
		if (!player || !player.isConnected) return false;
		const fullscreenElement = document.fullscreenElement;
		return player.classList.contains('ytp-fullscreen') ||
			Boolean(fullscreenElement && (fullscreenElement === player || player.contains(fullscreenElement)));
	}

	// Prioriza o player em tela cheia e evita selecionar um player oculto/clonado do YouTube.
	function getCurrentPlayer() {
		const players = Array.from(document.querySelectorAll(PLAYER_SELECTOR)).filter(player =>
			player.isConnected && typeof player.getVolume === 'function' && typeof player.setVolume === 'function'
		);
		if (!players.length) return null;
		const fullscreenPlayer = players.find(isPlayerFullscreen);
		if (fullscreenPlayer) return fullscreenPlayer;
		const visiblePlayingPlayer = players.find(player => {
			const video = player.querySelector('video');
			const rect = player.getBoundingClientRect();
			return video && video.readyState > 0 && rect.width > 0 && rect.height > 0 && !video.paused;
		});
		if (visiblePlayingPlayer) return visiblePlayingPlayer;
		const visiblePlayer = players.find(player => {
			const rect = player.getBoundingClientRect();
			return rect.width > 0 && rect.height > 0;
		});
		return visiblePlayer || players[0];
	}

	function getFullscreenThumbsContainers(player) {
		if (!player) return [];
		const selectors = [
			'.ytp-fullscreen-grid',
			'.ytp-fullscreen-grid-main-content',
			'.ytp-fullscreen-grid-stills',
			'.ytp-fullscreen-grid-stills-container',
			'[class*="fullscreen-grid"]',
			'.ytp-modern-videowall-still',
			'.ytp-more-videos'
		];
		const found = [];
		const seen = new Set();
		for (const selector of selectors) {
			for (const el of player.querySelectorAll(selector)) {
				if (!seen.has(el)) {
					seen.add(el);
					found.push(el);
				}
			}
		}
		return found;
	}

	function isThumbsShelfInViewport(el, player) {
		if (!el || !el.isConnected) return false;
		// Verifica também os ancestrais: elementos filhos podem continuar com
		// opacity: 1 mesmo quando toda a grade está oculta pelo elemento pai.
		for (let node = el; node && node !== player.parentElement; node = node.parentElement) {
			if (!(node instanceof Element)) break;
			if (node.hidden || node.getAttribute('aria-hidden') === 'true') return false;
			const style = getComputedStyle(node);
			if (style.display === 'none' || style.visibility === 'hidden' ||
				style.contentVisibility === 'hidden' || Number(style.opacity) <= 0.01) {
				return false;
			}
		}
		const rect = el.getBoundingClientRect();
		const vw = window.innerWidth || document.documentElement.clientWidth || 0;
		const vh = window.innerHeight || document.documentElement.clientHeight || 0;
		return rect.width > 0 && rect.height > 0 &&
			rect.right > 1 && rect.left < vw - 1 &&
			rect.bottom > 1 && rect.top < vh - 1;
	}

	function hasAnyVisibleThumbsShelf(player) {
		if (!player) return false;

		// Verifica os cartões reais, não os contêineres externos que podem ocupar
		// toda a área do player mesmo depois que a grade saiu da tela.
		const thumbItems = player.querySelectorAll(
			'.ytp-modern-videowall-still, .ytp-videowall-still'
		);
		if (thumbItems.length) {
			return Array.from(thumbItems).some(el => isThumbsShelfInViewport(el, player));
		}

		// Fallback somente durante a abertura, quando o YouTube ainda não inseriu
		// os cartões no DOM. Depois de ACTIVE, a ausência dos cartões encerra o modo.
		const hasGridState = player.classList.contains('ytp-fullscreen-grid-active') ||
			player.classList.contains('ytp-grid-scrolling') ||
			player.classList.contains('ytp-grid-scrollable') ||
			player.classList.contains('ytp-fullscreen-grid-peeking');
		return fullscreenThumbsState === THUMBS_STATE.OPENING && hasGridState;
	}

	function isMoreVideosShelfElement(el) {
		if (!(el instanceof Element)) return false;
		return Boolean(el.closest(
			'.ytp-fullscreen-grid, .ytp-fullscreen-grid-main-content, .ytp-fullscreen-grid-stills, ' +
			'.ytp-fullscreen-grid-stills-container, .ytp-modern-videowall-still, .ytp-more-videos, ' +
			'[class*="fullscreen-grid"]'
		));
	}

	function getMoreVideosButton(el) {
		if (!(el instanceof Element)) return null;
		const btn = el.closest('button, [role="button"], .ytp-fullscreen-grid-expand-button');
		if (!btn) return null;
		const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ` +
			`${btn.getAttribute('data-title-no-tooltip') || ''} ${btn.className || ''} ${btn.textContent || ''}`.toLowerCase();
		const matchesLabel = label.includes('mais vídeos') || label.includes('more videos') ||
			label.includes('fullscreen-grid') || btn.classList.contains('ytp-fullscreen-grid-expand-button');
		const isGridControl = Boolean(btn.closest('.ytp-fullscreen-grid-header, [class*="fullscreen-grid"]'));
		return matchesLabel || isGridControl ? btn : null;
	}

	function isDismissThumbsButton(el) {
		if (!(el instanceof Element)) return false;
		const btn = el.closest('button, [role="button"]');
		if (!btn) return false;
		const text = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ` +
			`${btn.textContent || ''} ${btn.className || ''}`.toLowerCase();
		return btn.getAttribute('aria-expanded') === 'false' ||
			/minimizar|minimize|fechar|close|ocultar|hide|remover|remove/.test(text);
	}

	function resetFullscreenThumbsMode() {
		fullscreenThumbsState = THUMBS_STATE.VOLUME;
		fullscreenThumbsActivatedAt = 0;
		if (fullscreenThumbsSyncTimer !== null) {
			clearTimeout(fullscreenThumbsSyncTimer);
			fullscreenThumbsSyncTimer = null;
		}
		if (fullscreenThumbsSyncFrame !== null) {
			cancelAnimationFrame(fullscreenThumbsSyncFrame);
			fullscreenThumbsSyncFrame = null;
		}
		if (fullscreenThumbsObserver) {
			fullscreenThumbsObserver.disconnect();
			fullscreenThumbsObserver = null;
		}
	}

	// Revalida após o scroll nativo/atualização visual do YouTube, agrupando
	// eventos próximos para não encerrar o modo durante uma transição curta.
	function scheduleFullscreenThumbsSync(delay = 0) {
		if (fullscreenThumbsState === THUMBS_STATE.VOLUME) return;
		if (fullscreenThumbsSyncTimer !== null) clearTimeout(fullscreenThumbsSyncTimer);
		if (fullscreenThumbsSyncFrame !== null) {
			cancelAnimationFrame(fullscreenThumbsSyncFrame);
			fullscreenThumbsSyncFrame = null;
		}
		fullscreenThumbsSyncTimer = setTimeout(() => {
			fullscreenThumbsSyncTimer = null;
			fullscreenThumbsSyncFrame = requestAnimationFrame(() => {
				fullscreenThumbsSyncFrame = null;
				syncFullscreenThumbsState();
			});
		}, Math.max(0, delay));
	}

	function syncFullscreenThumbsState() {
		const player = getCurrentPlayer();
		if (!isPlayerFullscreen(player)) {
			resetFullscreenThumbsMode();
			return;
		}
		// A existência da grade não ativa o modo: a ativação continua explícita (botão ou tecla V).
		if (fullscreenThumbsState === THUMBS_STATE.VOLUME) return;
		if (hasAnyVisibleThumbsShelf(player)) {
			fullscreenThumbsState = THUMBS_STATE.ACTIVE;
			fullscreenThumbsActivatedAt = 0;
		} else if (fullscreenThumbsState === THUMBS_STATE.ACTIVE ||
			(fullscreenThumbsActivatedAt && Date.now() - fullscreenThumbsActivatedAt > THUMBS_OPEN_TIMEOUT_MS)) {
			// Evita deixar o scroll preso no modo nativo se o YouTube não abrir a grade.
			resetFullscreenThumbsMode();
		}
	}

	function observeFullscreenThumbs(player) {
		if (fullscreenThumbsObserver) {
			fullscreenThumbsObserver.disconnect();
			fullscreenThumbsObserver = null;
		}
		if (!player || fullscreenThumbsState === THUMBS_STATE.VOLUME) return;
		fullscreenThumbsObserver = new MutationObserver(() => {
			scheduleFullscreenThumbsSync(THUMBS_EXIT_CHECK_DELAY_MS);
		});
		fullscreenThumbsObserver.observe(player, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ['class', 'style', 'aria-expanded', 'aria-hidden', 'hidden']
		});
	}

	function activateFullscreenThumbsMode(player) {
		if (!isPlayerFullscreen(player)) return;
		fullscreenThumbsState = THUMBS_STATE.OPENING;
		fullscreenThumbsActivatedAt = Date.now();
		observeFullscreenThumbs(player);
		requestAnimationFrame(() => {
			const currentPlayer = getCurrentPlayer();
			if (fullscreenThumbsState === THUMBS_STATE.VOLUME || !isPlayerFullscreen(currentPlayer)) {
				resetFullscreenThumbsMode();
				return;
			}
			if (hasAnyVisibleThumbsShelf(currentPlayer)) {
				fullscreenThumbsState = THUMBS_STATE.ACTIVE;
				fullscreenThumbsActivatedAt = 0;
				observeFullscreenThumbs(currentPlayer);
			}
		});
	}

	function handleFullscreenChange() {
		const player = getCurrentPlayer();
		if (!isPlayerFullscreen(player)) {
			resetFullscreenThumbsMode();
		} else if (fullscreenThumbsState !== THUMBS_STATE.VOLUME) {
			observeFullscreenThumbs(player);
			syncFullscreenThumbsState();
		}
	}

	function handleDocumentClick(event) {
		const target = event.target;
		if (!(target instanceof Element)) return;
		const player = getPlayerFromEvent(event) || getCurrentPlayer();
		if (!isPlayerFullscreen(player)) return;

		const toggleButton = getMoreVideosButton(target);
		if (toggleButton) {
			// O clique é capturado antes de o YouTube atualizar aria-expanded.
			const wasActive = fullscreenThumbsState !== THUMBS_STATE.VOLUME;
			requestAnimationFrame(() => {
				const currentPlayer = getCurrentPlayer();
				if (!isPlayerFullscreen(currentPlayer)) {
					resetFullscreenThumbsMode();
					return;
				}
				const expanded = toggleButton.isConnected ? toggleButton.getAttribute('aria-expanded') : null;
				const shelfVisible = hasAnyVisibleThumbsShelf(currentPlayer);
				if (expanded === 'false') {
					resetFullscreenThumbsMode();
				} else if (expanded === 'true' || shelfVisible) {
					activateFullscreenThumbsMode(currentPlayer);
				} else if (wasActive) {
					resetFullscreenThumbsMode();
				} else {
					activateFullscreenThumbsMode(currentPlayer);
				}
			});
			return;
		}

		if (fullscreenThumbsState !== THUMBS_STATE.VOLUME) {
			requestAnimationFrame(() => {
				const currentPlayer = getCurrentPlayer();
				if (!isPlayerFullscreen(currentPlayer)) {
					resetFullscreenThumbsMode();
					return;
				}
				if (isDismissThumbsButton(target) ||
					(fullscreenThumbsState === THUMBS_STATE.ACTIVE && !hasAnyVisibleThumbsShelf(currentPlayer))) {
					resetFullscreenThumbsMode();
				}
			});
		}
	}

	function handleFullscreenThumbsShortcut(event) {
		if (event.key === 'Escape' && fullscreenThumbsState !== THUMBS_STATE.VOLUME) {
			resetFullscreenThumbsMode();
			return;
		}
		if (event.key?.toLowerCase() !== 'v' || event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
		const target = event.target;
		if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
		const player = getCurrentPlayer();
		if (!isPlayerFullscreen(player)) return;
		if (fullscreenThumbsState !== THUMBS_STATE.VOLUME) resetFullscreenThumbsMode();
		else activateFullscreenThumbsMode(player);
	}

	function handleWindowScroll() {
		scheduleFullscreenThumbsSync(THUMBS_EXIT_CHECK_DELAY_MS);
	}

	function shouldAllowFullscreenThumbsScroll(player) {
		if (!isPlayerFullscreen(player)) {
			resetFullscreenThumbsMode();
			return false;
		}
		if (fullscreenThumbsState === THUMBS_STATE.VOLUME) return false;
		const shelfVisible = hasAnyVisibleThumbsShelf(player);
		if (shelfVisible) {
			fullscreenThumbsState = THUMBS_STATE.ACTIVE;
			fullscreenThumbsActivatedAt = 0;
		} else if (fullscreenThumbsState === THUMBS_STATE.ACTIVE ||
			(fullscreenThumbsActivatedAt && Date.now() - fullscreenThumbsActivatedAt > THUMBS_OPEN_TIMEOUT_MS)) {
			resetFullscreenThumbsMode();
			return false;
		}
		// Mantém o scroll nativo enquanto a grade estiver visível, mas reavalia
		// depois da rolagem para detectar quando os cartões saírem do viewport.
		scheduleFullscreenThumbsSync(THUMBS_EXIT_CHECK_DELAY_MS);
		return true;
	}

	// === DOM HELPERS (TRUSTED TYPES SAFE) ===
	function createEl(tag, props = {}, children = []) {
		const el = document.createElement(tag);
		for (const [key, value] of Object.entries(props)) {
			if (value === undefined || value === null) continue;
			if (key === 'className') {
				el.className = value;
			} else if (key === 'textContent') {
				el.textContent = value;
			} else if (key.startsWith('on') && typeof value === 'function') {
				el.addEventListener(key.slice(2).toLowerCase(), value);
			} else {
				el.setAttribute(key, String(value));
			}
		}
		for (const child of children) {
			if (child !== null && child !== undefined) {
				el.append(child);
			}
		}
		return el;
	}

	const SETTINGS_CSS = `
		:host {
			all: initial;
			--bg: #ffffff;
			--text: #18181b;
			--muted: #52525b;
			--accent: #2563eb;
			--accent-hover: #1d4ed8;
			--btn-secondary: #e5e7eb;
			--btn-secondary-text: #1f2937;
			--border: rgba(0, 0, 0, 0.12);
			--error: #b91c1c;
		}
		@media (prefers-color-scheme: dark) {
			:host {
				--bg: #18181b;
				--text: #f4f4f5;
				--muted: #a1a1aa;
				--accent: #3b82f6;
				--accent-hover: #2563eb;
				--btn-secondary: #27272a;
				--btn-secondary-text: #f4f4f5;
				--border: rgba(255, 255, 255, 0.14);
				--error: #f87171;
			}
		}
		* {
			box-sizing: border-box;
		}
		.backdrop {
			position: absolute;
			inset: 0;
			z-index: 2147483646;
			background: rgba(0, 0, 0, 0.65);
			backdrop-filter: blur(3px);
			display: flex;
			align-items: center;
			justify-content: center;
			font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
			color: var(--text);
			padding: 16px;
			pointer-events: auto;
		}
		.panel {
			position: relative;
			width: min(440px, 100%);
			background: var(--bg);
			border: 1px solid var(--border);
			border-radius: 14px;
			padding: 24px 24px 28px;
			box-shadow: 0 12px 44px rgba(0, 0, 0, 0.45);
		}
		.header {
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 12px;
			margin-bottom: 20px;
		}
		h2 {
			margin: 0;
			font-size: 20px;
			font-weight: 700;
			letter-spacing: -0.01em;
		}
		.close-x {
			width: 32px;
			height: 32px;
			border: 0;
			border-radius: 8px;
			background: transparent;
			color: var(--muted);
			font-size: 20px;
			line-height: 1;
			display: inline-flex;
			align-items: center;
			justify-content: center;
			cursor: pointer;
			transition: background-color 140ms ease, color 140ms ease;
		}
		.close-x:hover {
			background: var(--btn-secondary);
			color: var(--text);
		}
		.group {
			margin-bottom: 20px;
		}
		.label {
			display: flex;
			justify-content: space-between;
			align-items: center;
			margin-bottom: 8px;
			font-size: 14px;
			font-weight: 600;
			gap: 8px;
		}
		.value {
			font-weight: 700;
			font-variant-numeric: tabular-nums;
			color: var(--accent);
			cursor: pointer;
			padding: 2px 6px;
			border-radius: 6px;
			transition: background-color 140ms ease;
		}
		.value:hover {
			background: var(--btn-secondary);
		}
		.inline-input {
			width: 84px;
			padding: 3px 6px;
			font-size: 13px;
			font-weight: 700;
			font-variant-numeric: tabular-nums;
			text-align: right;
			color: var(--text);
			background: var(--btn-secondary);
			border: 1px solid var(--accent);
			border-radius: 6px;
			outline: none;
		}
		input[type=range] {
			width: 100%;
			cursor: pointer;
			accent-color: var(--accent);
		}
		input[type=checkbox] {
			width: 18px;
			height: 18px;
			flex-shrink: 0;
			accent-color: var(--accent);
			cursor: pointer;
		}
		.description {
			font-size: 12px;
			color: var(--muted);
			margin-top: 4px;
			line-height: 1.4;
		}
		.row {
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 14px;
		}
		.buttons {
			display: flex;
			gap: 10px;
			margin-top: 24px;
		}
		.buttons button {
			flex: 1 1 0;
			border: 0;
			border-radius: 8px;
			padding: 11px 14px;
			font-size: 13px;
			font-weight: 600;
			cursor: pointer;
			transition: background-color 140ms ease, opacity 140ms ease;
		}
		button:focus-visible {
			outline: 2px solid var(--accent);
			outline-offset: 2px;
		}
		.save {
			background: var(--accent);
			color: #ffffff;
		}
		.save:hover {
			background: var(--accent-hover);
		}
		.reset {
			background: var(--btn-secondary);
			color: var(--btn-secondary-text);
		}
		.reset:hover {
			opacity: 0.9;
		}
		.status {
			font-size: 12px;
			font-weight: 500;
			margin-top: 10px;
			min-height: 16px;
			color: var(--error);
		}
		.version {
			position: absolute;
			right: 12px;
			bottom: 8px;
			font-size: 10px;
			color: var(--muted);
			opacity: 0.75;
			user-select: none;
		}
		.hidden {
			display: none !important;
		}
	`;

	// === SETTINGS INTERFACE ===
	function openSettings() {
		try {
			// Fecha montagens anteriores (inclusive de outra instância do userscript) e recria uma única janela.
			document.dispatchEvent(new Event(SETTINGS_CLOSE_EVENT));
			document.querySelectorAll(`#${SETTINGS_ID}`).forEach(host => host.remove());

			const mountRoot = document.body || document.documentElement;
			if (!mountRoot) return;

			const host = createEl('div', { id: SETTINGS_ID });
			host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;display:block!important;width:100vw!important;height:100vh!important;margin:0!important;padding:0!important;border:0!important;z-index:2147483646!important;pointer-events:none!important;';
			mountRoot.appendChild(host);

			const shadow = host.attachShadow({ mode: 'closed' });

			let appliedAdoptedSheet = false;
			if (typeof CSSStyleSheet !== 'undefined' && 'adoptedStyleSheets' in shadow) {
				try {
					const sheet = new CSSStyleSheet();
					sheet.replaceSync(SETTINGS_CSS);
					shadow.adoptedStyleSheets = [sheet];
					appliedAdoptedSheet = true;
				} catch {
					appliedAdoptedSheet = false;
				}
			}
			if (!appliedAdoptedSheet) {
				const styleEl = createEl('style', { textContent: SETTINGS_CSS });
				shadow.appendChild(styleEl);
			}

			const statusEl = createEl('div', {
				className: 'status',
				role: 'status',
				'aria-live': 'polite'
			});

			function setStatus(message = '') {
				statusEl.textContent = message;
			}

			function makeEditableValue({ labelContainer, getMin, getMax, getCurrent, onCommit }) {
				const valueEl = createEl('span', {
					className: 'value',
					title: 'Clique para digitar'
				});
				labelContainer.appendChild(valueEl);

				let editing = false;

				function startEditing(event) {
					event.stopPropagation();
					if (editing) return;
					editing = true;

					const min = getMin();
					const max = getMax();
					const current = getCurrent();
					const rect = valueEl.getBoundingClientRect();
					const originalVisibility = valueEl.style.visibility;

					// O editor é montado fora do Shadow DOM fechado. Assim, os atalhos
					// do YouTube recebem o próprio input como event.target e não
					// interpretam os dígitos (0-9) como comandos de navegação do vídeo.
					// type=text evita as particularidades de edição de input[type=number];
					// inputmode numeric solicita teclado numérico em dispositivos móveis.
					const input = createEl('input', {
						type: 'text',
						className: 'inline-input',
						inputmode: 'numeric',
						pattern: '[0-9]*',
						autocomplete: 'off',
						spellcheck: 'false',
						maxlength: String(String(max).length),
						value: String(current),
						'aria-label': 'Digite um valor numérico'
					});
					input.style.cssText = [
						'position:fixed!important',
						'top:' + Math.round(rect.top) + 'px!important',
						'left:' + Math.round(rect.left) + 'px!important',
						'width:' + Math.max(84, Math.ceil(rect.width)) + 'px!important',
						'height:' + Math.max(24, Math.ceil(rect.height)) + 'px!important',
						'box-sizing:border-box!important',
						'padding:3px 6px!important',
						'font:700 13px system-ui,sans-serif!important',
						'font-variant-numeric:tabular-nums!important',
						'text-align:right!important',
						'color:#18181b!important',
						'background:#e5e7eb!important',
						'border:1px solid #2563eb!important',
						'border-radius:6px!important',
						'outline:none!important',
						'margin:0!important',
						'z-index:2147483647!important',
						'pointer-events:auto!important'
					].join(';');

					valueEl.style.visibility = 'hidden';
					(document.body || document.documentElement).appendChild(input);

					function finish(commit) {
						if (!editing) return;
						editing = false;
						if (activeInlineEditor?.input === input) activeInlineEditor = null;
						if (commit) {
							const digits = input.value.replace(/\D/g, '');
							const clamped = clamp(digits, min, max);
							onCommit(clamped);
						}
						input.remove();
						valueEl.style.visibility = originalVisibility;
					}

					input.addEventListener('input', () => {
						const digits = input.value.replace(/\D/g, '');
						if (input.value !== digits) input.value = digits;
					});
					input.addEventListener('keydown', event => {
						if (event.key === 'Enter') {
							event.preventDefault();
							event.stopPropagation();
							finish(true);
							return;
						}
						if (event.key === 'Escape') {
							event.preventDefault();
							event.stopPropagation();
							finish(false);
							return;
						}
						// Impede propagação de atalhos após o evento chegar ao input,
						// sem cancelar a digitação padrão do navegador.
						event.stopPropagation();
					});
					input.addEventListener('blur', () => finish(true));
					activeInlineEditor = { input, finish, shadow };
					input.focus();
					input.select();
				}

				valueEl.addEventListener('click', startEditing);

				return {
					setText(text) {
						valueEl.textContent = text;
					}
				};
			}

			const stepLabel = createEl('div', { className: 'label' }, [
				createEl('span', { textContent: 'Incremento por rolagem' })
			]);
			const stepInput = createEl('input', {
				type: 'range',
				min: '1',
				max: '50',
				step: '1'
			});
			const stepDisplay = makeEditableValue({
				labelContainer: stepLabel,
				getMin: () => 1,
				getMax: () => 50,
				getCurrent: () => stepInput.value,
				onCommit: val => {
					stepInput.value = String(val);
					updateDisplay();
				}
			});

			const enableDefaultInput = createEl('input', { type: 'checkbox' });

			const defaultLabel = createEl('div', { className: 'label' }, [
				createEl('span', { textContent: 'Volume padrão' })
			]);
			const defaultVolumeInput = createEl('input', {
				type: 'range',
				min: '0',
				max: '100',
				step: '1'
			});
			const defaultVolumeDisplay = makeEditableValue({
				labelContainer: defaultLabel,
				getMin: () => 0,
				getMax: () => 100,
				getCurrent: () => defaultVolumeInput.value,
				onCommit: value => {
					defaultVolumeInput.value = String(value);
					updateDisplay();
				}
			});
			const defaultGroup = createEl('div', { className: 'group' }, [
				defaultLabel,
				defaultVolumeInput
			]);

			const durationLabel = createEl('div', { className: 'label' }, [
				createEl('span', { textContent: 'Duração do indicador' })
			]);
			const durationInput = createEl('input', {
				type: 'range',
				min: '250',
				max: '3000',
				step: '250'
			});
			const durationDisplay = makeEditableValue({
				labelContainer: durationLabel,
				getMin: () => 250,
				getMax: () => 3000,
				getCurrent: () => durationInput.value,
				onCommit: val => {
					durationInput.value = String(val);
					updateDisplay();
				}
			});

			const fontSizeLabel = createEl('div', { className: 'label' }, [
				createEl('span', { textContent: 'Tamanho do indicador' })
			]);
			const fontSizeInput = createEl('input', {
				type: 'range',
				min: '14',
				max: '96',
				step: '1'
			});
			const fontSizeDisplay = makeEditableValue({
				labelContainer: fontSizeLabel,
				getMin: () => 14,
				getMax: () => 96,
				getCurrent: () => fontSizeInput.value,
				onCommit: val => {
					fontSizeInput.value = String(val);
					updateDisplay();
				}
			});

			function updateDisplay() {
				stepDisplay.setText(`${stepInput.value}%`);
				defaultVolumeDisplay.setText(`${defaultVolumeInput.value}%`);
				durationDisplay.setText(`${durationInput.value} ms`);
				fontSizeDisplay.setText(`${fontSizeInput.value} px`);
				defaultGroup.classList.toggle('hidden', !enableDefaultInput.checked);
			}

			function setValues(value) {
				stepInput.value = String(value.volumeStep);
				enableDefaultInput.checked = Boolean(value.enableDefaultVolume);
				defaultVolumeInput.value = String(value.defaultVolume);
				durationInput.value = String(value.overlayDuration);
				fontSizeInput.value = String(value.overlayFontSize);
				updateDisplay();
			}

			function onKeyDown(event) {
				if (event.key === 'Escape') {
					event.preventDefault();
					closeSettings();
				}
			}

			function closeSettings() {
				document.removeEventListener('keydown', onKeyDown);
				document.removeEventListener(SETTINGS_CLOSE_EVENT, closeSettings);
				if (activeInlineEditor?.shadow === shadow) {
					activeInlineEditor.finish(false);
				}
				host.remove();
			}

			function persistCurrentValues() {
				return saveSettings({
					volumeStep: stepInput.value,
					enableDefaultVolume: enableDefaultInput.checked,
					defaultVolume: defaultVolumeInput.value,
					overlayDuration: durationInput.value,
					overlayFontSize: fontSizeInput.value
				});
			}

			stepInput.addEventListener('input', updateDisplay);
			defaultVolumeInput.addEventListener('input', updateDisplay);
			durationInput.addEventListener('input', updateDisplay);
			fontSizeInput.addEventListener('input', updateDisplay);
			enableDefaultInput.addEventListener('change', updateDisplay);

			const closeXButton = createEl('button', {
				className: 'close-x',
				type: 'button',
				'aria-label': 'Fechar',
				textContent: '×',
				onClick: closeSettings
			});

			const resetButton = createEl('button', {
				className: 'reset',
				type: 'button',
				textContent: 'Restaurar',
				onClick: () => {
					setValues(DEFAULT_SETTINGS);
					setStatus('Valores padrão restaurados. Clique em Salvar para aplicar.');
				}
			});

			const saveButton = createEl('button', {
				className: 'save',
				type: 'button',
				textContent: 'Salvar',
				onClick: () => {
					if (persistCurrentValues()) {
						closeSettings();
					} else {
						setStatus('Erro ao salvar configurações.');
					}
				}
			});

			const panel = createEl('div', {
				className: 'panel',
				role: 'dialog',
				'aria-modal': 'true',
				'aria-labelledby': 'settings-title'
			}, [
				createEl('div', { className: 'header' }, [
					createEl('h2', {
						id: 'settings-title',
						textContent: 'YouTube Volume Control'
					}),
					closeXButton
				]),
				createEl('div', { className: 'group' }, [
					stepLabel,
					stepInput,
					createEl('div', {
						className: 'description',
						textContent: 'Percentual de alteração a cada movimento do scroll.'
					})
				]),
				createEl('div', { className: 'group' }, [
					createEl('div', { className: 'row' }, [
						createEl('div', {}, [
							createEl('div', {
								className: 'label',
								textContent: 'Volume padrão automático'
							}),
							createEl('div', {
								className: 'description',
								textContent: 'Aplicar ao abrir cada vídeo.'
							})
						]),
						enableDefaultInput
					])
				]),
				defaultGroup,
				createEl('div', { className: 'group' }, [
					durationLabel,
					durationInput,
					createEl('div', {
						className: 'description',
						textContent: 'Tempo de exibição do percentual na tela.'
					})
				]),
				createEl('div', { className: 'group' }, [
					fontSizeLabel,
					fontSizeInput,
					createEl('div', {
						className: 'description',
						textContent: 'Tamanho do valor de volume exibido na tela.'
					})
				]),
				createEl('div', { className: 'buttons' }, [
					resetButton,
					saveButton
				]),
				statusEl,
				createEl('span', {
					className: 'version',
					textContent: `v${SCRIPT_VERSION}`
				})
			]);

			const backdrop = createEl('div', {
				className: 'backdrop',
				onClick: event => {
					if (event.target === backdrop) {
						closeSettings();
					}
				}
			}, [panel]);

			setValues(settings);
			shadow.appendChild(backdrop);
			document.addEventListener('keydown', onKeyDown);
			document.addEventListener(SETTINGS_CLOSE_EVENT, closeSettings);
		} catch (error) {
			console.error('[YouTube Volume Control] Falha ao abrir configurações:', error);
		}
	}

	GM_registerMenuCommand('Configurações do controle de volume', openSettings);

	// === YOUTUBE PLAYER ===
	function getVideoId() {
		if (location.pathname !== '/watch') return null;
		return new URLSearchParams(location.search).get('v');
	}

	function getPlayer(target) {
		if (!(target instanceof Element)) return null;
		const player = target.closest(PLAYER_SELECTOR);
		if (!player || !player.isConnected) return null;
		if (typeof player.getVolume !== 'function' ||
			typeof player.setVolume !== 'function') return null;
		return player;
	}

	// Resolve o player pela origem real do evento; não captura scroll da página fora do vídeo.
	function getPlayerFromEvent(event) {
		const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
		for (const node of path) {
			if (node instanceof Element) {
				const player = getPlayer(node);
				if (player) return player;
			}
		}
		return null;
	}

	// Uma interação manual de volume invalida qualquer tentativa automática ainda pendente.
	function handleUserVolumeInteraction(event) {
		const target = event.target;
		if (!(target instanceof Element)) return;
		const insidePlayer = Boolean(target.closest(PLAYER_SELECTOR));
		const volumeControl = Boolean(target.closest(VOLUME_CONTROL_SELECTOR));
		const volumeShortcut = event.type === 'keydown' && insidePlayer &&
			['arrowup', 'arrowdown', 'm'].includes(String(event.key || '').toLowerCase());
		if (!volumeControl && !volumeShortcut) return;
		defaultVolumeToken++;
		cancelDefaultVolumeRetry();
		const videoId = getVideoId();
		if (videoId) lastDefaultVideoId = videoId;
	}

	// === VOLUME INDICATOR ===
	function getVolumeIcon(volume, muted) {
		if (muted || volume === 0) return '🔇';
		if (volume < 50) return '🔉';
		return '🔊';
	}

	function applyOverlayTypography(el) {
		const size = clamp(settings.overlayFontSize, 14, 96);
		if (size === DEFAULT_SETTINGS.overlayFontSize) {
			el.style.fontSize = 'clamp(20px, 3vw, 36px)';
		} else {
			el.style.fontSize = `${size}px`;
		}
	}

	function createOverlayElement() {
		const el = createEl('div', {
			id: OVERLAY_ID,
			role: 'status',
			'aria-live': 'polite'
		});
		el.style.cssText = [
			'position:absolute',
			'top:clamp(12px, 2.5vw, 24px)',
			'right:clamp(14px, 3vw, 32px)',
			'display:flex',
			'align-items:center',
			'gap:10px',
			'padding:8px 14px',
			'background:rgba(15, 15, 15, 0.78)',
			'backdrop-filter:blur(6px)',
			'color:#ffffff',
			'font-family:system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
			'font-weight:700',
			'font-variant-numeric:tabular-nums',
			'line-height:1.15',
			'border-radius:10px',
			'border:1px solid rgba(255, 255, 255, 0.14)',
			'box-shadow:0 6px 24px rgba(0, 0, 0, 0.35)',
			'z-index:999999',
			'pointer-events:none',
			'opacity:0',
			'transform:translateY(-4px) scale(0.97)',
			'transition:opacity 140ms ease, transform 140ms ease',
			'visibility:hidden'
		].join(';');
		applyOverlayTypography(el);

		const icon = createEl('span', {
			className: 'yt-vol-icon',
			'aria-hidden': 'true'
		});
		const text = createEl('span', { className: 'yt-vol-text' });

		el.append(icon, text);
		return el;
	}

	function getOverlay(player) {
		let element = overlaysByPlayer.get(player);
		if (!element) {
			element = player.querySelector(`#${OVERLAY_ID}`) || createOverlayElement();
			if (!element.querySelector('.yt-vol-text')) {
				element = createOverlayElement();
			}
			overlaysByPlayer.set(player, element);
		}
		if (element.parentElement !== player) {
			player.appendChild(element);
		}
		applyOverlayTypography(element);
		activeOverlay = element;
		return element;
	}

	function showOverlay(player, volume, muted = false) {
		const element = getOverlay(player);
		const icon = element.querySelector('.yt-vol-icon');
		const text = element.querySelector('.yt-vol-text');
		if (icon) icon.textContent = getVolumeIcon(volume, muted);
		if (text) text.textContent = `${volume}%`;

		clearTimeout(overlayTimer);
		clearTimeout(overlayHideTimer);

		element.style.visibility = 'visible';
		requestAnimationFrame(() => {
			element.style.opacity = '1';
			element.style.transform = 'translateY(0) scale(1)';
		});

		overlayTimer = setTimeout(() => {
			element.style.opacity = '0';
			element.style.transform = 'translateY(-4px) scale(0.97)';
			overlayHideTimer = setTimeout(() => {
				element.style.visibility = 'hidden';
				overlayHideTimer = null;
			}, 150);
			overlayTimer = null;
		}, settings.overlayDuration);
	}

	function hideOverlay() {
		clearTimeout(overlayTimer);
		clearTimeout(overlayHideTimer);
		overlayTimer = null;
		overlayHideTimer = null;
		if (activeOverlay?.isConnected) {
			activeOverlay.style.opacity = '0';
			activeOverlay.style.transform = 'translateY(-4px) scale(0.97)';
			activeOverlay.style.visibility = 'hidden';
		}
	}

	// === MOUSE WHEEL CONTROL ===
	function handleScroll(event) {
		if (location.pathname !== '/watch') return;
		if (event.deltaY === 0) return;
		if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
		if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
		if (!getVideoId()) return;

		const player = getPlayerFromEvent(event);
		if (!player) return;
		if (shouldAllowFullscreenThumbsScroll(player)) return;

		let currentVolume;
		try {
			currentVolume = player.getVolume();
		} catch {
			return;
		}
		if (!Number.isFinite(currentVolume)) return;

		const delta = event.deltaY < 0 ? settings.volumeStep : -settings.volumeStep;
		const newVolume = Math.max(0, Math.min(100, currentVolume + delta));

		event.preventDefault();
		event.stopImmediatePropagation();

		let isMuted = false;
		try {
			if (typeof player.isMuted === 'function') {
				isMuted = Boolean(player.isMuted());
			}
			if (newVolume !== currentVolume) {
				defaultVolumeToken++;
				cancelDefaultVolumeRetry();
				lastDefaultVideoId = getVideoId();
				player.setVolume(newVolume);
			}
			if (newVolume > 0 && isMuted && typeof player.unMute === 'function') {
				player.unMute();
				isMuted = false;
			}
			showOverlay(player, newVolume, isMuted);
		} catch {
			return;
		}
	}

	// === DEFAULT VIDEO VOLUME ===
	function cancelDefaultVolumeRetry() {
		if (defaultVolumeRetryTimer !== null) {
			clearTimeout(defaultVolumeRetryTimer);
			defaultVolumeRetryTimer = null;
		}
	}

	function applyDefaultVolume(token, videoId, attempts = 0) {
		cancelDefaultVolumeRetry();
		if (token !== defaultVolumeToken) return;
		if (getVideoId() !== videoId) return;
		if (!settings.enableDefaultVolume) return;

		const player = getPlayer(getCurrentPlayer());
		if (player) {
			try {
				player.setVolume(settings.defaultVolume);
				const appliedVolume = player.getVolume();
				if (Number.isFinite(appliedVolume) && Math.abs(appliedVolume - settings.defaultVolume) <= 1) {
					lastDefaultVideoId = videoId;
					return;
				}
			} catch {
				// O player ainda pode não estar pronto; tenta novamente sem sobrescrever uma interação manual.
			}
		}

		if (attempts < 30) {
			defaultVolumeRetryTimer = setTimeout(() => {
				applyDefaultVolume(token, videoId, attempts + 1);
			}, 250);
		}
	}

	function handleNavigationStart() {
		hideOverlay();
		resetFullscreenThumbsMode();
		cancelDefaultVolumeRetry();
		defaultVolumeToken++;
		lastDefaultVideoId = null;
	}

	function handleNavigationFinish() {
		hideOverlay();
		resetFullscreenThumbsMode();
		if (!settings.enableDefaultVolume) return;
		const videoId = getVideoId();
		if (!videoId || videoId === lastDefaultVideoId) return;
		const token = ++defaultVolumeToken;
		applyDefaultVolume(token, videoId);
	}

	// === INITIALIZATION ===
	window.addEventListener('wheel', handleScroll, {
		capture: true,
		passive: false
	});
	document.addEventListener('click', handleDocumentClick, { capture: true });
	document.addEventListener('pointerdown', handleUserVolumeInteraction, { capture: true });
	document.addEventListener('keydown', handleUserVolumeInteraction, { capture: true });
	document.addEventListener('keydown', handleFullscreenThumbsShortcut, { capture: true });
	window.addEventListener('scroll', handleWindowScroll, { capture: true, passive: true });
	document.addEventListener('fullscreenchange', handleFullscreenChange);
	window.addEventListener('yt-navigate-start', handleNavigationStart);
	window.addEventListener('yt-navigate-finish', handleNavigationFinish);
	handleNavigationFinish();
})();