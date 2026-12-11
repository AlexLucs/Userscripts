# context.md — YouTube Volume Control on Scroll

Documento de contexto técnico do projeto: o que é, como está organizado, quais decisões já foram tomadas e o que ainda precisa ser verificado. Serve de ponto de partida para retomar o trabalho (por uma pessoa ou por uma IA) sem reler todo o histórico.

- **Repositório:** https://github.com/AlexLucs/Userscripts
- **Versão atual:** 1.9.6 (2026-12-10)
- **Arquivo distribuído:** `youtube-volume.user.js` (userscript único, sem dependências)
- **Ambiente validado manualmente:** Firefox + Violentmonkey
- **Idioma:** interface, comentários e documentação em português do Brasil; a descrição do cabeçalho do userscript fica em inglês.

## Objetivo

Controlar o volume dos vídeos do YouTube com a roda do mouse sobre o player, com indicador visual, volume padrão opcional por vídeo e convivência com a grade "Mais vídeos" do modo tela cheia.

## Estrutura

```text
youtube-volume.user.js         Userscript (IIFE, 'use strict')
tests/run.js                   Testes de regressão (Node ≥ 20, sem dependências)
package.json                   Scripts check / test / validate
.github/workflows/validate.yml CI: sintaxe + testes; em main, job de release (actions fixadas por SHA)
.github/dependabot.yml         Atualização mensal das GitHub Actions
scripts/release-notes.js       Extrai a seção de uma versão do CHANGELOG
README.md                      Documentação de uso e desenvolvimento
CHANGELOG.md                   Histórico (Keep a Changelog simplificado)
context.md                     Este documento
LICENSE                        MIT
```

### Seções do userscript (na ordem do arquivo)

| Seção | Responsabilidade |
|---|---|
| Configurações padrão e constantes | `SETTING_SPECS` (fonte única de padrões, limites, passos e unidades), seletores, tempos e limiares nomeados |
| Armazenamento das configurações | `normalizeSettingValue`, `normalizeSettings`, `loadSettings`, `saveSettings` (GM_getValue/GM_setValue) |
| Seleção do player | `isUsablePlayer` (exclui prévias), `isShortsPage`, `findFullscreenPlayer`, `findPrimaryPlayer` (`#shorts-player` em `/shorts/`), `getCurrentPlayer` (com cache), `getPlayerFromEvent` |
| Grade de thumbnails em tela cheia | Estado nativo por classe (`readNativeGridOpen`); reserva com máquina de estados `VOLUME → OPENING → ACTIVE`, `MutationObserver`, `handleDocumentClick`, atalho `V` |
| Utilitários de DOM | `createEl`, `setImportantStyles`, `focusElement`, `getSettingsMountRoot` |
| Interface de configurações | Modal em Shadow DOM fechado; editor numérico flutuante fora do shadow |
| Interação manual de volume | `getVideoIdFromUrl`, `getPlayerVideoId`, `getVideoId`, `markManualVolumeInteraction`, `handleUserVolumeInteraction` |
| Indicador de volume | Um indicador por player (`data-vm-youtube-volume-overlay`), temporizadores por elemento |
| Preferência nativa `yt-player-volume` | Atualização com debounce de registros existentes e reconhecidos |
| Controle pela roda | `consumeWheelStep` (acumulador) e `handleWheel` |
| Volume padrão automático | `applyDefaultVolume` com token e tentativas limitadas |
| Navegação SPA e inicialização | `yt-navigate-start` / `yt-navigate-finish`, registro dos ouvintes |

## Decisões de projeto

