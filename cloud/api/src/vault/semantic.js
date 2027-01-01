// Zero-dependency bilingual (RU+EN) semantic and fuzzy embedding engine.
// Optionally delegates to an external embedding endpoint via CLOUD_EMBEDDING_URL
// while defaulting cleanly to local deterministic 128-dim feature hashing.

export const LOCAL_EMBEDDING_MODEL = 'local-v1';
export const LOCAL_EMBEDDING_DIMS = 128;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'have', 'been', 'will', 'your', 'about', 'what', 'when', 'where',
  'как', 'что', 'это', 'для', 'или', 'при', 'без', 'под', 'над', 'про', 'все', 'еще', 'уже', 'где', 'кто', 'так', 'его', 'она', 'они', 'нас', 'вас', 'мне', 'мой', 'моя',
]);

const CONCEPT_GROUPS = [
  ['car', 'auto', 'vehicle', 'mechanic', 'repair', 'service', 'tire', 'engine', 'машин', 'авто', 'ремонт', 'сервис', 'сто', 'шин', 'колес', 'двигател', 'техосмотр'],
  ['meeting', 'meet', 'call', 'sync', 'agenda', 'minutes', 'zoom', 'встреч', 'созвон', 'митинг', 'планерк', 'повестк', 'протокол', 'звонок'],
  ['contract', 'agreement', 'legal', 'clause', 'invoice', 'deal', 'договор', 'контракт', 'соглашен', 'счет', 'акт', 'сделк', 'юрист'],
  ['money', 'budget', 'finance', 'expense', 'cost', 'price', 'tax', 'salary', 'деньг', 'бюджет', 'финанс', 'расход', 'трат', 'цен', 'налог', 'зарплат', 'оплат', 'доход'],
  ['task', 'todo', 'deadline', 'due', 'checklist', 'done', 'задач', 'дел', 'дедлайн', 'срок', 'чекбокс', 'список', 'выполн'],
  ['plan', 'roadmap', 'goal', 'strategy', 'quarter', 'milestone', 'план', 'цел', 'стратег', 'квартал', 'дорожн', 'этап', 'проект'],
  ['idea', 'thought', 'draft', 'concept', 'brainstorm', 'note', 'иде', 'мысл', 'черновик', 'концепц', 'заметк', 'инсайт'],
  ['health', 'doctor', 'clinic', 'med', 'sleep', 'sport', 'gym', 'workout', 'здоров', 'врач', 'клиник', 'лекарств', 'сон', 'спорт', 'зал', 'тренировк'],
  ['travel', 'trip', 'flight', 'hotel', 'ticket', 'visa', 'vacation', 'путешеств', 'поездк', 'билет', 'отел', 'виз', 'отпуск', 'рейс', 'аэропорт'],
  ['home', 'house', 'apartment', 'rent', 'kitchen', 'furniture', 'дом', 'квартир', 'аренд', 'кухн', 'мебел', 'ремонт', 'переезд'],
  ['book', 'read', 'article', 'summary', 'study', 'learn', 'course', 'книг', 'чит', 'стать', 'конспект', 'учеб', 'курс', 'обучен'],
  ['code', 'api', 'server', 'bug', 'deploy', 'database', 'docker', 'backup', 'код', 'сервер', 'баг', 'деплой', 'баз', 'докер', 'бэкап', 'архитектур'],
  ['shop', 'buy', 'purchase', 'order', 'gift', 'market', 'покупк', 'купи', 'заказ', 'подарок', 'магазин', 'доставк'],
  ['family', 'friend', 'birthday', 'party', 'wedding', 'сем', 'друг', 'друз', 'рожден', 'праздник', 'поздравлен'],
  ['work', 'job', 'career', 'resume', 'interview', 'client', 'работ', 'карьер', 'резюме', 'собеседован', 'клиент', 'команд'],
  ['food', 'recipe', 'cook', 'dinner', 'coffee', 'restaurant', 'ед', 'рецепт', 'готов', 'ужин', 'кофе', 'ресторан', 'продукт'],
  ['security', 'password', 'key', 'backup', 'encrypt', 'privacy', 'безопасн', 'парол', 'ключ', 'шифр', 'приватн', 'доступ'],
];

const CONCEPT_LOOKUP = new Map();
CONCEPT_GROUPS.forEach((group, idx) => {
  for (const term of group) CONCEPT_LOOKUP.set(term, `concept:${idx}`);
});

