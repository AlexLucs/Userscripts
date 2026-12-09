'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = path.join(__dirname, '..', 'youtube-volume.user.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const packageInfo = require(path.join(__dirname, '..', 'package.json'));
let passed = 0;

function test(name, callback) {
  callback();
  passed++;
  process.stdout.write(`✓ ${name}\n`);
}

function extract(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Não foi possível extrair: ${startMarker}`);
  return source.slice(start, end);
}

function runFunctions(code, expose, context = {}) {
  const sandbox = { ...context };
  vm.runInNewContext(`${code}\n${expose}`, sandbox, { timeout: 1000 });
  return sandbox;
}

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    raw(key) { return values.has(key) ? values.get(key) : null; }
  };
}

const headerVersion = source.match(/^\/\/ @version\s+(.+)$/m)?.[1]?.trim();
const runtimeVersion = source.match(/const SCRIPT_VERSION = '([^']+)'/)?.[1];

// Versão, metadados e arquitetura geral.
test('versões do cabeçalho e da interface são idênticas', () => {
  assert.equal(headerVersion, '1.8.0');
  assert.equal(runtimeVersion, headerVersion);
  assert.equal(packageInfo.version, headerVersion);
});

test('metadados mantêm execução sem frames e permissões mínimas', () => {
  assert.match(source, /^\/\/ @noframes$/m);
  assert.match(source, /^\/\/ @grant\s+GM_getValue$/m);
  assert.match(source, /^\/\/ @grant\s+GM_setValue$/m);
  assert.match(source, /^\/\/ @grant\s+GM_registerMenuCommand$/m);
  assert.doesNotMatch(source, /^\/\/ @grant\s+unsafeWindow$/m);
});

// Executa a normalização real extraída do userscript.
const settingsSpecsCode = extract('\tconst SETTING_SPECS =', '\n\tconst THUMBS_STATE =');
const settingsFunctionsCode = extract('\tfunction normalizeSettingValue(key, value) {', '\n\tfunction loadSettings() {');
const settingsContext = runFunctions(
  `${settingsSpecsCode}\n${settingsFunctionsCode}`,
  'this.normalizeSettingValue = normalizeSettingValue; this.normalizeSettings = normalizeSettings; this.DEFAULT_SETTINGS = DEFAULT_SETTINGS;'
);

test('normalização numérica respeita limites e incrementos reais', () => {
  const normalize = settingsContext.normalizeSettingValue;
  assert.equal(normalize('volumeStep', 0), 1);
  assert.equal(normalize('volumeStep', 51), 50);
  assert.equal(normalize('defaultVolume', 37), 37);
  assert.equal(normalize('defaultVolume', -5), 0);
  assert.equal(normalize('overlayDuration', 1510), 1500);
  assert.equal(normalize('overlayDuration', 260), 250);
  assert.equal(normalize('overlayDuration', 2950), 3000);
  assert.equal(normalize('overlayFontSize', 120), 96);
  assert.equal(normalize('overlayFontSize', 10), 14);
});

test('normalização booleana rejeita valores ambíguos e reconhece strings explícitas', () => {
  const normalize = settingsContext.normalizeSettingValue;
  assert.equal(normalize('enableDefaultVolume', true), true);
  assert.equal(normalize('enableDefaultVolume', false), false);
  assert.equal(normalize('enableDefaultVolume', 'true'), true);
  assert.equal(normalize('enableDefaultVolume', 'false'), false);
  assert.equal(normalize('enableDefaultVolume', '0'), false);
  assert.equal(normalize('enableDefaultVolume', 'false '), false);
  assert.equal(normalize('enableDefaultVolume', 1), false);
  assert.equal(normalize('enableDefaultVolume', null), false);
});

test('normalização completa preenche campos ausentes e ignora estruturas inválidas', () => {
  const normalize = settingsContext.normalizeSettings;
  const value = normalize({ volumeStep: 8, overlayDuration: 1251, enableDefaultVolume: 'true' });
  assert.equal(value.volumeStep, 8);
  assert.equal(value.overlayDuration, 1250);
  assert.equal(value.enableDefaultVolume, true);
  assert.equal(value.defaultVolume, 20);
  assert.equal(value.overlayFontSize, 36);
  assert.deepEqual({ ...normalize(['invalid']) }, { ...settingsContext.DEFAULT_SETTINGS });
});

// Executa as funções reais que manipulam yt-player-volume.
const persistenceCode = extract('\tfunction isPlainRecord(value) {', '\n\t// === MOUSE WHEEL CONTROL ===');
const knownLocal = createStorage({
  'yt-player-volume': JSON.stringify({
    data: JSON.stringify({ volume: 28, muted: false, keepData: 'local' }),
    creation: 100,
    expiration: 200,
    keepEnvelope: 'local-meta'
  })
});
const knownSession = createStorage({
  'yt-player-volume': JSON.stringify({
    data: { volume: 28, muted: false, keepData: 'session' },
    creation: 100,
    keepEnvelope: 'session-meta'
  })
});
const persistenceContext = runFunctions(
  persistenceCode,
  'this.persistYouTubeVolumePreference = persistYouTubeVolumePreference; this.writeYouTubeVolumePreference = writeYouTubeVolumePreference;',
  {
    YOUTUBE_VOLUME_STORAGE_KEY: 'yt-player-volume',
    YOUTUBE_VOLUME_STORAGE_TTL_MS: 30 * 24 * 60 * 60 * 1000,
    warnedVolumeStorageTypes: new Set(),
    window: { localStorage: knownLocal, sessionStorage: knownSession },
    console: { warn() {} }
  }
);

test('persistência real atualiza volume e mudo preservando metadados', () => {
  assert.equal(persistenceContext.persistYouTubeVolumePreference(43, false), true);
  const localEnvelope = JSON.parse(knownLocal.raw('yt-player-volume'));
  const localData = JSON.parse(localEnvelope.data);
  assert.equal(localData.volume, 43);
  assert.equal(localData.muted, false);
  assert.equal(localData.keepData, 'local');
  assert.equal(localEnvelope.keepEnvelope, 'local-meta');
  assert.ok(localEnvelope.expiration > localEnvelope.creation);

  const sessionEnvelope = JSON.parse(knownSession.raw('yt-player-volume'));
  assert.equal(sessionEnvelope.data.volume, 43);
  assert.equal(sessionEnvelope.data.muted, false);
  assert.equal(sessionEnvelope.data.keepData, 'session');
  assert.equal(sessionEnvelope.keepEnvelope, 'session-meta');
});

test('persistência rejeita valores não finitos', () => {
  assert.equal(persistenceContext.persistYouTubeVolumePreference(Infinity, false), false);
  assert.equal(persistenceContext.persistYouTubeVolumePreference(NaN, false), false);
});

test('armazenamentos vazios recebem um envelope compatível com cada tipo', () => {
  const local = createStorage();
  const session = createStorage();
  const ctx = runFunctions(
    persistenceCode,
    'this.persistYouTubeVolumePreference = persistYouTubeVolumePreference;',
    {
      YOUTUBE_VOLUME_STORAGE_KEY: 'yt-player-volume',
      YOUTUBE_VOLUME_STORAGE_TTL_MS: 30 * 24 * 60 * 60 * 1000,
      warnedVolumeStorageTypes: new Set(),
      window: { localStorage: local, sessionStorage: session },
      console: { warn() {} }
    }
  );
  assert.equal(ctx.persistYouTubeVolumePreference(25, true), true);
  assert.equal(typeof JSON.parse(local.raw('yt-player-volume')).data, 'string');
  assert.equal(typeof JSON.parse(session.raw('yt-player-volume')).data, 'object');
});

test('formato desconhecido ou corrompido não é sobrescrito', () => {
  const unknownLocalValue = JSON.stringify({ volume: 31, customFormat: true });
  const corruptSessionValue = '{invalid json';
  const local = createStorage({ 'yt-player-volume': unknownLocalValue });
  const session = createStorage({ 'yt-player-volume': corruptSessionValue });
  const ctx = runFunctions(
    persistenceCode,
    'this.persistYouTubeVolumePreference = persistYouTubeVolumePreference;',
    {
      YOUTUBE_VOLUME_STORAGE_KEY: 'yt-player-volume',
      YOUTUBE_VOLUME_STORAGE_TTL_MS: 30 * 24 * 60 * 60 * 1000,
      warnedVolumeStorageTypes: new Set(),
      window: { localStorage: local, sessionStorage: session },
      console: { warn() {} }
    }
  );
  assert.equal(ctx.persistYouTubeVolumePreference(55, false), false);
  assert.equal(local.raw('yt-player-volume'), unknownLocalValue);
  assert.equal(session.raw('yt-player-volume'), corruptSessionValue);
});

test('falha em um armazenamento não impede atualização do outro', () => {
  const local = createStorage({ 'yt-player-volume': JSON.stringify({ unsupported: true }) });
  const session = createStorage();
  const ctx = runFunctions(
    persistenceCode,
    'this.persistYouTubeVolumePreference = persistYouTubeVolumePreference;',
    {
      YOUTUBE_VOLUME_STORAGE_KEY: 'yt-player-volume',
      YOUTUBE_VOLUME_STORAGE_TTL_MS: 30 * 24 * 60 * 60 * 1000,
      warnedVolumeStorageTypes: new Set(),
      window: { localStorage: local, sessionStorage: session },
      console: { warn() {} }
    }
  );
  assert.equal(ctx.persistYouTubeVolumePreference(61, false), true);
  assert.deepEqual(JSON.parse(local.raw('yt-player-volume')), { unsupported: true });
  assert.equal(JSON.parse(session.raw('yt-player-volume')).data.volume, 61);
});

// Testa handleWheel real com um player/evento simulados.
const wheelCode = extract('\tfunction handleWheel(event) {', '\n\t// === DEFAULT VIDEO VOLUME ===');
function runWheel({ volume = 25, muted = false, deltaY = -100, setVolumeError = false, setVolumeNoop = false, thumbs = false } = {}) {
  const state = { volume, muted, prevented: false, stopped: false, persisted: null, overlay: null, warnings: [] };
  const player = {
    getVolume() { return state.volume; },
    setVolume(value) { if (setVolumeError) throw new Error('simulated setVolume failure'); if (!setVolumeNoop) state.volume = value; },
    isMuted() { return state.muted; },
    unMute() { state.muted = false; }
  };
  const context = runFunctions(
    wheelCode,
    'this.handleWheel = handleWheel;',
    {
      location: { pathname: '/watch' },
      getVideoId: () => 'video-1',
      getPlayerFromEvent: () => player,
      shouldAllowFullscreenThumbsScroll: () => thumbs,
      settings: { volumeStep: 5 },
      defaultVolumeToken: 0,
      lastDefaultVideoId: null,
      cancelDefaultVolumeRetry() {},
      persistYouTubeVolumePreference(volumeValue, mutedValue) { state.persisted = [volumeValue, mutedValue]; return true; },
      showOverlay(_player, volumeValue, mutedValue) { state.overlay = [volumeValue, mutedValue]; },
      console: { warn(...args) { state.warnings.push(args); } }
    }
  );
  const event = {
    deltaY,
    deltaX: 0,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    preventDefault() { state.prevented = true; },
    stopImmediatePropagation() { state.stopped = true; }
  };
  context.handleWheel(event);
  return state;
}

test('wheel bem-sucedido altera, persiste e exibe o volume efetivamente reportado', () => {
  const state = runWheel({ volume: 25, deltaY: -80 });
  assert.equal(state.volume, 30);
  assert.deepEqual(state.persisted, [30, false]);
  assert.deepEqual(state.overlay, [30, false]);
  assert.equal(state.prevented, true);
  assert.equal(state.stopped, true);
});

test('wheel não é consumido quando setVolume falha', () => {
  const state = runWheel({ volume: 25, setVolumeError: true });
  assert.equal(state.volume, 25);
  assert.equal(state.prevented, false);
  assert.equal(state.stopped, false);
  assert.equal(state.persisted, null);
  assert.equal(state.warnings.length, 1);
});

test('wheel não é consumido quando setVolume não altera o volume reportado', () => {
  const state = runWheel({ volume: 25, setVolumeNoop: true });
  assert.equal(state.volume, 25);
  assert.equal(state.prevented, false);
  assert.equal(state.stopped, false);
  assert.equal(state.persisted, null);
});

test('wheel nos limites não é consumido nem gera gravação desnecessária', () => {
  const state = runWheel({ volume: 100, deltaY: -100 });
  assert.equal(state.volume, 100);
  assert.equal(state.prevented, false);
  assert.equal(state.stopped, false);
  assert.equal(state.persisted, null);
});

test('wheel mantém rolagem nativa quando as thumbnails estão ativas', () => {
  const state = runWheel({ volume: 25, thumbs: true });
  assert.equal(state.volume, 25);
  assert.equal(state.prevented, false);
  assert.equal(state.persisted, null);
});

// A opção A mantém o volume padrão automático temporário e não persistente.
const defaultVolumeCode = extract('\tfunction applyDefaultVolume(token, videoId, attempts = 0) {', '\n\tfunction handleNavigationStart()');
test('volume padrão automático não grava a preferência nativa do YouTube', () => {
  assert.doesNotMatch(defaultVolumeCode, /persistYouTubeVolumePreference/);
  assert.match(defaultVolumeCode, /player\.setVolume\(settings\.defaultVolume\)/);
  assert.match(defaultVolumeCode, /if \(!settings\.enableDefaultVolume\) return/);
});

// Fecha regressões nas regras de detecção e no agrupamento de observers.
const dismissCode = extract('\tfunction isDismissThumbsButton(el) {', '\n\tfunction resetFullscreenThumbsMode()');
class FakeElement {
  constructor({ attrs = {}, className = '', textContent = '', inGrid = false, matchesGridToggle = false } = {}) {
    this.attrs = attrs;
    this.className = className;
    this.textContent = textContent;
    this.inGrid = inGrid;
    this.matchesGridToggle = matchesGridToggle;
  }
  closest(selector) {
    if (selector === 'button, [role="button"]') return this;
    if (selector.includes('fullscreen-grid')) return this.inGrid ? this : null;
    return null;
  }
  getAttribute(name) { return this.attrs[name] ?? null; }
  matches(selector) { return selector === '.ytp-fullscreen-grid-expand-button' && this.matchesGridToggle; }
}
const dismissContext = runFunctions(
  dismissCode,
  'this.isDismissThumbsButton = isDismissThumbsButton;',
  { Element: FakeElement, THUMB_GRID_SELECTOR: '.ytp-fullscreen-grid, [class*="fullscreen-grid"]' }
);

test('detecção de fechamento exige contexto da grade e sinal específico', () => {
  const unrelated = new FakeElement({ attrs: { 'aria-expanded': 'false' } });
  const unrelatedInsideGrid = new FakeElement({ attrs: { 'aria-expanded': 'false' }, inGrid: true });
  const closeButton = new FakeElement({ attrs: { 'aria-label': 'Fechar vídeos' }, inGrid: true });
  assert.equal(dismissContext.isDismissThumbsButton(unrelated), false);
  assert.equal(dismissContext.isDismissThumbsButton(unrelatedInsideGrid), false);
  assert.equal(dismissContext.isDismissThumbsButton(closeButton), true);
});

test('MutationObserver considera alterações de classe em ancestrais com thumbnails', () => {
  assert.match(source, /record\.attributeName === 'class' \|\| record\.attributeName === 'style'/);
  assert.match(source, /attributeFilter: \['class', 'style', 'aria-expanded', 'aria-hidden', 'hidden'\]/);
});

test('cache do player é validado contra tela cheia e player principal', () => {
  assert.match(source, /fullscreenElement\.closest\(PLAYER_SELECTOR\)/);
  assert.match(source, /document\.querySelector\('#movie_player'\)/);
  assert.match(source, /isCurrentPlayerReference\(cachedCurrentPlayer\)/);
});

test('temporizadores de indicadores são independentes por elemento', () => {
  assert.match(source, /const overlayTimersByElement = new WeakMap\(\)/);
  assert.match(source, /function getOverlayTimerState\(element\)/);
  assert.doesNotMatch(source, /let overlayTimer =/);
  assert.doesNotMatch(source, /let overlayHideTimer =/);
});

test('modal associa labels, permite editar valores por teclado e contém o foco', () => {
  assert.match(source, /role: 'button',[\s\S]*?tabindex: '0'/);
  assert.match(source, /valueEl\.addEventListener\('keydown'/);
  assert.match(source, /function getFocusableElements\(\)/);
  assert.match(source, /shadow\.activeElement/);
  assert.match(source, /previousFocus\.focus/);
  assert.match(source, /createEl\('label', \{ for: inputId/);
  assert.match(source, /aria-describedby/);
});

test('editor numérico não usa cssText concatenado', () => {
  assert.match(source, /function setImportantStyles\(element, styles\)/);
  assert.doesNotMatch(source, /editor\.style\.cssText/);
  assert.doesNotMatch(source, /input\.style\.cssText/);
  assert.doesNotMatch(source, /unitEl\.style\.cssText/);
});

test('função do evento wheel tem nomenclatura coerente', () => {
  assert.match(source, /function handleWheel\(event\)/);
  assert.match(source, /addEventListener\('wheel', handleWheel/);
  assert.doesNotMatch(source, /function handleScroll\(event\)/);
});


// Verifica o algoritmo de seleção do player contra um player auxiliar ainda conectado.
const playerSelectionCode = extract('\tfunction isPlayerFullscreen(player) {', '\n\tfunction isThumbsShelfInViewport');
class FakePlayer {
  constructor(id, { visible = true, playing = false, fullscreen = false } = {}) {
    this.id = id;
    this.isConnected = true;
    this.fullscreen = fullscreen;
    this.classList = { contains: name => name === 'ytp-fullscreen' && this.fullscreen };
    this.video = { readyState: playing ? 4 : 0, paused: !playing };
  }
  getVolume() { return 25; }
  setVolume() {}
  getBoundingClientRect() { return { width: this.visible === false ? 0 : 640, height: 360 }; }
  querySelector(selector) { return selector === 'video' ? this.video : null; }
  contains(element) { return element === this; }
}
const auxiliaryPlayer = new FakePlayer('auxiliary', { playing: true });
const primaryPlayer = new FakePlayer('movie_player', { visible: true });
const fakeDocument = {
  fullscreenElement: null,
  querySelector(selector) { return selector === '#movie_player' ? primaryPlayer : null; },
  querySelectorAll() { return [auxiliaryPlayer, primaryPlayer]; }
};
const playerSelectionContext = runFunctions(
  playerSelectionCode,
  'this.getCurrentPlayer = getCurrentPlayer; this.isCurrentPlayerReference = isCurrentPlayerReference;',
  {
    PLAYER_SELECTOR: '.html5-video-player',
    cachedCurrentPlayer: auxiliaryPlayer,
    document: fakeDocument,
    Element: class FakeDomElement {},
    isUsablePlayer: player => Boolean(player && player.isConnected && typeof player.getVolume === 'function' && typeof player.setVolume === 'function')
  }
);
test('cache descarta player auxiliar quando #movie_player continua disponível', () => {
  assert.equal(playerSelectionContext.isCurrentPlayerReference(auxiliaryPlayer), false);
  assert.equal(playerSelectionContext.getCurrentPlayer(), primaryPlayer);
});

// Testa a função real que mantém temporizadores separados por elemento.
const overlayTimerCode = extract('\tfunction getOverlayTimerState(element) {', '\n\tfunction showOverlay(player, volume, muted = false) {');
const overlayTimerContext = runFunctions(
  overlayTimerCode,
  'this.getOverlayTimerState = getOverlayTimerState;',
  { overlayTimersByElement: new WeakMap() }
);
test('estado de temporizadores real é isolado por overlay', () => {
  const firstElement = {};
  const secondElement = {};
  const firstState = overlayTimerContext.getOverlayTimerState(firstElement);
  const secondState = overlayTimerContext.getOverlayTimerState(secondElement);
  assert.notEqual(firstState, secondState);
  assert.equal(overlayTimerContext.getOverlayTimerState(firstElement), firstState);
});

// Executa a função real do volume automático para comprovar a opção A.
const applyDefaultCode = extract('\tfunction applyDefaultVolume(token, videoId, attempts = 0) {', '\n\tfunction handleNavigationStart()');
test('volume padrão automático altera só o player e não persiste a preferência', () => {
  let currentVolume = 15;
  let persisted = false;
  const player = {
    isConnected: true,
    getVolume() { return currentVolume; },
    setVolume(value) { currentVolume = value; }
  };
  const ctx = runFunctions(
    applyDefaultCode,
    'this.applyDefaultVolume = applyDefaultVolume;',
    {
      defaultVolumeRetryTimer: null,
      defaultVolumeToken: 4,
      getVideoId: () => 'video-A',
      settings: { enableDefaultVolume: true, defaultVolume: 42 },
      getCurrentPlayer: () => player,
      getPlayer: value => value,
      cancelDefaultVolumeRetry() {},
      lastDefaultVideoId: null,
      persistYouTubeVolumePreference() { persisted = true; },
      setTimeout() { return 1; }
    }
  );
  ctx.applyDefaultVolume(4, 'video-A');
  assert.equal(currentVolume, 42);
  assert.equal(ctx.lastDefaultVideoId, 'video-A');
  assert.equal(persisted, false);

  ctx.settings.enableDefaultVolume = false;
  currentVolume = 19;
  ctx.applyDefaultVolume(4, 'video-A');
  assert.equal(currentVolume, 19);
  assert.equal(persisted, false);
});

// Exercita a filtragem real de mutações de atributos em ancestrais genéricos.
const mutationCode = extract('\tfunction nodeContainsThumbs(node) {', '\n\tfunction observeFullscreenThumbs(player) {');
class MutationElement {
  constructor({ childCard = false, matches = false } = {}) { this.childCard = childCard; this.matchesValue = matches; }
  matches() { return this.matchesValue; }
  querySelector(selector) { return this.childCard && selector.includes('videowall-still') ? {} : null; }
  closest() { return null; }
}
const mutationContext = runFunctions(
  mutationCode,
  'this.isRelevantThumbsMutation = isRelevantThumbsMutation;',
  {
    Element: MutationElement,
    THUMB_RELEVANT_SELECTOR: '.thumb-card, .thumb-grid',
    THUMB_GRID_SELECTOR: '.thumb-grid',
    THUMB_CARD_SELECTOR: '.videowall-still'
  }
);
test('filtro real reconhece mudança de classe em ancestral de thumbnail', () => {
  const player = new MutationElement();
  const ancestor = new MutationElement({ childCard: true });
  assert.equal(mutationContext.isRelevantThumbsMutation({ type: 'attributes', attributeName: 'class', target: ancestor }, player), true);
  assert.equal(mutationContext.isRelevantThumbsMutation({ type: 'attributes', attributeName: 'title', target: ancestor }, player), false);
});

process.stdout.write(`\n${passed} testes passaram.\n`);
