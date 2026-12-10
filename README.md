# Agent Office

**Rodo 14 agentes de IA em produção pra tocar minhas rotinas (WhatsApp, infraestrutura, faculdade, agenda, pesquisa) com roteamento entre 3 provedores de modelo, e construí uma vitrine pública que mostra como eles trabalham sem vazar nenhum dado privado.**

**No ar:** https://agents.mateus-bueno.dev

![Vitrine do Agent Office](docs/vitrine.jpg)

## Em números

Período: 17/11 a 07/12/2026. Fonte: o banco do próprio runtime, só com contagens agregadas.

| | |
| --- | --- |
| Pedidos entregues aos agentes | **325** |
| Concluídos com sucesso | **96,6%** (314). Falharam 7, foram interrompidos 3 e 1 ficou na fila |
| Tempo por turno (mediana / p90) | **41 s / 6 min** |
| Chamadas de modelo | **1.397** em 368 turnos: 81% OpenAI Codex, 19% Google Antigravity, 0% Nous Hermes |
| Custo estimado em tarifa de API | **US$ 66,58** (coberto pelas assinaturas; a hospedagem da vitrine custa US$ 0) |
| Agentes mais usados | Orchestrator (89 pedidos), DevOps (88), Codex (51) |

## O que é meu e o que é da plataforma

