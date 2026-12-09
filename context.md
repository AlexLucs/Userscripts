# context.md — YouTube Volume Control on Scroll

Documento de contexto técnico do projeto: o que é, como está organizado, quais decisões já foram tomadas e o que ainda precisa ser verificado. Serve de ponto de partida para retomar o trabalho (por uma pessoa ou por uma IA) sem reler todo o histórico.

- **Repositório:** https://github.com/AlexLucs/Userscripts
- **Versão atual:** 1.9.0 (2026-12-09)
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
.github/workflows/validate.yml CI: sintaxe + testes; em main, job de release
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

1. **Consumir o evento wheel só com sucesso confirmado.** `preventDefault()` só é chamado depois de `setVolume()` funcionar e `getVolume()` confirmar a mudança. Exceções: deltas parciais de touchpad (para a página não rolar sob o player) e limites em tela cheia.
2. **Limites de 0%/100%:** fora da tela cheia a página continua rolando; em tela cheia o evento é consumido para não abrir a grade nativa.
3. **Volume padrão automático = "opção A".** O valor é aplicado só ao player em memória e nunca grava `yt-player-volume`. Assim, desativar o recurso devolve o usuário à preferência que o YouTube já guardava. A alternativa descartada (B) gravaria o padrão na preferência nativa.
4. **`yt-player-volume` é tratado como estrutura interna e instável.** Só registros já existentes com envelope `{ data, ... }` reconhecido são atualizados; campos desconhecidos são preservados; registros ausentes não são criados; formatos desconhecidos geram um aviso por armazenamento e não são sobrescritos.
5. **O modo de thumbnails é ativado explicitamente** (botão "Mais vídeos" ou tecla `V`); a mera presença da grade no DOM não muda o comportamento da roda.
6. **Fechamento antes de alternância** no clique, e detecção por rótulo acessível ou classe com limite de palavra, nunca por `textContent` (que contém títulos de vídeos).
7. **Isolamento da interface:** Shadow DOM `closed`, estilos com `!important` via `setProperty`, nenhum `innerHTML`. O editor numérico fica fora do shadow para receber dígitos sem acionar atalhos do YouTube. Eventos de teclado do modal param no host.
8. **Distribuição pelo branch `release`.** `@updateURL`/`@downloadURL` apontam para `release`; `main` é desenvolvimento. O branch é atualizado só pelo CI, quando a versão muda, sempre por fast-forward.

## Constantes ajustáveis

| Constante | Valor | Observação |
|---|---:|---|
| `WHEEL_NOTCH_MIN_PIXELS` | 30 | A partir deste delta (ou `deltaMode` ≠ 0), um evento = um passo |
| `WHEEL_PIXELS_PER_STEP` | 60 | Acúmulo de deltas pequenos por passo |
| `WHEEL_IDLE_RESET_MS` | 200 | Pausa que descarta o acúmulo |
| `PERSIST_DEBOUNCE_MS` | 300 | Agrupamento da gravação em `yt-player-volume` |
| `DEFAULT_VOLUME_MAX_ATTEMPTS` / `_RETRY_MS` | 30 / 250 | ~7,5 s de tentativas por vídeo |
| `THUMBS_OPEN_TIMEOUT_MS` | 5000 | Desiste do estado OPENING se a grade não aparecer |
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

- [ ] Confirmar que a primeira execução do job `release` criou o branch `release`, a tag `v1.9.0` e o GitHub Release. Se falhar por permissão, liberar "Read and write permissions" para workflows nas configurações do repositório ou ajustar regras de proteção do branch `release`.
- [ ] Calibrar `WHEEL_NOTCH_MIN_PIXELS`/`WHEEL_PIXELS_PER_STEP` no Firefox com mouse e touchpad; o Firefox pode reportar a roda em pixels (≈48 px/clique) ou linhas.
- [ ] Confirmar que os atalhos do YouTube escutam o teclado na fase de bolha; se usarem captura, o `stopPropagation()` no host do modal não basta.
- [ ] Confirmar que, em tela cheia, a roda nos limites realmente abriria a grade nativa (motivação do consumo do evento).
- [ ] Confirmar o formato real de `yt-player-volume` no `sessionStorage` (string ou objeto em `data`).
- [ ] Confirmar que a grade continua sendo detectada como fechada sem observar `style` (o `MutationObserver` deixou de acompanhar esse atributo).
- [ ] Fixar as actions do workflow pelo SHA completo do commit (não foi possível consultar os SHAs na revisão da 1.9.0).
- [ ] Datas das versões anteriores à 1.9.0 podem ser recuperadas do histórico do Git, se desejado.