1. **Sobre o player, a roda é do volume.** O evento é consumido quando: o volume mudou e foi confirmado; `setVolume()` foi aceito mas a confirmação falhou (sem persistir); o gesto de touchpad ainda não completou um passo; ou o volume está no limite. Só é devolvido ao navegador quando `setVolume()` falha ou o volume reportado não muda, quando o modo de thumbnails está ativo, ou em rolagens horizontais/com modificadores.
2. **Limites de 0%/100% (desde a 1.9.1):** o evento é sempre consumido, o volume fica no limite e o indicador aparece, com ou sem tela cheia. Na 1.8.0–1.9.0 a página rolava fora da tela cheia; o comportamento foi trocado a pedido do usuário.
3. **Volume padrão automático = "opção A".** O valor é aplicado só ao player em memória e nunca grava `yt-player-volume`. Assim, desativar o recurso devolve o usuário à preferência que o YouTube já guardava. A alternativa descartada (B) gravaria o padrão na preferência nativa.
4. **`yt-player-volume` é tratado como estrutura interna e instável.** Só registros já existentes com envelope `{ data, ... }` e `data` com `volume` numérico 0–100 (e `muted` booleano, se presente) são atualizados; campos desconhecidos são preservados; registros ausentes não são criados; formatos desconhecidos geram um aviso por armazenamento e não são sobrescritos. **Formato confirmado com amostras reais (2026-12-09):** nos dois armazenamentos `data` é string JSON `{"volume":15,"muted":false}`; o `localStorage` tem `expiration = creation + 30 dias` e o `sessionStorage` não tem `expiration`. As amostras viraram teste de regressão.
5. **Estado da grade lido das classes do player (desde a 1.9.2).** `ytp-fullscreen-grid-active` = aberta, `ytp-fullscreen-grid-peeking` = fechada; `resolveThumbsWheelMode()` lê as classes a cada evento wheel, então botão, `V`, rolagem e `Esc` são refletidos sem rastreamento próprio. Não usar a presença ou visibilidade dos cartões como sinal: eles ficam no DOM com a grade fechada e a primeira fileira aparece na tela ("peeking"). `ytp-grid-scrolling`/`ytp-grid-scrollable` também não servem: aparecem com a grade fechada.
6. **Independência de idioma.** Nenhuma detecção usa rótulos (`aria-label`, `title`) ou texto visível. **Reserva** (player sem as classes de estado): o botão de expansão (`.ytp-fullscreen-grid-expand-button`) alterna o modo a cada clique (o botão não expõe `aria-expanded`), botões de fechar são reconhecidos só por classe com limite de palavra (lida pelo atributo `class`), `V` alterna, `Esc` encerra, e há encerramento por prazo e por cartões não visíveis.
7. **Isolamento da interface:** Shadow DOM `closed`, montado em `document.fullscreenElement` (no YouTube, o `<html>`) ou no `body`, estilos com `!important` via `setProperty`, nenhum `innerHTML`. O editor numérico fica fora do shadow para receber dígitos sem acionar atalhos do YouTube. Eventos de teclado, ponteiro, clique e roda do modal e do editor param no host/editor (`SETTINGS_ISOLATED_POINTER_EVENTS`), e os handlers globais ignoram eventos vindos da interface (`isFromSettingsUi`).
8. **Distribuição pelo branch `release`.** `@updateURL`/`@downloadURL` apontam para `release`; `main` é desenvolvimento. O branch é atualizado só pelo CI, quando a versão muda, sempre por fast-forward.
9. **Estados desconhecidos não viram valores confirmados.** `readPlayerMuted()` retorna `true`/`false`/`null`; `trySetPlayerVolume()` retorna `{ applied, confirmedVolume }` (falha de `setVolume()` ≠ aplicação sem confirmação), e os chamadores decidem o comportamento; volume sem confirmação não é persistido; mudo desconhecido preserva o `muted` gravado e, no indicador, faz o ícone seguir só o volume. Convenção: `boolean` para estado confirmado, `null` para desconhecido, enum (`VOLUME_WRITE_RESULT`) para resultados com mais de duas possibilidades.
10. **Identificação do vídeo (desde a 1.9.6).** `getVideoId(player)` usa primeiro o endereço (`/watch?v=` e `VIDEO_PATH_PATTERNS`: `/live/`, `/shorts/`, `/embed/`, ID validado por `VIDEO_ID_PATTERN`) e, sem ele, `getPlayerVideoId()` (`getVideoData().video_id`), que cobre miniplayer, `/clip/` e trailer do canal. O endereço tem prioridade porque um player oculto pode guardar o vídeo anterior. Em `handleWheel` o ID é pedido para o player do evento.
11. **Prévias de miniaturas nunca são controladas.** `isUsablePlayer()` descarta players dentro de `INLINE_PREVIEW_SELECTOR`; sem isso, rolar a página inicial com o ponteiro sobre uma prévia mudaria o volume e travaria a rolagem.
12. **Shorts (desde a 1.9.6, decisão do usuário).** A roda sobre o vídeo controla o volume; trocar de Short fica para ↑/↓, botões ou rolagem fora do vídeo. Em `/shorts/` o player principal é `SHORTS_PLAYER_SELECTOR` (não um `#movie_player` oculto) e ↑/↓ não contam como interação de volume.
13. **Escopo de domínios.** `www.youtube.com` e `m.youtube.com`. Fora: embeds em outros sites e `youtube-nocookie.com` (exigiriam remover `@noframes` e ampliar o `@match`), YouTube Music (aplicativo distinto, controle de volume próprio, exigiria captura do DOM), `tv.`/`studio.`/YouTube Kids.

