// ==UserScript==
// @name         YouTube Volume Control on Scroll
// @namespace    https://github.com/AlexLucs/Userscripts
// @version      1.9.6
// @description  Control YouTube volume using the mouse wheel over the video player.
// @author       AlexLucs
// @homepageURL  https://github.com/AlexLucs/Userscripts
// @supportURL   https://github.com/AlexLucs/Userscripts/issues
// @updateURL    https://raw.githubusercontent.com/AlexLucs/Userscripts/release/youtube-volume.user.js
// @downloadURL  https://raw.githubusercontent.com/AlexLucs/Userscripts/release/youtube-volume.user.js
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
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

	// === CONFIGURAÇÕES PADRÃO E CONSTANTES ===
	const SCRIPT_VERSION = '1.9.6';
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
	const LOG_PREFIX = '[YouTube Volume Control]';
	// Camadas visuais da interface. O modal usa Z_INDEX_SETTINGS no host; dentro do
	// shadow root um z-index não teria efeito sobre a página.
	const Z_INDEX_OVERLAY = '999999';
	const Z_INDEX_SETTINGS = '2147483646';
	const Z_INDEX_INLINE_EDITOR = '2147483647';

	// Interface própria.
	const OVERLAY_ATTRIBUTE = 'data-vm-youtube-volume-overlay';
	const OVERLAY_SELECTOR = `[${OVERLAY_ATTRIBUTE}]`;
	const OVERLAY_HIDDEN_TRANSFORM = 'translateY(-4px) scale(0.97)';
	const OVERLAY_VISIBLE_TRANSFORM = 'translateY(0) scale(1)';
	const OVERLAY_HIDE_TRANSITION_MS = 150;
	const SETTINGS_ID = 'vm-youtube-settings';
	const SETTINGS_EDITOR_ATTRIBUTE = 'data-vm-youtube-volume-editor';
	const SETTINGS_UI_SELECTOR = `#${SETTINGS_ID}, [${SETTINGS_EDITOR_ATTRIBUTE}]`;
	const SETTINGS_CLOSE_EVENT = 'vm-youtube-volume-close-settings';
	const SETTINGS_ISOLATED_POINTER_EVENTS = Object.freeze([
		'click', 'dblclick', 'auxclick', 'contextmenu', 'mousedown', 'mouseup',
		'pointerdown', 'pointerup', 'touchstart', 'touchend', 'wheel'
	]);

	// Player e preferências internas do YouTube.
	const PLAYER_SELECTOR = '.html5-video-player';
	const PRIMARY_PLAYER_SELECTOR = '#movie_player';
	// Player dos Shorts (rota /shorts/ID), separado do #movie_player.
	const SHORTS_PLAYER_SELECTOR = '#shorts-player';
	// Prévias tocadas ao passar o ponteiro sobre miniaturas (início, busca, canais).
	// Esses players nunca são controlados: a roda sobre eles continua rolando a página.
	const INLINE_PREVIEW_SELECTOR = 'ytd-video-preview, #inline-preview-player, #inline-player';
	// Formato de ID de vídeo do YouTube (11 caracteres de [A-Za-z0-9_-]).
	const VIDEO_ID_PATTERN = /^[\w-]{11}$/;
	// Rotas com o ID do vídeo no caminho. /watch?v=ID é tratado à parte (ID na query).
	// /clip/ID não entra: o ID do clipe não é o do vídeo; nele vale o ID informado pelo player.
	const VIDEO_PATH_PATTERNS = Object.freeze([
		/^\/live\/([\w-]{11})\/?$/,
		/^\/shorts\/([\w-]{11})\/?$/,
		/^\/embed\/([\w-]{11})\/?$/
	]);
	const SHORTS_PATH_PREFIX = '/shorts/';
	// Nos Shorts, ↑/↓ trocam de vídeo em vez de alterar o volume.
	const SHORTS_NAVIGATION_KEYS = Object.freeze(['arrowup', 'arrowdown']);
	const VOLUME_CONTROL_SELECTOR = '.ytp-volume-panel, .ytp-mute-button, .ytp-volume-slider, .ytp-volume-control';
	const VOLUME_SHORTCUT_KEYS = Object.freeze(['arrowup', 'arrowdown', 'm']);
	const YOUTUBE_VOLUME_STORAGE_KEY = 'yt-player-volume';
	const YOUTUBE_VOLUME_STORAGE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
	const VOLUME_WRITE_RESULT = Object.freeze({ WRITTEN: 'written', ABSENT: 'absent', UNRECOGNIZED: 'unrecognized' });
	const PERSIST_DEBOUNCE_MS = 300;
	// Diferença mínima para considerar que o player aplicou a alteração pedida.
	const VOLUME_CHANGE_EPSILON = 0.5;

	// Roda do mouse / touchpad.
	// Eventos com |deltaY| a partir deste valor (ou em linhas/páginas) equivalem a um "clique" da roda.
	const WHEEL_NOTCH_MIN_PIXELS = 30;
	// Deltas pequenos (touchpads, rodas de alta resolução) são acumulados até este total por passo.
	const WHEEL_PIXELS_PER_STEP = 60;
	const WHEEL_IDLE_RESET_MS = 200;

	// Volume padrão automático.
	const DEFAULT_VOLUME_MAX_ATTEMPTS = 30;
	const DEFAULT_VOLUME_RETRY_MS = 250;
	const DEFAULT_VOLUME_TOLERANCE = 1;

	// Grade de thumbnails ("Mais vídeos") em tela cheia.
	const THUMB_CARD_SELECTOR = '.ytp-modern-videowall-still, .ytp-videowall-still';
	const THUMB_GRID_SELECTOR = '.ytp-fullscreen-grid, .ytp-fullscreen-grid-main-content, .ytp-fullscreen-grid-stills, .ytp-fullscreen-grid-stills-container, [class*="fullscreen-grid"]';
	const THUMB_RELEVANT_SELECTOR = `${THUMB_CARD_SELECTOR}, ${THUMB_GRID_SELECTOR}, .ytp-more-videos`;
	const MORE_VIDEOS_BUTTON_SELECTOR = '.ytp-fullscreen-grid-expand-button';
	// Estado nativo da grade exposto pelo player em tela cheia (confirmado no DOM real em 2026-12-09):
	// aberta → ytp-fullscreen-grid-active; fechada (primeira fileira aparecendo) → ytp-fullscreen-grid-peeking.
	const GRID_OPEN_CLASS = 'ytp-fullscreen-grid-active';
	const GRID_CLOSED_CLASS = 'ytp-fullscreen-grid-peeking';
	const DISMISS_CLASS_PATTERN = /(?:^|[-_ ])(?:close|dismiss|collapse|minimize)(?:$|[-_ ])/i;
	const THUMBS_OPEN_TIMEOUT_MS = 5000;
	const THUMBS_EXIT_CHECK_DELAY_MS = 160;
	const THUMBS_STATE = Object.freeze({ VOLUME: 'volume', OPENING: 'opening', ACTIVE: 'active' });

	let settings = loadSettings();
	const overlaysByPlayer = new WeakMap();
	const overlayPartsByElement = new WeakMap();
	const overlayTypographyByElement = new WeakMap();
	const overlayTimersByElement = new WeakMap();
	const warnedVolumeStorageTypes = new Set();
	let cachedCurrentPlayer = null;
	let lastDefaultVideoId = null;
	let defaultVolumeToken = 0;
	let defaultVolumeRetryTimer = null;
	let pendingVolumePreference = null;
	let persistVolumeTimer = null;
	let wheelAccumulatedPixels = 0;
	let wheelLastEventAt = 0;
	let fullscreenThumbsState = THUMBS_STATE.VOLUME;
	let fullscreenThumbsObserver = null;
	let fullscreenThumbsObservedPlayer = null;
	let fullscreenThumbsActivatedAt = 0;
	let fullscreenThumbsSyncTimer = null;
	let fullscreenThumbsSyncFrame = null;
	let fullscreenThumbsOpeningTimer = null;
	let activeInlineEditor = null;

	// === ARMAZENAMENTO DAS CONFIGURAÇÕES ===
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

	// A tipografia dos indicadores é reaplicada por getOverlay() na próxima exibição.
	function saveSettings(newSettings) {
		const sanitized = normalizeSettings(newSettings);
		try {
			GM_setValue(STORAGE_KEY, sanitized);
			settings = sanitized;
			return true;
		} catch (error) {
			console.error(`${LOG_PREFIX} Falha ao salvar configurações:`, error);
			return false;
		}
	}

	// === SELEÇÃO DO PLAYER ===
	function isInlinePreviewPlayer(player) {
		return Boolean(player && typeof player.closest === 'function' && player.closest(INLINE_PREVIEW_SELECTOR));
	}

	function isUsablePlayer(player) {
		return Boolean(player && player.isConnected &&
			typeof player.getVolume === 'function' && typeof player.setVolume === 'function' &&
			!isInlinePreviewPlayer(player));
	}

	function isShortsPage() {
		return location.pathname.startsWith(SHORTS_PATH_PREFIX);
	}

	function isPlayerFullscreen(player) {
		if (!player || !player.isConnected) return false;
		const fullscreenElement = document.fullscreenElement;
		return player.classList.contains('ytp-fullscreen') ||
			Boolean(fullscreenElement && (fullscreenElement === player || player.contains(fullscreenElement)));
	}

	// Localiza o player em tela cheia pela API de fullscreen ou pela classe aplicada pelo YouTube.
	function findFullscreenPlayer() {
		const fullscreenElement = document.fullscreenElement;
		const candidate = (fullscreenElement instanceof Element ? fullscreenElement.closest(PLAYER_SELECTOR) : null) ||
			document.querySelector(`${PLAYER_SELECTOR}.ytp-fullscreen`);
		return isUsablePlayer(candidate) ? candidate : null;
	}

	// Nos Shorts o player principal é o #shorts-player; um #movie_player oculto de uma
	// página visitada antes não deve recebê-lo.
	function findPrimaryPlayer() {
		const candidate = document.querySelector(isShortsPage() ? SHORTS_PLAYER_SELECTOR : PRIMARY_PLAYER_SELECTOR);
		return isUsablePlayer(candidate) ? candidate : null;
	}

	function invalidateCurrentPlayerCache() {
		cachedCurrentPlayer = null;
	}

	// Confirma que o cache ainda representa o player em tela cheia ou o principal.
	// Estar conectado ao DOM e expor os métodos não basta: o YouTube pode manter
	// players auxiliares/miniplayer enquanto outro elemento passa a ser o principal.
	function isCurrentPlayerReference(player) {
		if (!isUsablePlayer(player)) return false;
		const fullscreenPlayer = findFullscreenPlayer();
		if (fullscreenPlayer) return player === fullscreenPlayer;
		const primaryPlayer = findPrimaryPlayer();
		if (primaryPlayer) return player === primaryPlayer;
		return true;
	}

	// Prioridade: tela cheia > #movie_player > visível tocando > visível > qualquer player utilizável.
	// O cache é invalidado por eventos de navegação/tela cheia e revalidado antes de cada reutilização.
	function getCurrentPlayer(forceRefresh = false) {
		if (!forceRefresh && isCurrentPlayerReference(cachedCurrentPlayer)) return cachedCurrentPlayer;

		const preferredPlayer = findFullscreenPlayer() || findPrimaryPlayer();
		if (preferredPlayer) {
			cachedCurrentPlayer = preferredPlayer;
			return cachedCurrentPlayer;
		}

		let fallbackPlayer = null;
		let visiblePlayer = null;
		let visiblePlayingPlayer = null;
		for (const player of document.querySelectorAll(PLAYER_SELECTOR)) {
			if (!isUsablePlayer(player)) continue;
			fallbackPlayer ||= player;
			const rect = player.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) continue;
			visiblePlayer ||= player;
			const video = player.querySelector('video');
			if (!visiblePlayingPlayer && video && video.readyState > 0 && !video.paused) {
				visiblePlayingPlayer = player;
			}
		}
		cachedCurrentPlayer = visiblePlayingPlayer || visiblePlayer || fallbackPlayer;
		return cachedCurrentPlayer;
	}

	function getEventPath(event) {
		return typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
	}

	function getEventTargetElement(event) {
		return getEventPath(event).find(node => node instanceof Element) || null;
	}

	function getPlayer(target) {
		if (!(target instanceof Element)) return null;
		const player = target.closest(PLAYER_SELECTOR);
		return isUsablePlayer(player) ? player : null;
	}

	// Resolve o player pela origem real do evento; não captura scroll da página fora do vídeo.
	function getPlayerFromEvent(event) {
		for (const node of getEventPath(event)) {
			const player = getPlayer(node);
			if (player) return player;
		}
		return null;
	}

	function isFromSettingsUi(event) {
		const target = getEventTargetElement(event);
		return Boolean(target && target.closest(SETTINGS_UI_SELECTOR));
	}

	// === GRADE DE THUMBNAILS EM TELA CHEIA ("MAIS VÍDEOS") ===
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
		// Sem cartões no DOM não há grade visível. Classes como ytp-grid-scrolling/scrollable
		// não servem de sinal: elas aparecem também com a grade fechada.
		return false;
	}

	// Lê o estado nativo da grade pelas classes do player, independente do idioma da interface:
	// true = aberta, false = fechada, null = o player não expõe essas classes (outra interface),
	// caso em que vale a detecção de reserva (botão de expansão e tecla V).
	function readNativeGridOpen(player) {
		if (!player?.classList) return null;
		if (player.classList.contains(GRID_OPEN_CLASS)) return true;
		if (player.classList.contains(GRID_CLOSED_CLASS)) return false;
		return null;
	}

	// Detecção de reserva: somente o botão de expansão, identificado pela classe.
	// Rótulos e textos visíveis não são usados para funcionar em qualquer idioma
	// (e porque o texto pode conter títulos de vídeos).
	function getMoreVideosButton(el) {
		if (!(el instanceof Element)) return null;
		const btn = el.closest(MORE_VIDEOS_BUTTON_SELECTOR);
		return btn && !btn.closest(THUMB_CARD_SELECTOR) ? btn : null;
	}

	// Detecção de reserva: botão de fechar/minimizar dentro da grade, identificado só pela classe,
	// com limite de palavra para evitar coincidências parciais.
	function isDismissThumbsButton(el) {
		if (!(el instanceof Element)) return false;
		const btn = el.closest('button, [role="button"]');
		if (!btn || !btn.closest(THUMB_GRID_SELECTOR) || btn.closest(THUMB_CARD_SELECTOR)) return false;
		return DISMISS_CLASS_PATTERN.test(btn.getAttribute('class') || '');
	}

	function isThumbsOpeningTimedOut(now = Date.now()) {
		return Boolean(fullscreenThumbsActivatedAt) && now - fullscreenThumbsActivatedAt > THUMBS_OPEN_TIMEOUT_MS;
	}

	function cancelThumbsOpeningTimeout() {
		if (fullscreenThumbsOpeningTimer !== null) {
			clearTimeout(fullscreenThumbsOpeningTimer);
			fullscreenThumbsOpeningTimer = null;
		}
	}

	// Garante o encerramento do estado OPENING mesmo sem novos eventos de scroll/mutação.
	function scheduleThumbsOpeningTimeout() {
		cancelThumbsOpeningTimeout();
		fullscreenThumbsOpeningTimer = setTimeout(() => {
			fullscreenThumbsOpeningTimer = null;
			if (fullscreenThumbsState === THUMBS_STATE.OPENING) syncFullscreenThumbsState();
		}, THUMBS_OPEN_TIMEOUT_MS + THUMBS_EXIT_CHECK_DELAY_MS);
	}

	function markFullscreenThumbsActive() {
		fullscreenThumbsState = THUMBS_STATE.ACTIVE;
		fullscreenThumbsActivatedAt = 0;
		cancelThumbsOpeningTimeout();
	}

	function resetFullscreenThumbsMode() {
		fullscreenThumbsState = THUMBS_STATE.VOLUME;
		fullscreenThumbsActivatedAt = 0;
		cancelThumbsOpeningTimeout();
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

	// Executa o callback no próximo quadro, depois de o YouTube atualizar o DOM,
	// somente se o player atual continuar em tela cheia.
	function withFullscreenPlayerNextFrame(callback) {
		requestAnimationFrame(() => {
			const currentPlayer = getCurrentPlayer(true);
			if (!isPlayerFullscreen(currentPlayer)) {
				resetFullscreenThumbsMode();
				return;
			}
			callback(currentPlayer);
		});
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
			markFullscreenThumbsActive();
		} else if (fullscreenThumbsState === THUMBS_STATE.ACTIVE || isThumbsOpeningTimedOut()) {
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
		if (record.attributeName === 'class' || record.attributeName === 'aria-hidden' ||
			record.attributeName === 'hidden') {
			return Boolean(target.querySelector(THUMB_CARD_SELECTOR));
		}
		return false;
	}

	// 'style' fica de fora do filtro: a barra de progresso altera estilos a cada quadro.
	// Ocultações por estilo são detectadas pelos eventos de clique/scroll e pela checagem periódica.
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
			attributeFilter: ['class', 'aria-hidden', 'hidden']
		});
	}

	function activateFullscreenThumbsMode(player) {
		if (!isPlayerFullscreen(player)) return;
		fullscreenThumbsState = THUMBS_STATE.OPENING;
		fullscreenThumbsActivatedAt = Date.now();
		scheduleThumbsOpeningTimeout();
		observeFullscreenThumbs(player);
		withFullscreenPlayerNextFrame(currentPlayer => {
			if (fullscreenThumbsState === THUMBS_STATE.VOLUME) return;
			if (hasAnyVisibleThumbsShelf(currentPlayer)) {
				markFullscreenThumbsActive();
				observeFullscreenThumbs(currentPlayer);
			}
		});
	}

	function handleFullscreenChange() {
		invalidateCurrentPlayerCache();
		resetWheelAccumulator();
		const player = getCurrentPlayer(true);
		if (!isPlayerFullscreen(player)) {
			resetFullscreenThumbsMode();
		} else if (fullscreenThumbsState !== THUMBS_STATE.VOLUME) {
			observeFullscreenThumbs(player);
			syncFullscreenThumbsState();
		}
	}

	// Detecção de reserva por clique, usada só quando o player não expõe o estado nativo da grade.
	// O fechamento explícito é avaliado antes da alternância.
	function handleDocumentClick(event) {
		const target = getEventTargetElement(event);
		if (!(target instanceof Element) || isFromSettingsUi(event)) return;
		const player = getPlayerFromEvent(event) || getCurrentPlayer(true);
		if (!isPlayerFullscreen(player)) return;
		if (readNativeGridOpen(player) !== null) return;

		if (isDismissThumbsButton(target)) {
			if (fullscreenThumbsState !== THUMBS_STATE.VOLUME) resetFullscreenThumbsMode();
			return;
		}

		const toggleButton = getMoreVideosButton(target);
		if (toggleButton) {
			// O botão não expõe aria-expanded: o clique simplesmente alterna o modo.
			if (fullscreenThumbsState !== THUMBS_STATE.VOLUME) resetFullscreenThumbsMode();
			else activateFullscreenThumbsMode(player);
			return;
		}

		if (fullscreenThumbsState === THUMBS_STATE.ACTIVE) {
			withFullscreenPlayerNextFrame(currentPlayer => {
				if (!hasAnyVisibleThumbsShelf(currentPlayer)) resetFullscreenThumbsMode();
			});
		}
	}

	function handleFullscreenThumbsShortcut(event) {
		if (isFromSettingsUi(event)) return;
		if (event.key === 'Escape' && fullscreenThumbsState !== THUMBS_STATE.VOLUME) {
			resetFullscreenThumbsMode();
			return;
		}
		if (event.key?.toLowerCase() !== 'v' || event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
		const target = event.target;
		if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
		const player = getCurrentPlayer(true);
		if (!isPlayerFullscreen(player)) return;
		// Com o estado nativo disponível, o próprio YouTube trata a tecla V e o userscript só lê as classes.
		if (readNativeGridOpen(player) !== null) return;
		if (fullscreenThumbsState !== THUMBS_STATE.VOLUME) resetFullscreenThumbsMode();
		else activateFullscreenThumbsMode(player);
	}

	function handleWindowScroll() {
		scheduleFullscreenThumbsSync(THUMBS_EXIT_CHECK_DELAY_MS);
	}

	// Decide se o evento wheel pertence à navegação nativa das thumbnails.
	// Fonte principal: classes do player (independentes do idioma), lidas a cada evento,
	// de modo que abrir/fechar por botão, tecla V, rolagem ou Esc é sempre refletido.
	// Reserva (player sem essas classes): máquina de estados ativada pelo botão ou pela tecla V.
	// Efeito colateral intencional: encerra o modo de reserva quando o player saiu da tela cheia,
	// quando o estado nativo passa a existir ou quando a grade não abriu dentro do tempo limite.
	function resolveThumbsWheelMode(player) {
		if (!isPlayerFullscreen(player)) {
			resetFullscreenThumbsMode();
			return false;
		}
		const nativeOpen = readNativeGridOpen(player);
		if (nativeOpen !== null) {
			if (fullscreenThumbsState !== THUMBS_STATE.VOLUME) resetFullscreenThumbsMode();
			return nativeOpen;
		}
		if (fullscreenThumbsState === THUMBS_STATE.VOLUME) return false;

		// No estado ACTIVE, a observação e o scroll mantêm a visibilidade sincronizada;
		// não é necessário recalcular estilos e retângulos em cada evento wheel.
		if (fullscreenThumbsState !== THUMBS_STATE.ACTIVE) {
			if (hasAnyVisibleThumbsShelf(player)) {
				markFullscreenThumbsActive();
			} else if (isThumbsOpeningTimedOut()) {
				resetFullscreenThumbsMode();
				return false;
			}
		}
		scheduleFullscreenThumbsSync(THUMBS_EXIT_CHECK_DELAY_MS);
		return true;
	}

	// === UTILITÁRIOS DE DOM (COMPATÍVEIS COM TRUSTED TYPES) ===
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

	// Aplica estilos com prioridade, sem concatenar cssText.
	function setImportantStyles(element, styles) {
		for (const [property, value] of Object.entries(styles)) {
			element.style.setProperty(property, String(value), 'important');
		}
	}

	function stopEventPropagation(event) {
		event.stopPropagation();
	}

	function focusElement(element) {
		if (!element?.isConnected || typeof element.focus !== 'function') return;
		try {
			element.focus({ preventScroll: true });
		} catch {
			element.focus();
		}
	}

	// Em tela cheia, somente descendentes do elemento em fullscreen ficam visíveis.
	function getSettingsMountRoot() {
		return document.fullscreenElement || document.body || document.documentElement;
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

	// === INTERFACE DE CONFIGURAÇÕES ===
	function applySettingsStylesheet(shadow) {
		if (typeof CSSStyleSheet !== 'undefined' && 'adoptedStyleSheets' in shadow) {
			try {
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(SETTINGS_CSS);
				shadow.adoptedStyleSheets = [sheet];
				return;
			} catch {
				// Recorre a um <style> comum abaixo.
			}
		}
		shadow.appendChild(createEl('style', { textContent: SETTINGS_CSS }));
	}

	// Editor numérico flutuante. Fica fora do Shadow DOM para que o YouTube não interprete
	// os dígitos como atalhos; um invólucro isolado reproduz o tema do modal, alinha o campo
	// pela borda direita do valor e mantém a unidade visível.
	function openInlineNumberEditor({ shadow, valueEl, settingKey, label, getCurrent, onCommit, mountRoot, onClose }) {
		const spec = SETTING_SPECS[settingKey];
		const current = normalizeSettingValue(settingKey, getCurrent());
		const rect = valueEl.getBoundingClientRect();
		const panel = valueEl.closest('.panel');
		const panelStyle = window.getComputedStyle(panel || valueEl);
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
		const editorLeft = Math.max(4, Math.min(window.innerWidth - editorWidth - 4, rect.right - editorWidth));
		const editorTop = Math.max(4, Math.min(
			window.innerHeight - editorHeight - 4,
			rect.top + (rect.height - editorHeight) / 2
		));

		const editor = createEl('div', {
			role: 'group',
			'aria-label': `Editar ${label}`,
			[SETTINGS_EDITOR_ATTRIBUTE]: '1'
		});
		setImportantStyles(editor, {
			all: 'initial', position: 'fixed', top: `${Math.round(editorTop)}px`,
			left: `${Math.round(editorLeft)}px`, width: `${Math.round(editorWidth)}px`,
			height: `${Math.round(editorHeight)}px`, 'box-sizing': 'border-box',
			display: 'flex', 'align-items': 'center', gap: '3px', padding: '2px 6px',
			margin: '0', background: secondary, border: `1px solid ${accent}`,
			'border-radius': '7px', 'box-shadow': '0 2px 10px rgba(0,0,0,.22)',
			'font-family': fontFamily, 'font-size': `${fontSize}px`, 'font-weight': '700',
			'line-height': '1', color: textColor, 'z-index': Z_INDEX_INLINE_EDITOR,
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
		for (const type of SETTINGS_ISOLATED_POINTER_EVENTS) editor.addEventListener(type, stopEventPropagation);
		valueEl.style.visibility = 'hidden';
		mountRoot.appendChild(editor);

		let open = true;
		// A posição é fixa; ao redimensionar a janela o editor é confirmado e fechado.
		const onResize = () => finish(true);

		function finish(commit) {
			if (!open) return;
			open = false;
			window.removeEventListener('resize', onResize);
			if (activeInlineEditor?.input === input) activeInlineEditor = null;
			if (commit) {
				const digits = input.value.replace(/\D/g, '');
				if (digits.length) onCommit(normalizeSettingValue(settingKey, digits));
			}
			editor.remove();
			valueEl.style.visibility = '';
			onClose();
		}

		input.addEventListener('input', () => {
			const digits = input.value.replace(/\D/g, '');
			if (input.value !== digits) input.value = digits;
		});
		input.addEventListener('keydown', event => {
			if (event.key === 'Enter' || event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				finish(event.key === 'Enter');
				focusElement(valueEl);
				return;
			}
			if (event.key !== 'Tab') event.stopPropagation();
		});
		input.addEventListener('blur', () => finish(true));
		window.addEventListener('resize', onResize);
		activeInlineEditor = { input, finish, shadow, valueEl };
		focusElement(input);
		input.select();
	}

	// Valor clicável ao lado do rótulo; abre o editor numérico por clique, Enter ou Espaço.
	function createEditableValue({ shadow, labelContainer, settingKey, label, getCurrent, onCommit, getMountRoot }) {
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
			openInlineNumberEditor({
				shadow, valueEl, settingKey, label, getCurrent, onCommit,
				mountRoot: getMountRoot(),
				onClose: () => { editing = false; }
			});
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
	function createRangeSettingControl({ shadow, key, label, description, getMountRoot }) {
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
		const display = createEditableValue({
			shadow,
			labelContainer: labelEl,
			settingKey: key,
			label,
			getMountRoot,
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

	function getFocusableElements(shadow) {
		return [...shadow.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex="0"]')]
			.filter(element => !element.closest('.hidden'));
	}

	// Mantém o Tab dentro do modal, inclusive quando o foco está no editor numérico externo.
	function handleSettingsTab(event, shadow) {
		const focusable = getFocusableElements(shadow);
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
		if (currentIndex < 0) {
			event.preventDefault();
			focusElement(event.shiftKey ? focusable[focusable.length - 1] : focusable[0]);
		} else if (event.shiftKey && currentIndex === 0) {
			event.preventDefault();
			focusElement(focusable[focusable.length - 1]);
		} else if (!event.shiftKey && currentIndex === focusable.length - 1) {
			event.preventDefault();
			focusElement(focusable[0]);
		}
	}

	function openSettings() {
		try {
			// Fecha montagens anteriores (inclusive de outra instância do userscript) e recria uma única janela.
			document.dispatchEvent(new Event(SETTINGS_CLOSE_EVENT));
			document.querySelectorAll(`#${SETTINGS_ID}`).forEach(existing => existing.remove());

			const mountRoot = getSettingsMountRoot();
			if (!mountRoot) return;

			const host = createEl('div', { id: SETTINGS_ID });
			setImportantStyles(host, {
				all: 'initial', position: 'fixed', inset: '0', display: 'block',
				width: '100vw', height: '100vh', margin: '0', padding: '0',
				border: '0', 'z-index': Z_INDEX_SETTINGS, 'pointer-events': 'none'
			});
			const previousFocus = document.activeElement;
			mountRoot.appendChild(host);

			const shadow = host.attachShadow({ mode: 'closed' });
			applySettingsStylesheet(shadow);
			// O editor numérico é anexado ao mesmo contêiner do modal (necessário em tela cheia).
			const getMountRoot = () => host.parentNode || getSettingsMountRoot();

			const statusEl = createEl('div', {
				className: 'status',
				role: 'status',
				'aria-live': 'polite'
			});
			const setStatus = (message = '') => {
				statusEl.textContent = message;
			};

			const stepControl = createRangeSettingControl({
				shadow, getMountRoot,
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
				shadow, getMountRoot,
				key: 'defaultVolume',
				label: 'Volume padrão'
			});
			const durationControl = createRangeSettingControl({
				shadow, getMountRoot,
				key: 'overlayDuration',
				label: 'Duração do indicador',
				description: 'Tempo de exibição do percentual na tela.'
			});
			const fontSizeControl = createRangeSettingControl({
				shadow, getMountRoot,
				key: 'overlayFontSize',
				label: 'Tamanho do indicador',
				description: 'Tamanho do valor de volume exibido na tela.'
			});
			const defaultGroup = defaultVolumeControl.groupEl;
			const updateDefaultGroupVisibility = () => {
				defaultGroup.classList.toggle('hidden', !enableDefaultInput.checked);
			};

			function setValues(value) {
				stepControl.setValue(value.volumeStep);
				enableDefaultInput.checked = Boolean(value.enableDefaultVolume);
				defaultVolumeControl.setValue(value.defaultVolume);
				durationControl.setValue(value.overlayDuration);
				fontSizeControl.setValue(value.overlayFontSize);
				updateDefaultGroupVisibility();
			}

			function onKeyDown(event) {
				if (event.key === 'Escape' && !activeInlineEditor) {
					event.preventDefault();
					closeSettings();
					return;
				}
				if (event.key === 'Tab') handleSettingsTab(event, shadow);
			}

			// Eventos de teclado originados no modal não chegam aos atalhos do YouTube:
			// com o shadow root fechado, o alvo aparente seria o host, não um campo editável.
			function onHostKeyEvent(event) {
				if (event.type === 'keydown') onKeyDown(event);
				event.stopPropagation();
			}

			function closeSettings() {
				document.removeEventListener('keydown', onKeyDown);
				document.removeEventListener(SETTINGS_CLOSE_EVENT, closeSettings);
				if (activeInlineEditor?.shadow === shadow) {
					activeInlineEditor.finish(false);
				}
				host.remove();
				if (previousFocus?.isConnected) focusElement(previousFocus);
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

			enableDefaultInput.addEventListener('change', updateDefaultGroupVisibility);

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
								id: `${SETTINGS_ID}-enable-default-volume-description`,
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
					if (event.target === backdrop) closeSettings();
				}
			}, [panel]);

			setValues(settings);
			shadow.appendChild(backdrop);
			for (const type of ['keydown', 'keyup', 'keypress']) {
				host.addEventListener(type, onHostKeyEvent);
			}
			// O modal pode ser montado dentro do elemento em tela cheia: cliques, ponteiro e roda
			// não devem chegar aos handlers do YouTube (pausar, mostrar controles etc.).
			for (const type of SETTINGS_ISOLATED_POINTER_EVENTS) {
				host.addEventListener(type, stopEventPropagation);
			}
			// Continua necessário para Esc/Tab com o foco no editor numérico (fora do host).
			document.addEventListener('keydown', onKeyDown);
			document.addEventListener(SETTINGS_CLOSE_EVENT, closeSettings);
			focusElement(stepControl.inputEl);
		} catch (error) {
			console.error(`${LOG_PREFIX} Falha ao abrir configurações:`, error);
		}
	}

	GM_registerMenuCommand('Configurações do controle de volume', openSettings);

	// === INTERAÇÃO MANUAL DE VOLUME ===
	// ID do vídeo pelo endereço: /watch?v=ID e as rotas de VIDEO_PATH_PATTERNS.
	function getVideoIdFromUrl(loc = location) {
		const pathname = String(loc?.pathname || '');
		if (pathname === '/watch') {
			const id = new URLSearchParams(loc.search || '').get('v');
			return id && VIDEO_ID_PATTERN.test(id) ? id : null;
		}
		for (const pattern of VIDEO_PATH_PATTERNS) {
			const match = pattern.exec(pathname);
			if (match) return match[1];
		}
		return null;
	}

	// ID do vídeo carregado no player (API interna getVideoData). Cobre rotas sem ID no
	// endereço: miniplayer, /clip/, trailer do canal. null se indisponível ou inválido.
	function getPlayerVideoId(player) {
		try {
			if (!player || typeof player.getVideoData !== 'function') return null;
			const id = player.getVideoData()?.video_id;
			return typeof id === 'string' && VIDEO_ID_PATTERN.test(id) ? id : null;
		} catch {
			return null;
		}
	}

	// O endereço tem prioridade: em /watch e /shorts ele identifica o vídeo da página
	// mesmo que um player oculto ainda guarde o vídeo anterior.
	function getVideoId(player = getCurrentPlayer()) {
		return getVideoIdFromUrl() || getPlayerVideoId(player);
	}

	// Uma interação manual invalida qualquer tentativa automática ainda pendente.
	function markManualVolumeInteraction(videoId = getVideoId()) {
		defaultVolumeToken++;
		cancelDefaultVolumeRetry();
		if (videoId) lastDefaultVideoId = videoId;
	}

	function handleUserVolumeInteraction(event) {
		const target = event.target;
		if (!(target instanceof Element) || isFromSettingsUi(event)) return;
		const volumeControl = Boolean(target.closest(VOLUME_CONTROL_SELECTOR));
		let volumeShortcut = false;
		if (event.type === 'keydown' && VOLUME_SHORTCUT_KEYS.includes(String(event.key || '').toLowerCase())) {
			const insidePlayer = Boolean(target.closest(PLAYER_SELECTOR));
			// Os atalhos globais do YouTube também funcionam com o foco no documento.
			const globalTarget = target === document.body || target === document.documentElement;
			const shortsNavigation = isShortsPage() && SHORTS_NAVIGATION_KEYS.includes(String(event.key).toLowerCase());
			volumeShortcut = !shortsNavigation && (insidePlayer || (globalTarget && Boolean(getVideoId())));
		}
		if (volumeControl || volumeShortcut) markManualVolumeInteraction();
	}

	// Retorna true/false quando o player informa o estado e null quando ele é desconhecido
	// (método ausente, exceção ou valor não booleano). Desconhecido nunca vira "não mudo".
	function readPlayerMuted(player) {
		try {
			if (typeof player.isMuted !== 'function') return null;
			const muted = player.isMuted();
			return typeof muted === 'boolean' ? muted : null;
		} catch {
			return null;
		}
	}

	// === INDICADOR DE VOLUME ===
	// muted: true/false confirmados ou null (desconhecido). Sem saber o estado de mudo,
	// o ícone segue apenas a faixa de volume, que é a informação confirmada exibida ao lado.
	function getVolumeIcon(volume, muted) {
		if (muted === true || volume === 0) return '🔇';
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

	function setOverlayVisualState(el, visible) {
		el.style.opacity = visible ? '1' : '0';
		el.style.transform = visible ? OVERLAY_VISIBLE_TRANSFORM : OVERLAY_HIDDEN_TRANSFORM;
	}

	function createOverlayElement() {
		const el = createEl('div', {
			[OVERLAY_ATTRIBUTE]: '1',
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
			zIndex: Z_INDEX_OVERLAY,
			pointerEvents: 'none',
			transition: 'opacity 140ms ease, transform 140ms ease',
			visibility: 'hidden'
		});
		setOverlayVisualState(el, false);
		applyOverlayTypography(el);

		const icon = createEl('span', { className: 'yt-vol-icon', 'aria-hidden': 'true' });
		const text = createEl('span', { className: 'yt-vol-text' });
		el.append(icon, text);
		overlayPartsByElement.set(el, { icon, text });
		return el;
	}

	function getOverlay(player) {
		let element = overlaysByPlayer.get(player);
		if (!element) {
			element = player.querySelector(OVERLAY_SELECTOR);
			if (!element || !element.querySelector('.yt-vol-text')) element = createOverlayElement();
			overlaysByPlayer.set(player, element);
		}
		if (element.parentElement !== player) player.appendChild(element);
		applyOverlayTypography(element);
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

	function clearOverlayTimers(timers) {
		clearTimeout(timers.durationTimer);
		clearTimeout(timers.hideTimer);
		if (timers.frame !== null) cancelAnimationFrame(timers.frame);
		timers.durationTimer = null;
		timers.hideTimer = null;
		timers.frame = null;
	}

	function showOverlay(player, volume, muted = null) {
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
		if (parts.text) parts.text.textContent = `${Math.round(volume)}%`;

		const timers = getOverlayTimerState(element);
		clearOverlayTimers(timers);

		element.style.visibility = 'visible';
		timers.frame = requestAnimationFrame(() => {
			timers.frame = null;
			if (element.isConnected) setOverlayVisualState(element, true);
		});

		timers.durationTimer = setTimeout(() => {
			timers.durationTimer = null;
			if (!element.isConnected) return;
			setOverlayVisualState(element, false);
			timers.hideTimer = setTimeout(() => {
				timers.hideTimer = null;
				if (element.isConnected) element.style.visibility = 'hidden';
			}, OVERLAY_HIDE_TRANSITION_MS);
		}, settings.overlayDuration);
	}

	function safeShowOverlay(player, volume, muted) {
		try {
			showOverlay(player, volume, muted);
		} catch (error) {
			console.warn(`${LOG_PREFIX} Não foi possível exibir o indicador de volume:`, error);
		}
	}

	function hideOverlay(element = null) {
		const targets = element ? [element] : document.querySelectorAll(OVERLAY_SELECTOR);
		for (const target of targets) {
			clearOverlayTimers(getOverlayTimerState(target));
			if (target.isConnected) {
				setOverlayVisualState(target, false);
				target.style.visibility = 'hidden';
			}
		}
	}

	// === PREFERÊNCIA NATIVA yt-player-volume ===
	// Mantém a preferência do YouTube sincronizada com alterações feitas pelo scroll.
	// O formato { data, creation, expiration } é interno do YouTube e pode mudar;
	// por isso, só atualizamos registros já existentes e reconhecidos, preservando
	// campos desconhecidos. Registros ausentes não são criados pelo userscript.
	function isPlainRecord(value) {
		return Boolean(value && typeof value === 'object' && !Array.isArray(value));
	}

	// Estrutura mínima esperada dentro de data: volume numérico entre 0 e 100 e,
	// se presente, muted booleano. Qualquer outra coisa é tratada como formato desconhecido.
	function isRecognizedVolumeData(data) {
		if (!isPlainRecord(data)) return false;
		if (typeof data.volume !== 'number' || !Number.isFinite(data.volume) || data.volume < 0 || data.volume > 100) return false;
		return data.muted === undefined || typeof data.muted === 'boolean';
	}

	function writeYouTubeVolumePreference(storage, volume, muted, storageType) {
		const raw = storage.getItem(YOUTUBE_VOLUME_STORAGE_KEY);
		if (raw === null) return VOLUME_WRITE_RESULT.ABSENT;

		let envelope;
		try {
			envelope = JSON.parse(raw);
		} catch {
			return VOLUME_WRITE_RESULT.UNRECOGNIZED;
		}
		if (!isPlainRecord(envelope) || !Object.prototype.hasOwnProperty.call(envelope, 'data')) {
			return VOLUME_WRITE_RESULT.UNRECOGNIZED;
		}

		const dataAsString = typeof envelope.data === 'string';
		let previousData;
		if (dataAsString) {
			try {
				previousData = JSON.parse(envelope.data);
			} catch {
				return VOLUME_WRITE_RESULT.UNRECOGNIZED;
			}
		} else {
			previousData = envelope.data;
		}
		if (!isRecognizedVolumeData(previousData)) return VOLUME_WRITE_RESULT.UNRECOGNIZED;

		const now = Date.now();
		// Com mudo desconhecido (null), o valor já gravado é preservado.
		const updatedData = { ...previousData, volume };
		if (typeof muted === 'boolean') updatedData.muted = muted;
		envelope.data = dataAsString ? JSON.stringify(updatedData) : updatedData;
		envelope.creation = now;
		if (storageType === 'local') envelope.expiration = now + YOUTUBE_VOLUME_STORAGE_TTL_MS;
		storage.setItem(YOUTUBE_VOLUME_STORAGE_KEY, JSON.stringify(envelope));
		return VOLUME_WRITE_RESULT.WRITTEN;
	}

	function warnVolumeStorageOnce(storageType, message, error) {
		if (warnedVolumeStorageTypes.has(storageType)) return;
		warnedVolumeStorageTypes.add(storageType);
		if (error === undefined) console.warn(`${LOG_PREFIX} ${message}`);
		else console.warn(`${LOG_PREFIX} ${message}`, error);
	}

	function persistYouTubeVolumePreference(volume, muted) {
		const numericVolume = Number(volume);
		if (!Number.isFinite(numericVolume)) return false;
		const safeVolume = Math.max(0, Math.min(100, Math.round(numericVolume)));
		const safeMuted = typeof muted === 'boolean' ? muted : null;
		let saved = false;

		for (const storageType of ['local', 'session']) {
			try {
				const storage = storageType === 'local' ? window.localStorage : window.sessionStorage;
				const result = writeYouTubeVolumePreference(storage, safeVolume, safeMuted, storageType);
				if (result === VOLUME_WRITE_RESULT.WRITTEN) {
					saved = true;
					warnedVolumeStorageTypes.delete(storageType);
				} else if (result === VOLUME_WRITE_RESULT.UNRECOGNIZED) {
					warnVolumeStorageOnce(storageType, `O formato de yt-player-volume no ${storageType}Storage não foi reconhecido; a preferência foi preservada sem alteração.`);
				}
			} catch (error) {
				warnVolumeStorageOnce(storageType, `Não foi possível atualizar yt-player-volume no ${storageType}Storage:`, error);
			}
		}
		return saved;
	}

	// A gravação é síncrona; agrupa rajadas de scroll e grava apenas o valor final.
	function schedulePersistYouTubeVolumePreference(volume, muted) {
		pendingVolumePreference = { volume, muted };
		if (persistVolumeTimer !== null) clearTimeout(persistVolumeTimer);
		persistVolumeTimer = setTimeout(flushPendingVolumePreference, PERSIST_DEBOUNCE_MS);
	}

	function flushPendingVolumePreference() {
		if (persistVolumeTimer !== null) {
			clearTimeout(persistVolumeTimer);
			persistVolumeTimer = null;
		}
		if (!pendingVolumePreference) return false;
		const { volume, muted } = pendingVolumePreference;
		pendingVolumePreference = null;
		return persistYouTubeVolumePreference(volume, muted);
	}

	// === CONTROLE PELA RODA DO MOUSE ===
	function resetWheelAccumulator() {
		wheelAccumulatedPixels = 0;
		wheelLastEventAt = 0;
	}

	// Converte um evento wheel em passos: +1 (aumentar), -1 (diminuir) ou 0 (ainda acumulando).
	// Rodas convencionais geram um passo por clique; touchpads e rodas de alta resolução,
	// que emitem muitos deltas pequenos, precisam acumular WHEEL_PIXELS_PER_STEP por passo.
	function consumeWheelStep(event, now = Date.now()) {
		const direction = event.deltaY < 0 ? 1 : -1;
		if (event.deltaMode !== 0 || Math.abs(event.deltaY) >= WHEEL_NOTCH_MIN_PIXELS) {
			resetWheelAccumulator();
			return direction;
		}
		const upPixels = -event.deltaY;
		if (now - wheelLastEventAt > WHEEL_IDLE_RESET_MS || Math.sign(upPixels) !== Math.sign(wheelAccumulatedPixels)) {
			wheelAccumulatedPixels = 0;
		}
		wheelLastEventAt = now;
		wheelAccumulatedPixels += upPixels;
		if (Math.abs(wheelAccumulatedPixels) < WHEEL_PIXELS_PER_STEP) return 0;
		wheelAccumulatedPixels -= Math.sign(wheelAccumulatedPixels) * WHEEL_PIXELS_PER_STEP;
		return direction;
	}

	// Aplica o volume e lê a confirmação, sem interpretar o resultado:
	// { applied: false } quando setVolume() falha; { applied: true, confirmedVolume } quando é aceito,
	// com confirmedVolume = null se a leitura posterior falhar ou não for numérica.
	// Cada chamador decide o que fazer (consumir o evento, persistir, tentar de novo).
	function trySetPlayerVolume(player, targetVolume) {
		try {
			player.setVolume(targetVolume);
		} catch (error) {
			return { applied: false, confirmedVolume: null, error };
		}
		try {
			const reportedVolume = player.getVolume();
			return { applied: true, confirmedVolume: Number.isFinite(reportedVolume) ? reportedVolume : null, error: null };
		} catch (error) {
			return { applied: true, confirmedVolume: null, error };
		}
	}

	function consumeWheelEvent(event) {
		event.preventDefault();
		event.stopImmediatePropagation();
	}

	// Controla volume apenas quando a origem real do wheel está dentro do player;
	// no estado ACTIVE das thumbnails, preserva a rolagem nativa do YouTube.
	function handleWheel(event) {
		if (event.deltaY === 0) return;
		if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
		if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
		// Rolagem sobre o modal de configurações ou o editor numérico não controla o volume.
		if (isFromSettingsUi(event)) return;

		// O player vem da origem do evento (prévias são descartadas em isUsablePlayer);
		// o ID usa o endereço e, sem ele, o vídeo do próprio player (miniplayer, clipes, canal).
		const player = getPlayerFromEvent(event);
		if (!player) return;
		const videoId = getVideoId(player);
		if (!videoId) return;
		if (resolveThumbsWheelMode(player)) {
			resetWheelAccumulator();
			return;
		}

		let currentVolume;
		try {
			currentVolume = player.getVolume();
		} catch (error) {
			console.warn(`${LOG_PREFIX} Não foi possível ler o volume do player:`, error);
			return;
		}
		if (!Number.isFinite(currentVolume)) return;

		// Nos limites de 0% e 100% o evento também é consumido: com o ponteiro sobre o player,
		// a roda nunca rola a página nem abre a grade nativa; o indicador confirma o limite.
		const direction = event.deltaY < 0 ? 1 : -1;
		const atLimit = direction > 0 ? currentVolume >= 100 : currentVolume <= 0;
		if (atLimit) {
			resetWheelAccumulator();
			consumeWheelEvent(event);
			safeShowOverlay(player, currentVolume, readPlayerMuted(player));
			return;
		}

		const step = consumeWheelStep(event);
		if (step === 0) {
			// Gesto de touchpad ainda abaixo de um passo: a página não deve rolar sob o player.
			consumeWheelEvent(event);
			return;
		}

		const newVolume = Math.max(0, Math.min(100, currentVolume + step * settings.volumeStep));
		const result = trySetPlayerVolume(player, newVolume);
		if (!result.applied) {
			console.warn(`${LOG_PREFIX} Não foi possível alterar o volume do player:`, result.error);
			return;
		}

		// null = não foi possível confirmar o volume efetivamente aplicado.
		const { confirmedVolume } = result;
		if (confirmedVolume === null) {
			console.warn(`${LOG_PREFIX} Não foi possível confirmar o volume aplicado:`, result.error ?? 'valor não numérico');
			// setVolume() foi aceito, então o volume provavelmente mudou: o evento é consumido
			// para a página não rolar, mas nada é persistido sem confirmação.
			consumeWheelEvent(event);
			markManualVolumeInteraction(videoId);
			safeShowOverlay(player, newVolume, readPlayerMuted(player));
			return;
		}
		if (Math.abs(confirmedVolume - currentVolume) < VOLUME_CHANGE_EPSILON) {
			console.warn(`${LOG_PREFIX} O player não confirmou a alteração solicitada; o evento wheel não será consumido.`);
			return;
		}

		// O player confirmou a alteração; somente agora o userscript assume o evento wheel.
		consumeWheelEvent(event);
		markManualVolumeInteraction(videoId);

		let isMuted = readPlayerMuted(player);
		if (confirmedVolume > 0 && isMuted === true && typeof player.unMute === 'function') {
			try {
				player.unMute();
				isMuted = false;
			} catch (error) {
				console.warn(`${LOG_PREFIX} Não foi possível atualizar o estado de mudo:`, error);
			}
		}

		schedulePersistYouTubeVolumePreference(confirmedVolume, isMuted);
		safeShowOverlay(player, confirmedVolume, isMuted);
	}

	// === VOLUME PADRÃO AUTOMÁTICO ===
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

		const player = getCurrentPlayer();
		if (isUsablePlayer(player)) {
			// Falha ou ausência de confirmação significam que o player ainda pode não estar pronto;
			// tenta novamente sem sobrescrever uma interação manual.
			const { confirmedVolume } = trySetPlayerVolume(player, settings.defaultVolume);
			if (confirmedVolume !== null &&
				Math.abs(confirmedVolume - settings.defaultVolume) <= DEFAULT_VOLUME_TOLERANCE) {
				lastDefaultVideoId = videoId;
				return;
			}
		}

		if (attempts < DEFAULT_VOLUME_MAX_ATTEMPTS) {
			defaultVolumeRetryTimer = setTimeout(() => {
				applyDefaultVolume(token, videoId, attempts + 1);
			}, DEFAULT_VOLUME_RETRY_MS);
		}
	}

	// === NAVEGAÇÃO SPA ===
	function handleNavigationStart() {
		flushPendingVolumePreference();
		invalidateCurrentPlayerCache();
		resetWheelAccumulator();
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

	// === INICIALIZAÇÃO ===
	window.addEventListener('wheel', handleWheel, { capture: true, passive: false });
	document.addEventListener('click', handleDocumentClick, { capture: true });
	document.addEventListener('pointerdown', handleUserVolumeInteraction, { capture: true });
	document.addEventListener('keydown', handleUserVolumeInteraction, { capture: true });
	document.addEventListener('keydown', handleFullscreenThumbsShortcut, { capture: true });
	window.addEventListener('scroll', handleWindowScroll, { capture: true, passive: true });
	window.addEventListener('pagehide', flushPendingVolumePreference);
	document.addEventListener('fullscreenchange', handleFullscreenChange);
	window.addEventListener('yt-navigate-start', handleNavigationStart);
	window.addEventListener('yt-navigate-finish', handleNavigationFinish);
	handleNavigationFinish();
})();
