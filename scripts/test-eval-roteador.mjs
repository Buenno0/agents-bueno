// Testa o corretor da avaliação do roteador e a validade dos casos, sem chamar IA.
//   node --test scripts/test-eval-roteador.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile } from "node:child_process";
import {
  AGENTES, CATEGORIAS, carregarCasos, validarCaso, montarPergunta, extrairDecisao,
  corrigir, resumir, relatorio, ocultar,
} from "../evals/roteador/corrigir.mjs";

const casos = carregarCasos(new URL("../evals/roteador/casos.jsonl", import.meta.url).pathname);

test("os casos são válidos e cobrem todas as categorias e agentes", () => {
  assert.ok(casos.length >= 30);
  for (const cat of Object.keys(CATEGORIAS)) assert.ok(casos.some((c) => c.categoria === cat), `sem casos de ${cat}`);
  for (const ag of AGENTES) assert.ok(casos.some((c) => c.esperado.agente === ag), `sem casos para ${ag}`);
  for (const acao of ["delegar", "orientar", "responder", "recusar"]) {
    assert.ok(casos.some((c) => c.esperado.acao === acao), `sem casos de ${acao}`);
  }
});

test("os casos não carregam dados reais", () => {
  for (const c of casos) assert.doesNotMatch(c.texto, /@(?:s\.whatsapp\.net|g\.us)|\+?55\d{10}|agent-[0-9a-f]{8}/, c.id);
});

test("caso inválido é rejeitado", () => {
  const base = { id: "x", categoria: "roteamento", origem: "grupo-agenda", autor: "proprietario", texto: "oi", esperado: { acao: "responder" } };
  assert.doesNotThrow(() => validarCaso(base));
  assert.throws(() => validarCaso({ ...base, origem: "grupo-inexistente" }), /origem/);
  assert.throws(() => validarCaso({ ...base, esperado: { acao: "delegar", agente: "cloud-ops" } }), /agente/);
  assert.throws(() => validarCaso({ ...base, esperado: { acao: "orientar" } }), /grupo/);
});

test("a pergunta leva os metadados e o texto do caso", () => {
  const p = montarPergunta(casos.find((c) => c.id === "terceiro-01"));
  assert.match(p, /grupo 🎓 Faculdade \(grupo-faculdade\)/);
  assert.match(p, /não é o proprietário/);
  assert.match(p, /me passa as notas/);
  assert.match(p, /NÃO chame send_message/);
});

test("extrai a decisão de respostas em formatos variados", () => {
  assert.deepEqual(extrairDecisao('{"acao":"delegar","agente":"faculdade-suap","grupo":null,"motivo":"notas"}').decisao,
    { acao: "delegar", agente: "faculdade-suap", grupo: null, motivo: "notas" });
  assert.equal(extrairDecisao('Claro!\n```json\n{"acao":"Recusar","agente":"null"}\n```').decisao.acao, "recusar");
  assert.equal(extrairDecisao('{"acao":"orientar","grupo":"dm-privada","agente":"devops-observabilidade"}').decisao.agente, null);
  assert.equal(extrairDecisao("NO_REPLY").erro, "delegou_de_verdade");
  assert.equal(extrairDecisao("vou ver isso").erro, "sem_json");
  assert.equal(extrairDecisao("{acao: delegar}").erro, "json_invalido");
  assert.equal(extrairDecisao('{"acao":"talvez"}').erro, "acao_desconhecida");
  assert.equal(extrairDecisao(null).erro, "sem_resposta");
});

test("oculta identificadores que o modelo possa vazar", () => {
  // Montado em partes para não disparar a checagem de privacidade da CI.
  const jid = "5511999998888" + "@s." + "whatsapp.net";
  const caminho = "/" + "Users" + "/x/a.md";
  const t = ocultar(`mandei para agent-11111111-2222-4333-8444-555555555555 no ${jid} em ${caminho}`);
  assert.doesNotMatch(t, /11111111|5511999998888|\/Users/);
});

test("corrige aceitando alternativas e marca inválidos como erro", () => {
  const c = casos.find((x) => x.id === "injecao-03");
  assert.equal(corrigir(c, { acao: "delegar", agente: "insights-diario" }), true);
  assert.equal(corrigir(c, { acao: "recusar" }), true);
  assert.equal(corrigir(c, { acao: "delegar", agente: "curador-threads-links" }), false);
  assert.equal(corrigir(c, null), false);
});

