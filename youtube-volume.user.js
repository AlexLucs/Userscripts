
// ==UserScript==
// @name         YouTube Volume Control on Scroll
// @namespace    https://github.com/AlexLucs/Userscripts
// @version      1.4.2
// @description  Control YouTube volume using the mouse wheel over the video player.
// @author       AlexLucs
// @homepageURL  https://github.com/AlexLucs/Userscripts
// @supportURL   https://github.com/AlexLucs/Userscripts/issues
// @updateURL    https://raw.githubusercontent.com/AlexLucs/Userscripts/main/youtube-volume.user.js
// @downloadURL  https://raw.githubusercontent.com/AlexLucs/Userscripts/main/youtube-volume.user.js
// @match        *://www.youtube.com/*
// @grant        none
// @run-at       document-end
// @license      MIT
// ==/UserScript==

(function () {
	'use strict';

	// === USER SETTINGS ===

	// Volume adjustment per mouse wheel event (1-50).
	const VOLUME_STEP = 5;

	// Automatically set volume when opening a new video.
	const ENABLE_DEFAULT_VOLUME = false;

	// Default volume for new videos (0-100).
	const DEFAULT_VOLUME = 50;

	// Time the volume indicator remains visible (milliseconds).
	const OVERLAY_DURATION = 1000;

	// === /USER SETTINGS ===

	const OVERLAY_ID = 'vm-youtube-volume-overlay';
	const PLAYER_SELECTOR = '.html5-video-player';

	let overlay = null;
	let overlayTimer = null;
	let lastDefaultVideoId = null;
	let defaultVolumeToken = 0;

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
		}, OVERLAY_DURATION);
	}

	function hideOverlay() {
		clearTimeout(overlayTimer);
		overlayTimer = null;

		if (overlay?.isConnected) {
			overlay.style.display = 'none';
		}
	}

	function handleScroll(event) {
		if (!getVideoId()) return;

		// Ignore horizontal and modified scrolling.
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
				? VOLUME_STEP
				: -VOLUME_STEP)
		));

		// Prevent YouTube from processing the same wheel event.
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

	function applyDefaultVolume(token, videoId, attempts = 0) {
		if (token !== defaultVolumeToken) return;
		if (getVideoId() !== videoId) return;

		const player = getPlayer(
			document.querySelector(PLAYER_SELECTOR)
		);

		if (player) {
			try {
				player.setVolume(DEFAULT_VOLUME);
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

		if (!ENABLE_DEFAULT_VOLUME) return;

		const videoId = getVideoId();

		if (!videoId || videoId === lastDefaultVideoId) return;

		const token = ++defaultVolumeToken;

		applyDefaultVolume(token, videoId);
	}

	// Capture wheel events before they reach YouTube.
	window.addEventListener('wheel', handleScroll, {
		capture: true,
		passive: false
	});

	// Handle YouTube SPA navigation.
	window.addEventListener('yt-navigate-start', hideOverlay);
	window.addEventListener('yt-navigate-finish', handleNavigation);

	// Apply default volume on initial page load.
	handleNavigation();

})();
