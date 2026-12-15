// Leads novos do DataCrazy por semana, para a conversão do painel /tempo-de-compra.
// Conta os leads criados em cada semana (segunda a domingo, horário de Brasília) desde
// 26/10/2026 e separa pelo DDD do telefone. Devolve só contagens: nome e telefone não saem daqui.
// O token da API fica na variável de ambiente DATACRAZY_TOKEN do projeto no Vercel.

const API = 'https://api.g1.datacrazy.io/api/v1/leads';
const INICIO = Date.parse('2026-10-26T03:00:00.000Z'); // segunda-feira, 00:00 em Brasília
const SEMANA = 7 * 864e5;
const POR_PAGINA = 500;
const SKIP_MAXIMO = 10000; // limite da API

function estado(telefone) {
  const d = String(telefone || '').replace(/\D/g, '');
  let ddd = null;
  if (d.startsWith('55') && d.length >= 12) ddd = Number(d.slice(2, 4));
  else if (d.length === 10 || d.length === 11) ddd = Number(d.slice(0, 2));
  if (!ddd) return 'sem_ddd';
  if (ddd === 67) return 'ms';
  if (ddd >= 11 && ddd <= 19) return 'sp';
  return 'outros';
}

// A documentação não diz como o filtro de data vai no endereço. Os três jeitos comuns são
// testados com um intervalo vazio no passado: o que devolver zero leads é o que a API entende.
const FORMATOS = [
  (de, ate) => ({ 'filter[createdAtGreaterOrEqual]': de, 'filter[createdAtLessOrEqual]': ate }),
  (de, ate) => ({ filter: JSON.stringify({ createdAtGreaterOrEqual: de, createdAtLessOrEqual: ate }) }),
  (de, ate) => ({ createdAtGreaterOrEqual: de, createdAtLessOrEqual: ate }),
];

class ErroApi extends Error {
  constructor(status, mensagem) {
    super(mensagem);
    this.status = status;
  }
}

async function pagina(token, params) {
  const url = API + '?' + new URLSearchParams(params).toString();
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
  if (!r.ok) throw new ErroApi(r.status, 'o DataCrazy respondeu ' + r.status);
  const j = await r.json();
  if (Array.isArray(j)) return j;
  return Array.isArray(j && j.data) ? j.data : [];
}

async function acharFormato(token) {
  const de = '2001-01-01T00:00:00.000Z';
  const ate = '2001-01-02T00:00:00.000Z';
  let respondeu = false;
  let ultimoErro = null;
  for (const formato of FORMATOS) {
    try {
      const lista = await pagina(token, { ...formato(de, ate), skip: 0, take: 5 });
      if (!lista.length) return formato;
      respondeu = true;
    } catch (e) {
      if (e.status === 401 || e.status === 403) throw e;
      ultimoErro = e;
    }
  }
  if (!respondeu && ultimoErro) throw ultimoErro; // fora do ar, não é o filtro
  return null;
}

async function contarSemana(token, formato, ini, fim) {
  const conta = { ms: 0, sp: 0, outros: 0, sem_ddd: 0 };
  const filtro = formato(new Date(ini).toISOString(), new Date(fim).toISOString());
  const vistos = new Set();
  let skip = 0;
  while (skip <= SKIP_MAXIMO) {
    const lista = await pagina(token, { ...filtro, skip, take: POR_PAGINA });
    if (!lista.length) break;
    let novos = 0;
    for (const lead of lista) {
      const id = lead && lead.id;
      if (id && vistos.has(id)) continue;
      if (id) vistos.add(id);
      novos++;
      const criado = lead && lead.createdAt ? Date.parse(lead.createdAt) : NaN;
      if (Number.isFinite(criado) && (criado < ini || criado > fim)) continue;
      conta[estado(lead && lead.phone)]++;
    }
    if (!novos) break; // a API repetiu a página: acabou
    skip += lista.length;
  }
  return conta;
}

module.exports = async (req, res) => {
  const token = String(process.env.DATACRAZY_TOKEN || '').trim();
  if (!token) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ erro: 'sem_token', mensagem: 'Falta a variável DATACRAZY_TOKEN no projeto do Vercel.', data: null });
  }
  try {
    const formato = await acharFormato(token);
    if (!formato) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({ erro: 'filtro', mensagem: 'O DataCrazy não aceitou o filtro pela data de criação do lead.' });
    }
    const agora = Date.now();
    const semanas = [];
    for (let ini = INICIO; ini <= agora; ini += SEMANA) semanas.push([ini, Math.min(ini + SEMANA - 1, agora)]);
    const data = new Array(semanas.length);
    let proxima = 0;
    const trabalhar = async () => {
      while (proxima < semanas.length) {
        const i = proxima++;
        const [ini, fim] = semanas[i];
        const c = await contarSemana(token, formato, ini, fim);
        data[i] = {
          semana: new Date(ini - 3 * 3600e3).toISOString().slice(0, 10),
          leads: c.ms + c.sp + c.outros + c.sem_ddd,
          ms: c.ms,
          sp: c.sp,
          outros: c.outros,
          sem_ddd: c.sem_ddd,
        };
      }
    };
    await Promise.all([trabalhar(), trabalhar(), trabalhar(), trabalhar()]);
    res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600');
    return res.status(200).json({ geradoEm: new Date(agora).toISOString(), data });
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    if (e.status === 401 || e.status === 403) {
      return res.status(502).json({ erro: 'token_recusado', mensagem: 'O DataCrazy recusou o token. Gere outro e atualize DATACRAZY_TOKEN no Vercel.' });
    }
    return res.status(502).json({ erro: 'datacrazy', mensagem: 'Não consegui ler os leads do DataCrazy (' + e.message + ').' });
  }
};
