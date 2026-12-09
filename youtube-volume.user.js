// ==UserScript==
// @name         YouTube Volume Control on Scroll
// @namespace    https://github.com/AlexLucs/Userscripts
// @version      1.7.1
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
	const SCRIPT_VERSION = '1.7.1';
	// Fonte única para valores padrão, limites, incrementos e unidades das configurações.
	const SETTING_SPECS = Object.freeze({
		volumeStep: Object.freeze({ defaultValue: 5, min: 1, max: 50, step: 1, unit: '%' }),
		enableDefaultVolume: Object.freeze({ defaultValue: false, type: 'boolean' }),
		defaultVolume: Object.freeze({ defaultValue: 20, min: 0, max: 100, step: 1, unit: '%' }),
		overlayDuration: Object.freeze({ defaultValue: 1000, min: 250, max: 3000, step: 250, unit: ' ms' }),
		overlayFontSize: Object.freeze({ defaultValue: 36, min: 14, max: 96, step: 1, unit: ' px' })
	});
	const DEFAULT_SETTINGS = Object.freeze(Object.fromEntries(
		Object.entries(SETTING_SPECS).map(([key, spec]) => [key, spec.defaultValue])
	));
	const STORAGE_KEY = 'youtubeVolumeSettings';
	const OVERLAY_ID = 'vm-youtube-volume-overlay';
	const SETTINGS_ID = 'vm-youtube-settings';
	const SETTINGS_CLOSE_EVENT = 'vm-youtube-volume-close-settings';
	const PLAYER_SELECTOR = '.html5-video-player';
	const VOLUME_CONTROL_SELECTOR = '.ytp-volume-panel, .ytp-mute-button, .ytp-volume-slider, .ytp-volume-control';
	const YOUTUBE_VOLUME_STORAGE_KEY = 'yt-player-volume';
	const YOUTUBE_VOLUME_STORAGE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
	const THUMB_CARD_SELECTOR = '.ytp-modern-videowall-still, .ytp-videowall-still';
	const THUMB_GRID_SELECTOR = '.ytp-fullscreen-grid, .ytp-fullscreen-grid-main-content, .ytp-fullscreen-grid-stills, .ytp-fullscreen-grid-stills-container, [class*="fullscreen-grid"]';
	const THUMB_RELEVANT_SELECTOR = `${THUMB_CARD_SELECTOR}, ${THUMB_GRID_SELECTOR}, .ytp-more-videos`;
	const THUMBS_OPEN_TIMEOUT_MS = 5000;
	const THUMBS_EXIT_CHECK_DELAY_MS = 160;
	const THUMBS_STATE = Object.freeze({ VOLUME: 'volume', OPENING: 'opening', ACTIVE: 'active' });

	let settings = loadSettings();
	const overlaysByPlayer = new WeakMap();
	const overlayPartsByElement = new WeakMap();
	const overlayTypographyByElement = new WeakMap();
	let cachedCurrentPlayer = null;
	let activeOverlay = null;
	let overlayTimer = null;
	let overlayHideTimer = null;
	let lastDefaultVideoId = null;
	let defaultVolumeToken = 0;
	let defaultVolumeRetryTimer = null;
	let fullscreenThumbsState = THUMBS_STATE.VOLUME;
	let fullscreenThumbsObserver = null;
	let fullscreenThumbsObservedPlayer = null;
	let fullscreenThumbsActivatedAt = 0;
	let fullscreenThumbsSyncTimer = null;
	let fullscreenThumbsSyncFrame = null;
	let activeInlineEditor = null;

	// === SETTINGS STORAGE ===
	function normalizeSettingValue(key, value) {
		const spec = SETTING_SPECS[key];
		if (!spec) return value;
		if (spec.type === 'boolean') return Boolean(value);
		const numeric = Number(value);
		const fallback = Number.isFinite(numeric) ? numeric : spec.defaultValue;
		const bounded = Math.max(spec.min, Math.min(spec.max, fallback));
		const stepped = spec.min + Math.round((bounded - spec.min) / spec.step) * spec.step;
		return Math.max(spec.min, Math.min(spec.max, stepped));
	}

	function normalizeSettings(values) {
		const source = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
		return Object.fromEntries(Object.entries(SETTING_SPECS).map(([key, spec]) => [
			key,
			normalizeSettingValue(key, source[key] ?? spec.defaultValue)
		]));
	}

	function loadSettings() {
		try {
			return normalizeSettings(GM_getValue(STORAGE_KEY, DEFAULT_SETTINGS));
		} catch {
			return { ...DEFAULT_SETTINGS };
		}
	}

	function saveSettings(newSettings) {
		const sanitized = normalizeSettings(newSettings);
		try {
			GM_setValue(STORAGE_KEY, sanitized);
			settings = sanitized;
			if (activeOverlay) applyOverlayTypography(activeOverlay);
			return true;
		} catch (error) {
			console.error('[YouTube Volume Control] Falha ao salvar configurações:', error);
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

	function isUsablePlayer(player) {
		return Boolean(player && player.isConnected &&
			typeof player.getVolume === 'function' && typeof player.setVolume === 'function');
	}

	function invalidateCurrentPlayerCache() {
		cachedCurrentPlayer = null;
	}

	// O player é reutilizado entre sincronizações; eventos de navegação/tela cheia
	// invalidam o cache, e uma referência desconectada nunca é reaproveitada.
	function getCurrentPlayer(forceRefresh = false) {
		if (!forceRefresh && isUsablePlayer(cachedCurrentPlayer)) return cachedCurrentPlayer;

		let fallbackPlayer = null;
		let visiblePlayer = null;
		let visiblePlayingPlayer = null;
		let fullscreenPlayer = null;
		for (const player of document.querySelectorAll(PLAYER_SELECTOR)) {
			if (!isUsablePlayer(player)) continue;
			fallbackPlayer ||= player;
			if (isPlayerFullscreen(player)) {
				fullscreenPlayer = player;
				break;
			}
			const rect = player.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) continue;
			visiblePlayer ||= player;
			const video = player.querySelector('video');
			if (video && video.readyState > 0 && !video.paused) {
				visiblePlayingPlayer = player;
				break;
			}
		}
		cachedCurrentPlayer = fullscreenPlayer || visiblePlayingPlayer || visiblePlayer || fallbackPlayer;
		return cachedCurrentPlayer;
	}

	function isThumbsShelfInViewport(el, player, ancestorVisibility) {
		if (!el || !el.isConnected) return false;
		// O resultado de cada ancestral é reutilizado entre cartões da mesma grade,
		// evitando várias chamadas idênticas a getComputedStyle no mesmo ciclo.
		for (let node = el; node && node !== player.parentElement; node = node.parentElement) {
			if (!(node instanceof Element)) break;
			let visible = ancestorVisibility.get(node);
			if (visible === undefined) {
				if (node.hidden || node.getAttribute('aria-hidden') === 'true') {
					visible = false;
				} else {
					const style = getComputedStyle(node);
					visible = style.display !== 'none' && style.visibility !== 'hidden' &&
						style.contentVisibility !== 'hidden' && Number(style.opacity) > 0.01;
				}
				ancestorVisibility.set(node, visible);
			}
			if (!visible) return false;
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

		// Verifica cartões reais; o cache de visibilidade evita recalcular ancestrais
		// compartilhados para cada thumbnail.
		const thumbItems = player.querySelectorAll(THUMB_CARD_SELECTOR);
		if (thumbItems.length) {
			const ancestorVisibility = new Map();
			for (const item of thumbItems) {
				if (isThumbsShelfInViewport(item, player, ancestorVisibility)) return true;
			}
			return false;
		}

		// Fallback somente durante a abertura, quando o YouTube ainda não inseriu
		// os cartões no DOM. Depois de ACTIVE, a ausência dos cartões encerra o modo.
		const hasGridState = player.classList.contains('ytp-fullscreen-grid-active') ||
			player.classList.contains('ytp-grid-scrolling') ||
			player.classList.contains('ytp-grid-scrollable') ||
			player.classList.contains('ytp-fullscreen-grid-peeking');
		return fullscreenThumbsState === THUMBS_STATE.OPENING && hasGridState;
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
			fullscreenThumbsObservedPlayer = null;
		}
	}

	// Agrupa eventos em uma única atualização pendente. Diferentemente de um debounce
	// reiniciado a cada mutação, o agendamento não é postergado indefinidamente.
	function scheduleFullscreenThumbsSync(delay = 0) {
		if (fullscreenThumbsState === THUMBS_STATE.VOLUME ||
			fullscreenThumbsSyncTimer !== null || fullscreenThumbsSyncFrame !== null) return;

		const scheduleFrame = () => {
			fullscreenThumbsSyncTimer = null;
			if (fullscreenThumbsState === THUMBS_STATE.VOLUME) return;
			fullscreenThumbsSyncFrame = requestAnimationFrame(() => {
				fullscreenThumbsSyncFrame = null;
				syncFullscreenThumbsState();
			});
		};

		if (delay > 0) fullscreenThumbsSyncTimer = setTimeout(scheduleFrame, delay);
		else scheduleFrame();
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

	function nodeContainsThumbs(node) {
		return node instanceof Element &&
			(node.matches(THUMB_RELEVANT_SELECTOR) || Boolean(node.querySelector(THUMB_RELEVANT_SELECTOR)));
	}

	// Ignora mutações de controles/tempo/legendas que não podem alterar a grade.
	function isRelevantThumbsMutation(record, player) {
		const target = record.target;
		if (!(target instanceof Element)) return false;
		if (target === player || target.matches(THUMB_RELEVANT_SELECTOR) || target.closest(THUMB_GRID_SELECTOR)) return true;

		if (record.type === 'childList') {
			for (const node of record.addedNodes) {
				if (nodeContainsThumbs(node)) return true;
			}
			for (const node of record.removedNodes) {
				if (nodeContainsThumbs(node)) return true;
			}
			return false;
		}

		// Um ancestral genérico pode ocultar a grade sem ter uma classe própria.
		if (record.attributeName === 'style' || record.attributeName === 'aria-hidden' || record.attributeName === 'hidden') {
			return Boolean(target.querySelector(THUMB_CARD_SELECTOR));
		}
		return false;
	}

	function observeFullscreenThumbs(player) {
		if (!player || fullscreenThumbsState === THUMBS_STATE.VOLUME) return;
		if (fullscreenThumbsObserver && fullscreenThumbsObservedPlayer === player) return;
		if (fullscreenThumbsObserver) fullscreenThumbsObserver.disconnect();

		fullscreenThumbsObservedPlayer = player;
		fullscreenThumbsObserver = new MutationObserver(records => {
			if (records.some(record => isRelevantThumbsMutation(record, player))) {
				scheduleFullscreenThumbsSync(THUMBS_EXIT_CHECK_DELAY_MS);
			}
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
			const currentPlayer = getCurrentPlayer(true);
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
		invalidateCurrentPlayerCache();
		const player = getCurrentPlayer(true);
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
		const player = getPlayerFromEvent(event) || getCurrentPlayer(true);
		if (!isPlayerFullscreen(player)) return;

		const toggleButton = getMoreVideosButton(target);
		if (toggleButton) {
			// O clique é capturado antes de o YouTube atualizar aria-expanded.
			const wasActive = fullscreenThumbsState !== THUMBS_STATE.VOLUME;
			requestAnimationFrame(() => {
				const currentPlayer = getCurrentPlayer(true);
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
				const currentPlayer = getCurrentPlayer(true);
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
		const player = getCurrentPlayer(true);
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

		// No estado ACTIVE, a observação e o scroll mantêm a visibilidade sincronizada;
		// não é necessário recalcular estilos e retângulos em cada evento wheel.
		if (fullscreenThumbsState === THUMBS_STATE.ACTIVE) {
			scheduleFullscreenThumbsSync(THUMBS_EXIT_CHECK_DELAY_MS);
			return true;
		}

		if (hasAnyVisibleThumbsShelf(player)) {
			fullscreenThumbsState = THUMBS_STATE.ACTIVE;
			fullscreenThumbsActivatedAt = 0;
		} else if (fullscreenThumbsActivatedAt && Date.now() - fullscreenThumbsActivatedAt > THUMBS_OPEN_TIMEOUT_MS) {
			resetFullscreenThumbsMode();
			return false;
		}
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
	// Mantém cada configuração derivada de SETTING_SPECS e usa um editor numérico
	// flutuante isolado para evitar atalhos do YouTube sem perder o tema do modal.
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

			function makeEditableValue({ labelContainer, settingKey, getCurrent, onCommit }) {
				const spec = SETTING_SPECS[settingKey];
				const valueEl = createEl('span', {
					className: 'value',
					title: 'Clique para digitar'
				});
				labelContainer.appendChild(valueEl);

				let editing = false;

				function startEditing(event) {
					event.stopPropagation();
					if (editing) return;
					if (activeInlineEditor) activeInlineEditor.finish(false);
					editing = true;

					const current = normalizeSettingValue(settingKey, getCurrent());
					const rect = valueEl.getBoundingClientRect();
					const panel = valueEl.closest('.panel');
					const panelStyle = panel ? window.getComputedStyle(panel) : window.getComputedStyle(valueEl);
					const valueStyle = window.getComputedStyle(valueEl);
					const accent = panelStyle.getPropertyValue('--accent').trim() || '#2563eb';
					const secondary = panelStyle.getPropertyValue('--btn-secondary').trim() || '#e5e7eb';
					const textColor = panelStyle.color || '#18181b';
					const mutedColor = panelStyle.getPropertyValue('--muted').trim() || textColor;
					const fontFamily = panelStyle.fontFamily || 'system-ui, sans-serif';
					const fontSize = Math.max(12, parseFloat(valueStyle.fontSize) || 13);
					const digitWidth = Math.max(34, String(spec.max).length * 9 + 4);
					const unitWidth = Math.ceil(spec.unit.length * fontSize * 0.52);
					const editorWidth = Math.max(56, Math.min(112, digitWidth + unitWidth + 20));
					const editorHeight = Math.max(26, Math.ceil(rect.height + 6));
					const editorLeft = Math.max(4, Math.min(
						window.innerWidth - editorWidth - 4,
						rect.right - editorWidth
					));
					const editorTop = Math.max(4, Math.min(
						window.innerHeight - editorHeight - 4,
						rect.top + (rect.height - editorHeight) / 2
					));

					// O editor fica fora do Shadow DOM para que o YouTube não interprete
					// os dígitos como atalhos. Um invólucro isolado reproduz o tema do modal,
					// alinha o campo pela borda direita do valor e mantém a unidade visível.
					const editor = createEl('div', { role: 'group', 'aria-label': 'Editar valor' });
					editor.style.cssText = [
						'all:initial!important',
						'position:fixed!important',
						'top:' + Math.round(editorTop) + 'px!important',
						'left:' + Math.round(editorLeft) + 'px!important',
						'width:' + Math.round(editorWidth) + 'px!important',
						'height:' + Math.round(editorHeight) + 'px!important',
						'box-sizing:border-box!important',
						'display:flex!important',
						'align-items:center!important',
						'gap:3px!important',
						'padding:2px 6px!important',
						'margin:0!important',
						'background:' + secondary + '!important',
						'border:1px solid ' + accent + '!important',
						'border-radius:7px!important',
						'box-shadow:0 2px 10px rgba(0,0,0,.22)!important',
						'font-family:' + fontFamily + '!important',
						'font-size:' + fontSize + 'px!important',
						'font-weight:700!important',
						'line-height:1!important',
						'color:' + textColor + '!important',
						'z-index:2147483647!important',
						'pointer-events:auto!important'
					].join(';');

					const input = createEl('input', {
						type: 'text',
						inputmode: 'numeric',
						pattern: '[0-9]*',
						autocomplete: 'off',
						spellcheck: 'false',
						maxlength: String(String(spec.max).length),
						value: String(current),
						'aria-label': 'Digite um valor numérico'
					});
					input.style.cssText = [
						'all:initial!important',
						'display:block!important',
						'flex:1 1 auto!important',
						'min-width:0!important',
						'width:100%!important',
						'height:100%!important',
						'box-sizing:border-box!important',
						'padding:0!important',
						'margin:0!important',
						'border:0!important',
						'outline:none!important',
						'background:transparent!important',
						'font-family:' + fontFamily + '!important',
						'font-size:' + fontSize + 'px!important',
						'font-weight:700!important',
						'font-variant-numeric:tabular-nums!important',
						'line-height:1!important',
						'text-align:right!important',
						'color:' + textColor + '!important',
						'caret-color:' + accent + '!important',
						'user-select:text!important'
					].join(';');

					const unitEl = createEl('span', { textContent: spec.unit, 'aria-hidden': 'true' });
					unitEl.style.cssText = [
						'all:initial!important',
						'display:block!important',
						'flex:0 0 auto!important',
						'font-family:' + fontFamily + '!important',
						'font-size:' + fontSize + 'px!important',
						'font-weight:700!important',
						'line-height:1!important',
						'color:' + mutedColor + '!important',
						'white-space:pre!important'
					].join(';');

					editor.append(input, unitEl);
					valueEl.style.visibility = 'hidden';
					(document.body || document.documentElement).appendChild(editor);

					function finish(commit) {
						if (!editing) return;
						editing = false;
						if (activeInlineEditor?.input === input) activeInlineEditor = null;
						if (commit) {
							const digits = input.value.replace(/\D/g, '');
							if (digits.length) onCommit(normalizeSettingValue(settingKey, digits));
						}
						editor.remove();
						valueEl.style.visibility = '';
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
						event.stopPropagation();
					});
					input.addEventListener('blur', () => finish(true));
					activeInlineEditor = { input, finish, shadow };
					try {
						input.focus({ preventScroll: true });
					} catch {
						input.focus();
					}
					input.select();
				}

				valueEl.addEventListener('click', startEditing);

				return {
					setText(text) {
						valueEl.textContent = text;
					},
					getElement() {
						return valueEl;
					}
				};
			}

			// Fábrica única para sliders e seus respectivos valores editáveis.
			function createRangeSettingControl({ key, label, description, onChange }) {
				const spec = SETTING_SPECS[key];
				const labelEl = createEl('div', { className: 'label' }, [
					createEl('span', { textContent: label })
				]);
				const inputEl = createEl('input', {
					type: 'range',
					min: String(spec.min),
					max: String(spec.max),
					step: String(spec.step)
				});
				const display = makeEditableValue({
					labelContainer: labelEl,
					settingKey: key,
					getCurrent: () => inputEl.value,
					onCommit: value => {
						inputEl.value = String(value);
						refreshDisplay();
						onChange();
					}
				});

				function refreshDisplay() {
					display.setText(`${inputEl.value}${spec.unit}`);
				}

				inputEl.addEventListener('input', () => {
					refreshDisplay();
					onChange();
				});
				const children = [labelEl, inputEl];
				if (description) {
					children.push(createEl('div', { className: 'description', textContent: description }));
				}
				const groupEl = createEl('div', { className: 'group' }, children);

				return {
					groupEl,
					inputEl,
					getValue: () => normalizeSettingValue(key, inputEl.value),
					setValue(value) {
						inputEl.value = String(normalizeSettingValue(key, value));
						refreshDisplay();
					}
				};
			}

			const stepControl = createRangeSettingControl({
				key: 'volumeStep',
				label: 'Incremento por rolagem',
				description: 'Percentual de alteração a cada movimento do scroll.',
				onChange: updateDisplay
			});
			const enableDefaultInput = createEl('input', { type: 'checkbox' });
			const defaultVolumeControl = createRangeSettingControl({
				key: 'defaultVolume',
				label: 'Volume padrão',
				onChange: updateDisplay
			});
			const durationControl = createRangeSettingControl({
				key: 'overlayDuration',
				label: 'Duração do indicador',
				description: 'Tempo de exibição do percentual na tela.',
				onChange: updateDisplay
			});
			const fontSizeControl = createRangeSettingControl({
				key: 'overlayFontSize',
				label: 'Tamanho do indicador',
				description: 'Tamanho do valor de volume exibido na tela.',
				onChange: updateDisplay
			});
			const defaultGroup = defaultVolumeControl.groupEl;
			function updateDisplay() {
				defaultGroup.classList.toggle('hidden', !enableDefaultInput.checked);
			}

			function setValues(value) {
				stepControl.setValue(value.volumeStep);
				enableDefaultInput.checked = Boolean(value.enableDefaultVolume);
				defaultVolumeControl.setValue(value.defaultVolume);
				durationControl.setValue(value.overlayDuration);
				fontSizeControl.setValue(value.overlayFontSize);
				updateDisplay();
			}

			function onKeyDown(event) {
				if (event.key === 'Escape' && !activeInlineEditor) {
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
					volumeStep: stepControl.getValue(),
					enableDefaultVolume: enableDefaultInput.checked,
					defaultVolume: defaultVolumeControl.getValue(),
					overlayDuration: durationControl.getValue(),
					overlayFontSize: fontSizeControl.getValue()
				});
			}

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
				stepControl.groupEl,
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
				durationControl.groupEl,
				fontSizeControl.groupEl,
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
		const size = normalizeSettingValue('overlayFontSize', settings.overlayFontSize);
		const fontSize = size === DEFAULT_SETTINGS.overlayFontSize ? 'clamp(20px, 3vw, 36px)' : `${size}px`;
		if (overlayTypographyByElement.get(el) !== fontSize) {
			el.style.fontSize = fontSize;
			overlayTypographyByElement.set(el, fontSize);
		}
	}

	function createOverlayElement() {
		const el = createEl('div', {
			id: OVERLAY_ID,
			role: 'status',
			'aria-live': 'polite'
		});
		Object.assign(el.style, {
			position: 'absolute',
			top: 'clamp(12px, 2.5vw, 24px)',
			right: 'clamp(14px, 3vw, 32px)',
			display: 'flex',
			alignItems: 'center',
			gap: '10px',
			padding: '8px 14px',
			background: 'rgba(15, 15, 15, 0.78)',
			backdropFilter: 'blur(6px)',
			color: '#ffffff',
			fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
			fontWeight: '700',
			fontVariantNumeric: 'tabular-nums',
			lineHeight: '1.15',
			borderRadius: '10px',
			border: '1px solid rgba(255, 255, 255, 0.14)',
			boxShadow: '0 6px 24px rgba(0, 0, 0, 0.35)',
			zIndex: '999999',
			pointerEvents: 'none',
			opacity: '0',
			transform: 'translateY(-4px) scale(0.97)',
			transition: 'opacity 140ms ease, transform 140ms ease',
			visibility: 'hidden'
		});
		applyOverlayTypography(el);

		const icon = createEl('span', {
			className: 'yt-vol-icon',
			'aria-hidden': 'true'
		});
		const text = createEl('span', { className: 'yt-vol-text' });

		el.append(icon, text);
		overlayPartsByElement.set(el, { icon, text });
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
		let parts = overlayPartsByElement.get(element);
		if (!parts) {
			parts = {
				icon: element.querySelector('.yt-vol-icon'),
				text: element.querySelector('.yt-vol-text')
			};
			overlayPartsByElement.set(element, parts);
		}
		if (parts.icon) parts.icon.textContent = getVolumeIcon(volume, muted);
		if (parts.text) parts.text.textContent = `${volume}%`;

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

	// Mantém a preferência nativa do YouTube sincronizada com alterações feitas pelo scroll.
	// O YouTube armazena um envelope { data, creation, expiration } no localStorage e
	// uma variante de sessão em sessionStorage. Preservamos campos desconhecidos.
	function parseYouTubeVolumeEnvelope(raw) {
		if (!raw) return {};
		try {
			const parsed = JSON.parse(raw);
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
		} catch {
			return {};
		}
	}

	function parseYouTubeVolumeData(value) {
		if (typeof value === 'string') {
			try {
				const parsed = JSON.parse(value);
				return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
			} catch {
				return {};
			}
		}
		return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
	}

	function writeYouTubeVolumePreference(storage, volume, muted, storageType) {
		const now = Date.now();
		const envelope = parseYouTubeVolumeEnvelope(storage.getItem(YOUTUBE_VOLUME_STORAGE_KEY));
		const previousData = parseYouTubeVolumeData(envelope.data);
		const updatedData = {
			...previousData,
			volume,
			muted: Boolean(muted)
		};

		envelope.data = storageType === 'local' || typeof envelope.data === 'string'
			? JSON.stringify(updatedData)
			: updatedData;
		envelope.creation = now;
		if (storageType === 'local') {
			envelope.expiration = now + YOUTUBE_VOLUME_STORAGE_TTL_MS;
		}
		storage.setItem(YOUTUBE_VOLUME_STORAGE_KEY, JSON.stringify(envelope));
	}

	function persistYouTubeVolumePreference(volume, muted) {
		const safeVolume = Math.max(0, Math.min(100, Math.round(Number(volume))));
		if (!Number.isFinite(safeVolume)) return false;

		let saved = false;
		try {
			writeYouTubeVolumePreference(window.localStorage, safeVolume, muted, 'local');
			saved = true;
		} catch (error) {
			console.warn('[YouTube Volume Control] Não foi possível atualizar a preferência de volume no localStorage:', error);
		}
		try {
			writeYouTubeVolumePreference(window.sessionStorage, safeVolume, muted, 'session');
			saved = true;
		} catch (error) {
			console.warn('[YouTube Volume Control] Não foi possível atualizar a preferência de volume no sessionStorage:', error);
		}
		return saved;
	}

	// === MOUSE WHEEL CONTROL ===
	// Controla volume apenas quando a origem real do wheel está dentro do player;
	// no estado ACTIVE das thumbnails, preserva a rolagem nativa do YouTube.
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
			if (newVolume !== currentVolume) {
				let actualVolume = newVolume;
				try {
					const reportedVolume = player.getVolume();
					if (Number.isFinite(reportedVolume)) actualVolume = reportedVolume;
					if (typeof player.isMuted === 'function') isMuted = Boolean(player.isMuted());
				} catch {
					// Usa os valores calculados se o player deixar de responder após setVolume().
				}
				persistYouTubeVolumePreference(actualVolume, isMuted);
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

	// Reaplica o volume padrão somente enquanto a navegação/token continuam válidos;
	// interações manuais invalidam o token e cancelam a sequência de tentativas.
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
		invalidateCurrentPlayerCache();
		hideOverlay();
		resetFullscreenThumbsMode();
		cancelDefaultVolumeRetry();
		defaultVolumeToken++;
		lastDefaultVideoId = null;
	}

	function handleNavigationFinish() {
		invalidateCurrentPlayerCache();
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
