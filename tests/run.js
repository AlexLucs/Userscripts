'use strict';

// Suíte de regressão do userscript, sem dependências externas.
// As funções reais são extraídas do código-fonte por nome e executadas em sandboxes
// do node:vm com dependências simuladas; assim os testes verificam comportamento
// em vez de trechos literais do código.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'youtube-volume.user.js'), 'utf8');
const packageInfo = require(path.join(ROOT, 'package.json'));
const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');

let passed = 0;
const failures = [];

function test(name, callback) {
  try {
    callback();
    passed++;
    process.stdout.write(`✓ ${name}\n`);
  } catch (error) {
    failures.push({ name, error });
    process.stdout.write(`✗ ${name}\n`);
  }
}

// --- Extração do código real -------------------------------------------------

// Avança de `start` até o delimitador de fechamento correspondente, ignorando
// strings, template literals simples e comentários.
function findBalancedEnd(code, start, open, close) {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    const char = code[i];
    const next = code[i + 1];
    if (char === '/' && next === '/') { i = code.indexOf('\n', i); if (i < 0) break; continue; }
    if (char === '/' && next === '*') { i = code.indexOf('*/', i) + 1; continue; }
    if (char === '\'' || char === '"') {
      for (i++; i < code.length && code[i] !== char; i++) if (code[i] === '\\') i++;
      continue;
    }
    if (char === open) depth++;
    else if (char === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  throw new Error(`Delimitador sem fechamento a partir da posição ${start}`);
}

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `Função não encontrada: ${name}`);
  const bodyStart = source.indexOf('{', source.indexOf(')', start));
  return source.slice(start, findBalancedEnd(source, bodyStart, '{', '}') + 1);
}

function extractConst(name) {
  const match = new RegExp(`\\bconst ${name} = `).exec(source);
  assert.ok(match, `Constante não encontrada: ${name}`);
  const end = source.indexOf(';\n', match.index);
  return source.slice(match.index, end + 1);
}

