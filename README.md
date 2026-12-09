# YouTube Volume Control on Scroll

Userscript para controlar o volume dos vídeos do YouTube com a roda do mouse, sem precisar posicionar o cursor sobre o controle nativo de volume.

## Funcionalidades

- Aumenta o volume ao rolar para cima e diminui ao rolar para baixo quando o ponteiro está sobre o player.
- Exibe temporariamente um indicador visual com o percentual e o estado do áudio.
- Permite configurar o incremento, o volume padrão automático, a duração do indicador e o tamanho do texto.
- Permite editar os valores numéricos diretamente, além de utilizar os controles deslizantes.
- Em tela cheia, alterna entre o controle de volume e a navegação das thumbnails de "Mostrar mais vídeos".
- Sincroniza alterações manuais feitas pelo scroll com a preferência de volume que o YouTube mantém no navegador.
- Mantém os indicadores e seus temporizadores independentes por player.

## Instalação

1. Instale um gerenciador de userscripts compatível com as APIs GM utilizadas pelo script. O desenvolvimento e os testes manuais deste projeto foram realizados no Firefox com Violentmonkey.
2. Abra o arquivo [`youtube-volume.user.js`](./youtube-volume.user.js) no GitHub e escolha a opção de instalação apresentada pelo gerenciador. Também é possível instalar diretamente pela URL raw:

   `https://raw.githubusercontent.com/AlexLucs/Userscripts/main/youtube-volume.user.js`

3. Confirme a instalação no gerenciador e recarregue as páginas do YouTube já abertas.

O cabeçalho do userscript contém `@updateURL` e `@downloadURL` apontando para o arquivo principal do repositório. As atualizações dependem do mecanismo e da configuração do gerenciador instalado.

## Como usar

### Controle de volume

Em uma página de vídeo (`/watch`), posicione o ponteiro sobre o player e use a roda do mouse:

- Rolagem para cima: aumenta o volume.
- Rolagem para baixo: diminui o volume.

O incremento padrão é de 5 pontos percentuais por evento de roda. O valor pode ser alterado nas configurações.

O userscript só intercepta o evento quando consegue aplicar a alteração. Nos limites de 0% e 100%, não consome o evento, permitindo que a rolagem nativa continue disponível. Rolagens horizontais e eventos modificados por Ctrl, Shift, Alt ou Meta não são usados para controlar o volume.

### Thumbnails em tela cheia

Quando o player está em tela cheia:

- Use o botão "Mostrar mais vídeos" ou pressione `V` para alternar para a navegação das thumbnails.
- Nesse estado, a roda do mouse permanece sob controle do YouTube e navega pela grade.
- Pressionar `V` novamente ou fechar a grade restaura o controle de volume.
- `Esc` encerra o estado de navegação do userscript; o YouTube ainda pode tratar a tecla de acordo com o comportamento nativo da interface.
- Quando os cartões de vídeo deixam de estar visíveis, o userscript retorna automaticamente ao controle de volume.

A presença de elementos da grade no DOM, por si só, não ativa o modo de thumbnails. A ativação é explícita, pelo botão ou atalho.

### Configurações

Abra o menu do gerenciador de userscripts e selecione **Configurações do controle de volume**.

| Configuração | Padrão | Limites | Incremento |
|---|---:|---:|---:|
| Incremento por rolagem | 5% | 1–50% | 1 |
| Volume padrão automático | Desativado | Ativado/desativado | — |
| Volume padrão | 20% | 0–100% | 1 |
| Duração do indicador | 1000 ms | 250–3000 ms | 250 ms |
| Tamanho do indicador | 36 px | 14–96 px | 1 px |

Os valores numéricos podem ser alterados clicando no percentual/valor ao lado do slider ou focando esse controle e pressionando Enter ou Espaço. Durante a edição, Enter confirma, Esc cancela e Tab confirma e move o foco para o próximo controle.

**Comportamento do volume padrão automático:** quando ativado, o valor configurado é aplicado temporariamente ao player ao abrir cada vídeo. Essa operação não grava o valor em `yt-player-volume`; a preferência nativa do YouTube permanece preservada. Uma interação manual de volume cancela tentativas automáticas ainda pendentes.

## Persistência e armazenamento

As configurações do userscript são guardadas pelo gerenciador por meio de `GM_getValue` e `GM_setValue`, portanto não dependem da edição do código-fonte.

Quando o volume é alterado manualmente pelo scroll, o script também tenta atualizar a preferência interna `yt-player-volume` em `localStorage` e `sessionStorage`. A atualização preserva campos adicionais quando reconhece o formato do registro. Se o formato encontrado for desconhecido ou inválido, o script não o substitui automaticamente.

`yt-player-volume` é uma estrutura interna do YouTube, não uma API pública estável. O YouTube pode alterar seu formato ou comportamento em atualizações futuras. Se isso acontecer, a persistência poderá deixar de funcionar até que o novo formato seja analisado. O funcionamento do áudio e o volume em memória continuam dependendo do player do YouTube.

A opção **Volume padrão automático** não altera essa preferência persistida. A funcionalidade **Volume estável** do YouTube também não é modificada pelo userscript.

## Compatibilidade e limitações

- O userscript corresponde a `www.youtube.com` e declara `@noframes`.
- Utiliza as APIs GM legadas `GM_getValue`, `GM_setValue` e `GM_registerMenuCommand`.
- O ambiente validado manualmente durante o desenvolvimento foi Firefox com Violentmonkey.
- Não há dependências JavaScript externas.
- O script utiliza métodos expostos pelo player HTML5 do YouTube e seletores da interface. Esses detalhes pertencem à implementação do site e podem mudar sem aviso.
- O controle pelo scroll exige uma página de vídeo e a origem do evento dentro do player. O comportamento em outras páginas do YouTube não é garantido.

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

A suíte `tests/run.js` extrai e executa funções reais do userscript em ambientes simulados e complementa a execução com verificações estruturais. Ela cobre, entre outros pontos:

- Normalização de configurações e valores booleanos.
- Persistência de volume e estado de mudo.
- Preservação de metadados dos envelopes reconhecidos.
- Não sobrescrita de formatos desconhecidos ou corrompidos.
- Tratamento de falhas de `setVolume()` e dos limites de volume.
- Preservação do scroll nativo durante a navegação das thumbnails.
- Política temporária do volume padrão automático.
- Detecção de fechamento da grade e estrutura do `MutationObserver`.
- Cache do player, temporizadores por overlay e acessibilidade básica do modal.
- Correspondência entre a versão do cabeçalho e a versão exibida na interface.

O workflow `.github/workflows/validate.yml` executa a verificação de sintaxe e a suíte de testes em pushes e pull requests. Os testes automatizados não substituem testes manuais na interface real do YouTube; seletores, eventos e persistência interna continuam sujeitos a alterações do site.

## Estrutura do projeto

```text
youtube-volume.user.js       # Userscript distribuído
README.md                    # Documentação
CHANGELOG.md                 # Histórico de versões
package.json                 # Comandos de validação sem dependências externas
tests/run.js                 # Testes automatizados
.github/workflows/validate.yml
```

## Licença

O cabeçalho do userscript declara a licença MIT.
