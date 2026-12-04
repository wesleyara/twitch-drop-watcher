# twitch-drop-watcher

Extensão do Chrome (Manifest V3, JavaScript puro, sem build) que mantém uma stream da Twitch tocando numa janela dedicada para acumular tempo de **Drops** e resgata as recompensas automaticamente no inventário.

> Na barra de extensões ela aparece como **Drop Watcher**.

## Recursos

- **Janela dedicada** com o canal em 160p e mutado. As suas outras abas da Twitch não são afetadas: as preferências do player valem só durante o carregamento e depois são restauradas.
- **Canal principal + fallback em ordem.** Se o principal cair, a extensão passa para o primeiro fallback ao vivo e volta ao principal quando ele retornar.
- **Validação do jogo** (opcional): a live só conta se a categoria bater com o jogo do drop. Se o streamer trocar de jogo, isso conta como offline.
- **Resgate automático:** abre `twitch.tv/drops/inventory` numa aba temporária, clica em todos os botões *Resgate agora/Claim* disponíveis e fecha a aba.
- **Vários drops ao mesmo tempo:** cada drop é identificado pela campanha + nome, então campanhas simultâneas, do mesmo jogo ou de jogos diferentes, são acompanhadas separadamente. Drops de outro jogo aparecem como "não avança nesta live".
- **Fecha sozinha quando acabar:** quando não sobra nenhum drop do jogo no inventário, nem em andamento nem para resgatar, a extensão desliga, fecha a stream e avisa. Isso pode ser desativado em Configurações → Player e janela.
- **Quanto falta:** mostra o progresso de cada drop no popup, com o horário previsto, o percentual no ícone e uma notificação quando faltar pouco. Um resgate extra é agendado para logo depois do horário previsto.
- **Avisos do player** (conteúdo adulto, "Começar a assistir", pausa) são clicados automaticamente.
- **Retoma sozinha** ao abrir o Chrome, se estava ligada.
- **Painel** no popup e na página de configurações: canal, jogo, tempo assistido, próximo resgate, drops em andamento e histórico.
- **Muito configurável:** intervalos, qualidade, tamanho da janela, notificações, tema claro/escuro e backup das configurações em JSON.
- Funciona sem chave de API: tudo é lido das páginas públicas da Twitch, com a sua sessão.

## Instalação

1. Baixe ou clone este repositório.
2. Abra `chrome://extensions` e ligue o **Modo do desenvolvedor**.
3. Clique em **Carregar sem compactação** e escolha a pasta do projeto.
4. Faça login na Twitch neste perfil do Chrome.
5. Na página de opções, que abre sozinha, informe o canal principal e, se quiser, os canais de fallback e o jogo do drop.
6. Ligue a extensão pelo popup.

> Deixe a janela dedicada aberta. Minimizada, a Twitch pode pausar o vídeo.

## Como funciona

| Peça | Papel |
|---|---|
| `background.js` | Service worker. Cuida da máquina de estados, dos alarmes, da janela, das abas e das notificações. |
| `content/stream.js` | Roda na página do canal. Detecta se está ao vivo e em qual jogo, ajusta o player e clica nos avisos. |
| `content/inventory.js` | Roda no inventário. Clica em resgatar e lê o progresso dos drops. |
| `shared/settings.js` | Padrões, validação e armazenamento das configurações (`chrome.storage.sync`). |
| `shared/dashboard.js`, `ui/dashboard.css` | Painel de status compartilhado entre o popup e a página de configurações. |
| `popup/`, `options/`, `ui/theme.css` | Interface: popup e página de configurações. |

Para checar os canais de fallback, a extensão lê os metadados da página do canal. Eles dizem se o canal está ao vivo e qual o jogo, então não é preciso abrir uma aba. Se a leitura falhar, ela abre uma aba de verificação em segundo plano.

Se a Twitch mudar o layout, os seletores estão centralizados no topo de `content/stream.js` e `content/inventory.js`.

## Permissões

- `tabs` e `storage`: gerenciar a janela dedicada e guardar as configurações.
- `alarms`: agendar as verificações e os resgates.
- `notifications`: avisar sobre resgates, trocas de canal e erros.
- `https://www.twitch.tv/*`: ler as páginas dos canais e do inventário.

Nenhum dado sai do seu navegador além das requisições normais à Twitch.

## Empacotar

```bash
zip -r twitch-drop-watcher.zip manifest.json background.js content shared popup options ui icons fonts
```

## Licença

[MIT](LICENSE). As fontes incluídas (Inter, Barlow e JetBrains Mono) usam a SIL Open Font License 1.1. Veja [fonts/README.md](fonts/README.md).

Este projeto não tem relação com a Twitch Interactive, Inc.