// Monta um sandbox com as funções/constantes pedidas e devolve o contexto.
// Variáveis `let` do userscript são declaradas como `var` para ficarem acessíveis.
function load({ functions = [], consts = [], vars = {}, globals = {} }) {
  const declarations = Object.keys(vars).map(name => `var ${name} = __vars.${name};`).join('\n');
  const code = [
    declarations,
    ...consts.map(extractConst).map(text => text.replace(/^const /, 'var ')),
    ...functions.map(extractFunction),
    'this.__get = name => eval(name);'
  ].join('\n');
  const sandbox = { __vars: vars, console: { warn() {}, error() {} }, ...globals };
  vm.runInNewContext(`${code}\n${functions.map(fn => `this.${fn} = ${fn};`).join(' ')}`, sandbox, { timeout: 1000 });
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

// --- DOM simulado mínimo -----------------------------------------------------
// Suporta seletores simples separados por vírgula: tag, #id, .classe,
// [attr], [attr="v"] e [attr*="v"], combinados no mesmo seletor composto.

class FakeElement {
  constructor(tag = 'div', { classes = [], attrs = {}, text = '', parent = null } = {}) {
    this.tagName = tag.toUpperCase();
    this.classes = new Set(classes);
    this.attrs = { ...attrs };
    this.textContent = text;
    this.parentElement = parent;
    this.isConnected = true;
    this.classList = { contains: name => this.classes.has(name) };
  }
  get className() { return [...this.classes].join(' '); }
  get id() { return this.attrs.id || ''; }
  getAttribute(name) {
    if (name === 'class') return [...this.classes].join(' ');
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  matches(selectorList) {
    return selectorList.split(',').map(s => s.trim()).some(selector => this.matchesCompound(selector));
  }
  matchesCompound(selector) {
    const parts = selector.match(/^[a-z][a-z0-9-]*|#[\w-]+|\.[\w-]+|\[[^\]]+\]/gi) || [];
    if (parts.join('') !== selector) return false;
    return parts.every(part => {
      if (part[0] === '#') return this.id === part.slice(1);
      if (part[0] === '.') return this.classes.has(part.slice(1));
      if (part[0] === '[') {
        const [, attr, op, value] = part.match(/^\[([\w-]+)(?:(\*?=)"([^"]*)")?\]$/);
        const actual = this.getAttribute(attr);
        if (!op) return actual !== null;
        if (actual === null) return false;
        return op === '=' ? actual === value : actual.includes(value);
      }
      return this.tagName === part.toUpperCase();
    });
  }
  closest(selectorList) {
    for (let node = this; node; node = node.parentElement) {
      if (node.matches(selectorList)) return node;
    }
    return null;
  }
}

// --- Metadados e versões -----------------------------------------------------

const headerVersion = source.match(/^\/\/ @version\s+(.+)$/m)?.[1]?.trim();
const runtimeVersion = source.match(/const SCRIPT_VERSION = '([^']+)'/)?.[1];
const changelogVersion = changelog.match(/^## \[?(\d+\.\d+\.\d+)/m)?.[1];

test('versões do cabeçalho, interface, package.json e CHANGELOG são idênticas', () => {
  assert.ok(headerVersion);
  assert.equal(runtimeVersion, headerVersion);
  assert.equal(packageInfo.version, headerVersion);
  assert.equal(changelogVersion, headerVersion);
});

test('metadados mantêm execução sem frames, somente https e permissões mínimas', () => {
  assert.match(source, /^\/\/ @noframes$/m);
  assert.match(source, /^\/\/ @match\s+https:\/\/www\.youtube\.com\/\*$/m);
  assert.match(source, /^\/\/ @match\s+https:\/\/m\.youtube\.com\/\*$/m);
  const matches = [...source.matchAll(/^\/\/ @match\s+(\S+)$/gm)].map(m => m[1]);
  assert.deepEqual(matches.sort(), ['https://m.youtube.com/*', 'https://www.youtube.com/*'], 'nenhum outro domínio');
  assert.doesNotMatch(source, /^\/\/ @match\s+\*:\/\//m);
  for (const grant of ['GM_getValue', 'GM_setValue', 'GM_registerMenuCommand']) {
    assert.match(source, new RegExp(`^// @grant\\s+${grant}$`, 'm'));
  }
  assert.doesNotMatch(source, /^\/\/ @grant\s+unsafeWindow$/m);
});

test('atualizações automáticas apontam para o branch release', () => {
  const update = source.match(/^\/\/ @updateURL\s+(\S+)$/m)?.[1];
  const download = source.match(/^\/\/ @downloadURL\s+(\S+)$/m)?.[1];
  assert.equal(update, 'https://raw.githubusercontent.com/AlexLucs/Userscripts/release/youtube-volume.user.js');
  assert.equal(download, update);
});

// --- Configurações -----------------------------------------------------------

const settingsCtx = load({
  consts: ['SETTING_SPECS', 'DEFAULT_SETTINGS'],
  functions: ['normalizeSettingValue', 'normalizeSettings']
});

test('normalização numérica respeita limites e incrementos', () => {
  const normalize = settingsCtx.normalizeSettingValue;
  assert.equal(normalize('volumeStep', 0), 1);
  assert.equal(normalize('volumeStep', 51), 50);
  assert.equal(normalize('defaultVolume', 37), 37);
  assert.equal(normalize('defaultVolume', -5), 0);
  assert.equal(normalize('overlayDuration', 1510), 1500);
  assert.equal(normalize('overlayDuration', 260), 250);
  assert.equal(normalize('overlayDuration', 2950), 3000);
  assert.equal(normalize('overlayFontSize', 120), 96);
  assert.equal(normalize('overlayFontSize', 10), 14);
  assert.equal(normalize('volumeStep', 'abc'), 5);
});

test('normalização booleana rejeita valores ambíguos e reconhece strings explícitas', () => {
  const normalize = settingsCtx.normalizeSettingValue;
  assert.equal(normalize('enableDefaultVolume', true), true);
  assert.equal(normalize('enableDefaultVolume', 'true'), true);
  assert.equal(normalize('enableDefaultVolume', 'false'), false);
  assert.equal(normalize('enableDefaultVolume', '0'), false);
  assert.equal(normalize('enableDefaultVolume', 'false '), false);
  assert.equal(normalize('enableDefaultVolume', 1), false);
  assert.equal(normalize('enableDefaultVolume', null), false);
});

test('normalização completa preenche campos ausentes e ignora estruturas inválidas', () => {
  const value = settingsCtx.normalizeSettings({ volumeStep: 8, overlayDuration: 1251, enableDefaultVolume: 'true' });
  assert.equal(value.volumeStep, 8);
  assert.equal(value.overlayDuration, 1250);
  assert.equal(value.enableDefaultVolume, true);
  assert.equal(value.defaultVolume, 20);
  assert.equal(value.overlayFontSize, 36);
  assert.deepEqual({ ...settingsCtx.normalizeSettings(['invalid']) }, { ...settingsCtx.__get('DEFAULT_SETTINGS') });
});

// --- Persistência de yt-player-volume ----------------------------------------

function makePersistenceContext(local, session, extra = {}) {
  const warnings = [];
  const ctx = load({
    consts: ['LOG_PREFIX', 'YOUTUBE_VOLUME_STORAGE_KEY', 'YOUTUBE_VOLUME_STORAGE_TTL_MS', 'VOLUME_WRITE_RESULT', 'PERSIST_DEBOUNCE_MS'],
    vars: { warnedVolumeStorageTypes: new Set(), pendingVolumePreference: null, persistVolumeTimer: null },
    functions: ['isPlainRecord', 'isRecognizedVolumeData', 'writeYouTubeVolumePreference', 'warnVolumeStorageOnce', 'persistYouTubeVolumePreference',
      'schedulePersistYouTubeVolumePreference', 'flushPendingVolumePreference'],
    globals: {
      window: { localStorage: local, sessionStorage: session },
      console: { warn(...args) { warnings.push(args); }, error() {} },
      ...extra
    }
  });
  ctx.warnings = warnings;
  return ctx;
}

const knownEnvelopes = () => ({
  local: createStorage({
    'yt-player-volume': JSON.stringify({
      data: JSON.stringify({ volume: 28, muted: false, keepData: 'local' }),
      creation: 100, expiration: 200, keepEnvelope: 'local-meta'
    })
  }),
  session: createStorage({
    'yt-player-volume': JSON.stringify({
      data: { volume: 28, muted: false, keepData: 'session' },
      creation: 100, keepEnvelope: 'session-meta'
    })
  })
});

test('persistência atualiza volume e mudo preservando metadados e formato', () => {
  const { local, session } = knownEnvelopes();
  const ctx = makePersistenceContext(local, session);
  assert.equal(ctx.persistYouTubeVolumePreference(43.4, true), true);
  const localEnvelope = JSON.parse(local.raw('yt-player-volume'));
  const localData = JSON.parse(localEnvelope.data);
  assert.deepEqual([localData.volume, localData.muted, localData.keepData], [43, true, 'local']);
  assert.equal(localEnvelope.keepEnvelope, 'local-meta');
  assert.ok(localEnvelope.expiration > localEnvelope.creation);

  const sessionEnvelope = JSON.parse(session.raw('yt-player-volume'));
  assert.equal(typeof sessionEnvelope.data, 'object');
  assert.deepEqual([sessionEnvelope.data.volume, sessionEnvelope.data.keepData], [43, 'session']);
  assert.equal(sessionEnvelope.expiration, undefined);
});

test('amostras reais do YouTube (2026-12) são reconhecidas e mantêm o formato', () => {
  // Registros copiados do navegador; data é string JSON nos dois armazenamentos.
  const localSample = '{"data":"{\\"volume\\":15,\\"muted\\":false}","expiration":1799396019016,"creation":1796804019016}';
  const sessionSample = '{"data":"{\\"volume\\":15,\\"muted\\":false}","creation":1796804019016}';
  const local = createStorage({ 'yt-player-volume': localSample });
  const session = createStorage({ 'yt-player-volume': sessionSample });
  const ctx = makePersistenceContext(local, session);
  assert.equal(ctx.persistYouTubeVolumePreference(40, true), true);
  const localEnvelope = JSON.parse(local.raw('yt-player-volume'));
  const sessionEnvelope = JSON.parse(session.raw('yt-player-volume'));
  assert.deepEqual(Object.keys(localEnvelope).sort(), ['creation', 'data', 'expiration']);
  assert.deepEqual(Object.keys(sessionEnvelope).sort(), ['creation', 'data']);
  assert.equal(typeof localEnvelope.data, 'string');
  assert.equal(typeof sessionEnvelope.data, 'string');
  assert.deepEqual(JSON.parse(localEnvelope.data), { volume: 40, muted: true });
  assert.deepEqual(JSON.parse(sessionEnvelope.data), { volume: 40, muted: true });
  assert.equal(localEnvelope.expiration - localEnvelope.creation, 30 * 24 * 60 * 60 * 1000);
  assert.equal(ctx.warnings.length, 0);
});

test('persistência rejeita valores não finitos', () => {
  const { local, session } = knownEnvelopes();
  const ctx = makePersistenceContext(local, session);
  assert.equal(ctx.persistYouTubeVolumePreference(Infinity, false), false);
  assert.equal(ctx.persistYouTubeVolumePreference(NaN, false), false);
});

test('registro ausente não é criado nem gera aviso', () => {
  const local = createStorage();
  const session = createStorage();
  const ctx = makePersistenceContext(local, session);
  assert.equal(ctx.persistYouTubeVolumePreference(25, true), false);
  assert.equal(local.raw('yt-player-volume'), null);
  assert.equal(session.raw('yt-player-volume'), null);
  assert.equal(ctx.warnings.length, 0);
});

test('formato desconhecido ou corrompido não é sobrescrito e avisa uma única vez', () => {
  const unknownLocalValue = JSON.stringify({ volume: 31, customFormat: true });
  const corruptSessionValue = '{invalid json';
  const local = createStorage({ 'yt-player-volume': unknownLocalValue });
  const session = createStorage({ 'yt-player-volume': corruptSessionValue });
  const ctx = makePersistenceContext(local, session);
  assert.equal(ctx.persistYouTubeVolumePreference(55, false), false);
  assert.equal(ctx.persistYouTubeVolumePreference(56, false), false);
  assert.equal(local.raw('yt-player-volume'), unknownLocalValue);
  assert.equal(session.raw('yt-player-volume'), corruptSessionValue);
  assert.equal(ctx.warnings.length, 2);
});

test('falha em um armazenamento não impede atualização do outro', () => {
  const { session } = knownEnvelopes();
  const local = createStorage({ 'yt-player-volume': JSON.stringify({ unsupported: true }) });
  const ctx = makePersistenceContext(local, session);
  assert.equal(ctx.persistYouTubeVolumePreference(61, false), true);
  assert.deepEqual(JSON.parse(local.raw('yt-player-volume')), { unsupported: true });
  assert.equal(JSON.parse(session.raw('yt-player-volume')).data.volume, 61);
});

test('mudo desconhecido preserva o valor já gravado', () => {
  const local = createStorage({ 'yt-player-volume': JSON.stringify({ data: JSON.stringify({ volume: 28, muted: true }), creation: 1 }) });
  const session = createStorage({ 'yt-player-volume': JSON.stringify({ data: { volume: 28 }, creation: 1 }) });
  const ctx = makePersistenceContext(local, session);
  assert.equal(ctx.persistYouTubeVolumePreference(50, null), true);
  assert.deepEqual(JSON.parse(JSON.parse(local.raw('yt-player-volume')).data), { volume: 50, muted: true });
  assert.deepEqual({ ...JSON.parse(session.raw('yt-player-volume')).data }, { volume: 50 });
  assert.equal(ctx.persistYouTubeVolumePreference(51, 'sim'), true, 'valor não booleano é tratado como desconhecido');
  assert.equal(JSON.parse(JSON.parse(local.raw('yt-player-volume')).data).muted, true);
});

test('data sem volume numérico válido ou com muted não booleano é rejeitado', () => {
  const samples = [
    { data: { foo: 1 } },
    { data: { volume: '30', muted: false } },
    { data: { volume: 130, muted: false } },
    { data: JSON.stringify({ volume: 30, muted: 'no' }) },
    { data: JSON.stringify([30]) }
  ];
  for (const sample of samples) {
    const raw = JSON.stringify(sample);
    const local = createStorage({ 'yt-player-volume': raw });
    const ctx = makePersistenceContext(local, createStorage());
    assert.equal(ctx.persistYouTubeVolumePreference(40, false), false, raw);
    assert.equal(local.raw('yt-player-volume'), raw);
  }
});

test('exceção do storage é tratada sem interromper o outro armazenamento', () => {
  const { session } = knownEnvelopes();
  const throwing = { getItem() { throw new Error('SecurityError'); } };
  const ctx = makePersistenceContext(throwing, session);
  assert.equal(ctx.persistYouTubeVolumePreference(70, false), true);
  assert.equal(ctx.warnings.length, 1);
});

test('gravação agrupa rajadas e persiste apenas o último valor', () => {
  const { local, session } = knownEnvelopes();
  const timers = [];
  const ctx = makePersistenceContext(local, session, {
    setTimeout(callback) { timers.push(callback); return timers.length; },
    clearTimeout() {}
  });
  ctx.schedulePersistYouTubeVolumePreference(30, false);
  ctx.schedulePersistYouTubeVolumePreference(35, false);
  ctx.schedulePersistYouTubeVolumePreference(40, false);
  assert.equal(JSON.parse(JSON.parse(local.raw('yt-player-volume')).data).volume, 28, 'nada gravado antes do debounce');
  timers.at(-1)();
  assert.equal(JSON.parse(JSON.parse(local.raw('yt-player-volume')).data).volume, 40);
  assert.equal(ctx.flushPendingVolumePreference(), false, 'flush sem pendências não grava');
});

test('flush imediato grava a preferência pendente', () => {
  const { local, session } = knownEnvelopes();
  const ctx = makePersistenceContext(local, session, { setTimeout() { return 1; }, clearTimeout() {} });
  ctx.schedulePersistYouTubeVolumePreference(12, true);
  assert.equal(ctx.flushPendingVolumePreference(), true);
  assert.equal(JSON.parse(session.raw('yt-player-volume')).data.volume, 12);
});

// --- Acumulador da roda --------------------------------------------------------

function makeWheelStepContext() {
  return load({
    consts: ['WHEEL_NOTCH_MIN_PIXELS', 'WHEEL_PIXELS_PER_STEP', 'WHEEL_IDLE_RESET_MS'],
    vars: { wheelAccumulatedPixels: 0, wheelLastEventAt: 0 },
    functions: ['resetWheelAccumulator', 'consumeWheelStep']
  });
}

test('roda convencional gera um passo por evento (linhas ou pixels grandes)', () => {
  const ctx = makeWheelStepContext();
  assert.equal(ctx.consumeWheelStep({ deltaY: -3, deltaMode: 1 }, 1000), 1);
  assert.equal(ctx.consumeWheelStep({ deltaY: 3, deltaMode: 1 }, 1010), -1);
  assert.equal(ctx.consumeWheelStep({ deltaY: -100, deltaMode: 0 }, 1020), 1);
  assert.equal(ctx.consumeWheelStep({ deltaY: 48, deltaMode: 0 }, 1030), -1);
});

test('touchpad acumula deltas pequenos até completar um passo', () => {
  const ctx = makeWheelStepContext();
  const steps = [];
  for (let i = 0; i < 12; i++) steps.push(ctx.consumeWheelStep({ deltaY: -10, deltaMode: 0 }, 1000 + i * 10));
  assert.deepEqual(steps, [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
});

test('mudança de direção e pausa longa reiniciam o acúmulo', () => {
  const ctx = makeWheelStepContext();
  for (let i = 0; i < 5; i++) ctx.consumeWheelStep({ deltaY: -10, deltaMode: 0 }, 1000 + i);
  assert.equal(ctx.consumeWheelStep({ deltaY: 10, deltaMode: 0 }, 1010), 0);
  assert.equal(ctx.__get('wheelAccumulatedPixels'), -10);
  for (let i = 0; i < 5; i++) ctx.consumeWheelStep({ deltaY: -10, deltaMode: 0 }, 2000 + i);
  assert.equal(ctx.consumeWheelStep({ deltaY: -10, deltaMode: 0 }, 5000), 0, 'pausa descarta o acumulado');
});

test('sequência irregular de touchpad: deltas variados, inversão curta e pausa', () => {
  const ctx = makeWheelStepContext();
  const events = [
    [-12, 0], [-25, 10], [-8, 20], [-20, 30],  // 65 px para cima: um passo, sobra 5
    [6, 40],                                  // inversão curta: descarta o acumulado
    [-20, 50], [-20, 60], [-15, 70],          // 55 px: ainda não completa
    [-10, 400],                               // pausa longa: recomeça do zero
    [-29, 410], [-29, 420], [-10, 430]        // 78 px desde a pausa: um passo
  ];
  const steps = events.map(([deltaY, time]) => ctx.consumeWheelStep({ deltaY, deltaMode: 0 }, time));
  assert.deepEqual(steps, [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0]);
});

// --- handleWheel ---------------------------------------------------------------

function runWheel({
  volume = 25, muted = false, deltaY = -100, deltaMode = 0, setVolumeError = false,
  setVolumeNoop = false, confirmError = false, mutedApi = 'ok', thumbs = false, fullscreen = false,
  fromSettings = false, events = 1, getVideoIdImpl = null, noPlayer = false
} = {}) {
  const state = {
    volume, muted, prevented: 0, stopped: 0, scheduled: null, overlay: null, warnings: [], manual: 0
  };
  let setCalled = false;
  const player = {
    getVolume() {
      if (confirmError && setCalled) throw new Error('leitura indisponível');
      return state.volume;
    },
    setVolume(value) {
      if (setVolumeError) throw new Error('falha simulada');
      setCalled = true;
      if (!setVolumeNoop) state.volume = value;
    },
    unMute() { state.muted = false; }
  };
  if (mutedApi === 'ok') player.isMuted = () => state.muted;
  else if (mutedApi === 'throws') player.isMuted = () => { throw new Error('indisponível'); };
  else if (mutedApi === 'invalid') player.isMuted = () => 'talvez';
  const ctx = load({
    consts: ['LOG_PREFIX', 'VOLUME_CHANGE_EPSILON', 'WHEEL_NOTCH_MIN_PIXELS', 'WHEEL_PIXELS_PER_STEP', 'WHEEL_IDLE_RESET_MS'],
    vars: { wheelAccumulatedPixels: 0, wheelLastEventAt: 0 },
    functions: ['resetWheelAccumulator', 'consumeWheelStep', 'trySetPlayerVolume', 'consumeWheelEvent', 'readPlayerMuted', 'safeShowOverlay', 'handleWheel'],
    globals: {
      Date: { now: () => 1000 },
      getVideoId: getVideoIdImpl || (() => 'video-1'),
      isFromSettingsUi: () => fromSettings,
      getPlayerFromEvent: () => (noPlayer ? null : player),
      resolveThumbsWheelMode: () => thumbs,
      isPlayerFullscreen: () => fullscreen,
      settings: { volumeStep: 5 },
      markManualVolumeInteraction() { state.manual++; },
      schedulePersistYouTubeVolumePreference(v, m) { state.scheduled = [v, m]; },
      showOverlay(_player, v, m) { state.overlay = [v, m]; },
      console: { warn(...args) { state.warnings.push(args); } }
    }
  });
  for (let i = 0; i < events; i++) {
    ctx.handleWheel({
      deltaY, deltaX: 0, deltaMode, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
      preventDefault() { state.prevented++; },
      stopImmediatePropagation() { state.stopped++; }
    });
  }
  state.player = player;
  return state;
}

test('trySetPlayerVolume distingue falha, aplicação sem confirmação e confirmação', () => {
  const ctx = load({ functions: ['trySetPlayerVolume'] });
  const failing = { setVolume() { throw new Error('x'); }, getVolume: () => 10 };
  const unconfirmed = { setVolume() {}, getVolume() { throw new Error('y'); } };
  const nonNumeric = { setVolume() {}, getVolume: () => undefined };
  let volume = 10;
  const working = { setVolume(v) { volume = v; }, getVolume: () => volume };
  const failed = ctx.trySetPlayerVolume(failing, 20);
  assert.equal(failed.applied, false);
  assert.equal(failed.confirmedVolume, null);
  assert.ok(failed.error);
  const noRead = ctx.trySetPlayerVolume(unconfirmed, 20);
  assert.deepEqual([noRead.applied, noRead.confirmedVolume], [true, null]);
  assert.ok(noRead.error);
  assert.deepEqual([ctx.trySetPlayerVolume(nonNumeric, 20).applied, ctx.trySetPlayerVolume(nonNumeric, 20).confirmedVolume], [true, null]);
  const ok = ctx.trySetPlayerVolume(working, 20);
  assert.deepEqual([ok.applied, ok.confirmedVolume, ok.error], [true, 20, null]);
});

test('wheel bem-sucedido altera, agenda a persistência e exibe o volume reportado', () => {
  const state = runWheel({ volume: 25, deltaY: -100 });
  assert.equal(state.volume, 30);
  assert.deepEqual(state.scheduled, [30, false]);
  assert.deepEqual(state.overlay, [30, false]);
  assert.equal(state.prevented, 1);
  assert.equal(state.stopped, 1);
  assert.equal(state.manual, 1);
});

test('wheel para cima com o player mudo remove o mudo', () => {
  const state = runWheel({ volume: 25, muted: true });
  assert.equal(state.muted, false);
  assert.deepEqual(state.scheduled, [30, false]);
});

test('wheel não é consumido quando setVolume falha ou não altera o volume', () => {
  for (const options of [{ setVolumeError: true }, { setVolumeNoop: true }]) {
    const state = runWheel({ volume: 25, ...options });
    assert.equal(state.volume, 25);
    assert.equal(state.prevented, 0);
    assert.equal(state.scheduled, null);
    assert.equal(state.warnings.length, 1);
  }
});

test('nos limites o wheel é consumido, mantém o volume e exibe o indicador, com ou sem tela cheia', () => {
  for (const fullscreen of [false, true]) {
    const down = runWheel({ volume: 0, deltaY: 100, fullscreen });
    const up = runWheel({ volume: 100, deltaY: -100, fullscreen });
    assert.equal(down.volume, 0);
    assert.equal(up.volume, 100);
    for (const state of [down, up]) {
      assert.equal(state.prevented, 1);
      assert.equal(state.stopped, 1);
      assert.equal(state.scheduled, null, 'nada é gravado no limite');
      assert.equal(state.manual, 0);
    }
    assert.deepEqual(down.overlay, [0, false]);
    assert.deepEqual(up.overlay, [100, false]);
  }
});

test('rolagens repetidas em 0% continuam presas em 0% sem rolar a página', () => {
  const state = runWheel({ volume: 0, deltaY: 100, events: 5 });
  assert.equal(state.volume, 0);
  assert.equal(state.prevented, 5);
});

test('indicador no limite mostra mudo quando o player está mudo', () => {
  assert.deepEqual(runWheel({ volume: 0, deltaY: 100, muted: true }).overlay, [0, true]);
});

test('sem confirmação do volume, o evento é consumido mas nada é persistido', () => {
  const state = runWheel({ volume: 25, confirmError: true });
  assert.equal(state.volume, 30);
  assert.equal(state.prevented, 1);
  assert.equal(state.scheduled, null);
  assert.deepEqual(state.overlay, [30, false]);
  assert.equal(state.manual, 1);
  assert.equal(state.warnings.length, 1);
});

test('mudo desconhecido não é gravado como falso', () => {
  for (const mutedApi of ['missing', 'throws', 'invalid']) {
    const state = runWheel({ volume: 25, mutedApi });
    assert.deepEqual(state.scheduled, [30, null], mutedApi);
    assert.deepEqual(state.overlay, [30, null], mutedApi);
  }
});

test('rolagem sobre o modal de configurações não altera o volume', () => {
  const state = runWheel({ volume: 25, fromSettings: true });
  assert.equal(state.volume, 25);
  assert.equal(state.prevented, 0);
  assert.equal(state.overlay, null);
});

test('wheel mantém rolagem nativa quando as thumbnails estão ativas', () => {
  const state = runWheel({ volume: 25, thumbs: true });
  assert.equal(state.volume, 25);
  assert.equal(state.prevented, 0);
  assert.equal(state.scheduled, null);
});

test('deltas pequenos de touchpad são consumidos sem alterar o volume até completar um passo', () => {
  const partial = runWheel({ volume: 25, deltaY: -10, events: 3 });
  assert.equal(partial.volume, 25);
  assert.equal(partial.prevented, 3);
  const full = runWheel({ volume: 25, deltaY: -10, events: 6 });
  assert.equal(full.volume, 30);
});

// --- Detecção de controles da grade (C1/C2) -----------------------------------

const gridConsts = ['THUMB_CARD_SELECTOR', 'THUMB_GRID_SELECTOR', 'MORE_VIDEOS_BUTTON_SELECTOR', 'DISMISS_CLASS_PATTERN',
  'GRID_OPEN_CLASS', 'GRID_CLOSED_CLASS'];
const gridCtx = load({
  consts: gridConsts,
  functions: ['readNativeGridOpen', 'getMoreVideosButton', 'isDismissThumbsButton'],
  globals: { Element: FakeElement }
});

function gridTree() {
  const grid = new FakeElement('div', { classes: ['ytp-fullscreen-grid'] });
  const card = new FakeElement('a', { classes: ['ytp-modern-videowall-still'], parent: grid });
  return { grid, card };
}

// Classes reais do #movie_player capturadas no Firefox em 2026-12-09 (interface "delhi-modern").
const CAPTURED_PLAYER_CLASSES = {
  closed: 'html5-video-player ytp-transparent ytp-grid-scrollable ytp-delhi-modern ytp-fullscreen-grid-peeking ytp-full-bleed-player ytp-fullscreen ytp-large-width-mode playing-mode ytp-autohide',
  open: 'html5-video-player ytp-transparent ytp-grid-scrollable ytp-delhi-modern ytp-full-bleed-player ytp-fullscreen ytp-large-width-mode playing-mode ytp-fullscreen-grid-active',
  openScrolling: 'html5-video-player ytp-grid-scrollable ytp-fullscreen ytp-fullscreen-grid-active ytp-grid-scrolling',
  closedAfterScrolling: 'html5-video-player ytp-grid-scrollable ytp-fullscreen ytp-grid-scrolling ytp-fullscreen-grid-peeking',
  otherInterface: 'html5-video-player ytp-fullscreen ytp-grid-scrollable ytp-grid-scrolling'
};
const playerWithClasses = classes => new FakeElement('div', { classes: classes.split(' ') });

test('estado nativo da grade é lido pelas classes reais do player', () => {
  const read = gridCtx.readNativeGridOpen;
  assert.equal(read(playerWithClasses(CAPTURED_PLAYER_CLASSES.closed)), false);
  assert.equal(read(playerWithClasses(CAPTURED_PLAYER_CLASSES.open)), true);
  assert.equal(read(playerWithClasses(CAPTURED_PLAYER_CLASSES.openScrolling)), true);
  assert.equal(read(playerWithClasses(CAPTURED_PLAYER_CLASSES.closedAfterScrolling)), false, 'ytp-grid-scrolling persiste após fechar');
  assert.equal(read(playerWithClasses(CAPTURED_PLAYER_CLASSES.otherInterface)), null, 'sem as classes: usa a reserva');
  assert.equal(read(null), null);
});

test('fechamento (reserva) é reconhecido só pela classe, em qualquer idioma', () => {
  const { grid, card } = gridTree();
  const isDismiss = gridCtx.isDismissThumbsButton;
  assert.equal(isDismiss(new FakeElement('button', { classes: ['ytp-grid-close-button'] })), false, 'fora da grade');
  assert.equal(isDismiss(new FakeElement('button', { classes: ['ytp-grid-close-button'], parent: grid })), true);
  assert.equal(isDismiss(new FakeElement('button', { classes: ['ytp-dismiss'], parent: grid })), true);
  assert.equal(isDismiss(new FakeElement('button', { classes: ['ytp-closet-tour'], parent: grid })), false, 'palavra parcial');
  assert.equal(isDismiss(new FakeElement('button', { attrs: { 'aria-label': 'Fechar' }, parent: grid })), false, 'rótulos não são usados');
  assert.equal(isDismiss(new FakeElement('button', { attrs: { 'aria-label': 'Ocultar vídeos' }, parent: grid })), false);
  assert.equal(isDismiss(new FakeElement('button', { classes: ['ytp-close'], parent: card })), false, 'dentro de cartão');
  const svgLike = new FakeElement('button', { classes: ['ytp-grid-close-button'], parent: grid });
  Object.defineProperty(svgLike, 'className', { get: () => ({ baseVal: 'ytp-grid-close-button' }) });
  assert.equal(isDismiss(svgLike), true, 'classe lida pelo atributo, compatível com SVGAnimatedString');
});

test('alternância (reserva) reconhece só o botão de expansão pela classe', () => {
  const { card } = gridTree();
  const getToggle = gridCtx.getMoreVideosButton;
  // Atributos reais do botão com a grade aberta: o rótulo muda, a classe não.
  const expand = new FakeElement('button', {
    classes: ['ytp-fullscreen-grid-expand-button', 'ytp-button'],
    attrs: { 'aria-label': 'Ocultar vídeos', title: 'Mais vídeos (v)', 'data-title-no-tooltip': 'Ocultar vídeos' }
  });
  const icon = new FakeElement('span', { parent: expand });
  assert.equal(getToggle(expand), expand);
  assert.equal(getToggle(icon), expand, 'clique em filho do botão');
  assert.equal(getToggle(new FakeElement('button', { attrs: { 'aria-label': 'Mais vídeos' } })), null, 'rótulo sem a classe');
  assert.equal(getToggle(new FakeElement('button', { attrs: { title: 'More videos' } })), null);
  assert.equal(getToggle(new FakeElement('button', { text: 'Mais vídeos' })), null);
  const inCard = new FakeElement('span', { classes: ['ytp-fullscreen-grid-expand-button'], parent: card });
  assert.equal(getToggle(inCard), null, 'cartão de vídeo');
});

test('clique no botão de fechar encerra o modo sem passar pela alternância', () => {
  const { grid } = gridTree();
  const closeButton = new FakeElement('button', { classes: ['ytp-grid-close-button'], parent: grid });
  const calls = { reset: 0, nextFrame: 0 };
  const ctx = load({
    consts: [...gridConsts, 'THUMBS_STATE'],
    vars: { fullscreenThumbsState: 'active' },
    functions: ['readNativeGridOpen', 'getMoreVideosButton', 'isDismissThumbsButton', 'handleDocumentClick'],
    globals: {
      Element: FakeElement,
      getEventTargetElement: () => closeButton,
      isFromSettingsUi: () => false,
      getPlayerFromEvent: () => playerWithClasses(CAPTURED_PLAYER_CLASSES.otherInterface),
      getCurrentPlayer: () => ({}),
      isPlayerFullscreen: () => true,
      resetFullscreenThumbsMode() { calls.reset++; },
      withFullscreenPlayerNextFrame() { calls.nextFrame++; }
    }
  });
  ctx.handleDocumentClick({});
  assert.deepEqual(calls, { reset: 1, nextFrame: 0 });
});

function runFallbackClick(target, { state = 'volume', playerClasses = CAPTURED_PLAYER_CLASSES.otherInterface } = {}) {
  const calls = { reset: 0, activate: 0 };
  const ctx = load({
    consts: [...gridConsts, 'THUMBS_STATE'],
    vars: { fullscreenThumbsState: state },
    functions: ['readNativeGridOpen', 'getMoreVideosButton', 'isDismissThumbsButton', 'handleDocumentClick'],
    globals: {
      Element: FakeElement,
      getEventTargetElement: () => target,
      isFromSettingsUi: () => false,
      getPlayerFromEvent: () => playerWithClasses(playerClasses),
      getCurrentPlayer: () => null,
      isPlayerFullscreen: () => true,
      resetFullscreenThumbsMode() { calls.reset++; },
      activateFullscreenThumbsMode() { calls.activate++; },
      withFullscreenPlayerNextFrame() {}
    }
  });
  ctx.handleDocumentClick({});
  return calls;
}

test('reserva: o botão de expansão alterna o modo sem depender de aria-expanded', () => {
  const expand = new FakeElement('button', { classes: ['ytp-fullscreen-grid-expand-button'] });
  assert.deepEqual(runFallbackClick(expand, { state: 'volume' }), { reset: 0, activate: 1 });
  assert.deepEqual(runFallbackClick(expand, { state: 'active' }), { reset: 1, activate: 0 });
});

test('com estado nativo disponível, cliques não alteram o modo do userscript', () => {
  const expand = new FakeElement('button', { classes: ['ytp-fullscreen-grid-expand-button'] });
  for (const playerClasses of [CAPTURED_PLAYER_CLASSES.open, CAPTURED_PLAYER_CLASSES.closed]) {
    assert.deepEqual(runFallbackClick(expand, { playerClasses }), { reset: 0, activate: 0 });
  }
});

function makeResolveContext({ state = 'volume', classes, visible = false, activatedAt = 0, now = 1000 }) {
  const ctx = load({
    consts: ['THUMBS_STATE', 'THUMBS_OPEN_TIMEOUT_MS', 'THUMBS_EXIT_CHECK_DELAY_MS', 'GRID_OPEN_CLASS', 'GRID_CLOSED_CLASS'],
    vars: {
      fullscreenThumbsState: state, fullscreenThumbsActivatedAt: activatedAt, fullscreenThumbsOpeningTimer: null,
      fullscreenThumbsSyncTimer: null, fullscreenThumbsSyncFrame: null,
      fullscreenThumbsObserver: null, fullscreenThumbsObservedPlayer: null
    },
    functions: ['readNativeGridOpen', 'isThumbsOpeningTimedOut', 'cancelThumbsOpeningTimeout', 'markFullscreenThumbsActive',
      'resetFullscreenThumbsMode', 'resolveThumbsWheelMode'],
    globals: {
      Date: { now: () => now },
      clearTimeout() {}, cancelAnimationFrame() {},
      isPlayerFullscreen: () => true,
      hasAnyVisibleThumbsShelf: () => visible,
      scheduleFullscreenThumbsSync() {}
    }
  });
  return { ctx, player: playerWithClasses(classes) };
}

test('roda segue o estado nativo: grade aberta → thumbnails, fechada → volume', () => {
  for (const [classes, expected] of [
    [CAPTURED_PLAYER_CLASSES.open, true], [CAPTURED_PLAYER_CLASSES.openScrolling, true],
    [CAPTURED_PLAYER_CLASSES.closed, false], [CAPTURED_PLAYER_CLASSES.closedAfterScrolling, false]
  ]) {
    const { ctx, player } = makeResolveContext({ classes });
    assert.equal(ctx.resolveThumbsWheelMode(player), expected, classes);
  }
});

test('grade fechada em peeking com cartões visíveis devolve a roda ao volume e limpa a reserva', () => {
  const { ctx, player } = makeResolveContext({ state: 'active', classes: CAPTURED_PLAYER_CLASSES.closedAfterScrolling, visible: true });
  assert.equal(ctx.resolveThumbsWheelMode(player), false);
  assert.equal(ctx.__get('fullscreenThumbsState'), 'volume');
});

test('sem classes nativas, a reserva continua valendo', () => {
  const idle = makeResolveContext({ classes: CAPTURED_PLAYER_CLASSES.otherInterface });
  assert.equal(idle.ctx.resolveThumbsWheelMode(idle.player), false);
  const active = makeResolveContext({ state: 'active', classes: CAPTURED_PLAYER_CLASSES.otherInterface });
  assert.equal(active.ctx.resolveThumbsWheelMode(active.player), true);
  const opening = makeResolveContext({ state: 'opening', classes: CAPTURED_PLAYER_CLASSES.otherInterface, visible: true, activatedAt: 900 });
  assert.equal(opening.ctx.resolveThumbsWheelMode(opening.player), true);
  assert.equal(opening.ctx.__get('fullscreenThumbsState'), 'active');
});

test('tecla V só é tratada pelo userscript quando não há estado nativo', () => {
  for (const [classes, expectedActivations] of [[CAPTURED_PLAYER_CLASSES.closed, 0], [CAPTURED_PLAYER_CLASSES.otherInterface, 1]]) {
    let activations = 0;
    const ctx = load({
      consts: ['THUMBS_STATE', 'GRID_OPEN_CLASS', 'GRID_CLOSED_CLASS'],
      vars: { fullscreenThumbsState: 'volume' },
      functions: ['readNativeGridOpen', 'handleFullscreenThumbsShortcut'],
      globals: {
        Element: FakeElement,
        isFromSettingsUi: () => false,
        getCurrentPlayer: () => playerWithClasses(classes),
        isPlayerFullscreen: () => true,
        resetFullscreenThumbsMode() {},
        activateFullscreenThumbsMode() { activations++; }
      }
    });
    ctx.handleFullscreenThumbsShortcut({ key: 'v', target: new FakeElement('body') });
    assert.equal(activations, expectedActivations, classes);
  }
});

test('sem cartões, classes de rolagem da grade não indicam grade visível', () => {
  const ctx = load({
    consts: ['THUMB_CARD_SELECTOR', 'THUMBS_STATE'],
    vars: { fullscreenThumbsState: 'opening' },
    functions: ['hasAnyVisibleThumbsShelf']
  });
  const player = playerWithClasses(CAPTURED_PLAYER_CLASSES.closedAfterScrolling);
  player.querySelectorAll = () => [];
  assert.equal(ctx.hasAnyVisibleThumbsShelf(player), false);
});

test('cliques no modal de configurações são ignorados pela lógica da grade', () => {
  const calls = { reset: 0, nextFrame: 0 };
  const ctx = load({
    consts: [...gridConsts, 'THUMBS_STATE'],
    vars: { fullscreenThumbsState: 'active' },
    functions: ['readNativeGridOpen', 'getMoreVideosButton', 'isDismissThumbsButton', 'handleDocumentClick'],
    globals: {
      Element: FakeElement,
      getEventTargetElement: () => new FakeElement('div', { attrs: { id: 'vm-youtube-settings' } }),
      readNativeGridOpen: () => null,
      isFromSettingsUi: () => true,
      getPlayerFromEvent: () => ({}),
      getCurrentPlayer: () => ({}),
      isPlayerFullscreen: () => true,
      resetFullscreenThumbsMode() { calls.reset++; },
      withFullscreenPlayerNextFrame() { calls.nextFrame++; }
    }
  });
  ctx.handleDocumentClick({});
  assert.deepEqual(calls, { reset: 0, nextFrame: 0 });
});

// --- Prazo de abertura da grade -------------------------------------------------

function makeOpeningTimeoutContext() {
  const timers = new Map();
  let nextId = 1;
  let syncs = 0;
  const ctx = load({
    consts: ['THUMBS_STATE', 'THUMBS_OPEN_TIMEOUT_MS', 'THUMBS_EXIT_CHECK_DELAY_MS'],
    vars: {
      fullscreenThumbsState: 'opening', fullscreenThumbsActivatedAt: 1, fullscreenThumbsOpeningTimer: null,
      fullscreenThumbsSyncTimer: null, fullscreenThumbsSyncFrame: null,
      fullscreenThumbsObserver: null, fullscreenThumbsObservedPlayer: null
    },
    functions: ['cancelThumbsOpeningTimeout', 'scheduleThumbsOpeningTimeout', 'markFullscreenThumbsActive', 'resetFullscreenThumbsMode'],
    globals: {
      setTimeout(callback, delay) { const id = nextId++; timers.set(id, { callback, delay }); return id; },
      clearTimeout(id) { timers.delete(id); },
      cancelAnimationFrame() {},
      syncFullscreenThumbsState() { syncs++; }
    }
  });
  return { ctx, timers, syncs: () => syncs };
}

test('estado OPENING agenda a própria verificação de prazo', () => {
  const { ctx, timers, syncs } = makeOpeningTimeoutContext();
  ctx.scheduleThumbsOpeningTimeout();
  assert.equal(timers.size, 1);
  const [{ callback, delay }] = timers.values();
  assert.ok(delay > ctx.__get('THUMBS_OPEN_TIMEOUT_MS'));
  callback();
  assert.equal(syncs(), 1);
});

test('prazo de abertura é cancelado ao ativar ou encerrar o modo', () => {
  for (const action of ['markFullscreenThumbsActive', 'resetFullscreenThumbsMode']) {
    const { ctx, timers } = makeOpeningTimeoutContext();
    ctx.scheduleThumbsOpeningTimeout();
    ctx[action]();
    assert.equal(timers.size, 0, action);
    assert.equal(ctx.__get('fullscreenThumbsOpeningTimer'), null, action);
  }
});

test('OPENING sem grade visível volta a VOLUME quando o prazo vence (sincronização real)', () => {
  let now = 1000;
  const timers = new Map();
  let nextId = 1;
  const ctx = load({
    consts: ['THUMBS_STATE', 'THUMBS_OPEN_TIMEOUT_MS', 'THUMBS_EXIT_CHECK_DELAY_MS'],
    vars: {
      fullscreenThumbsState: 'opening', fullscreenThumbsActivatedAt: 1000, fullscreenThumbsOpeningTimer: null,
      fullscreenThumbsSyncTimer: null, fullscreenThumbsSyncFrame: null,
      fullscreenThumbsObserver: null, fullscreenThumbsObservedPlayer: null
    },
    functions: ['isThumbsOpeningTimedOut', 'cancelThumbsOpeningTimeout', 'scheduleThumbsOpeningTimeout',
      'markFullscreenThumbsActive', 'resetFullscreenThumbsMode', 'syncFullscreenThumbsState'],
    globals: {
      Date: { now: () => now },
      setTimeout(callback, delay) { const id = nextId++; timers.set(id, { callback, delay }); return id; },
      clearTimeout(id) { timers.delete(id); },
      cancelAnimationFrame() {},
      getCurrentPlayer: () => ({}),
      isPlayerFullscreen: () => true,
      hasAnyVisibleThumbsShelf: () => false
    }
  });
  ctx.scheduleThumbsOpeningTimeout();
  ctx.syncFullscreenThumbsState();
  assert.equal(ctx.__get('fullscreenThumbsState'), 'opening', 'antes do prazo continua abrindo');
  const [{ callback, delay }] = timers.values();
  now += delay;
  callback();
  assert.equal(ctx.__get('fullscreenThumbsState'), 'volume');
  assert.equal(ctx.__get('fullscreenThumbsOpeningTimer'), null);
});

test('OPENING com grade visível passa a ACTIVE e cancela o prazo', () => {
  const timers = new Map();
  const ctx = load({
    consts: ['THUMBS_STATE', 'THUMBS_OPEN_TIMEOUT_MS', 'THUMBS_EXIT_CHECK_DELAY_MS'],
    vars: {
      fullscreenThumbsState: 'opening', fullscreenThumbsActivatedAt: 1000, fullscreenThumbsOpeningTimer: null,
      fullscreenThumbsSyncTimer: null, fullscreenThumbsSyncFrame: null,
      fullscreenThumbsObserver: null, fullscreenThumbsObservedPlayer: null
    },
    functions: ['isThumbsOpeningTimedOut', 'cancelThumbsOpeningTimeout', 'scheduleThumbsOpeningTimeout',
      'markFullscreenThumbsActive', 'resetFullscreenThumbsMode', 'syncFullscreenThumbsState'],
    globals: {
      Date: { now: () => 1100 },
      setTimeout(callback) { timers.set(1, callback); return 1; },
      clearTimeout(id) { timers.delete(id); },
      cancelAnimationFrame() {},
      getCurrentPlayer: () => ({}),
      isPlayerFullscreen: () => true,
      hasAnyVisibleThumbsShelf: () => true
    }
  });
  ctx.scheduleThumbsOpeningTimeout();
  ctx.syncFullscreenThumbsState();
  assert.equal(ctx.__get('fullscreenThumbsState'), 'active');
  assert.equal(timers.size, 0);
});

// --- Seleção do player -----------------------------------------------------------

class FakePlayer {
  constructor(id, { visible = true, playing = false, fullscreen = false } = {}) {
    this.id = id;
    this.visible = visible;
    this.isConnected = true;
    this.fullscreen = fullscreen;
    this.classList = { contains: name => name === 'ytp-fullscreen' && this.fullscreen };
    this.video = { readyState: playing ? 4 : 0, paused: !playing };
  }
  getVolume() { return 25; }
  setVolume() {}
  getBoundingClientRect() { return this.visible ? { width: 640, height: 360 } : { width: 0, height: 0 }; }
  querySelector(selector) { return selector === 'video' ? this.video : null; }
  contains(element) { return element === this; }
}

function makePlayerContext(players, { primary = null, cached = null, shorts = null, pathname = '/watch' } = {}) {
  const fakeDocument = {
    fullscreenElement: null,
    querySelector(selector) {
      if (selector === '#movie_player') return primary;
      if (selector === '#shorts-player') return shorts;
      if (selector.endsWith('.ytp-fullscreen')) return players.find(p => p.fullscreen) || null;
      return null;
    },
    querySelectorAll() { return players; }
  };
  return load({
    consts: ['PLAYER_SELECTOR', 'PRIMARY_PLAYER_SELECTOR', 'SHORTS_PLAYER_SELECTOR', 'INLINE_PREVIEW_SELECTOR', 'SHORTS_PATH_PREFIX'],
    vars: { cachedCurrentPlayer: cached },
    functions: ['isInlinePreviewPlayer', 'isUsablePlayer', 'isShortsPage', 'findFullscreenPlayer', 'findPrimaryPlayer', 'isCurrentPlayerReference', 'getCurrentPlayer'],
    globals: { document: fakeDocument, Element: class {}, location: { pathname, search: '' } }
  });
}

test('cache descarta player auxiliar quando #movie_player continua disponível', () => {
  const auxiliary = new FakePlayer('auxiliary', { playing: true });
  const primary = new FakePlayer('movie_player');
  const ctx = makePlayerContext([auxiliary, primary], { primary, cached: auxiliary });
  assert.equal(ctx.isCurrentPlayerReference(auxiliary), false);
  assert.equal(ctx.getCurrentPlayer(), primary);
});

test('player em tela cheia tem prioridade mesmo depois de um player tocando', () => {
  const playing = new FakePlayer('playing', { playing: true });
  const fullscreen = new FakePlayer('fullscreen', { fullscreen: true });
  const primary = new FakePlayer('movie_player');
  const ctx = makePlayerContext([playing, fullscreen, primary], { primary });
  assert.equal(ctx.getCurrentPlayer(true), fullscreen);
});

test('sem player principal, prefere visível tocando e ignora invisíveis', () => {
  const hidden = new FakePlayer('hidden', { visible: false, playing: true });
  const idle = new FakePlayer('idle');
  const playing = new FakePlayer('playing', { playing: true });
  const ctx = makePlayerContext([hidden, idle, playing]);
  assert.equal(ctx.getCurrentPlayer(true), playing);
  const onlyHidden = makePlayerContext([hidden]);
  assert.equal(onlyHidden.getCurrentPlayer(true), hidden, 'recorre a qualquer player utilizável');
});

// --- MutationObserver ------------------------------------------------------------

class MutationElement {
  constructor({ childCard = false, matches = false } = {}) { this.childCard = childCard; this.matchesValue = matches; }
  matches() { return this.matchesValue; }
  querySelector(selector) { return this.childCard && selector.includes('videowall-still') ? {} : null; }
  closest() { return null; }
}

test('filtro reconhece mudança de classe em ancestral de thumbnail e ignora estilo', () => {
  const ctx = load({
    consts: ['THUMB_CARD_SELECTOR', 'THUMB_GRID_SELECTOR', 'THUMB_RELEVANT_SELECTOR'],
    functions: ['nodeContainsThumbs', 'isRelevantThumbsMutation'],
    globals: { Element: MutationElement }
  });
  const player = new MutationElement();
  const ancestor = new MutationElement({ childCard: true });
  const check = attributeName => ctx.isRelevantThumbsMutation({ type: 'attributes', attributeName, target: ancestor }, player);
  assert.equal(check('class'), true);
  assert.equal(check('hidden'), true);
  assert.equal(check('style'), false);
  assert.equal(check('title'), false);
  assert.equal(ctx.isRelevantThumbsMutation({ type: 'attributes', attributeName: 'style', target: player }, player), true);
});

test('observer não acompanha atributos de estilo', () => {
  let options = null;
  const ctx = load({
    consts: ['THUMBS_STATE'],
    vars: { fullscreenThumbsState: 'opening', fullscreenThumbsObserver: null, fullscreenThumbsObservedPlayer: null },
    functions: ['observeFullscreenThumbs'],
    globals: {
      MutationObserver: class { observe(_target, opts) { options = opts; } disconnect() {} }
    }
  });
  ctx.observeFullscreenThumbs({});
  assert.ok(options.attributeFilter.includes('class'));
  assert.ok(!options.attributeFilter.includes('style'));
});

// --- Indicador -----------------------------------------------------------------

test('estado de temporizadores é isolado por indicador', () => {
  const ctx = load({ vars: { overlayTimersByElement: new WeakMap() }, functions: ['getOverlayTimerState'] });
  const first = ctx.getOverlayTimerState({});
  const secondElement = {};
  const second = ctx.getOverlayTimerState(secondElement);
  assert.notEqual(first, second);
  assert.equal(ctx.getOverlayTimerState(secondElement), second);
});

test('ícone do indicador reflete mudo e faixa de volume', () => {
  const ctx = load({ functions: ['getVolumeIcon'] });
  assert.equal(ctx.getVolumeIcon(40, true), '🔇');
  assert.equal(ctx.getVolumeIcon(0, false), '🔇');
  assert.equal(ctx.getVolumeIcon(49, false), '🔉');
  assert.equal(ctx.getVolumeIcon(50, false), '🔊');
  assert.equal(ctx.getVolumeIcon(30, null), '🔉', 'mudo desconhecido segue a faixa de volume');
  assert.equal(ctx.getVolumeIcon(80, null), '🔊');
  assert.equal(ctx.getVolumeIcon(0, null), '🔇');
});

// --- Volume padrão automático ("opção A": temporário, não persistente) -------------

test('volume padrão automático altera só o player e não persiste a preferência', () => {
  let currentVolume = 15;
  let persisted = false;
  const player = { isConnected: true, getVolume: () => currentVolume, setVolume(v) { currentVolume = v; } };
  const ctx = load({
    consts: ['DEFAULT_VOLUME_MAX_ATTEMPTS', 'DEFAULT_VOLUME_RETRY_MS', 'DEFAULT_VOLUME_TOLERANCE', 'INLINE_PREVIEW_SELECTOR'],
    vars: { defaultVolumeRetryTimer: null, defaultVolumeToken: 4, lastDefaultVideoId: null },
    functions: ['isInlinePreviewPlayer', 'isUsablePlayer', 'trySetPlayerVolume', 'applyDefaultVolume'],
    globals: {
      getVideoId: () => 'video-A',
      settings: { enableDefaultVolume: true, defaultVolume: 42 },
      getCurrentPlayer: () => player,
      cancelDefaultVolumeRetry() {},
      persistYouTubeVolumePreference() { persisted = true; },
      schedulePersistYouTubeVolumePreference() { persisted = true; },
      setTimeout() { return 1; }
    }
  });
  ctx.applyDefaultVolume(4, 'video-A');
  assert.equal(currentVolume, 42);
  assert.equal(ctx.__get('lastDefaultVideoId'), 'video-A');

  ctx.settings.enableDefaultVolume = false;
  currentVolume = 19;
  ctx.applyDefaultVolume(4, 'video-A');
  assert.equal(currentVolume, 19);
  assert.equal(persisted, false);
});

test('volume padrão automático respeita o token e o limite de tentativas', () => {
  let scheduled = 0;
  const ctx = load({
    consts: ['DEFAULT_VOLUME_MAX_ATTEMPTS', 'DEFAULT_VOLUME_RETRY_MS', 'DEFAULT_VOLUME_TOLERANCE', 'INLINE_PREVIEW_SELECTOR'],
    vars: { defaultVolumeRetryTimer: null, defaultVolumeToken: 2, lastDefaultVideoId: null },
    functions: ['isInlinePreviewPlayer', 'isUsablePlayer', 'trySetPlayerVolume', 'applyDefaultVolume'],
    globals: {
      getVideoId: () => 'video-B',
      settings: { enableDefaultVolume: true, defaultVolume: 42 },
      getCurrentPlayer: () => null,
      cancelDefaultVolumeRetry() {},
      setTimeout() { scheduled++; return 1; }
    }
  });
  ctx.applyDefaultVolume(1, 'video-B');
  assert.equal(scheduled, 0, 'token obsoleto não agenda nova tentativa');
  ctx.applyDefaultVolume(2, 'video-B', 29);
  assert.equal(scheduled, 1);
  ctx.applyDefaultVolume(2, 'video-B', 30);
  assert.equal(scheduled, 1, 'para após o limite de tentativas');
});

// --- Interação manual ----------------------------------------------------------------

function makeInteractionContext(body, { pathname = '/watch' } = {}) {
  let manual = 0;
  const ctx = load({
    consts: ['PLAYER_SELECTOR', 'VOLUME_CONTROL_SELECTOR', 'VOLUME_SHORTCUT_KEYS', 'SETTINGS_ID', 'SETTINGS_EDITOR_ATTRIBUTE', 'SETTINGS_UI_SELECTOR', 'SHORTS_PATH_PREFIX', 'SHORTS_NAVIGATION_KEYS'],
    functions: ['getEventPath', 'getEventTargetElement', 'isFromSettingsUi', 'isShortsPage', 'handleUserVolumeInteraction'],
    globals: {
      Element: FakeElement,
      location: { pathname, search: '' },
      document: { body, documentElement: new FakeElement('html') },
      getVideoId: () => 'video-1',
      markManualVolumeInteraction() { manual++; }
    }
  });
  return { ctx, manual: () => manual };
}

test('atalhos de volume com foco no documento cancelam o volume automático', () => {
  const body = new FakeElement('body');
  const { ctx, manual } = makeInteractionContext(body);
  ctx.handleUserVolumeInteraction({ type: 'keydown', key: 'ArrowUp', target: body });
  assert.equal(manual(), 1);
  ctx.handleUserVolumeInteraction({ type: 'keydown', key: 'a', target: body });
  assert.equal(manual(), 1);
});

test('teclas dentro do modal de configurações não contam como interação de volume', () => {
  const body = new FakeElement('body');
  const host = new FakeElement('div', { attrs: { id: 'vm-youtube-settings' }, parent: body });
  const { ctx, manual } = makeInteractionContext(body);
  ctx.handleUserVolumeInteraction({ type: 'keydown', key: 'ArrowUp', target: host });
  assert.equal(manual(), 0);
});

test('nos Shorts, ↑/↓ trocam de vídeo e não contam como interação de volume; M continua contando', () => {
  const body = new FakeElement('body');
  const { ctx, manual } = makeInteractionContext(body, { pathname: '/shorts/abcdefghijk' });
  ctx.handleUserVolumeInteraction({ type: 'keydown', key: 'ArrowUp', target: body });
  ctx.handleUserVolumeInteraction({ type: 'keydown', key: 'ArrowDown', target: body });
  assert.equal(manual(), 0);
  ctx.handleUserVolumeInteraction({ type: 'keydown', key: 'm', target: body });
  assert.equal(manual(), 1);
});

// --- Identificação do vídeo (rotas e player) ------------------------------------------

function makeVideoIdContext(pathname, search = '', currentPlayer = null) {
  return load({
    consts: ['VIDEO_ID_PATTERN', 'VIDEO_PATH_PATTERNS'],
    functions: ['getVideoIdFromUrl', 'getPlayerVideoId', 'getVideoId'],
    globals: { location: { pathname, search }, URLSearchParams, getCurrentPlayer: () => currentPlayer }
  });
}

const VIDEO_URL_CASES = [
  ['/watch', '?v=7k3_EkTx1zk', '7k3_EkTx1zk'],
  ['/watch', '?v=7k3_EkTx1zk&t=42s&list=PL123', '7k3_EkTx1zk'],
  ['/watch', '?list=PL123', null],
  ['/watch', '?v=curto', null],
  ['/live/7k3_EkTx1zk', '', '7k3_EkTx1zk'],
  ['/live/7k3_EkTx1zk', '?si=abc123', '7k3_EkTx1zk'],
  ['/live/7k3_EkTx1zk/', '', '7k3_EkTx1zk'],
  ['/shorts/aB-_0123456', '', 'aB-_0123456'],
  ['/embed/7k3_EkTx1zk', '?autoplay=1', '7k3_EkTx1zk'],
  ['/clip/UgkxAbCdEfGhIjKlMnOpQrStUvWxYz012345', '', null],
  ['/', '', null],
  ['/results', '?search_query=live', null],
  ['/@canal/live', '', null],
  ['/@canal/shorts', '', null],
  ['/live/7k3_EkTx1zkX', '', null],
  ['/feed/subscriptions', '', null]
];

test('ID pelo endereço cobre /watch, /live, /shorts e /embed e rejeita outras rotas', () => {
  for (const [pathname, search, expected] of VIDEO_URL_CASES) {
    const ctx = makeVideoIdContext(pathname, search);
    assert.equal(ctx.getVideoIdFromUrl(), expected, `${pathname}${search}`);
  }
});

test('ID pelo player tolera API ausente, exceção e valor inválido', () => {
  const ctx = makeVideoIdContext('/');
  assert.equal(ctx.getPlayerVideoId(null), null);
  assert.equal(ctx.getPlayerVideoId({}), null);
  assert.equal(ctx.getPlayerVideoId({ getVideoData() { throw new Error('x'); } }), null);
  assert.equal(ctx.getPlayerVideoId({ getVideoData: () => null }), null);
  assert.equal(ctx.getPlayerVideoId({ getVideoData: () => ({ video_id: '' }) }), null);
  assert.equal(ctx.getPlayerVideoId({ getVideoData: () => ({ video_id: 42 }) }), null);
  assert.equal(ctx.getPlayerVideoId({ getVideoData: () => ({ video_id: '7k3_EkTx1zk' }) }), '7k3_EkTx1zk');
});

test('endereço tem prioridade; sem ID no endereço vale o player (miniplayer, clipe, canal)', () => {
  const stale = { getVideoData: () => ({ video_id: 'oldVideo000' }) };
  assert.equal(makeVideoIdContext('/shorts/aB-_0123456', '', stale).getVideoId(), 'aB-_0123456');
  assert.equal(makeVideoIdContext('/', '', stale).getVideoId(), 'oldVideo000');
  assert.equal(makeVideoIdContext('/clip/Ugkx123', '', stale).getVideoId(stale), 'oldVideo000');
  assert.equal(makeVideoIdContext('/', '', null).getVideoId(), null);
});

test('wheel em /live/ID altera o volume (regressão até a 1.9.4)', () => {
  const ctx = makeVideoIdContext('/live/7k3_EkTx1zk');
  const state = runWheel({ getVideoIdImpl: player => ctx.getVideoId(player) });
  assert.equal(state.volume, 30);
  assert.equal(state.prevented, 1);
});

test('wheel no miniplayer fora de /watch usa o vídeo do player', () => {
  let requestedWith;
  const state = runWheel({ getVideoIdImpl: player => { requestedWith = player; return 'abcdefghijk'; } });
  assert.equal(requestedWith, state.player, 'o ID é pedido para o player do evento');
  assert.equal(state.volume, 30);
});

test('wheel sem vídeo identificável ou fora de um player não é consumido', () => {
  const noId = runWheel({ getVideoIdImpl: () => null });
  assert.equal(noId.volume, 25);
  assert.equal(noId.prevented, 0);
  const noPlayer = runWheel({ noPlayer: true });
  assert.equal(noPlayer.volume, 25);
  assert.equal(noPlayer.prevented, 0);
});

test('prévias de miniaturas nunca são players utilizáveis', () => {
  const ctx = load({
    consts: ['INLINE_PREVIEW_SELECTOR', 'PLAYER_SELECTOR'],
    functions: ['isInlinePreviewPlayer', 'isUsablePlayer', 'getPlayer'],
    globals: { Element: FakeElement }
  });
  const makePlayer = parent => Object.assign(
    new FakeElement('div', { classes: ['html5-video-player'], parent }),
    { getVolume: () => 50, setVolume() {} }
  );
  const shell = tag => new FakeElement(tag);
  assert.equal(ctx.isUsablePlayer(makePlayer(shell('ytd-watch-flexy'))), true);
  for (const container of [shell('ytd-video-preview'),
    new FakeElement('div', { attrs: { id: 'inline-preview-player' } }),
    new FakeElement('div', { attrs: { id: 'inline-player' } })]) {
    const player = makePlayer(container);
    assert.equal(ctx.isUsablePlayer(player), false);
    assert.equal(ctx.getPlayer(player), null);
  }
});

test('nos Shorts o player principal é o #shorts-player, não um #movie_player oculto', () => {
  const hiddenMovie = new FakePlayer('movie_player', { visible: false });
  const shorts = new FakePlayer('shorts-player', { playing: true });
  const ctx = makePlayerContext([hiddenMovie, shorts], { primary: hiddenMovie, shorts, pathname: '/shorts/aB-_0123456' });
  assert.equal(ctx.getCurrentPlayer(true), shorts);
  assert.equal(ctx.isCurrentPlayerReference(hiddenMovie), false);
  const watch = makePlayerContext([hiddenMovie, shorts], { primary: hiddenMovie, shorts, pathname: '/watch' });
  assert.equal(watch.getCurrentPlayer(true), hiddenMovie);
});

// --- Interface de configurações (estrutura) -------------------------------------------

test('modal associa labels, isola teclado e contém o foco', () => {
  const openSettings = extractFunction('openSettings');
  assert.match(openSettings, /for \(const type of \['keydown', 'keyup', 'keypress'\]\)/);
  assert.match(openSettings, /event\.stopPropagation\(\)/);
  assert.match(openSettings, /getSettingsMountRoot\(\)/);
  assert.match(openSettings, /for \(const type of SETTINGS_ISOLATED_POINTER_EVENTS\)/);
  assert.match(extractFunction('openInlineNumberEditor'), /SETTINGS_ISOLATED_POINTER_EVENTS/);
  const isolated = vm.runInNewContext(`${extractConst('SETTINGS_ISOLATED_POINTER_EVENTS')}; SETTINGS_ISOLATED_POINTER_EVENTS`);
  for (const type of ['click', 'pointerdown', 'wheel']) assert.ok(isolated.includes(type), type);
  assert.match(extractFunction('createRangeSettingControl'), /createEl\('label', \{ for: inputId/);
  assert.match(extractFunction('handleSettingsTab'), /shadow\.activeElement/);
  assert.match(extractFunction('openInlineNumberEditor'), /addEventListener\('resize', onResize\)/);
});

function makeInlineNumberEditorContext() {
  const created = [];
  const listeners = new Map();
  const additions = [];
  const removals = [];
  const commits = [];
  let closes = 0;

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle() {
      return {
        getPropertyValue: () => '',
        color: '#18181b',
        fontFamily: 'Arial',
        fontSize: '13px'
      };
    },
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
      additions.push({ type, callback });
    },
    removeEventListener(type, callback) {
      removals.push({ type, callback });
      listeners.get(type)?.delete(callback);
    },
    dispatch(type) {
      for (const callback of [...(listeners.get(type) || [])]) callback();
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    }
  };

  function createEl(tag, properties = {}) {
    const elementListeners = new Map();
    const element = {
      tagName: tag.toUpperCase(),
      value: properties.value ?? '',
      style: {},
      addEventListener(type, callback) {
        if (!elementListeners.has(type)) elementListeners.set(type, []);
        elementListeners.get(type).push(callback);
      },
      trigger(type, event = {}) {
        for (const callback of elementListeners.get(type) || []) {
          callback({
            preventDefault() {},
            stopPropagation() {},
            ...event
          });
        }
      },
      append() {},
      remove() { this.removed = true; },
      select() { this.selected = true; }
    };
    created.push(element);
    return element;
  }

  const valueEl = {
    style: {},
    getBoundingClientRect: () => ({ height: 20, right: 200, top: 100 }),
    closest: () => ({})
  };
  const mountRoot = { appendChild() {} };
  const context = load({
    functions: ['openInlineNumberEditor'],
    vars: { activeInlineEditor: null },
    globals: {
      SETTING_SPECS: { inlineTest: { min: 0, max: 100, step: 1, unit: '%' } },
      SETTINGS_EDITOR_ATTRIBUTE: 'data-test-editor',
      SETTINGS_ISOLATED_POINTER_EVENTS: ['click', 'wheel'],
      Z_INDEX_INLINE_EDITOR: '2147483647',
      window: fakeWindow,
      createEl,
      setImportantStyles() {},
      normalizeSettingValue: (_key, value) => Math.max(0, Math.min(100, Number(value))),
      stopEventPropagation: event => event.stopPropagation(),
      focusElement() {}
    }
  });

  function openEditor() {
    context.openInlineNumberEditor({
      shadow: {},
      valueEl,
      settingKey: 'inlineTest',
      label: 'Valor',
      getCurrent: () => 25,
      onCommit: value => commits.push(value),
      mountRoot,
      onClose: () => { closes++; }
    });
    return created.filter(element => element.tagName === 'INPUT').at(-1);
  }

  return {
    openEditor,
    fakeWindow,
    created,
    additions,
    removals,
    commits,
    closeCount: () => closes
  };
}

function assertResizeListenerRemoved(context) {
  assert.equal(context.fakeWindow.listenerCount('resize'), 0, 'listener de resize deve ser removido');
  assert.equal(context.removals.length, context.additions.length, 'cada registro deve ter uma remoção');
  for (let index = 0; index < context.additions.length; index++) {
    assert.equal(context.removals[index].type, 'resize');
    assert.strictEqual(context.removals[index].callback, context.additions[index].callback,
      'a remoção deve usar a mesma referência do callback registrado');
  }
}

test('editor inline remove o listener de resize ao confirmar com Enter', () => {
  const context = makeInlineNumberEditorContext();
  const input = context.openEditor();
  assert.equal(context.fakeWindow.listenerCount('resize'), 1);
  input.value = '42';
  input.trigger('keydown', { key: 'Enter' });
  assert.deepEqual(context.commits, [42]);
  assert.equal(context.closeCount(), 1);
  assertResizeListenerRemoved(context);
  input.trigger('blur');
  assert.equal(context.closeCount(), 1, 'um segundo encerramento não deve executar onClose novamente');
  assert.deepEqual(context.commits, [42]);
});

test('editor inline remove o listener de resize ao cancelar com Escape', () => {
  const context = makeInlineNumberEditorContext();
  const input = context.openEditor();
  input.value = '99';
  input.trigger('keydown', { key: 'Escape' });
  assert.deepEqual(context.commits, [], 'Escape não deve confirmar o valor');
  assert.equal(context.closeCount(), 1);
  assertResizeListenerRemoved(context);
});

test('editor inline remove o listener de resize ao perder o foco', () => {
  const context = makeInlineNumberEditorContext();
  const input = context.openEditor();
  input.value = '37';
  input.trigger('blur');
  assert.deepEqual(context.commits, [37]);
  assert.equal(context.closeCount(), 1);
  assertResizeListenerRemoved(context);
});

test('editor inline confirma e remove o listener quando a janela é redimensionada', () => {
  const context = makeInlineNumberEditorContext();
  const input = context.openEditor();
  input.value = '64';
  context.fakeWindow.dispatch('resize');
  assert.deepEqual(context.commits, [64]);
  assert.equal(context.closeCount(), 1);
  assertResizeListenerRemoved(context);
  context.fakeWindow.dispatch('resize');
  assert.equal(context.closeCount(), 1, 'redimensionamentos posteriores não devem reencerrar o editor');
});

test('aberturas sucessivas do editor inline não acumulam listeners de resize', () => {
  const context = makeInlineNumberEditorContext();
  const firstInput = context.openEditor();
  assert.equal(context.fakeWindow.listenerCount('resize'), 1);
  firstInput.trigger('keydown', { key: 'Escape' });
  assert.equal(context.fakeWindow.listenerCount('resize'), 0);

  const secondInput = context.openEditor();
  assert.equal(context.fakeWindow.listenerCount('resize'), 1);
  secondInput.trigger('blur');
  assert.equal(context.fakeWindow.listenerCount('resize'), 0);
  assert.equal(context.closeCount(), 2);
  assertResizeListenerRemoved(context);
});

test('Z-Indexes da interface são centralizados e preservam os valores existentes', () => {
  const values = ['Z_INDEX_OVERLAY', 'Z_INDEX_SETTINGS', 'Z_INDEX_INLINE_EDITOR']
    .map(name => vm.runInNewContext(`${extractConst(name)}; ${name}`));
  assert.deepEqual(values, ['999999', '2147483646', '2147483647']);
  // Cada valor aparece uma única vez no código: na declaração da constante.
  // Pega literais reintroduzidos em qualquer formato (CSS, objeto JS, string, número).
  for (const value of values) {
    assert.equal(source.split(value).length - 1, 1, `${value} deve aparecer só na declaração da constante`);
  }
  assert.match(extractFunction('openSettings'), /'z-index': Z_INDEX_SETTINGS/);
  assert.match(extractFunction('openInlineNumberEditor'), /'z-index': Z_INDEX_INLINE_EDITOR/);
  assert.match(extractFunction('createOverlayElement'), /zIndex: Z_INDEX_OVERLAY/);
  const css = source.match(/const SETTINGS_CSS = `([\s\S]*?)`;/)?.[1];
  assert.ok(css, 'SETTINGS_CSS não encontrado');
  assert.doesNotMatch(css, /z-index/, 'z-index dentro do shadow root não tem efeito e não deve voltar');
});

test('estilos dinâmicos não usam cssText concatenado', () => {
  assert.doesNotMatch(source, /\.style\.cssText/);
});

test('indicadores usam atributo próprio em vez de id repetido', () => {
  assert.doesNotMatch(source, /OVERLAY_ID/);
  assert.match(extractFunction('createOverlayElement'), /\[OVERLAY_ATTRIBUTE\]: '1'/);
});

// --- Release automatizado -----------------------------------------------------------

const { extractReleaseNotes } = require(path.join(ROOT, 'scripts', 'release-notes.js'));

test('notas do release extraem apenas a seção da versão pedida', () => {
  const sample = '# Changelog\n\n## [Não publicado]\n\n## [2.0.0] - 2027-01-01\n\n### Corrigido\n- Item A.\n\n## [1.9.0]\n- Item B.\n';
  assert.equal(extractReleaseNotes(sample, '2.0.0'), '### Corrigido\n- Item A.');
  assert.equal(extractReleaseNotes(sample, '1.9.0'), '- Item B.');
  assert.equal(extractReleaseNotes(sample, '1.9'), null, 'não aceita prefixo de versão');
  assert.equal(extractReleaseNotes(sample, '3.0.0'), null);
});

test('a versão atual tem notas de release no CHANGELOG', () => {
  assert.ok(extractReleaseNotes(changelog, packageInfo.version));
});

test('workflow publica o release só a partir de main validado e com permissão restrita ao job', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'validate.yml'), 'utf8');
  const releaseJob = workflow.slice(workflow.indexOf('\n  release:'));
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.match(releaseJob, /needs: validate/);
  assert.match(releaseJob, /github\.ref == 'refs\/heads\/main'/);
  assert.match(releaseJob, /contents: write/);
  assert.match(releaseJob, /git push origin "HEAD:refs\/heads\/release"/);
  assert.doesNotMatch(releaseJob, /git push[^\n]*--force/);
  assert.match(releaseJob, /gh release create "\$TAG" youtube-volume\.user\.js/);
});

test('actions do workflow são fixadas por SHA completo e acompanhadas pelo Dependabot', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'validate.yml'), 'utf8');
  const uses = [...workflow.matchAll(/uses:\s*(\S+)/g)].map(match => match[1]);
  assert.ok(uses.length >= 4);
  for (const ref of uses) assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, ref);
  const dependabot = fs.readFileSync(path.join(ROOT, '.github', 'dependabot.yml'), 'utf8');
  assert.match(dependabot, /package-ecosystem: github-actions/);
});

