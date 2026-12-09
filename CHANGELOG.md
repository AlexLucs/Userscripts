# Changelog — YouTube Volume Control on Scroll

As mudanças relevantes de cada versão são registradas abaixo, da mais recente para a mais antiga.

### 1.8.0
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

### 1.7.1
- Adicionada sincronização das alterações manuais de volume com `yt-player-volume` em `localStorage` e `sessionStorage`.
- Preservados os campos adicionais conhecidos do envelope e dos dados internos de volume.
- Atualizados volume e estado de mudo após alterações feitas pelo scroll.
- Renovada a expiração do registro persistente no `localStorage`.

### 1.7.0
- Agrupadas atualizações da grade de thumbnails com `requestAnimationFrame` e temporizador não reiniciado por mutações contínuas.
- Filtradas mutações irrelevantes do `MutationObserver` do player.
- Adicionado cache controlado do player atual e dos elementos internos do indicador.
- Reutilizados resultados de visibilidade dos ancestrais das thumbnails durante cada verificação.
- Removidas funções auxiliares de detecção que deixaram de ser utilizadas.
- Substituídos estilos CSS concatenados do indicador por atribuições explícitas.

### 1.6.0
- Centralizados valores padrão, limites, incrementos e unidades em `SETTING_SPECS`.
- Criada uma função comum para construir controles deslizantes e seus valores editáveis.
- Padronizada a edição numérica direta dos controles.
- Corrigida a apresentação e o posicionamento visual do editor numérico fora do Shadow DOM.
- Garantido o respeito ao incremento configurado na edição direta, incluindo passos de 250 ms para a duração do indicador.

### 1.5.5
- Corrigida a edição numérica direta, utilizando um campo de texto numérico fora do Shadow DOM para evitar conflito com atalhos do YouTube.
- Filtrados caracteres não numéricos e mantidos os comandos Enter, Esc e perda de foco.

### 1.5.4
- Alterado o tratamento de teclado do editor para não interromper a entrada nativa dos caracteres digitados.
- Mantidos os atalhos de confirmação e cancelamento da edição.

### 1.5.3
- Melhorada a detecção de visibilidade das thumbnails, considerando cartões individuais de vídeos.
- Adicionada reavaliação do estado após a rolagem para restaurar o controle de volume quando os cartões desaparecem da área visível.
- Ajustado o tratamento de teclado do editor numérico.

### 1.5.2
- Consolidada a alternância entre os estados de controle de volume, abertura da grade e navegação de thumbnails.
- Corrigida a resolução do player após mudanças assíncronas do DOM.
- Melhorado o tratamento de scroll para não interceptar eventos originados fora do player.
- Corrigida a duplicação de hosts do modal de configurações.
- Adicionada edição numérica direta ao campo de volume padrão.
- Melhorado o controle de tentativas de aplicação do volume padrão durante a navegação SPA e após interação manual.

### 1.5.1
- Refinada a identificação da grade de thumbnails em tela cheia.
- Melhorada a prevenção de montagens duplicadas e a recuperação do modal de configurações.
- Ajustada a alternância entre scroll de thumbnails e controle de volume.

### 1.5.0
- Adicionado modo de navegação das thumbnails em tela cheia, ativado pelo botão "Mostrar mais vídeos" ou pelo atalho `V`.
- Separado o comportamento do scroll entre navegação das thumbnails e controle de volume.
- Iniciados ajustes para restaurar o controle de volume ao fechar a grade.
- Melhorada a detecção da interface de thumbnails e a proteção contra modais duplicados.

### 1.4.4
- Corrigido e reorganizado o tratamento de eventos da interface de configurações.
- Melhorado o fechamento do painel por clique externo e tecla `Esc`.
- Mantidas as configurações e funcionalidades anteriores.

### 1.4.3
- Adicionada interface gráfica para configurações.
- Armazenamento local das preferências via Violentmonkey (`GM_getValue` / `GM_setValue`).
- Configurações independentes do código-fonte e preservadas entre atualizações.
- Adicionado comando para abrir as configurações pelo menu do Violentmonkey.
- Opções de incremento, volume padrão automático e duração do indicador.

### 1.4.2
- Indicador de volume reposicionado em relação ao player.
- Adicionada opção de definir volume padrão ao abrir novos vídeos.
- Incremento e volume padrão configuráveis no código.

### 1.4.1
- Corrigido conflito entre o controle de volume e a navegação de thumbnails em tela cheia.
- Indicador reposicionado para o canto superior direito.
- Exibição somente do percentual, com fonte ampliada.
- Incremento padrão alterado para 1%.

### 1.4.0
- Reestruturado o controle de scroll.
- Eliminado o `MutationObserver` global.
- Adotado listener delegado para acompanhar dinamicamente o player.
- Melhorado o tratamento de navegação SPA.
- Incremento inicial definido em 2%.
- Melhorado o gerenciamento do indicador e dos temporizadores.
- Adicionados metadados de atualização automática pelo GitHub.

### 1.3.1
- Versão original.
- Controle de volume pela roda do mouse sobre o vídeo.
- Incremento padrão de 10%.
- Indicador visual temporário de volume.
- Detecção de navegação SPA com `MutationObserver`.