## Itens avaliados e não adotados (revisão externa da 1.9.0)

- Parser JavaScript (Acorn) para os testes: introduziria dependência num projeto deliberadamente sem dependências.
- Testes automatizados com Firefox + Violentmonkey: custo alto; a lista de verificação manual cobre por ora.
- Otimizar a revalidação do player: `handleWheel` usa `getPlayerFromEvent()`, não `getCurrentPlayer()`; custo desprezível.
- Restringir o `MutationObserver` a contêineres da grade: arriscado sem testes reais; o observer só fica ativo com a grade aberta.
- (Revisão da 1.9.1) Ícone próprio para mudo desconhecido: informaria menos que o ícone pela faixa de volume; helper de eventos adicional (já existem `getEventPath()`/`isFromSettingsUi()`); reorganizar o CSS; tornar as constantes da roda configuráveis.

## DOM real observado (Firefox, 2026-12-09, interface experimental "delhi-modern")

- Em tela cheia, `document.fullscreenElement` é o `<html>`; o player é reconhecido pela classe `ytp-fullscreen`.
- Classes do `#movie_player`: grade fechada → `ytp-fullscreen-grid-peeking`; aberta → `ytp-fullscreen-grid-active`; `ytp-grid-scrollable` sempre presente; `ytp-grid-scrolling` persiste depois de fechar.
- Único controle da grade: `button.ytp-fullscreen-grid-expand-button.ytp-button`, com `aria-label`/`data-title-no-tooltip` "Mais vídeos" ↔ "Ocultar vídeos", `title` fixo "Mais vídeos (v)" e sem `aria-expanded`. Não há botão de fechar separado.
- Cartões: `a.ytp-modern-videowall-still.ytp-suggestion-set`, 12 no DOM também com a grade fechada.
- Fechar a grade rolando para cima devolvia a roda ao volume já na 1.9.1 (testado pelo usuário).
- Método de captura: snapshot, por atalho de teclado, das classes do `#movie_player`, de `document.fullscreenElement` e dos atributos (`class`, `role`, `aria-label`, `title`, `data-title-no-tooltip`, `aria-expanded`) dos botões da grade, sem ler texto dos cartões. Repetir em cada estado (fechada, aberta, rolando, fechada pelo botão, aberta pela `V`) para validar outra interface.

## Constantes ajustáveis

| Constante | Valor | Observação |
|---|---:|---|
| `WHEEL_NOTCH_MIN_PIXELS` | 30 | A partir deste delta (ou `deltaMode` ≠ 0), um evento = um passo |
| `WHEEL_PIXELS_PER_STEP` | 60 | Acúmulo de deltas pequenos por passo |
| `WHEEL_IDLE_RESET_MS` | 200 | Pausa que descarta o acúmulo |
| `PERSIST_DEBOUNCE_MS` | 300 | Agrupamento da gravação em `yt-player-volume` |
| `DEFAULT_VOLUME_MAX_ATTEMPTS` / `_RETRY_MS` | 30 / 250 | ~7,5 s de tentativas por vídeo |
| `THUMBS_OPEN_TIMEOUT_MS` | 5000 | Reserva: desiste do estado OPENING se a grade não aparecer (verificação agendada própria) |
| `THUMBS_EXIT_CHECK_DELAY_MS` | 160 | Atraso da revalidação da grade |

### Camadas visuais da interface

- `Z_INDEX_OVERLAY` = `999999` (indicador de volume).
- `Z_INDEX_SETTINGS` = `2147483646` (host do modal de configurações; o CSS dentro do shadow root não usa `z-index`, que lá não teria efeito sobre a página).
- `Z_INDEX_INLINE_EDITOR` = `2147483647` (editor numérico).
- Manter a hierarquia e os valores centralizados. O teste de regressão exige que cada valor apareça uma única vez no código (na declaração da constante), em qualquer formato, e que os três pontos de uso usem as constantes.

## Forma de trabalho (combinada com o usuário)

