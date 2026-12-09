 // ==UserScript==
 // @name         YouTube Volume Control on Scroll
 // @namespace    https://github.com/AlexLucs/Userscripts
 // @version      1.4.4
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
	const DEFAULT_SETTINGS = {
		volumeStep: 5,
		enableDefaultVolume: false,
		defaultVolume: 50,
		overlayDuration: 1000
	};
	const STORAGE_KEY = 'youtubeVolumeSettings';
	const OVERLAY_ID = 'vm-youtube-volume-overlay';
	const PLAYER_SELECTOR = '.html5-video-player';
	let settings = loadSettings();
	let overlay = null;
	let overlayTimer = null;
	let lastDefaultVideoId = null;
	let defaultVolumeToken = 0;
	// === SETTINGS STORAGE ===
	function loadSettings() {
		try {
			const saved = GM_getValue(STORAGE_KEY, {});
			return {
				volumeStep: clamp(saved.volumeStep ?? DEFAULT_SETTINGS.volumeStep, 1, 50),
				enableDefaultVolume: saved.enableDefaultVolume ?? DEFAULT_SETTINGS.enableDefaultVolume,
				defaultVolume: clamp(saved.defaultVolume ?? DEFAULT_SETTINGS.defaultVolume, 0, 100),
				overlayDuration: clamp(saved.overlayDuration ?? DEFAULT_SETTINGS.overlayDuration, 250, 3000)
			};
		} catch {
			return { ...DEFAULT_SETTINGS };
		}
	}
	function saveSettings(newSettings) {
		settings = { ...newSettings };
		try {
			GM_setValue(STORAGE_KEY, settings);
			return true;
		} catch {
			return false;
		}
	}
	function clamp(value, min, max) {
		const number = Number(value);
		if (!Number.isFinite(number)) return min;
		return Math.max(min, Math.min(max, Math.round(number)));
	}
	// === SETTINGS INTERFACE ===
	function openSettings() {
		const existing = document.getElementById('vm-youtube-settings');
		if (existing) {
			existing.remove();
			return;
		}
		const host = document.createElement('div');
		host.id = 'vm-youtube-settings';
		document.documentElement.appendChild(host);
		const shadow = host.attachShadow({ mode: 'closed' });
		shadow.innerHTML = `
			<style>
				:host {
					all: initial;
				}
				* {
					box-sizing: border-box;
				}
				.backdrop {
					position: fixed;
					inset: 0;
					z-index: 2147483647;
					background: rgba(0,0,0,.65);
					display: flex;
					align-items: center;
					justify-content: center;
					font-family: Arial, sans-serif;
					color: #222;
				}
				.panel {
					width: min(420px, calc(100vw - 32px));
					background: #fff;
					border-radius: 12px;
					padding: 24px;
					box-shadow: 0 8px 40px rgba(0,0,0,.4);
				}
				h2 {
					margin: 0 0 22px;
					font-size: 21px;
				}
				.group {
					margin-bottom: 22px;
				}
				.label {
					display: flex;
					justify-content: space-between;
					align-items: center;
					margin-bottom: 10px;
					font-size: 14px;
					font-weight: 600;
				}
				.value {
					font-weight: 700;
					color: #2563eb;
				}
				input[type=range] {
					width: 100%;
					cursor: pointer;
					accent-color: #2563eb;
				}
				input[type=checkbox] {
					width: 18px;
					height: 18px;
					accent-color: #2563eb;
					cursor: pointer;
				}
				.description {
					font-size: 12px;
					color: #666;
					margin-top: 6px;
				}
				.row {
					display: flex;
					align-items: center;
					justify-content: space-between;
					gap: 12px;
				}
				.buttons {
					display: flex;
					gap: 10px;
					margin-top: 26px;
				}
				button {
					border: 0;
					border-radius: 6px;
					padding: 11px 15px;
					font-size: 13px;
					font-weight: 600;
					cursor: pointer;
				}
				.save {
					background: #2563eb;
					color: white;
					flex: 1;
				}
				.reset {
					background: #e5e7eb;
					color: #333;
				}
				.close {
					background: #e5e7eb;
					color: #333;
				}
				.status {
					font-size: 12px;
					margin-top: 12px;
					min-height: 16px;
					color: #15803d;
				}
				.hidden {
					display: none !important;
				}
			</style>
			<div class="backdrop" id="backdrop">
				<div class="panel" role="dialog" aria-modal="true"
					aria-labelledby="settings-title">
					<h2 id="settings-title">YouTube Volume Control</h2>
					<div class="group">
						<div class="label">
							<span>Incremento por rolagem</span>
							<span class="value" id="step-value"></span>
						</div>
						<input id="step" type="range" min="1" max="50" step="1">
						<div class="description">
							Percentual de alteração a cada movimento do scroll.
						</div>
					</div>
					<div class="group">
						<div class="row">
							<div>
								<div class="label">Volume padrão automático</div>
								<div class="description">
									Aplicar ao abrir cada vídeo.
								</div>
							</div>
							<input id="enable-default" type="checkbox">
						</div>
					</div>
					<div class="group" id="default-group">
						<div class="label">
							<span>Volume padrão</span>
							<span class="value" id="default-value"></span>
						</div>
						<input id="default-volume" type="range"
							min="0" max="100" step="1">
					</div>
					<div class="group">
						<div class="label">
							<span>Duração do indicador</span>
							<span class="value" id="duration-value"></span>
						</div>
						<input id="duration" type="range"
							min="250" max="3000" step="250">
						<div class="description">
							Tempo de exibição do percentual na tela.
						</div>
					</div>
					<div class="buttons">
						<button class="reset" id="reset">Restaurar padrões</button>
						<button class="save" id="save">Salvar</button>
						<button class="close" id="close">Fechar</button>
					</div>
					<div class="status" id="status"></div>
				</div>
			</div>
		`;
		const $ = id => shadow.getElementById(id);
		const step = $('step');
		const defaultVolume = $('default-volume');
		const duration = $('duration');
		const enableDefault = $('enable-default');
		const defaultGroup = $('default-group');
		function updateDisplay() {
			$('step-value').textContent = `${step.value}%`;
			$('default-value').textContent = `${defaultVolume.value}%`;
			$('duration-value').textContent = `${duration.value} ms`;
			defaultGroup.classList.toggle('hidden', !enableDefault.checked);
		}
		function setValues(value) {
			step.value = value.volumeStep;
			enableDefault.checked = value.enableDefaultVolume;
			defaultVolume.value = value.defaultVolume;
			duration.value = value.overlayDuration;
			updateDisplay();
		}
		setValues(settings);
		step.addEventListener('input', updateDisplay);
		defaultVolume.addEventListener('input', updateDisplay);
		duration.addEventListener('input', updateDisplay);
		enableDefault.addEventListener('change', updateDisplay);
		function closeSettings() {
			host.remove();
		}
		const closeButton = $('close');
		const saveButton = $('save');
		const resetButton = $('reset');
		const backdrop = $('backdrop');
		const status = $('status');
		closeButton.addEventListener('click', closeSettings);
		saveButton.addEventListener('click', () => {
			const newSettings = {
				volumeStep: clamp(step.value, 1, 50),
				enableDefaultVolume: enableDefault.checked,
				defaultVolume: clamp(defaultVolume.value, 0, 100),
				overlayDuration: clamp(duration.value, 250, 3000)
			};
			if (saveSettings(newSettings)) {
				status.textContent = 'Configurações salvas.';
				updateDisplay();
			} else {
				status.textContent = 'Erro ao salvar configurações.';
			}
		});
		resetButton.addEventListener('click', () => {
			setValues(DEFAULT_SETTINGS);
			status.textContent = 'Valores padrão restaurados. Salve para confirmar.';
		});
		// Close only when the click targets the backdrop itself,
		// not when it targets the settings panel or its controls.
		backdrop.addEventListener('click', event => {
			if (event.target === backdrop) {
				closeSettings();
			}
		});
		shadow.addEventListener('keydown', event => {
			if (event.key === 'Escape') {
				closeSettings();
			}
		});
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
	function getOverlay(player) {
		if (overlay?.parentElement !== player) {
			overlay = player.querySelector(`#${OVERLAY_ID}`);
			if (!overlay) {
				overlay = document.createElement('div');
				overlay.id = OVERLAY_ID;
				overlay.style.cssText = [
					'position:absolute',
					'top:24px',
					'right:32px',
					'padding:8px 16px',
					'background:rgba(0,0,0,0.7)',
					'color:#fff',
					'font-size:36px',
					'font-weight:700',
					'line-height:1.2',
					'border-radius:8px',
					'z-index:999999',
					'pointer-events:none',
					'display:none'
				].join(';');
				overlay.setAttribute('role', 'status');
				overlay.setAttribute('aria-live', 'polite');
			}
			player.appendChild(overlay);
		}
		return overlay;
	}
	function showOverlay(player, volume) {
		const element = getOverlay(player);
		element.textContent = `${volume}%`;
		element.style.display = 'block';
		clearTimeout(overlayTimer);
		overlayTimer = setTimeout(() => {
			element.style.display = 'none';
			overlayTimer = null;
		}, settings.overlayDuration);
	}
	function hideOverlay() {
		clearTimeout(overlayTimer);
		overlayTimer = null;
		if (overlay?.isConnected) {
			overlay.style.display = 'none';
		}
	}
	// === MOUSE WHEEL CONTROL ===
	function handleScroll(event) {
		if (!getVideoId()) return;
		if (event.deltaX !== 0 || event.deltaY === 0) return;
		if (event.ctrlKey || event.shiftKey ||
			event.altKey || event.metaKey) return;
		const player = getPlayer(event.target);
		if (!player) return;
		let currentVolume;
		try {
			currentVolume = player.getVolume();
		} catch {
			return;
		}
		if (!Number.isFinite(currentVolume)) return;
		const newVolume = Math.max(0, Math.min(100,
			currentVolume + (event.deltaY < 0
				? settings.volumeStep
				: -settings.volumeStep)
		));
		event.preventDefault();
		event.stopImmediatePropagation();
		if (newVolume === currentVolume) return;
		try {
			player.setVolume(newVolume);
			showOverlay(player, newVolume);
		} catch {
			return;
		}
	}
	// === DEFAULT VIDEO VOLUME ===
	function applyDefaultVolume(token, videoId, attempts = 0) {
		if (token !== defaultVolumeToken) return;
		if (getVideoId() !== videoId) return;
		if (!settings.enableDefaultVolume) return;
		const player = getPlayer(
			document.querySelector(PLAYER_SELECTOR)
		);
		if (player) {
			try {
				player.setVolume(settings.defaultVolume);
				lastDefaultVideoId = videoId;
				return;
			} catch {
				// Retry if the player is not ready.
			}
		}
		if (attempts < 20) {
			setTimeout(() => {
				applyDefaultVolume(token, videoId, attempts + 1);
			}, 250);
		}
	}
	function handleNavigation() {
		hideOverlay();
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
	window.addEventListener('yt-navigate-start', hideOverlay);
	window.addEventListener('yt-navigate-finish', handleNavigation);
	handleNavigation();
})();