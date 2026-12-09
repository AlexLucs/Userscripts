// ==UserScript==
// @name         YouTube Volume Control on Scroll
// @namespace    https://github.com/AlexLucs/Userscripts
// @version      1.8.0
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
	const SCRIPT_VERSION = '1.8.0';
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
	const warnedVolumeStorageTypes = new Set();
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
	const overlayTimersByElement = new WeakMap();
	let cachedCurrentPlayer = null;
	let activeOverlay = null;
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
		if (spec.type === 'boolean') {
			if (value === true || value === 'true') return true;
			if (value === false || value === 'false') return false;
			return spec.defaultValue;
		}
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

	// Confirma que o cache ainda representa o player principal ou o player em tela cheia.
	// Estar conectado ao DOM e expor os métodos não basta: o YouTube pode manter
	// players auxiliares/miniplayer enquanto outro elemento passa a ser o principal.
	function isCurrentPlayerReference(player) {
		if (!isUsablePlayer(player)) return false;
		const fullscreenElement = document.fullscreenElement;
		const fullscreenPlayer = fullscreenElement instanceof Element
			? fullscreenElement.closest(PLAYER_SELECTOR)
			: null;
		if (fullscreenPlayer) return player === fullscreenPlayer;
		const classFullscreenPlayer = document.querySelector(`${PLAYER_SELECTOR}.ytp-fullscreen`);
		if (classFullscreenPlayer) return player === classFullscreenPlayer;
		const primaryPlayer = document.querySelector('#movie_player');
		if (isUsablePlayer(primaryPlayer)) return player === primaryPlayer;
		return true;
	}

	// O player é reutilizado entre sincronizações; eventos de navegação/tela cheia
	// invalidam o cache, e sua relevância é revalidada antes de cada reutilização.
	function getCurrentPlayer(forceRefresh = false) {
		if (!forceRefresh && isCurrentPlayerReference(cachedCurrentPlayer)) return cachedCurrentPlayer;

		let fallbackPlayer = null;
		let visiblePlayer = null;
		let visiblePlayingPlayer = null;
		let fullscreenPlayer = null;
		const primaryCandidate = document.querySelector('#movie_player');
		const primaryPlayer = isUsablePlayer(primaryCandidate) ? primaryCandidate : null;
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
		cachedCurrentPlayer = fullscreenPlayer || primaryPlayer || visiblePlayingPlayer || visiblePlayer || fallbackPlayer;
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
		const gridContext = btn.closest(THUMB_GRID_SELECTOR);
		if (!gridContext) return false;
		const text = (`${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ` +
			`${btn.getAttribute('data-title-no-tooltip') || ''} ${btn.textContent || ''} ${btn.className || ''}`).toLowerCase();
		const dismissLabel = /minimizar|minimize|fechar|close|ocultar|hide|recolher|collapse|remover|remove/.test(text);
		const dismissClass = /(?:^|[-_ ])(?:close|dismiss|collapse|minimize)(?:$|[-_ ])/i.test(String(btn.className || ''));
		const knownGridToggle = btn.matches('.ytp-fullscreen-grid-expand-button') &&
			btn.getAttribute('aria-expanded') === 'false';
		return dismissLabel || dismissClass || knownGridToggle;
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

		// Um ancestral genérico pode ocultar a grade ou mudar de estado por classe
		// sem possuir ele próprio um seletor específico do fullscreen-grid.
		if (record.attributeName === 'class' || record.attributeName === 'style' ||
			record.attributeName === 'aria-hidden' || record.attributeName === 'hidden') {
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

	function getEventTargetElement(event) {
		const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
		return path.find(node => node instanceof Element) || null;
	}

	function handleDocumentClick(event) {
		const target = getEventTargetElement(event);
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
			border: 0;
			background: transparent;
			font: inherit;
			font-weight: 700;
			font-variant-numeric: tabular-nums;
			color: var(--accent);
			cursor: pointer;
			padding: 2px 6px;
			border-radius: 6px;
			transition: background-color 140ms ease;
		}
		.value:focus-visible {
			outline: 2px solid var(--accent);
			outline-offset: 2px;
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
			function setImportantStyles(element, styles) {
				for (const [property, value] of Object.entries(styles)) {
					element.style.setProperty(property, String(value), 'important');
				}
			}
			setImportantStyles(host, {
				all: 'initial', position: 'fixed', inset: '0', display: 'block',
				width: '100vw', height: '100vh', margin: '0', padding: '0',
				border: '0', 'z-index': '2147483646', 'pointer-events': 'none'
			});
			const previousFocus = document.activeElement;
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

			function makeEditableValue({ labelContainer, settingKey, label, getCurrent, onCommit }) {
				const spec = SETTING_SPECS[settingKey];
				const valueEl = createEl('span', {
					className: 'value',
					role: 'button',
					tabindex: '0',
					'aria-label': `Editar ${label}`,
					title: 'Clique ou pressione Enter para digitar'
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
					const editor = createEl('div', { role: 'group', 'aria-label': `Editar ${label}` });
					setImportantStyles(editor, {
						all: 'initial', position: 'fixed', top: `${Math.round(editorTop)}px`,
						left: `${Math.round(editorLeft)}px`, width: `${Math.round(editorWidth)}px`,
						height: `${Math.round(editorHeight)}px`, 'box-sizing': 'border-box',
						display: 'flex', 'align-items': 'center', gap: '3px', padding: '2px 6px',
						margin: '0', background: secondary, border: `1px solid ${accent}`,
						'border-radius': '7px', 'box-shadow': '0 2px 10px rgba(0,0,0,.22)',
						'font-family': fontFamily, 'font-size': `${fontSize}px`, 'font-weight': '700',
						'line-height': '1', color: textColor, 'z-index': '2147483647',
						'pointer-events': 'auto'
					});

					const input = createEl('input', {
						type: 'text',
						inputmode: 'numeric',
						pattern: '[0-9]*',
						autocomplete: 'off',
						spellcheck: 'false',
						maxlength: String(String(spec.max).length),
						value: String(current),
						'aria-label': `Digite o valor de ${label}`
					});
					setImportantStyles(input, {
						all: 'initial', display: 'block', flex: '1 1 auto', 'min-width': '0',
						width: '100%', height: '100%', 'box-sizing': 'border-box', padding: '0',
						margin: '0', border: '0', outline: 'none', background: 'transparent',
						'font-family': fontFamily, 'font-size': `${fontSize}px`, 'font-weight': '700',
						'font-variant-numeric': 'tabular-nums', 'line-height': '1',
						'text-align': 'right', color: textColor, 'caret-color': accent,
						'user-select': 'text'
					});

					const unitEl = createEl('span', { textContent: spec.unit, 'aria-hidden': 'true' });
					setImportantStyles(unitEl, {
						all: 'initial', display: 'block', flex: '0 0 auto',
						'font-family': fontFamily, 'font-size': `${fontSize}px`,
						'font-weight': '700', 'line-height': '1', color: mutedColor,
						'white-space': 'pre'
					});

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
							focusElement(valueEl);
							return;
						}
						if (event.key === 'Escape') {
							event.preventDefault();
							event.stopPropagation();
							finish(false);
							focusElement(valueEl);
							return;
						}
						if (event.key !== 'Tab') event.stopPropagation();
					});
					input.addEventListener('blur', () => finish(true));
					activeInlineEditor = { input, finish, shadow, valueEl };
					try {
						input.focus({ preventScroll: true });
					} catch {
						input.focus();
					}
					input.select();
				}

				valueEl.addEventListener('click', startEditing);
				valueEl.addEventListener('keydown', event => {
					if (event.key === 'Enter' || event.key === ' ') {
						event.preventDefault();
						startEditing(event);
					}
				});

				return {
					setText(text) {
						valueEl.textContent = text;
					}
				};
			}

			// Fábrica única para sliders e seus respectivos valores editáveis.
			function createRangeSettingControl({ key, label, description }) {
				const spec = SETTING_SPECS[key];
				const inputId = `${SETTINGS_ID}-${key}`;
				const labelEl = createEl('div', { className: 'label' }, [
					createEl('label', { for: inputId, textContent: label })
				]);
				const inputEl = createEl('input', {
					id: inputId,
					type: 'range',
					min: String(spec.min),
					max: String(spec.max),
					step: String(spec.step)
				});
				const display = makeEditableValue({
					labelContainer: labelEl,
					settingKey: key,
					label,
					getCurrent: () => inputEl.value,
					onCommit: value => {
						inputEl.value = String(value);
						refreshDisplay();
					}
				});

				function refreshDisplay() {
					display.setText(`${inputEl.value}${spec.unit}`);
				}

				inputEl.addEventListener('input', refreshDisplay);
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
				description: 'Percentual de alteração a cada movimento do scroll.'
			});
			const enableDefaultInput = createEl('input', {
				id: `${SETTINGS_ID}-enable-default-volume`,
				type: 'checkbox',
				'aria-describedby': `${SETTINGS_ID}-enable-default-volume-description`
			});
			const defaultVolumeControl = createRangeSettingControl({
				key: 'defaultVolume',
				label: 'Volume padrão'
			});
			const durationControl = createRangeSettingControl({
				key: 'overlayDuration',
				label: 'Duração do indicador',
				description: 'Tempo de exibição do percentual na tela.'
			});
			const fontSizeControl = createRangeSettingControl({
				key: 'overlayFontSize',
				label: 'Tamanho do indicador',
				description: 'Tamanho do valor de volume exibido na tela.'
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

			function getFocusableElements() {
				return [...shadow.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex="0"]')]
					.filter(element => !element.closest('.hidden'));
			}

			function focusElement(element) {
				if (!element?.isConnected) return;
				try {
					element.focus({ preventScroll: true });
				} catch {
					element.focus();
				}
			}

			function onKeyDown(event) {
				if (event.key === 'Escape' && !activeInlineEditor) {
					event.preventDefault();
					closeSettings();
					return;
				}
				if (event.key !== 'Tab') return;

				const focusable = getFocusableElements();
				if (!focusable.length) return;
				const inlineEditor = activeInlineEditor?.shadow === shadow ? activeInlineEditor : null;
				if (inlineEditor && document.activeElement === inlineEditor.input) {
					const originIndex = focusable.indexOf(inlineEditor.valueEl);
					const baseIndex = originIndex >= 0 ? originIndex : 0;
					const nextIndex = (baseIndex + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length;
					event.preventDefault();
					inlineEditor.finish(true);
					focusElement(focusable[nextIndex]);
					return;
				}

				const currentIndex = focusable.indexOf(shadow.activeElement);
				if (event.shiftKey && currentIndex <= 0) {
					event.preventDefault();
					focusElement(focusable[focusable.length - 1]);
				} else if (!event.shiftKey && currentIndex === focusable.length - 1) {
					event.preventDefault();
					focusElement(focusable[0]);
				} else if (currentIndex < 0) {
					event.preventDefault();
					focusElement(event.shiftKey ? focusable[focusable.length - 1] : focusable[0]);
				}
			}

			function closeSettings() {
				document.removeEventListener('keydown', onKeyDown);
				document.removeEventListener(SETTINGS_CLOSE_EVENT, closeSettings);
				if (activeInlineEditor?.shadow === shadow) {
					activeInlineEditor.finish(false);
				}
				host.remove();
				if (previousFocus?.isConnected && typeof previousFocus.focus === 'function') {
					focusElement(previousFocus);
				}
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
							createEl('label', {
								for: `${SETTINGS_ID}-enable-default-volume`,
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
			focusElement(stepControl.inputEl);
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

	function getOverlayTimerState(element) {
		let state = overlayTimersByElement.get(element);
		if (!state) {
			state = { durationTimer: null, hideTimer: null, frame: null };
			overlayTimersByElement.set(element, state);
		}
		return state;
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

		const timers = getOverlayTimerState(element);
		clearTimeout(timers.durationTimer);
		clearTimeout(timers.hideTimer);
		if (timers.frame !== null) cancelAnimationFrame(timers.frame);
		timers.durationTimer = null;
		timers.hideTimer = null;

		element.style.visibility = 'visible';
		timers.frame = requestAnimationFrame(() => {
			timers.frame = null;
			if (!element.isConnected) return;
			element.style.opacity = '1';
			element.style.transform = 'translateY(0) scale(1)';
		});

		timers.durationTimer = setTimeout(() => {
			timers.durationTimer = null;
			if (!element.isConnected) return;
			element.style.opacity = '0';
			element.style.transform = 'translateY(-4px) scale(0.97)';
			timers.hideTimer = setTimeout(() => {
				if (element.isConnected) element.style.visibility = 'hidden';
				timers.hideTimer = null;
			}, 150);
		}, settings.overlayDuration);
	}

	function hideOverlay(element = null) {
		const targets = element ? [element] : document.querySelectorAll(`#${OVERLAY_ID}`);
		for (const target of targets) {
			const timers = getOverlayTimerState(target);
			clearTimeout(timers.durationTimer);
			clearTimeout(timers.hideTimer);
			if (timers.frame !== null) cancelAnimationFrame(timers.frame);
			timers.durationTimer = null;
			timers.hideTimer = null;
			timers.frame = null;
			if (target.isConnected) {
				target.style.opacity = '0';
				target.style.transform = 'translateY(-4px) scale(0.97)';
				target.style.visibility = 'hidden';
			}
		}
	}

	// Mantém a preferência nativa do YouTube sincronizada com alterações feitas pelo scroll.
	// O formato { data, creation, expiration } é interno do YouTube e pode mudar;
	// por isso, só atualizamos registros reconhecidos e preservamos campos desconhecidos.
	function isPlainRecord(value) {
		return Boolean(value && typeof value === 'object' && !Array.isArray(value));
	}

	function writeYouTubeVolumePreference(storage, volume, muted, storageType) {
		const now = Date.now();
		const raw = storage.getItem(YOUTUBE_VOLUME_STORAGE_KEY);
		let envelope = {};
		let previousData = {};
		let dataAsString = storageType === 'local';

		if (raw !== null) {
			let parsedEnvelope;
			try {
				parsedEnvelope = JSON.parse(raw);
			} catch {
				return false;
			}
			// Não substitui silenciosamente um formato desconhecido ou corrompido.
			if (!isPlainRecord(parsedEnvelope) || !Object.prototype.hasOwnProperty.call(parsedEnvelope, 'data')) {
				return false;
			}
			envelope = parsedEnvelope;
			if (typeof envelope.data === 'string') {
				try {
					previousData = JSON.parse(envelope.data);
				} catch {
					return false;
				}
				dataAsString = true;
			} else {
				previousData = envelope.data;
				dataAsString = false;
			}
			if (!isPlainRecord(previousData)) return false;
		}

		const updatedData = {
			...previousData,
			volume,
			muted: Boolean(muted)
		};
		envelope.data = dataAsString ? JSON.stringify(updatedData) : updatedData;
		envelope.creation = now;
		if (storageType === 'local') {
			envelope.expiration = now + YOUTUBE_VOLUME_STORAGE_TTL_MS;
		}
		storage.setItem(YOUTUBE_VOLUME_STORAGE_KEY, JSON.stringify(envelope));
		return true;
	}

	function persistYouTubeVolumePreference(volume, muted) {
		const numericVolume = Number(volume);
		if (!Number.isFinite(numericVolume)) return false;
		const safeVolume = Math.max(0, Math.min(100, Math.round(numericVolume)));
		let saved = false;

		for (const storageType of ['local', 'session']) {
			try {
				const storage = storageType === 'local' ? window.localStorage : window.sessionStorage;
				if (writeYouTubeVolumePreference(storage, safeVolume, muted, storageType)) {
					saved = true;
					warnedVolumeStorageTypes.delete(storageType);
				} else if (!warnedVolumeStorageTypes.has(storageType)) {
					warnedVolumeStorageTypes.add(storageType);
					console.warn(`[YouTube Volume Control] O formato de yt-player-volume no ${storageType}Storage não foi reconhecido; a preferência foi preservada sem alteração.`);
				}
			} catch (error) {
				if (!warnedVolumeStorageTypes.has(storageType)) {
					warnedVolumeStorageTypes.add(storageType);
					console.warn(`[YouTube Volume Control] Não foi possível atualizar yt-player-volume no ${storageType}Storage:`, error);
				}
			}
		}
		return saved;
	}

	// === MOUSE WHEEL CONTROL ===
	// Controla volume apenas quando a origem real do wheel está dentro do player;
	// no estado ACTIVE das thumbnails, preserva a rolagem nativa do YouTube.
	function handleWheel(event) {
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
		} catch (error) {
			console.warn('[YouTube Volume Control] Não foi possível ler o volume do player:', error);
			return;
		}
		if (!Number.isFinite(currentVolume)) return;

		const delta = event.deltaY < 0 ? settings.volumeStep : -settings.volumeStep;
		const newVolume = Math.max(0, Math.min(100, currentVolume + delta));
		// Nos limites de 0% e 100%, não consumimos o wheel: a rolagem da página
		// permanece disponível em vez de interceptar um evento sem alterar o volume.
		if (newVolume === currentVolume) return;

		try {
			player.setVolume(newVolume);
		} catch (error) {
			console.warn('[YouTube Volume Control] Não foi possível alterar o volume do player:', error);
			return;
		}

		let actualVolume = newVolume;
		try {
			const reportedVolume = player.getVolume();
			if (Number.isFinite(reportedVolume)) actualVolume = reportedVolume;
		} catch (error) {
			console.warn('[YouTube Volume Control] Não foi possível confirmar o volume aplicado; usando o valor solicitado:', error);
		}
		if (Math.abs(actualVolume - currentVolume) < 0.5) {
			console.warn('[YouTube Volume Control] O player não confirmou a alteração solicitada; o evento wheel não será consumido.');
			return;
		}

		// O player confirmou a alteração; somente agora o userscript assume o evento wheel.
		event.preventDefault();
		event.stopImmediatePropagation();
		defaultVolumeToken++;
		cancelDefaultVolumeRetry();
		lastDefaultVideoId = getVideoId();

		let isMuted = false;
		try {
			if (typeof player.isMuted === 'function') isMuted = Boolean(player.isMuted());
			if (actualVolume > 0 && isMuted && typeof player.unMute === 'function') {
				player.unMute();
				isMuted = false;
			}
		} catch (error) {
			console.warn('[YouTube Volume Control] Não foi possível atualizar o estado de mudo:', error);
		}

		persistYouTubeVolumePreference(actualVolume, isMuted);
		try {
			showOverlay(player, actualVolume, isMuted);
		} catch (error) {
			console.warn('[YouTube Volume Control] Não foi possível exibir o indicador de volume:', error);
		}
	}

	// === DEFAULT VIDEO VOLUME ===
	function cancelDefaultVolumeRetry() {
		if (defaultVolumeRetryTimer !== null) {
			clearTimeout(defaultVolumeRetryTimer);
			defaultVolumeRetryTimer = null;
		}
	}

	// Aplica o volume padrão apenas ao player em memória para cada vídeo. Esta opção
	// é temporária por design: não atualiza yt-player-volume, preservando a preferência
	// nativa do usuário para quando o recurso automático estiver desativado.
	// Interações manuais invalidam o token e cancelam a sequência de tentativas.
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
	window.addEventListener('wheel', handleWheel, {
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
