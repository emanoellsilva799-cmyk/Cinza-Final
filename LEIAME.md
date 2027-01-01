# Cinza Final 3D — servidor online

Esta pasta tem tudo para colocar o jogo no ar com multiplayer de verdade:

- `index.html` — o jogo (um arquivo só)
- `server.js` — servidor: entrega o jogo e aceita WebSocket em `/ws` (sem dependências, só Node 18+)
- `package.json`, `Dockerfile`, `render.yaml` — para hospedar

O jogador abre o endereço do servidor no navegador, toca em **Mundo aberto → Criar sala** e passa o código de 6 dígitos (ou deixa a sala pública). Cada sala aceita até 10 jogadores. Funciona entre redes diferentes (Wi-Fi, dados móveis, outras cidades), porque todos se conectam ao seu servidor pela internet.

## Testar no seu computador

```
node server.js
```
Abra http://localhost:3000 em duas abas ou em dois aparelhos da mesma rede (use o IP do computador).

## Colocar na internet (precisa de HTTPS)

O navegador só aceita WebSocket seguro (wss) em página https. Todas as opções abaixo já dão HTTPS.

**Render (tem plano gratuito)**
1. Crie um repositório no GitHub e envie esta pasta inteira.
2. No Render: New → Web Service → escolha o repositório. Ele lê o `render.yaml` (Node, comando `node server.js`).
3. Abra o endereço `https://seu-app.onrender.com`. No plano gratuito o servidor dorme depois de um tempo parado e demora ~30 s para acordar.

**Railway / Fly.io / qualquer host com Docker**
- Use o `Dockerfile` desta pasta. A porta vem da variável `PORT`.

**VPS (Ubuntu, por exemplo)**
1. Instale o Node 18+ e copie a pasta.
2. `PORT=3000 node server.js` (use `pm2` ou `systemd` para deixar rodando).
3. Ponha um proxy com HTTPS na frente (Caddy é o mais simples). Exemplo de `Caddyfile`:
   ```
   seujogo.com {
     reverse_proxy localhost:3000
   }
   ```
   O Caddy encaminha WebSocket sozinho.

## Configuração (variáveis de ambiente)

| Variável | Padrão | Para que serve |
|---|---|---|
| `PORT` | 3000 | porta do servidor |
| `MAX_PLAYERS` | 10 | jogadores por sala (2 a 32) |
| `ICE_JSON` | STUN do Google | lista de servidores WebRTC da voz, com TURN se tiver |

**Voz**: o jogo usa WebRTC com sinalização pelo seu servidor. O STUN do Google resolve a maioria das redes. Redes mais fechadas (alguns dados móveis e redes de empresa) precisam de um servidor TURN. Exemplo:
```
ICE_JSON=[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:seu-turn.exemplo.com:3478","username":"usuario","credential":"senha"}]
```
O navegador só libera o microfone em páginas https e depois de uma permissão do jogador.

Verificação de saúde: `GET /healthz`.

## Como a sincronização funciona

- **Mundo**: todos geram o mesmo mundo pela semente da sala.
- **Zumbis**: o jogador mais perto de cada zumbi é o "dono" e simula a IA dele; os outros veem uma cópia suave com a mesma vida, estado e membros arrancados. Se alguém acerta um zumbi que não é dele, o golpe vai para o dono, que aplica o dano e a morte. Zumbis também atacam e perseguem qualquer jogador, não só você. O dono muda sozinho conforme as pessoas se movem.
- **Carros**: o motorista transmite posição, velocidade, motor e faróis (os outros ouvem o motor e veem a luz; o carro de outro jogador em velocidade machuca quem estiver na frente); ao sair, o estado final (posição, combustível, bateria, casco, porta-malas) vale para todos, inclusive para quem entra depois.
- **Animais**: cervos e coelhos nascem nos mesmos lugares para todos; quando um jogador caça um, ele some para todos (e fica assim para quem entrar depois).
- **Janelas e barricadas**: janela quebrada ou barricada e porta barricada valem para todos e ficam guardadas na sala.
- **Portas, baús e mortes**: eventos enviados a todos e guardados pelo servidor, então quem entra depois vê as portas abertas, os baús já vasculhados e os zumbis já mortos.
- **Itens**: o que cai de zumbis aparece para todos e some para todos quando alguém pega.
- **Jogadores**: arma na mão, mirando, recarregando, golpe de facão, tiros (com som), garrafa jogada, lanterna acesa (ilumina o chão para os outros), nadando, caído, reanimação e carregar o caído nos braços.
- **Marcadores**: cada jogador aparece com nome e distância sobre a cabeça; se estiver longe ou fora da tela, uma seta na borda aponta a direção. Quem entra nasce em um ponto levemente diferente para não ficar sobreposto.
- **Barulho**: barulho de qualquer jogador alerta os zumbis simulados pelos outros.