// --- Inicialização completa em ambiente simulado -----------------------------------------

test('o userscript inicializa e registra seus ouvintes sem erros', () => {
  const listeners = [];
  const menu = [];
  const target = name => ({
    addEventListener(type) { listeners.push(`${name}:${type}`); },
    removeEventListener() {}
  });
  const documentElement = { hasAttribute: () => false, setAttribute() {} };
  const fakeWindow = {
    ...target('window'),
    localStorage: createStorage(),
    sessionStorage: createStorage()
  };
  fakeWindow.top = fakeWindow;
  fakeWindow.self = fakeWindow;
  const sandbox = {
    window: fakeWindow,
    document: { ...target('document'), documentElement, querySelector: () => null, querySelectorAll: () => [] },
    location: { pathname: '/', search: '' },
    URLSearchParams,
    GM_getValue: (_key, fallback) => fallback,
    GM_setValue() {},
    GM_registerMenuCommand: (name, callback) => menu.push([name, typeof callback]),
    console
  };
  vm.runInNewContext(source, sandbox, { timeout: 1000 });
  assert.deepEqual(menu, [['Configurações do controle de volume', 'function']]);
  for (const expected of ['window:wheel', 'document:click', 'document:keydown', 'document:fullscreenchange',
    'window:yt-navigate-start', 'window:yt-navigate-finish', 'window:pagehide']) {
    assert.ok(listeners.includes(expected), `ouvinte ausente: ${expected}`);
  }
});

// --- Resultado -------------------------------------------------------------------------

if (failures.length) {
  process.stdout.write(`\n${failures.length} teste(s) falharam:\n`);
  for (const { name, error } of failures) {
    process.stdout.write(`\n✗ ${name}\n${error.stack}\n`);
  }
  process.exitCode = 1;
} else {
  process.stdout.write(`\n${passed} testes passaram.\n`);
}
