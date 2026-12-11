# Changelog — YouTube Volume Control on Scroll

As mudanças relevantes de cada versão são registradas abaixo, da mais recente para a mais antiga.
O formato segue, de forma simplificada, o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/), e as versões seguem o [Versionamento Semântico](https://semver.org/lang/pt-BR/). As versões anteriores à 1.9.0 não têm data registrada.

## [Não publicado]

## [1.9.6] - 2026-12-10

### Corrigido
- A roda não controlava o volume em links `/live/ID` (lives e gravações de lives), porque o vídeo só era reconhecido em `/watch?v=`. O mesmo afetava o volume padrão automático e os atalhos de volume nessas páginas.

### Adicionado
- Reconhecimento do vídeo por `VIDEO_PATH_PATTERNS` (`/live/`, `/shorts/`, `/embed/`), além de `/watch?v=`, com validação do formato do ID.
- Reserva pelo vídeo carregado no próprio player (`getVideoData()`), para rotas sem ID no endereço: miniplayer, clipes (`/clip/`) e trailer do canal. O endereço tem prioridade sobre o player.
- Shorts: a roda sobre o vídeo controla o volume; o `#shorts-player` passa a ser o player principal em `/shorts/`, e ↑/↓ (que trocam de Short) não contam como interação de volume.
- `@match https://m.youtube.com/*` (site móvel, sem validação manual).

### Alterado
- Prévias de miniaturas (`ytd-video-preview`, `#inline-preview-player`, `#inline-player`) são excluídas em `isUsablePlayer()` e nunca recebem o volume.
- `handleWheel` resolve o player do evento antes do ID do vídeo e pede o ID para esse player.

### Testes
- Tabela de endereços (rotas válidas, IDs inválidos, `/@canal/live`, `/clip/`), leitura do ID pelo player com falhas, prioridade endereço × player, regressão do wheel em `/live/ID`, miniplayer, exclusão das prévias, player dos Shorts e teclas ↑/↓ nos Shorts.
- O teste de metadados exige exatamente os dois `@match` (www e m).

## [1.9.4] - 2026-12-09

### Alterado
- Removido o `z-index` do `.backdrop` do modal: dentro do shadow root ele só valia em relação aos irmãos e não tinha efeito sobre a página. A sobreposição ao YouTube continua garantida pelo `Z_INDEX_SETTINGS` aplicado ao host.

### Testes
- O teste de centralização dos Z-Indexes passou a exigir que cada valor apareça uma única vez no código (na declaração da constante), o que detecta literais reintroduzidos em qualquer formato. Antes, um valor fixo no host do modal (`'z-index': '2147483646'`) passava despercebido. O teste também confere o uso de `Z_INDEX_SETTINGS` em `openSettings()` e a ausência de `z-index` no CSS do shadow root.

## [1.9.3] - 2026-12-09

### Alterado
- As camadas visuais do indicador, do modal de configurações e do editor numérico passaram a usar constantes nomeadas, preservando os valores e a hierarquia existentes.

### Testes
- Ampliada a cobertura do editor numérico para verificar a remoção do listener de `resize` ao confirmar, cancelar, perder o foco ou redimensionar a janela, além da idempotência do encerramento e da ausência de acúmulo em aberturas sucessivas.
- Adicionado teste para garantir a centralização dos Z-Indexes e a preservação dos valores existentes.

### Documentação
- Adicionada documentação JSDoc à função `extractReleaseNotes()`, descrevendo seus parâmetros e retorno.

## [1.9.2] - 2026-12-09

### Alterado (grade "Mais vídeos" em tela cheia)
- O estado da grade passou a ser lido diretamente das classes do player, confirmadas no DOM real: `ytp-fullscreen-grid-active` (aberta) e `ytp-fullscreen-grid-peeking` (fechada). A roda segue esse estado a cada evento, qualquer que seja a forma de abrir ou fechar a grade (botão, tecla `V`, rolagem, `Esc`), e o funcionamento não depende do idioma do YouTube.
- Com o estado nativo disponível, cliques e a tecla `V` não alteram mais o modo do userscript (o YouTube trata a tecla `V` sozinho), e o modo de reserva é limpo.
- A detecção por cliques, tecla `V`, `MutationObserver` e visibilidade dos cartões passou a ser apenas reserva, usada quando o player não expõe essas classes (outras interfaces do YouTube).
- A reserva também deixou de depender do idioma: o botão de expansão e os de fechar são reconhecidos só pela classe; rótulos (`aria-label`, `title`) e texto visível não são mais usados.

### Corrigido
- O botão de expansão não expõe `aria-expanded`; a reserva passou a alternar o modo a cada clique, e o código que dependia desse atributo foi removido (o `MutationObserver` também deixou de observá-lo).
- A reserva deixou de tratar `ytp-grid-scrolling`, `ytp-grid-scrollable` e `ytp-fullscreen-grid-peeking` como sinal de grade aberta; essas classes aparecem também com a grade fechada.
- A classe dos botões de fechar da grade é lida pelo atributo `class`, o que também funciona quando `className` não é uma string (elementos SVG).

### Alterado (volume)
- Novo auxiliar `trySetPlayerVolume()`, usado por `handleWheel()` e `applyDefaultVolume()`: aplica o volume e lê a confirmação, distinguindo falha de `setVolume()` (`applied: false`) de aplicação sem confirmação (`confirmedVolume: null`). Cada chamador continua decidindo o comportamento.
- O estado de mudo desconhecido (`null`) é repassado até o indicador; nesse caso o ícone segue apenas a faixa de volume. A exibição não muda.

### Testes
- Transição real OPENING → VOLUME quando o prazo vence sem grade visível e OPENING → ACTIVE com grade visível, sequência irregular de touchpad, os três resultados de `trySetPlayerVolume()`, ícone com mudo desconhecido, classe de botão em formato SVG e amostras reais de `yt-player-volume` (formato confirmado: `data` como string JSON nos dois armazenamentos).
- Classes reais do player em 5 estados capturados no Firefox (fechada, aberta, rolando, fechada após rolar e interface sem as classes), atributos reais do botão de expansão ("Mais vídeos"/"Ocultar vídeos"), roda seguindo o estado nativo, grade fechada em peeking com cartões visíveis, reserva por botão sem `aria-expanded` e tecla `V` ignorada quando há estado nativo.

## [1.9.1] - 2026-12-09

### Corrigido
- Com o ponteiro sobre o player, a roda nos limites de 0% e 100% não rola mais a página: o evento é consumido, o volume permanece no limite e o indicador é exibido, com ou sem tela cheia.
- Em tela cheia, rolar sobre o modal de configurações (montado dentro do player) não altera mais o volume, e cliques ou eventos de ponteiro no modal e no editor numérico não chegam aos controles do YouTube.
- Quando `setVolume()` é aceito mas a leitura posterior de `getVolume()` falha, o valor pedido não é mais tratado como confirmado: o evento é consumido, o indicador mostra o valor pedido e nada é gravado em `yt-player-volume`.
- Estado de mudo desconhecido (`isMuted()` ausente, com exceção ou com retorno não booleano) não é mais gravado como "não mudo"; o valor já salvo em `yt-player-volume` é preservado.
- O estado OPENING da grade de thumbnails agenda a própria verificação de prazo e é encerrado mesmo sem novos eventos de scroll ou mutação.

### Alterado
- `yt-player-volume` só é atualizado quando `data` contém `volume` numérico entre 0 e 100 e, se presente, `muted` booleano.
- `actions/checkout` (v4.2.2) e `actions/setup-node` (v4.4.0) fixados por SHA completo no workflow; adicionado `.github/dependabot.yml` para propor atualizações mensais das actions.

### Testes
- Novos testes para os limites dentro e fora da tela cheia, rolagens repetidas em 0%, falha de confirmação do volume, mudo desconhecido, validação de `data`, isolamento do modal (roda e cliques), prazo de abertura da grade e fixação das actions por SHA.

## [1.9.0] - 2026-12-09

### Corrigido
- O botão de fechar da grade "Mais vídeos" deixou de ser tratado como botão de alternância; o fechamento explícito agora é avaliado antes e encerra o modo de thumbnails imediatamente.
- A detecção de fechamento passou a usar somente rótulos acessíveis (`aria-label`, `title`, `data-title-no-tooltip`) e classes, com limite de palavra; títulos de vídeos como "Closet" ou "Hideout" não encerram mais o modo.
- A alternância "Mais vídeos" reconhece apenas o botão de expansão conhecido ou controles rotulados como "mais vídeos"/"more videos"; botões genéricos da grade e cartões de vídeo foram excluídos.
- A seleção do player prioriza de fato o player em tela cheia, mesmo quando existe outro player tocando antes dele no DOM.
- Teclas pressionadas no modal de configurações não chegam mais aos atalhos do YouTube (setas, Espaço, `V`), nem contam como interação manual de volume.
- Em tela cheia, a roda nos limites de 0% e 100% é consumida e exibe o indicador, em vez de abrir a grade nativa de "Mais vídeos".
- O userscript não cria mais `yt-player-volume` quando o registro não existe; apenas atualiza registros já gravados pelo YouTube em formato reconhecido.
- Atalhos de volume pressionados com o foco no documento também cancelam o volume padrão automático pendente.
- O modal de configurações e o editor numérico passaram a ser exibidos também quando o player está em tela cheia.
- O editor numérico é confirmado e fechado ao redimensionar a janela, evitando que fique fora da posição.

### Alterado
- Touchpads e rodas de alta resolução: deltas pequenos são acumulados (60 px por passo), enquanto rodas convencionais continuam gerando um passo por clique.
- A gravação em `yt-player-volume` passou a ser agrupada (300 ms) e gravada também ao navegar ou sair da página.
- O `MutationObserver` da grade deixou de observar o atributo `style`, que a barra de progresso altera a cada quadro.
- Indicadores usam o atributo `data-vm-youtube-volume-overlay` em vez de um `id` repetido entre players.
- `@match` restrito a `https://www.youtube.com/*`.
- `@updateURL` e `@downloadURL` passaram a apontar para o branch `release`, para que alterações em `main` não sejam distribuídas automaticamente.
- Workflow do GitHub Actions com `permissions: contents: read` e `persist-credentials: false`.
- Publicação automatizada: depois da validação em `main`, um job de release atualiza o branch `release`, cria a tag `vX.Y.Z` e um GitHub Release com as notas do CHANGELOG e o userscript anexado, sempre que a versão do `package.json` ainda não tiver tag. Notas extraídas por `scripts/release-notes.js`.

### Refatorado
- `openSettings()` dividido em `openInlineNumberEditor()`, `createEditableValue()`, `createRangeSettingControl()`, `handleSettingsTab()` e `applySettingsStylesheet()`; `setImportantStyles()` e `focusElement()` movidos para o escopo do módulo.
- Novos auxiliares para eliminar duplicação: `withFullscreenPlayerNextFrame()`, `isThumbsOpeningTimedOut()`, `markFullscreenThumbsActive()`, `setOverlayVisualState()`, `clearOverlayTimers()`, `safeShowOverlay()`, `readPlayerMuted()`, `markManualVolumeInteraction()`, `findFullscreenPlayer()` e `findPrimaryPlayer()`.
- `shouldAllowFullscreenThumbsScroll()` renomeado para `resolveThumbsWheelMode()`, com o efeito colateral documentado.
- Removida a variável `activeOverlay`; a tipografia é reaplicada na próxima exibição do indicador.
- Números soltos substituídos por constantes nomeadas e comentários de seção padronizados em português.

### Testes e documentação
- Suíte reescrita para testar comportamento: extração de funções por nome (e não por marcadores de texto), DOM simulado com seletores, testes de C1/C2, acumulador da roda, debounce da persistência, limites em tela cheia, seleção do player, filtro de mutações e inicialização completa do script.
- O executor de testes passou a listar todas as falhas em vez de parar na primeira.
- Adicionados `LICENSE`, `context.md` e campos `license`/`author` no `package.json`; README atualizado.

## [1.8.0]
- Tornado o tratamento do evento `wheel` resiliente: o evento só é consumido depois que `setVolume()` é executado com sucesso.
- Definido o comportamento nos limites de 0% e 100%: o evento não é interceptado quando não há alteração possível.
- Restringida a detecção de fechamento das thumbnails a controles relacionados à grade e com sinal específico de fechamento.
- Melhorada a detecção de alterações de classe em ancestrais observados pelo `MutationObserver`.
- Normalização booleana endurecida: somente booleanos e strings explícitas `"true"`/`"false"` são aceitos; valores ambíguos retornam ao padrão.
- Validação do cache do player reforçada para priorizar o player em tela cheia ou `#movie_player`.
- Persistência de `yt-player-volume` protegida contra formatos desconhecidos ou corrompidos; registros não reconhecidos deixam de ser sobrescritos automaticamente.
- Mantida a opção A para o volume padrão automático: aplicação temporária por vídeo, sem alterar a preferência nativa persistida.
- Temporizadores do indicador individualizados por elemento/player; a navegação oculta todos os indicadores existentes.
- Removido método auxiliar não utilizado e eliminadas chamadas redundantes de atualização da interface.
- Renomeado `handleScroll()` para `handleWheel()`.
- Editor numérico e host de configurações passaram a aplicar estilos por propriedades CSS explícitas, com prioridade, em vez de concatenação via `cssText`.
- Melhorada a acessibilidade do modal: labels associados aos controles, edição por teclado, foco inicial, contenção de foco e restauração do foco anterior.
- Adicionada suíte automatizada baseada em Node.js, sem dependências externas, com testes de funções reais extraídas do userscript.
- Adicionado workflow do GitHub Actions para validação de sintaxe e testes em pushes e pull requests.
- Criados README e documentação do comportamento, armazenamento, compatibilidade e desenvolvimento.

## [1.7.1]
- Adicionada sincronização das alterações manuais de volume com `yt-player-volume` em `localStorage` e `sessionStorage`.
- Preservados os campos adicionais conhecidos do envelope e dos dados internos de volume.
- Atualizados volume e estado de mudo após alterações feitas pelo scroll.
- Renovada a expiração do registro persistente no `localStorage`.

## [1.7.0]
- Agrupadas atualizações da grade de thumbnails com `requestAnimationFrame` e temporizador não reiniciado por mutações contínuas.
- Filtradas mutações irrelevantes do `MutationObserver` do player.
- Adicionado cache controlado do player atual e dos elementos internos do indicador.
- Reutilizados resultados de visibilidade dos ancestrais das thumbnails durante cada verificação.
- Removidas funções auxiliares de detecção que deixaram de ser utilizadas.
- Substituídos estilos CSS concatenados do indicador por atribuições explícitas.

## [1.6.0]
- Centralizados valores padrão, limites, incrementos e unidades em `SETTING_SPECS`.
- Criada uma função comum para construir controles deslizantes e seus valores editáveis.
- Padronizada a edição numérica direta dos controles.
- Corrigida a apresentação e o posicionamento visual do editor numérico fora do Shadow DOM.
- Garantido o respeito ao incremento configurado na edição direta, incluindo passos de 250 ms para a duração do indicador.

## [1.5.5]
- Corrigida a edição numérica direta, utilizando um campo de texto numérico fora do Shadow DOM para evitar conflito com atalhos do YouTube.
- Filtrados caracteres não numéricos e mantidos os comandos Enter, Esc e perda de foco.

## [1.5.4]
- Alterado o tratamento de teclado do editor para não interromper a entrada nativa dos caracteres digitados.
- Mantidos os atalhos de confirmação e cancelamento da edição.

## [1.5.3]
- Melhorada a detecção de visibilidade das thumbnails, considerando cartões individuais de vídeos.
- Adicionada reavaliação do estado após a rolagem para restaurar o controle de volume quando os cartões desaparecem da área visível.
- Ajustado o tratamento de teclado do editor numérico.

## [1.5.2]
- Consolidada a alternância entre os estados de controle de volume, abertura da grade e navegação de thumbnails.
- Corrigida a resolução do player após mudanças assíncronas do DOM.
- Melhorado o tratamento de scroll para não interceptar eventos originados fora do player.
- Corrigida a duplicação de hosts do modal de configurações.
- Adicionada edição numérica direta ao campo de volume padrão.
- Melhorado o controle de tentativas de aplicação do volume padrão durante a navegação SPA e após interação manual.

## [1.5.1]
- Refinada a identificação da grade de thumbnails em tela cheia.
- Melhorada a prevenção de montagens duplicadas e a recuperação do modal de configurações.
- Ajustada a alternância entre scroll de thumbnails e controle de volume.

## [1.5.0]
- Adicionado modo de navegação das thumbnails em tela cheia, ativado pelo botão "Mostrar mais vídeos" ou pelo atalho `V`.
- Separado o comportamento do scroll entre navegação das thumbnails e controle de volume.
- Iniciados ajustes para restaurar o controle de volume ao fechar a grade.
- Melhorada a detecção da interface de thumbnails e a proteção contra modais duplicados.

## [1.4.4]
- Corrigido e reorganizado o tratamento de eventos da interface de configurações.
- Melhorado o fechamento do painel por clique externo e tecla `Esc`.
- Mantidas as configurações e funcionalidades anteriores.

## [1.4.3]
- Adicionada interface gráfica para configurações.
- Armazenamento local das preferências via Violentmonkey (`GM_getValue` / `GM_setValue`).
- Configurações independentes do código-fonte e preservadas entre atualizações.
- Adicionado comando para abrir as configurações pelo menu do Violentmonkey.
- Opções de incremento, volume padrão automático e duração do indicador.

## [1.4.2]
- Indicador de volume reposicionado em relação ao player.
- Adicionada opção de definir volume padrão ao abrir novos vídeos.
- Incremento e volume padrão configuráveis no código.

## [1.4.1]
- Corrigido conflito entre o controle de volume e a navegação de thumbnails em tela cheia.
- Indicador reposicionado para o canto superior direito.
- Exibição somente do percentual, com fonte ampliada.
- Incremento padrão alterado para 1%.

## [1.4.0]
- Reestruturado o controle de scroll.
- Eliminado o `MutationObserver` global.
- Adotado listener delegado para acompanhar dinamicamente o player.
- Melhorado o tratamento de navegação SPA.
- Incremento inicial definido em 2%.
- Melhorado o gerenciamento do indicador e dos temporizadores.
- Adicionados metadados de atualização automática pelo GitHub.

## [1.3.1]
- Versão original.
- Controle de volume pela roda do mouse sobre o vídeo.
- Incremento padrão de 10%.
- Indicador visual temporário de volume.
- Detecção de navegação SPA com `MutationObserver`.