## O que o servidor faz e não faz

Faz: salas públicas e privadas, lista de salas, limite de jogadores por sala, presença, chat, sinalização da voz (entregue só ao destinatário), limite de taxa e tamanho de mensagem, bloqueio de teletransporte, reconexão com tolerância de 15 s (mesma identidade), ping, e guarda o estado persistente da sala (portas, baús, mortes, carros) para quem entra depois. O estado das salas (portas, janelas, barricadas, baús, mortes, carros) e a sobrevivência de cada jogador (vida, fome, sede, munição, mochila…) são gravados em disco na pasta `DATA_DIR` (padrão `./data`, arquivo `state.json`) e voltam depois de reiniciar o servidor. Salas ficam 7 dias, jogadores 60. Em hospedagem que apaga o disco a cada deploy (Render grátis, por exemplo), monte um disco persistente em `DATA_DIR`. Sem conta, o jogador é reconhecido por um código aleatório guardado no navegador. Com **conta** (menu Online → Conta: nome + senha), o personagem fica ligado ao nome e você carrega o mesmo personagem em outro aparelho. A senha nunca vai pro servidor: o navegador a transforma em um segredo (8000 rodadas de SHA-256) e o servidor guarda só o hash desse segredo; depois de 12 senhas erradas a conta trava por 10 minutos. Não há recuperação de senha: quem esquece perde o acesso. Contas só funcionam neste servidor próprio e o navegador precisa de HTTPS (ou localhost).

Também faz **validação básica das mensagens de jogo**: recusa dano em outro jogador acima de 60 ou fora de alcance, reanimar ou carregar quem não está caído ou está longe, velocidade de carro impossível, estados de janela inválidos e rajadas acima da taxa normal (acertos, mortes, portas, baús). Isso barra os trapaceiros mais simples, mas **não é um servidor autoritativo**.

O progresso salvo de cada jogador é protegido por um segredo aleatório guardado no navegador: outro navegador que descubra o código do jogador não consegue ler nem sobrescrever o progresso dele.

Não faz (ainda):
- O servidor **não simula o jogo**: quem simula zumbis e carros são os próprios jogadores. Um cliente adulterado ainda poderia trapacear dentro dos limites acima (por exemplo, dar a si mesmo vida ou munição). Para impedir isso de vez seria preciso rodar a simulação inteira no servidor, o que exige reescrever o jogo.
- Contas são simples: sem e-mail e sem recuperação de senha. Se o arquivo `state.json` vazar, senhas fracas podem ser descobertas por força bruta.
- O relevo é igual para todos (vem do mesmo mundo), mas é só visual: colisões, tiros e a IA dos zumbis continuam planas.
- **Subsolo**: bueiros nas ruas levam a um complexo de esgoto e túneis (um por bueiro, com escada de volta). É um andar separado: quem está lá embaixo só vê e só joga com quem está no mesmo complexo. Cada complexo é um único bloco fechado, não uma rede de túneis que liga cidades; nas montanhas há bocas de caverna que levam a um complexo do mesmo tipo (mais escuro e com menos zumbis).
- Ainda não existe: tiro ou garrafa quebrando vidro de carro e objetos do cenário para os outros.