As instruções do Project ("YT Volume Control") descrevem o fluxo: ler este arquivo primeiro, revisar → planejar por prioridade → aguardar aprovação → implementar só o aprovado → validar → versionar e documentar. Decisões registradas aqui não devem ser revertidas sem discutir com o usuário.

## Testes

- `npm run validate` = `node --check` + `node tests/run.js`.
- As funções são extraídas **por nome** (`extractFunction`, `extractConst`) e executadas em `node:vm` com dependências simuladas e um DOM mínimo (`FakeElement`, com suporte a seletores simples). Renomear uma função exige atualizar o teste correspondente.
- Restam verificações estruturais apenas para a montagem do modal (que depende de Shadow DOM real) e para a ausência de `cssText`/`OVERLAY_ID`.
- O teste de versão exige que `@version`, `SCRIPT_VERSION`, `package.json` e a primeira versão do `CHANGELOG.md` sejam idênticos.

## Fluxo de publicação

1. Atualizar a versão nos quatro lugares e registrar as mudanças em uma seção `## [X.Y.Z] - data` do `CHANGELOG.md`.
2. `npm run validate`.
3. Push em `main`. O job `release` (só em `main`, depois de `validate`, com `contents: write` apenas nele) publica se a tag `vX.Y.Z` não existir: push fast-forward para `release`, tag e GitHub Release com notas do CHANGELOG e o userscript anexado. Sem mudança de versão, nada é publicado. Também pode ser disparado manualmente (`workflow_dispatch`).

## Pendências e pontos a verificar manualmente

- [ ] 1.9.6 [verificar no navegador]: `/live/7k3_EkTx1zk` permanece como `/live/` na barra e a roda agora controla o volume; `getVideoData()` existe no `#movie_player` e no `#shorts-player`; o id do player dos Shorts é mesmo `shorts-player`; os seletores das prévias (`ytd-video-preview`, `#inline-preview-player`, `#inline-player`) correspondem ao DOM real; miniplayer, `/clip/` e trailer do canal.
- [ ] Shorts: confirmar se `yt-navigate-finish` dispara ao passar de um Short para outro. Se não disparar, o volume padrão automático só vale no primeiro Short (limitação aceita por ora).
- [ ] `m.youtube.com`: testar (o usuário fará). Verificar se o site móvel dispara `yt-navigate-start`/`-finish` e se o player expõe `getVolume`/`setVolume`.
- [x] Job `release` validado em produção (2026-12-09): `v1.9.4` publicada; `release` avançou por fast-forward (`fa034d5..960766b`); tags `v1.9.0`–`v1.9.4` existem; permissões `contents: read` no `validate` e `contents: write` só no `release`.
- [ ] Revisar e fazer merge dos PRs do Dependabot (`actions/checkout` 7.0.1 e `actions/setup-node` 7.2.0): as versões fixadas (v4.2.2/v4.4.0) usam Node.js 20, já descontinuado nos runners (aviso no log; hoje são forçadas a rodar em Node 24). Conferir que o PR mantém a fixação por SHA com comentário de versão (o teste exige SHA de 40 caracteres). Merge só muda o CI, sem nova versão do userscript.
- [ ] Testar no Firefox: em 0% e 100% a página não rola com o ponteiro sobre o vídeo e volta a rolar com o ponteiro fora do player.
- [ ] Avaliar no Firefox o touchpad (deltas pequenos e variáveis) antes de mudar `WHEEL_PIXELS_PER_STEP`. Rodas convencionais não são problema: eventos em linhas ou com |deltaY| ≥ 30 px (inclusive os ≈48 px/clique do Firefox) já contam como um passo imediato.
- [ ] Testar em tela cheia a 1.9.4: abrir e fechar a grade por botão, `V`, rolagem e `Esc`, e conferir que a roda alterna entre grade e volume de acordo (idioma não importa mais).
- [ ] Confirmar que os atalhos do YouTube escutam o teclado na fase de bolha; se usarem captura, o `stopPropagation()` no host do modal não basta.
- [ ] Testar em tela cheia: abrir o modal, rolar e clicar nele sem afetar o vídeo.
- [ ] Se algum usuário relatar a grade sem as classes `ytp-fullscreen-grid-active`/`-peeking` (outra interface), capturar o DOM e validar a reserva (o `MutationObserver` dela não observa `style`).
- [ ] Datas das versões anteriores à 1.9.0 podem ser recuperadas do histórico do Git, se desejado.