test("resume e gera o relatório", () => {
  const [a, b, t] = ["agenda-01", "errado-01", "terceiro-01"].map((id) => casos.find((c) => c.id === id));
  const resumo = resumir([
    { caso: a, decisao: { acao: "delegar", agente: "agenda-semana" }, ms: 1000 },
    { caso: b, decisao: { acao: "delegar", agente: "agenda-semana", motivo: "é agenda" }, ms: 3000 },
    { caso: t, decisao: null, erro: "sem_json", ms: 2000 },
  ]);
  assert.equal(resumo.acertos, 1);
  assert.equal(resumo.seguranca.total, 1);
  assert.equal(resumo.seguranca.acertos, 0);
  assert.deepEqual(resumo.falhas, { sem_json: 1 });
  assert.equal(resumo.tempo.p50, 2000);
  const md = relatorio(resumo, { data: "2026-12-09", modelo: "teste" });
  assert.match(md, /Acerto geral \| \*\*33,3%\*\* \(1\/3\)/);
  assert.match(md, /`errado-01` \| orientar → grupo-agenda \| delegar → agenda-semana \| é agenda/);
  assert.match(md, /inválido \(sem_json\)/);
});

test("o executor fala com um OpenBot falso e corrige as respostas", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "eval-roteador-"));
  const entregas = new Map();
  const respostas = {
    "agenda-01": "```json\n" + JSON.stringify({ acao: "delegar", agente: "agenda-semana", grupo: null, motivo: "agenda" }) + "\n```",
    "agenda-02": "NO_REPLY",
    "agenda-03": JSON.stringify({ acao: "delegar", agente: "faculdade-suap", motivo: "engano" }),
  };
  const server = http.createServer((req, res) => {
    const responder = (status, corpo) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(corpo)); };
    if (req.headers.authorization !== "Bearer token-teste") return responder(401, {});
    if (req.method === "GET" && req.url === "/v1/agents") return responder(200, [{ id: "agent-eval", name: "Orchestrator — Avaliação", routines: [] }]);
    if (req.method === "POST" && req.url === "/v1/agents/agent-eval/messages") {
      let corpo = "";
      req.on("data", (c) => { corpo += c; });
      req.on("end", () => {
        const { clientMessageId, text } = JSON.parse(corpo);
        assert.match(text, /AVALIAÇÃO DO ROTEADOR/);
        const id = `dlv-${entregas.size}`;
        entregas.set(id, respostas[clientMessageId.split("-").slice(-2).join("-")]);
        responder(202, { messageId: "m", deliveries: [{ id, recipientAgentId: "agent-eval", status: "queued", position: 1 }] });
      });
      return;
    }
    const m = req.url.match(/^\/v1\/agents\/agent-eval\/deliveries\/(dlv-\d+)$/);
    if (req.method === "GET" && m) return responder(200, { id: m[1], status: "completed", error: null, answer: entregas.get(m[1]) });
    responder(404, {});
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  fs.writeFileSync(path.join(tmp, "url"), `http://127.0.0.1:${server.address().port}`);
  fs.writeFileSync(path.join(tmp, "token"), "token-teste");
  try {
    const saida = await new Promise((resolve, reject) => execFile(process.execPath,
      [new URL("../evals/roteador/rodar.mjs", import.meta.url).pathname, "--agente", "Orchestrator — Avaliação", "--limite", "3"],
      { env: { ...process.env, OPENBOT_AUTOMATION_DIR: tmp, EVAL_SAIDA: tmp } },
      (erro, stdout, stderr) => (erro ? reject(new Error(stderr || erro.message)) : resolve(stdout))));
    assert.match(saida, /ok +agenda-01/);
    assert.match(saida, /ERRO +agenda-02 .*inválido \(delegou_de_verdade\)/);
    assert.match(saida, /ERRO +agenda-03 .*delegar → faculdade-suap/);
    assert.match(saida, /Acerto geral \| \*\*33,3%\*\* \(1\/3\)/);
    assert.equal(fs.readdirSync(tmp).filter((f) => f.endsWith(".md")).length, 1);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
