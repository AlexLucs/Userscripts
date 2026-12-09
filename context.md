# context.md — YouTube Volume Control on Scroll

Documento de contexto técnico do projeto: o que é, como está organizado, quais decisões já foram tomadas e o que ainda precisa ser verificado. Serve de ponto de partida para retomar o trabalho (por uma pessoa ou por uma IA) sem reler todo o histórico.

- **Repositório:** https://github.com/AlexLucs/Userscripts
- **Versão atual:** 1.9.1 (2026-12-09)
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
| Seleção do player | `findFullscreenPlayer`, `findPrimaryPlayer`, `getCurrentPlayer` (com cache), `getPlayerFromEvent` |
| Grade de thumbnails em tela cheia | Máquina de estados `VOLUME → OPENING → ACTIVE`, `MutationObserver`, `handleDocumentClick`, atalho `V` |
| Utilitários de DOM | `createEl`, `setImportantStyles`, `focusElement`, `getSettingsMountRoot` |
| Interface de configurações | Modal em Shadow DOM fechado; editor numérico flutuante fora do shadow |
| Interação manual de volume | `markManualVolumeInteraction`, `handleUserVolumeInteraction` |
| Indicador de volume | Um indicador por player (`data-vm-youtube-volume-overlay`), temporizadores por elemento |
| Preferência nativa `yt-player-volume` | Atualização com debounce de registros existentes e reconhecidos |
| Controle pela roda | `consumeWheelStep` (acumulador) e `handleWheel` |
| Volume padrão automático | `applyDefaultVolume` com token e tentativas limitadas |
| Navegação SPA e inicialização | `yt-navigate-start` / `yt-navigate-finish`, registro dos ouvintes |

## Decisões de projeto

1. **Sobre o player, a roda é do volume.** O evento é consumido quando: o volume mudou e foi confirmado; `setVolume()` foi aceito mas a confirmação falhou (sem persistir); o gesto de touchpad ainda não completou um passo; ou o volume está no limite. Só é devolvido ao navegador quando `setVolume()` falha ou o volume reportado não muda, quando o modo de thumbnails está ativo, ou em rolagens horizontais/com modificadores.
2. **Limites de 0%/100% (desde a 1.9.1):** o evento é sempre consumido, o volume fica no limite e o indicador aparece, com ou sem tela cheia. Na 1.8.0–1.9.0 a página rolava fora da tela cheia; o comportamento foi trocado a pedido do usuário.
3. **Volume padrão automático = "opção A".** O valor é aplicado só ao player em memória e nunca grava `yt-player-volume`. Assim, desativar o recurso devolve o usuário à preferência que o YouTube já guardava. A alternativa descartada (B) gravaria o padrão na preferência nativa.
4. **`yt-player-volume` é tratado como estrutura interna e instável.** Só registros já existentes com envelope `{ data, ... }` e `data` com `volume` numérico 0–100 (e `muted` booleano, se presente) são atualizados; campos desconhecidos são preservados; registros ausentes não são criados; formatos desconhecidos geram um aviso por armazenamento e não são sobrescritos.
5. **O modo de thumbnails é ativado explicitamente** (botão "Mais vídeos" ou tecla `V`); a mera presença da grade no DOM não muda o comportamento da roda.
6. **Fechamento antes de alternância** no clique, e detecção por rótulo acessível ou classe com limite de palavra, nunca por `textContent` (que contém títulos de vídeos).
7. **Isolamento da interface:** Shadow DOM `closed`, estilos com `!important` via `setProperty`, nenhum `innerHTML`. O editor numérico fica fora do shadow para receber dígitos sem acionar atalhos do YouTube. Eventos de teclado, ponteiro, clique e roda do modal e do editor param no host/editor (`SETTINGS_ISOLATED_POINTER_EVENTS`), e os handlers globais ignoram eventos vindos da interface (`isFromSettingsUi`).
8. **Distribuição pelo branch `release`.** `@updateURL`/`@downloadURL` apontam para `release`; `main` é desenvolvimento. O branch é atualizado só pelo CI, quando a versão muda, sempre por fast-forward.
9. **Estados desconhecidos não viram valores confirmados.** `readPlayerMuted()` retorna `true`/`false`/`null`; volume sem confirmação não é persistido; mudo desconhecido preserva o `muted` gravado. Convenção: `boolean` para estado confirmado, `null` para desconhecido, enum (`VOLUME_WRITE_RESULT`) para resultados com mais de duas possibilidades.

## Itens avaliados e não adotados (revisão externa da 1.9.0)

- Parser JavaScript (Acorn) para os testes: introduziria dependência num projeto deliberadamente sem dependências.
- Testes automatizados com Firefox + Violentmonkey: custo alto; a lista de verificação manual cobre por ora.
- Otimizar a revalidação do player: `handleWheel` usa `getPlayerFromEvent()`, não `getCurrentPlayer()`; custo desprezível.
- Restringir o `MutationObserver` a contêineres da grade: arriscado sem testes reais; o observer só fica ativo com a grade aberta.

## Constantes ajustáveis

| Constante | Valor | Observação |
|---|---:|---|
| `WHEEL_NOTCH_MIN_PIXELS` | 30 | A partir deste delta (ou `deltaMode` ≠ 0), um evento = um passo |
| `WHEEL_PIXELS_PER_STEP` | 60 | Acúmulo de deltas pequenos por passo |
| `WHEEL_IDLE_RESET_MS` | 200 | Pausa que descarta o acúmulo |
| `PERSIST_DEBOUNCE_MS` | 300 | Agrupamento da gravação em `yt-player-volume` |
| `DEFAULT_VOLUME_MAX_ATTEMPTS` / `_RETRY_MS` | 30 / 250 | ~7,5 s de tentativas por vídeo |
| `THUMBS_OPEN_TIMEOUT_MS` | 5000 | Desiste do estado OPENING se a grade não aparecer (verificação agendada própria) |
| `THUMBS_EXIT_CHECK_DELAY_MS` | 160 | Atraso da revalidação da grade |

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

- [ ] Confirmar que o job `release` publicou a `v1.9.1` (branch `release`, tag e GitHub Release). Se falhar por permissão, liberar "Read and write permissions" para workflows nas configurações do repositório ou ajustar regras de proteção do branch `release`.
- [ ] Testar no Firefox: em 0% e 100% a página não rola com o ponteiro sobre o vídeo e volta a rolar com o ponteiro fora do player.
- [ ] Calibrar `WHEEL_NOTCH_MIN_PIXELS`/`WHEEL_PIXELS_PER_STEP` no Firefox com mouse e touchpad; o Firefox pode reportar a roda em pixels (≈48 px/clique) ou linhas.
- [ ] Confirmar que os atalhos do YouTube escutam o teclado na fase de bolha; se usarem captura, o `stopPropagation()` no host do modal não basta.
- [ ] Confirmar o formato real de `yt-player-volume` no `localStorage` e no `sessionStorage` com amostras do navegador e, se necessário, endurecer `isRecognizedVolumeData()` (item I3 da revisão externa, aplicado parcialmente).
- [ ] Testar em tela cheia: abrir o modal, rolar e clicar nele sem afetar o vídeo.
- [ ] Confirmar que a grade continua sendo detectada como fechada sem observar `style` (o `MutationObserver` deixou de acompanhar esse atributo).
- [ ] Datas das versões anteriores à 1.9.0 podem ser recuperadas do histórico do Git, se desejado.