const RU_SUFFIX_RE = /(?:иями|ями|ами|ого|его|ому|ему|ыми|ими|ость|ение|ание|ия|ий|ый|ая|ое|ые|ов|ев|ей|ам|ям|ах|ях|ом|ем|ть|ти|ся|сь|ла|ли|ло|ет|ит|ут|ют|ат|ят|ем|им|еш|иш|ой|ии|ы|и|а|я|у|ю|о|е)$/;
const EN_SUFFIX_RE = /(?:ation|ition|ment|ness|able|ible|ing|ies|ied|ers|est|ful|ous|ive|ed|es|er|ly|s)$/;

export function stemToken(raw) {
  let token = String(raw ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, '');
  if (token.length < 3) return token;
  const re = /[а-я]/.test(token) ? RU_SUFFIX_RE : EN_SUFFIX_RE;
  for (let pass = 0; pass < 2; pass += 1) {
    const stripped = token.replace(re, '');
    if (stripped === token || stripped.length < 3) break;
    token = stripped;
  }
  return token;
}

export function extractSemanticTokens(text) {
  const rawTokens = String(text ?? '')
    .replace(/^---[\s\S]*?---(\r?\n|$)/, ' ')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .match(/[\p{L}\p{N}]{2,}/gu) || [];
  const out = [];
  for (const raw of rawTokens) {
    if (STOP_WORDS.has(raw)) continue;
    const stem = stemToken(raw);
    if (stem.length >= 2) out.push(stem);
  }
  return out;
}

function hashFeature(str, seed = 0) {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function conceptsForToken(stem) {
  const hits = new Set();
  if (CONCEPT_LOOKUP.has(stem)) hits.add(CONCEPT_LOOKUP.get(stem));
  for (const [prefix, cid] of CONCEPT_LOOKUP) {
    if (prefix.length >= 4 && stem.startsWith(prefix)) hits.add(cid);
  }
  return hits;
}

function addHashed(vec, feature, weight) {
  const dims = vec.length;
  const idx = hashFeature(feature, 17) % dims;
  const sign = (hashFeature(feature, 97) & 1) === 0 ? 1 : -1;
  vec[idx] += sign * weight;
}

export function computeLocalEmbedding(text, dims = LOCAL_EMBEDDING_DIMS) {
  const vec = new Float32Array(dims);
  const tokens = extractSemanticTokens(text);
  if (tokens.length === 0) return Array.from(vec);

  const counts = new Map();
  for (const tok of tokens) {
    counts.set(tok, (counts.get(tok) || 0) + 1);
  }

  for (const [tok, count] of counts) {
    const tf = 1 + Math.log(count);
    addHashed(vec, `s:${tok}`, tf * 1.4);
    for (const cid of conceptsForToken(tok)) {
      addHashed(vec, cid, tf * 2.2);
    }
    if (tok.length >= 3) {
      const capped = tok.slice(0, 14);
      for (let i = 0; i <= capped.length - 3; i += 1) {
        addHashed(vec, `g:${capped.slice(i, i + 3)}`, tf * 0.35);
      }
    }
  }

  let normSq = 0;
  for (let i = 0; i < dims; i += 1) normSq += vec[i] * vec[i];
  if (normSq === 0) return Array.from(vec);
  const inv = 1 / Math.sqrt(normSq);
  return Array.from(vec, (v) => Math.round(v * inv * 10000) / 10000);
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]) || 0;
    const y = Number(b[i]) || 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function charTrigrams(text) {
  const clean = ` ${String(text ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  const set = new Set();
  if (clean.length < 3) return set;
  for (let i = 0; i <= clean.length - 3; i += 1) set.add(clean.slice(i, i + 3));
  return set;
}

export function fuzzyTrigramSimilarity(query, text) {
  const qSet = charTrigrams(query);
  if (qSet.size === 0) return 0;
  const tSet = charTrigrams(text);
  let overlap = 0;
  for (const tri of qSet) {
    if (tSet.has(tri)) overlap += 1;
  }
  return overlap / qSet.size;
}

export async function computeEmbedding(text, { embeddingUrl = '', apiKey = '', fetchImpl = globalThis.fetch } = {}) {
  const url = String(embeddingUrl || '').trim();
  if (url && typeof fetchImpl === 'function') {
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ input: String(text ?? '').slice(0, 8000) }),
        signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(4000) : undefined,
      });
      if (res.ok) {
        const json = await res.json();
        const vec = json?.data?.[0]?.embedding || json?.embedding;
        if (Array.isArray(vec) && vec.length >= 16) {
          return { model: String(json?.model || 'external'), dims: vec.length, vector: vec };
        }
      }
    } catch {
      // Fallback transparently to local-v1 deterministic embeddings.
    }
  }
  const vector = computeLocalEmbedding(text, LOCAL_EMBEDDING_DIMS);
  return { model: LOCAL_EMBEDDING_MODEL, dims: vector.length, vector };
}
