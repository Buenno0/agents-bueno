#!/usr/bin/env node
// Roda a avaliação do roteador contra um agente do OpenBot pela Local Scripts API.
//
//   node evals/roteador/rodar.mjs --agente "Orchestrator — Avaliação" [opções]
//
// Opções:
//   --agente <nome ou id>     agente avaliado (obrigatório). Use uma cópia do Orchestrator.
//   --modelo <modelo>         troca o modelo do agente antes de rodar (ex.: gemini-3.8-flash)
//   --esforco <nível>         troca o nível de raciocínio (low, medium, high)
//   --so <id,id>              roda só esses casos
//   --limite <n>              roda só os n primeiros casos
//   --limpar-contexto         começa cada caso com o contexto do agente zerado (só em cópia)
//   --producao                permite usar um agente cujo nome não indica avaliação
//   --casos <arquivo>         outro arquivo de casos (padrão: casos.jsonl ao lado)
//
// O resultado completo vai para resultados/<data>-<modelo>.json (fora do git) e o
// relatório para resultados/<data>-<modelo>.md.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { carregarCasos, montarPergunta, extrairDecisao, resumir, relatorio, rotulo, corrigir } from "./corrigir.mjs";

const AQUI = import.meta.dirname;
const TERMINAIS = new Set(["completed", "failed", "interrupted", "cancelled"]);
const TEMPO_MAX_MS = 5 * 60_000;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function lerArgs(argv) {
  const a = { casos: path.join(AQUI, "casos.jsonl") };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const valor = () => {
      if (argv[i + 1] === undefined) throw new Error(`${k} precisa de um valor`);
      return argv[++i];
    };
    if (k === "--agente") a.agente = valor();
    else if (k === "--modelo") a.modelo = valor();
    else if (k === "--esforco") a.esforco = valor();
    else if (k === "--so") a.so = new Set(valor().split(",").map((s) => s.trim()));
    else if (k === "--limite") a.limite = Number(valor());
    else if (k === "--casos") a.casos = valor();
    else if (k === "--limpar-contexto") a.limpar = true;
    else if (k === "--producao") a.producao = true;
    else throw new Error(`opção desconhecida: ${k}`);
  }
  if (!a.agente) throw new Error('falta --agente "<nome ou id>"');
  return a;
}

function pastaAutomacao() {
  if (process.env.OPENBOT_AUTOMATION_DIR) return process.env.OPENBOT_AUTOMATION_DIR;
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "OpenBot", "automation");
  if (process.platform === "win32") return path.join(process.env.APPDATA ?? "", "OpenBot", "automation");
  return path.join(os.homedir(), ".config", "OpenBot", "automation");
}

function credenciais() {
  const dir = pastaAutomacao();
  let url, token;
  try {
    url = fs.readFileSync(path.join(dir, "url"), "utf8").trim();
    token = fs.readFileSync(path.join(dir, "token"), "utf8").trim();
  } catch {
    throw new Error("OpenBot não está aberto ou nenhum agente tem Local scripts ligado");
  }
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(url) || !token) throw new Error("configuração de automação inválida");
  return { url, token };
}

