# YouTube Volume Control on Scroll

Userscript para controlar o volume dos vídeos do YouTube com a roda do mouse, sem precisar posicionar o cursor sobre o controle nativo de volume.

## Funcionalidades

- Aumenta o volume ao rolar para cima e diminui ao rolar para baixo quando o ponteiro está sobre o player.
- Exibe temporariamente um indicador visual com o percentual e o estado do áudio.
- Permite configurar o incremento, o volume padrão automático, a duração do indicador e o tamanho do texto.
- Permite editar os valores numéricos diretamente, além de utilizar os controles deslizantes.
- Em tela cheia, alterna entre o controle de volume e a navegação das thumbnails de "Mostrar mais vídeos".
- Sincroniza alterações manuais feitas pelo scroll com a preferência de volume que o YouTube mantém no navegador.
- Funciona com rodas convencionais, rodas de alta resolução e touchpads.
- Mantém os indicadores e seus temporizadores independentes por player.

## Instalação

1. Instale um gerenciador de userscripts compatível com as APIs GM utilizadas pelo script. O desenvolvimento e os testes manuais deste projeto foram realizados no Firefox com Violentmonkey.
2. Abra o arquivo [`youtube-volume.user.js`](./youtube-volume.user.js) no GitHub e escolha a opção de instalação apresentada pelo gerenciador. Também é possível instalar diretamente pela URL raw:

   `https://raw.githubusercontent.com/AlexLucs/Userscripts/release/youtube-volume.user.js`

3. Confirme a instalação no gerenciador e recarregue as páginas do YouTube já abertas.