Os agentes rodam no [OpenBot](https://github.com/nightly-labs/openbot), um runtime de terceiros que dá a fila de mensagens, o histórico, o cofre de senhas e a conexão com os provedores de modelo.

**O que eu fiz em cima dele:**

- **O desenho do time:** 14 agentes, cada um com uma função, um nível de acesso (`full` ou `workspace`) e um modelo escolhido pelo tipo de trabalho. Triagem usa modelos rápidos com raciocínio baixo, e análise usa modelos maiores.
- **O roteamento:** o Orchestrator recebe pelo WhatsApp, classifica o pedido e delega ao especialista sem responder duas vezes no canal (despacho silencioso).
- **A matriz de contingência:** os agentes da matriz têm de 3 a 4 modelos de reserva espalhados por 3 pools de cota diferentes, então o fim da cota de um provedor não derruba o time inteiro.
- **As travas:** os agentes de infraestrutura só leem por padrão, e qualquer mudança no servidor para e espera minha aprovação. Credenciais ficam no cofre, e desafios como CAPTCHA e MFA devolvem o controle pra mim.
- **As ferramentas que os agentes usam:**
  - leitor de agenda em Swift, só leitura
  - coleta acadêmica direta pelo endpoint, sem ler a página inteira
  - deduplicação de resumos e insights em SQLite
  - script de diagnóstico de filas e cotas
- **Este repositório:** a vitrine, o servidor e o deploy (detalhes abaixo).

## Decisões e trade-offs

| Decisão | Alternativa que descartei | Por quê |
| --- | --- | --- |
| Modelo rápido e raciocínio baixo na triagem, modelo grande só na análise | Um modelo bom pra tudo | Triagem é o caminho mais usado. Latência e cota importam mais ali do que profundidade. |
| 3 pools de cota de provedores diferentes | Um provedor só, com plano maior | Cota estoura em horas de pico. Trocar de família de modelo também protege contra instabilidade de um provedor. |
| Infra somente leitura com aprovação humana pra mudar | Agente com permissão de deploy | Um erro de modelo num deploy custa caro e é difícil de desfazer. Diagnosticar é seguro, mudar não é. |
| Vitrine mostra um retrato atrasado em 15 min | Estado em tempo real | Tempo real deixa inferir minha rotina (quando acordo, quando estudo). O atraso corta essa correlação. |
| Visitante assiste a cenas gravadas | Visitante conversa com os agentes de verdade | Não gasta minha cota com tráfego público e não abre uma porta de prompt injection pro meu sistema. |
| Rota pública com lista branca de campos, validada por chave e valor | Filtrar os campos sensíveis | Lista negra esquece campo novo. Lista branca falha fechada. |
| Motor em SVG e servidor Node sem dependências | React, Express | Menos superfície de ataque e nada pra atualizar numa VPS que eu mantenho sozinho. |

## O que os dados mostraram (e o que eu faria diferente)

Medir o sistema mostrou coisas que a configuração escondia:

1. **O roteamento real não bateu com o planejado.** A matriz de 22/11 tinha Gemini como primário em 8 de 11 agentes, mas 81% das chamadas foram para o Codex. Parte disso é configuração que mudou ao longo das semanas e parte é contingência, mas eu não consigo separar as duas, porque não registrava o motivo de cada troca. **Faria diferente:** registrar cada fallback como evento, com o modelo de origem, o de destino e a causa.
2. **O terceiro pool nunca foi usado.** O Nous Hermes teve 0 chamadas, então eu não sei se a última linha de defesa funciona. **Faria diferente:** um teste de failover forçado, que desliga um provedor de propósito e confere se o turno termina.
3. **Metade das falhas foi cota esgotada.** Em 5 das 10 entregas que não terminaram, a reserva não salvou o turno. **Faria diferente:** checar a cota antes de despachar, e não só reagir depois do erro.
4. **As rotinas agendadas são a parte mais frágil.** Só 3 de 8 execuções semanais deram certo.
5. **Eu sei quanto termina, mas não quanto acerta.** "96,6% concluídos" não diz se a resposta estava certa. Por isso comecei a medir as decisões do roteador ([evals/](evals/README.md)).

## Próximos passos

- [x] **Avaliação do roteador:** 40 mensagens fictícias com a decisão certa, em 7 categorias. Inclui pedidos de terceiros e tentativas de injeção. Veja [evals/](evals/README.md).
- [ ] **Rodar a avaliação nos 3 pools** e publicar a comparação entre modelos aqui.
- [ ] **Avaliação da coleta acadêmica:** comparar o que foi extraído com um gabarito.
- [ ] **Teste de failover forçado** nos 3 pools.
- [ ] **Telemetria de fallback** publicada na vitrine, só com contagens.
- [ ] **Presença real na vitrine**, com o atraso de 15 min. Hoje a vitrine mostra o elenco em modo simulação.

## A vitrine

- **13 agentes em 4 salas.** Os agentes andam até o colega pra entregar um pedido.
- **Cenas gravadas e "Simular um pedido":** mostram o fluxo real (pedido → fila → trabalho → resposta) sem chamar IA.
- **Por baixo dos panos:** cada passo da cena vira uma linha do tempo, com a chamada real do sistema ao lado.
- **Planta automática:** um grupo novo de agentes ganha uma sala sozinho.
- **Clima e hora de São Paulo**, guia de primeira visita e tour de 1 minuto.

## Segurança e privacidade

- A rota pública (`/api/public/state`) devolve só uma lista branca de campos por agente: nunca conversas, telefones, tokens ou IPs.
- A página roda com CSP estrita, e só o próprio servidor busca dados externos (clima).
- O painel privado (Comandante) fica num endereço separado da vitrine, com senha em scrypt, sessão revogável e proteção CSRF. Ele fala com o OpenBot apenas em `127.0.0.1`.
- Os testes de isolamento rodam na CI com dados fictícios.

Detalhes em [ARQUITETURA-E-SEGURANCA.md](ARQUITETURA-E-SEGURANCA.md). Pra entrar no painel privado, veja [COMO-ENTRAR-NO-COMANDANTE.md](COMO-ENTRAR-NO-COMANDANTE.md).

## Estrutura

```
office-design/      fonte da interface
  assets/data.js      agentes, salas, cenas, roteador, tour
  assets/layout.js    planta automática + caminhos
  assets/sprites.js   desenho (paredes, móveis, personagens); roda no navegador e no Node
  assets/app.js       cena, câmera, interação, painéis
  build-prototype.mjs gera prototype/index.html (arquivo único)
prototype/index.html  a página publicada (gerada; não editar à mão)
server/               servidor Node sem dependências (vitrine e Comandante)
deploy/               script de instalação na VPS
evals/                avaliação das decisões do roteador
scripts/              testes
.github/workflows/    CI e deploy
```

## Rodar localmente

Precisa de Node 22 ou mais novo.

```bash
python3 office-design/serve.py 4317           # interface (sem cache) em http://localhost:4317
node office-design/build-prototype.mjs        # gera prototype/index.html
AGENT_OFFICE_PORT=8788 node server/server.mjs # servidor público em http://127.0.0.1:8788
node scripts/test-layout.mjs                  # testa a planta automática
node --test scripts/test-security.mjs         # testa login e isolamento com dados fictícios
node --test scripts/test-eval-roteador.mjs    # testa os casos e o corretor da avaliação (sem IA)
node scripts/gerar-senha.mjs                  # cria o registro da senha do Comandante
```

## Deploy

Um push na `main` dispara o GitHub Actions, que checa e empacota a vitrine. Depois de uma aprovação no ambiente `production`, ele instala na VPS com `deploy/agent-office-deploy.sh`, que restaura a versão anterior se a nova página não subir. Configuração em [DEPLOY-VPS.md](DEPLOY-VPS.md).