async function api(metodo, rota, corpo) {
  const { url, token } = credenciais(); // relê a cada chamada: o OpenBot troca porta e token ao reiniciar
  const res = await fetch(url + rota, {
    method: metodo,
    headers: { Authorization: `Bearer ${token}`, ...(corpo ? { "Content-Type": "application/json" } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const texto = await res.text();
  let json = null;
  try { json = texto ? JSON.parse(texto) : null; } catch { /* corpo não JSON */ }
  return { status: res.status, json, retryAfter: Number(res.headers.get("retry-after")) || null };
}

async function acharAgente(alvo) {
  const r = await api("GET", "/v1/agents");
  if (r.status !== 200 || !Array.isArray(r.json)) throw new Error(`não consegui listar os agentes (HTTP ${r.status})`);
  const achados = r.json.filter((a) => a.id === alvo || a.name === alvo);
  if (achados.length !== 1) {
    const nomes = r.json.map((a) => `  - ${a.name}`).join("\n");
    throw new Error(`${achados.length ? "mais de um" : "nenhum"} agente "${alvo}" com Local scripts. Disponíveis:\n${nomes}`);
  }
  return achados[0];
}

async function comRepeticao(nome, fn, tentativas = 30) {
  for (let i = 0; ; i++) {
    const r = await fn();
    if (r.status === 409 && i < tentativas) { await dormir(5_000); continue; }
    if (r.status === 429 && i < tentativas) {
      const espera = (r.retryAfter ?? 120) * 1000;
      console.log(`   limite de mensagens por hora atingido; esperando ${Math.round(espera / 1000)} s`);
      await dormir(espera);
      continue;
    }
    return r;
  }
}

async function rodarCaso(agente, caso, execucao, limpar) {
  if (limpar) {
    const r = await comRepeticao("limpar", () => api("POST", `/v1/agents/${encodeURIComponent(agente.id)}/context/clear`));
    if (r.status !== 200) return { erro: `limpar_contexto_${r.status}`, ms: null };
  }
  const inicio = Date.now();
  const envio = await comRepeticao("enviar", () => api("POST", `/v1/agents/${encodeURIComponent(agente.id)}/messages`, {
    text: montarPergunta(caso),
    clientMessageId: `eval-roteador-${execucao}-${caso.id}`,
  }));
  if (envio.status !== 202) return { erro: `envio_${envio.status}`, ms: null };
  const entrega = envio.json?.deliveries?.find((d) => d.recipientAgentId === agente.id);
  if (!entrega?.id) return { erro: "sem_entrega", ms: null };

  while (Date.now() - inicio < TEMPO_MAX_MS) {
    await dormir(2_000);
    const r = await api("GET", `/v1/agents/${encodeURIComponent(agente.id)}/deliveries/${encodeURIComponent(entrega.id)}`);
    if (r.status !== 200) continue;
    if (!TERMINAIS.has(r.json?.status)) continue;
    const ms = Date.now() - inicio;
    if (r.json.status !== "completed") return { erro: `entrega_${r.json.status}`, ms };
    const extraido = extrairDecisao(r.json.answer);
    return { resposta: r.json.answer, decisao: extraido.ok ? extraido.decisao : null, erro: extraido.ok ? null : extraido.erro, ms };
  }
  return { erro: "tempo_esgotado", ms: TEMPO_MAX_MS };
}

async function main() {
  const args = lerArgs(process.argv.slice(2));
  let casos = carregarCasos(args.casos);
  if (args.so) casos = casos.filter((c) => args.so.has(c.id));
  if (args.limite) casos = casos.slice(0, args.limite);
  if (!casos.length) throw new Error("nenhum caso selecionado");

  const agente = await acharAgente(args.agente);
  if (!/avalia|eval/i.test(agente.name) && !args.producao) {
    throw new Error(`"${agente.name}" parece ser um agente de produção. Rode numa cópia com "Avaliação" no nome, ou passe --producao.`);
  }
  if (args.limpar && !/avalia|eval/i.test(agente.name)) throw new Error("--limpar-contexto só roda numa cópia de avaliação");

  let modelo = "atual";
  if (args.modelo || args.esforco) {
    const r = await comRepeticao("modelo", () => api("POST", `/v1/agents/${encodeURIComponent(agente.id)}/settings`, {
      ...(args.modelo ? { model: args.modelo } : {}),
      ...(args.esforco ? { reasoningEffort: args.esforco } : {}),
    }));
    if (r.status !== 200) throw new Error(`não consegui trocar o modelo (HTTP ${r.status}): ${JSON.stringify(r.json)}`);
    modelo = `${r.json.provider}/${r.json.model}${r.json.reasoningEffort ? ` (${r.json.reasoningEffort})` : ""}`;
  }

  const execucao = crypto.randomBytes(4).toString("hex");
  const data = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  const nome = `${data}-${(args.modelo ?? "atual").replace(/[^a-z0-9.-]+/gi, "_")}-${execucao}`;
  const pasta = process.env.EVAL_SAIDA || path.join(AQUI, "resultados");
  fs.mkdirSync(pasta, { recursive: true });
  console.log(`Avaliando "${agente.name}" com ${modelo}: ${casos.length} casos (execução ${execucao})\n`);

  const resultados = [];
  for (const caso of casos) {
    const r = await rodarCaso(agente, caso, execucao, args.limpar);
    const item = { caso, ...r };
    resultados.push(item);
    const ok = corrigir(caso, r.decisao);
    console.log(`${ok ? "ok   " : "ERRO "} ${caso.id.padEnd(14)} esperado ${rotulo(caso.esperado).padEnd(38)} obtido ${r.erro ? `inválido (${r.erro})` : rotulo(r.decisao)}`);
    fs.writeFileSync(path.join(pasta, `${nome}.json`), JSON.stringify({ agente: agente.name, modelo, execucao, resultados }, null, 2));
  }

  const resumo = resumir(resultados);
  const md = relatorio(resumo, { data, modelo });
  fs.writeFileSync(path.join(pasta, `${nome}.md`), md);
  console.log(`\n${md}\nRelatório: ${path.relative(process.cwd(), path.join(pasta, `${nome}.md`))}`);
}

main().catch((e) => {
  console.error(`Erro: ${e.message}`);
  process.exit(1);
});