O cabeçalho do userscript contém `@updateURL` e `@downloadURL` apontando para o branch `release`. Assim, alterações em `main` só chegam aos usuários quando uma versão é publicada (veja [Publicação de versões](#publicação-de-versões)). As atualizações dependem do mecanismo e da configuração do gerenciador instalado.

## Como usar

### Controle de volume

Posicione o ponteiro sobre o player e use a roda do mouse. Funciona em `/watch?v=`, transmissões e gravações de lives (`/live/ID`), Shorts (`/shorts/ID`), clipes (`/clip/…`), embed aberto direto na aba (`/embed/ID`), no miniplayer e no trailer da página do canal:

- Rolagem para cima: aumenta o volume.
- Rolagem para baixo: diminui o volume.

O incremento padrão é de 5 pontos percentuais por clique da roda. O valor pode ser alterado nas configurações.

Rodas convencionais geram um passo por clique. Touchpads e rodas de alta resolução, que emitem muitos deslocamentos pequenos, acumulam cerca de 60 px de rolagem por passo; enquanto o gesto ainda não completou um passo, a página não rola sob o player.

Nos Shorts, a roda sobre o vídeo controla o volume; para trocar de Short, use ↑/↓, os botões laterais ou role com o ponteiro fora do vídeo. As prévias que tocam ao passar o ponteiro sobre miniaturas (página inicial, busca) nunca são controladas: a roda sobre elas continua rolando a página.

Com o ponteiro sobre o player, a roda controla apenas o volume: nos limites de 0% e 100%, o volume permanece no limite, o indicador é exibido e a página não rola (em tela cheia, a rolagem também não abre a grade nativa de "Mais vídeos"). Se o player recusar a alteração (`setVolume()` falhar ou o volume reportado não mudar), o evento é devolvido ao navegador. Rolagens horizontais e eventos modificados por Ctrl, Shift, Alt ou Meta não são usados para controlar o volume; para rolar a página, mova o ponteiro para fora do player.

### Thumbnails em tela cheia

Quando o player está em tela cheia:

- Com a grade "Mais vídeos" aberta, a roda do mouse fica sob controle do YouTube e navega pela grade.
- Com a grade fechada, a roda volta a controlar o volume imediatamente.
- Não importa como a grade foi aberta ou fechada: botão "Mais vídeos", tecla `V`, rolagem ou `Esc`.

O userscript lê o estado da grade pelas classes que o próprio player aplica (`ytp-fullscreen-grid-active` com a grade aberta e `ytp-fullscreen-grid-peeking` com ela fechada), então o comportamento não depende do idioma do YouTube. Os cartões da grade ficam no DOM mesmo com ela fechada e a primeira fileira aparece na borda da tela, por isso a simples presença deles não é usada como sinal.

Se uma versão futura (ou experimental) do YouTube deixar de aplicar essas classes, entra uma detecção de reserva: o botão de expansão (reconhecido pela classe) ou a tecla `V` alternam o modo de thumbnails, `Esc` o encerra e ele também é encerrado quando os cartões deixam de estar visíveis. A reserva também não usa rótulos nem texto visível.

### Configurações

Abra o menu do gerenciador de userscripts e selecione **Configurações do controle de volume**.

| Configuração | Padrão | Limites | Incremento |
|---|---:|---:|---:|
| Incremento por rolagem | 5% | 1–50% | 1 |
| Volume padrão automático | Desativado | Ativado/desativado | — |
| Volume padrão | 20% | 0–100% | 1 |
| Duração do indicador | 1000 ms | 250–3000 ms | 250 ms |
| Tamanho do indicador | 36 px | 14–96 px | 1 px |

Os valores numéricos podem ser alterados clicando no percentual/valor ao lado do slider ou focando esse controle e pressionando Enter ou Espaço. Durante a edição, Enter confirma, Esc cancela e Tab confirma e move o foco para o próximo controle. Redimensionar a janela confirma e fecha o editor.

Enquanto o painel está aberto, teclas, cliques e a roda do mouse usados nele não chegam aos controles do YouTube nem alteram o volume. O painel também pode ser aberto com o player em tela cheia.

**Comportamento do volume padrão automático:** quando ativado, o valor configurado é aplicado temporariamente ao player ao abrir cada vídeo. Essa operação não grava o valor em `yt-player-volume`; a preferência nativa do YouTube permanece preservada. Uma interação manual de volume (scroll, controles do player ou os atalhos ↑, ↓ e M) cancela tentativas automáticas ainda pendentes.

Essa política é chamada de **opção A** no histórico do projeto. Durante a versão 1.8.0 foram consideradas duas alternativas: (A) aplicar o volume padrão só ao player em memória, sem tocar na preferência nativa, ou (B) gravar o volume padrão também em `yt-player-volume`. A opção A foi mantida para que desativar o recurso devolva o usuário exatamente à preferência que o YouTube já guardava.

## Persistência e armazenamento

As configurações do userscript são guardadas pelo gerenciador por meio de `GM_getValue` e `GM_setValue`, portanto não dependem da edição do código-fonte.

Quando o volume é alterado manualmente pelo scroll, o script também atualiza a preferência interna `yt-player-volume` em `localStorage` e `sessionStorage`. A gravação é agrupada: uma sequência rápida de rolagens grava apenas o valor final, cerca de 300 ms depois do último evento, e qualquer valor pendente é gravado ao navegar para outro vídeo ou sair da página.

A atualização só acontece em registros que já existem e cujo formato é reconhecido (`data` com `volume` numérico entre 0 e 100 e, se presente, `muted` booleano), preservando campos adicionais. Se o player não confirmar o volume aplicado, nada é gravado; se o estado de mudo não puder ser lido, o valor de `muted` já salvo é mantido. O userscript não cria o registro quando ele não existe: nesse caso, a preferência passa a ser sincronizada depois que o próprio YouTube gravá-la (por exemplo, após um ajuste de volume pelo controle nativo). Formatos desconhecidos ou inválidos também não são substituídos.

`yt-player-volume` é uma estrutura interna do YouTube, não uma API pública estável. O YouTube pode alterar seu formato ou comportamento em atualizações futuras. Se isso acontecer, a persistência poderá deixar de funcionar até que o novo formato seja analisado. O funcionamento do áudio e o volume em memória continuam dependendo do player do YouTube.

A opção **Volume padrão automático** não altera essa preferência persistida. A funcionalidade **Volume estável** do YouTube também não é modificada pelo userscript.

## Compatibilidade e limitações

- O userscript corresponde a `https://www.youtube.com/*` e `https://m.youtube.com/*` (site móvel, ainda sem validação manual) e declara `@noframes`. Não roda em vídeos incorporados em outros sites, em `youtube-nocookie.com` nem no YouTube Music.
- Utiliza as APIs GM legadas `GM_getValue`, `GM_setValue` e `GM_registerMenuCommand`.
- O ambiente validado manualmente durante o desenvolvimento foi Firefox com Violentmonkey.
- Não há dependências JavaScript externas.
- O script utiliza métodos expostos pelo player HTML5 do YouTube e seletores da interface. Esses detalhes pertencem à implementação do site e podem mudar sem aviso.
- O controle pelo scroll exige a origem do evento dentro de um player com vídeo identificável: pelo endereço (`/watch?v=`, `/live/`, `/shorts/`, `/embed/`) ou, nas demais páginas, pelo vídeo carregado no player (`getVideoData()`, API interna do YouTube).

## Desenvolvimento e testes

O userscript não precisa de Node.js para funcionar no navegador. Node.js é necessário apenas para executar as verificações automatizadas do repositório. Não há dependências npm de terceiros.

Requisito para testes: Node.js 20 ou superior.

```bash
npm run check
npm test
```

Ou execute as duas verificações em sequência:

```bash
npm run validate
```

A suíte `tests/run.js` extrai as funções reais do userscript pelo nome e as executa em sandboxes do `node:vm`, com dependências e um DOM mínimo simulados. Poucas verificações continuam estruturais (por exemplo, a montagem do modal, que depende de Shadow DOM real). Ela cobre, entre outros pontos:

- Normalização de configurações e valores booleanos.
- Persistência de volume e mudo, preservação de metadados, não criação de registros ausentes e não sobrescrita de formatos desconhecidos.
- Agrupamento (debounce) e gravação imediata (flush) da preferência.
- Acumulador da roda para touchpads e rodas convencionais.
- `handleWheel()`: sucesso, falhas de `setVolume()` e da confirmação, limites (0% e 100%, com e sem tela cheia), mudo conhecido e desconhecido, rolagem sobre o modal e thumbnails ativas.
- Prazo autônomo do estado de abertura da grade.
- Detecção dos botões de alternância e de fechamento da grade e a ordem de avaliação no clique.
- Seleção do player (tela cheia, `#movie_player`, players auxiliares e invisíveis).
- Filtro e opções do `MutationObserver`.
- Volume padrão automático: política temporária, token e limite de tentativas.
- Interações manuais de volume e isolamento do modal.
- Inicialização completa do script em ambiente simulado.
- Correspondência entre as versões do cabeçalho, da interface, do `package.json` e do `CHANGELOG.md`.

O executor lista todas as falhas ao final e retorna código de saída diferente de zero quando algum teste falha.

O workflow `.github/workflows/validate.yml` executa a verificação de sintaxe e a suíte de testes em pushes e pull requests, com permissão somente de leitura. Em `main`, um segundo job publica a versão (veja [Publicação de versões](#publicação-de-versões)). As actions usadas são fixadas pelo SHA completo do commit, e o `.github/dependabot.yml` abre PRs mensais para atualizá-las. Os testes automatizados não substituem testes manuais na interface real do YouTube; seletores, eventos e persistência interna continuam sujeitos a alterações do site.

## Publicação de versões

O desenvolvimento acontece em `main`. Os gerenciadores de userscripts buscam atualizações no branch `release`, que recebe apenas versões prontas. A publicação é feita pelo GitHub Actions:

1. Atualize a versão em `@version`, `SCRIPT_VERSION`, `package.json` e no `CHANGELOG.md`, com uma seção `## [X.Y.Z] - AAAA-MM-DD` preenchida (os testes exigem que as quatro coincidam).
2. Execute `npm run validate` localmente.
3. Faça push em `main`.

Depois que o job `validate` passa em um push para `main`, o job `release` verifica se a tag `vX.Y.Z` já existe. Se não existir, ele:

- atualiza o branch `release` com o commit validado (sem `--force`: se `release` tiver divergido de `main`, o job falha em vez de sobrescrever);
- cria a tag `vX.Y.Z` e um GitHub Release com as notas da seção correspondente do `CHANGELOG.md` e o `youtube-volume.user.js` anexado.

Pushes em `main` que não mudam a versão não publicam nada. O job também pode ser disparado manualmente em **Actions → Validate and release userscript → Run workflow** no branch `main`.

> Se o repositório usar regras de proteção que bloqueiem pushes do `GITHUB_TOKEN` no branch `release`, ou se as permissões padrão do workflow estiverem restritas a leitura nas configurações da organização, o job de release falhará até que isso seja liberado.

## Estrutura do projeto

```text
youtube-volume.user.js       # Userscript distribuído
README.md                    # Documentação
CHANGELOG.md                 # Histórico de versões
context.md                   # Contexto técnico e decisões do projeto
scripts/release-notes.js     # Extrai as notas de uma versão do CHANGELOG
.github/dependabot.yml       # Atualizações das GitHub Actions
LICENSE                      # Licença MIT
package.json                 # Comandos de validação sem dependências externas
tests/run.js                 # Testes automatizados
.github/workflows/validate.yml
```

## Licença

Distribuído sob a licença MIT. Consulte o arquivo [`LICENSE`](./LICENSE).
