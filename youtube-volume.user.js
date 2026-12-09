
// ==UserScript==
// @name         YouTube Volume Control on Scroll
// @namespace    https://github.com/AlexLucs/Userscripts
// @version      1.4.0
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
	const VOLUME_STEP = 2;
	const OVERLAY_DURATION = 1000;
	// === /USER SETTINGS ===

	const OVERLAY_ID = 'vm-youtube-volume-overlay';
	const PLAYER_SELECTOR = '.html5-video-player';

	let overlay = null;
	let overlayTimer = null;

	function isWatchPage() {
		return location.pathname === '/watch' &&
			!!new URLSearchParams(location.search).get('v');
	}

	function getPlayer(target) {
		if (!(target instanceof Element)) return null;

		const player = target.closest(PLAYER_SELECTOR);

		if (!player || !player.isConnected) return null;

		if (typeof player.getVolume !== 'function' ||
			typeof player.setVolume !== 'function') return null;

		return player;
	}

	function getOverlay() {
		if (overlay?.isConnected) return overlay;

		overlay = document.getElementById(OVERLAY_ID);

		if (!overlay) {
			overlay = document.createElement('div');
			overlay.id = OVERLAY_ID;
			overlay.style.cssText = [
				'position:fixed',
				'top:10%',
				'left:50%',
				'transform:translateX(-50%)',
				'padding:10px 20px',
				'background:rgba(0,0,0,0.7)',
				'color:#fff',
				'font-size:18px',
				'border-radius:5px',
				'z-index:99999',
				'pointer-events:none',
				'display:none'
			].join(';');

			overlay.setAttribute('role', 'status');
			overlay.setAttribute('aria-live', 'polite');

			document.body.appendChild(overlay);
		}

		return overlay;
	}

	function showOverlay(volume) {
		const element = getOverlay();

		element.textContent = `Volume: ${volume}%`;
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
		if (!isWatchPage()) return;

		// Ignore horizontal scrolling and modified scroll events.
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

		// Prevent page scrolling only when the player is valid.
		event.preventDefault();

		if (newVolume === currentVolume) return;

		try {
			player.setVolume(newVolume);
			showOverlay(newVolume);
		} catch {
			return;
		}
	}

	// Single delegated listener: no need to track video elements.
	document.addEventListener('wheel', handleScroll, {
		capture: true,
		passive: false
	});

	// Clean up visual state during YouTube SPA navigation.
	window.addEventListener('yt-navigate-start', hideOverlay);

	// No MutationObserver required.
})();
