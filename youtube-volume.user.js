// ==UserScript==
// @name         YouTube Volume Control on Scroll
// @namespace    https://github.com/AlexLucs/Userscripts
// @version      1.5.0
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
// @license      MIT
// ==/UserScript==
(function () {
	'use strict';

	// === DEFAULT SETTINGS ===
	const SCRIPT_VERSION = '1.5.0';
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
	const PLAYER_SELECTOR = '.html5-video-player';

	let settings = loadSettings();
	const overlaysByPlayer = new WeakMap();
	let activeOverlay = null;
	let overlayTimer = null;
	let overlayHideTimer = null;
	let lastDefaultVideoId = null;
	let defaultVolumeToken = 0;
	let defaultVolumeRetryTimer = null;
	let fullscreenThumbsMode = false;
	let fullscreenThumbsSeen = false;
	let fullscreenThumbsObserver = null;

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
		if (!player) return false;
		const fullscreenElement = document.fullscreenElement;
		return player.classList.contains('ytp-fullscreen') ||
			Boolean(fullscreenElement && (fullscreenElement === player || player.contains(fullscreenElement)));
	}

	function getFullscreenThumbsContainers(player) {
		const selectors = [
			'.ytp-fullscreen-grid',
			'.ytp-fullscreen-grid-main-content',
			'.ytp-fullscreen-grid-stills',
			'.ytp-more-videos',
			'[class*="fullscreen-grid"]'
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

	function isThumbsShelfInViewport(el) {
		if (!el || !el.isConnected) return false;
		const style = getComputedStyle(el);
		if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
			return false;
		}
		const rect = el.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return false;
		const vh = window.innerHeight || document.documentElement.clientHeight || 0;
		// Considera visível apenas quando a grade realmente entrou na área da tela
		return rect.top < vh - 24 && rect.bottom > 24;
	}

	function hasAnyVisibleThumbsShelf(player) {
		const containers = getFullscreenThumbsContainers(player);
		for (const el of containers) {
			if (isThumbsShelfInViewport(el)) {
				return true;
			}
		}
		return false;
	}

	function isMoreVideosShelfElement(el) {
		if (!(el instanceof Element)) return false;
		return Boolean(
			el.closest(
				'.ytp-fullscreen-grid, .ytp-fullscreen-grid-main-content, .ytp-fullscreen-grid-stills, ' +
				'.ytp-more-videos, [class*="fullscreen-grid"]'
			)
		);
	}

	function isDismissThumbsButton(el) {
		if (!(el instanceof Element)) return false;
		const btn = el.closest('button, [role="button"]');
		if (!btn) return false;
		const text = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ${btn.textContent || ''} ${btn.className || ''}`.toLowerCase();
		if (btn.getAttribute('aria-expanded') === 'false') return true;
		return (
			text.includes('minimizar') ||
			text.includes('minimize') ||
			text.includes('fechar') ||
			text.includes('close') ||
			text.includes('ocultar') ||
			text.includes('hide') ||
			text.includes('remover') ||
			text.includes('remove')
		);
	}

	function isMoreVideosToggleButton(el) {
		if (!(el instanceof Element)) return false;
		const btn = el.closest('button, [role="button"]');
		if (!btn) return false;
		const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ${btn.className || ''}`.toLowerCase();
		return (
			label.includes('mais vídeos') ||
			label.includes('more videos') ||
			label.includes('fullscreen-grid') ||
			btn.closest('.ytp-fullscreen-grid-header, [class*="fullscreen-grid"]') !== null
		);
	}

	function resetFullscreenThumbsMode() {
		fullscreenThumbsMode = false;
		fullscreenThumbsSeen = false;
	}

	function syncFullscreenThumbsState() {
		const player = document.querySelector(PLAYER_SELECTOR);
		if (!isPlayerFullscreen(player)) {
			resetFullscreenThumbsMode();
			return;
		}
		if (hasAnyVisibleThumbsShelf(player)) {
			fullscreenThumbsSeen = true;
			fullscreenThumbsMode = true;
		} else if (fullscreenThumbsSeen) {
			resetFullscreenThumbsMode();
		}
	}

	function observeFullscreenThumbs(player) {
		if (fullscreenThumbsObserver) {
			fullscreenThumbsObserver.disconnect();
			fullscreenThumbsObserver = null;
		}
		if (!player) return;
		fullscreenThumbsObserver = new MutationObserver(() => {
			requestAnimationFrame(syncFullscreenThumbsState);
		});
		fullscreenThumbsObserver.observe(player, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ['class', 'style', 'aria-expanded', 'aria-hidden']
		});
	}

	function handleFullscreenChange() {
		const player = document.querySelector(PLAYER_SELECTOR);
		if (!isPlayerFullscreen(player)) {
			resetFullscreenThumbsMode();
		} else {
			observeFullscreenThumbs(player);
			syncFullscreenThumbsState();
		}
	}

	function handleDocumentClick(event) {
		const target = event.target;
		if (!(target instanceof Element)) return;

		const player = getPlayer(target) || document.querySelector(PLAYER_SELECTOR);
		if (!isPlayerFullscreen(player)) {
			resetFullscreenThumbsMode();
			return;
		}

		// Se clicou em botão de minimizar/fechar/remover relacionado à grade ou controle
		if (isDismissThumbsButton(target) && (isMoreVideosToggleButton(target) || isMoreVideosShelfElement(target) || fullscreenThumbsMode)) {
			resetFullscreenThumbsMode();
			return;
		}

		if (isMoreVideosToggleButton(target)) {
			const toggleBtn = target.closest('button, [role="button"]');
			const expandedAttr = toggleBtn?.getAttribute('aria-expanded');
			if (expandedAttr === 'true') {
				fullscreenThumbsMode = true;
			} else if (expandedAttr === 'false') {
				resetFullscreenThumbsMode();
			} else {
				fullscreenThumbsMode = !fullscreenThumbsMode;
			}
			fullscreenThumbsSeen = hasAnyVisibleThumbsShelf(player);
			return;
		}

		if (isMoreVideosShelfElement(target)) {
			fullscreenThumbsMode = true;
			fullscreenThumbsSeen = true;
		}
	}

	function handleFullscreenThumbsShortcut(event) {
		if (event.key?.toLowerCase() !== 'v' || event.ctrlKey || event.altKey || event.metaKey) return;
		if (event.shiftKey) return;
		const target = event.target;
		if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
		const player = document.querySelector(PLAYER_SELECTOR);
		if (!isPlayerFullscreen(player)) return;
		fullscreenThumbsMode = !fullscreenThumbsMode;
		fullscreenThumbsSeen = false;
		if (!fullscreenThumbsMode) resetFullscreenThumbsMode();
		else {
			requestAnimationFrame(() => {
				if (hasAnyVisibleThumbsShelf(player)) fullscreenThumbsSeen = true;
			});
		}
	}

	function handleWindowScroll() {
		const player = document.querySelector(PLAYER_SELECTOR);
		if (!isPlayerFullscreen(player)) {
			resetFullscreenThumbsMode();
			return;
		}
		if (fullscreenThumbsSeen && !hasAnyVisibleThumbsShelf(player)) {
			resetFullscreenThumbsMode();
		}
	}

	function shouldAllowFullscreenThumbsScroll(player, target) {
		if (!isPlayerFullscreen(player)) {
			resetFullscreenThumbsMode();
			return false;
		}

		const shelfVisible = hasAnyVisibleThumbsShelf(player);
		if (shelfVisible) {
			fullscreenThumbsMode = true;
			fullscreenThumbsSeen = true;
		}

		if (fullscreenThumbsMode && (shelfVisible || !fullscreenThumbsSeen)) {
			return true;
		}

		if (fullscreenThumbsSeen && !shelfVisible) {
			resetFullscreenThumbsMode();
		}

		return isMoreVideosShelfElement(target) && shelfVisible;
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
			position: fixed;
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
			const existing = document.getElementById(SETTINGS_ID);
			if (existing) {
				existing.remove();
				return;
			}

			const mountRoot = document.body || document.documentElement;
			if (!mountRoot) return;

			const host = createEl('div', { id: SETTINGS_ID });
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

					const input = createEl('input', {
						type: 'number',
						className: 'inline-input',
						min: String(min),
						max: String(max),
						step: '1',
						value: String(current)
					});

					valueEl.replaceWith(input);
					input.focus();
					input.select();

					function finish(commit) {
						if (!editing) return;
						editing = false;
						if (commit) {
							const clamped = clamp(input.value, min, max);
							onCommit(clamped);
						}
						input.replaceWith(valueEl);
					}

					input.addEventListener('keydown', e => {
						if (e.key === 'Enter') {
							e.preventDefault();
							e.stopPropagation();
							finish(true);
						} else if (e.key === 'Escape') {
							e.preventDefault();
							e.stopPropagation();
							finish(false);
						}
					});

					input.addEventListener('blur', () => finish(true));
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

			const defaultValueEl = createEl('span', { className: 'value' });
			const defaultVolumeInput = createEl('input', {
				type: 'range',
				min: '0',
				max: '100',
				step: '1'
			});
			const defaultGroup = createEl('div', { className: 'group' }, [
				createEl('div', { className: 'label' }, [
					createEl('span', { textContent: 'Volume padrão' }),
					defaultValueEl
				]),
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
				defaultValueEl.textContent = `${defaultVolumeInput.value}%`;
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

		const player = getPlayer(event.target) || getPlayer(document.querySelector(PLAYER_SELECTOR));
		if (!player) return;
		if (shouldAllowFullscreenThumbsScroll(player, event.target)) return;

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

		const player = getPlayer(document.querySelector(PLAYER_SELECTOR));
		if (player) {
			try {
				player.setVolume(settings.defaultVolume);
				lastDefaultVideoId = videoId;
				return;
			} catch {
				// Retry if the player is not ready yet.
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
	document.addEventListener('keydown', handleFullscreenThumbsShortcut, { capture: true });
	window.addEventListener('scroll', handleWindowScroll, { capture: true, passive: true });
	document.addEventListener('fullscreenchange', handleFullscreenChange);
	window.addEventListener('yt-navigate-start', handleNavigationStart);
	window.addEventListener('yt-navigate-finish', handleNavigationFinish);
	handleNavigationFinish();
})();