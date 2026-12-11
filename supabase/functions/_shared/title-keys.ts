/**
 * Chaves de comparação de títulos de tarefas (planner + revisão).
 *
 * Modelos devolvem o mesmo título com caracteres diferentes — ex.: o
 * hífen comum '-' (U+002D) e o hífen sem quebra '‑' (U+2011) parecem
 * iguais na tela, mas são bytes diferentes e o dedupe exato falhava
 * (foi assim que "On-screen Joystick" foi planejado duas vezes em
 * 10/12/2026). A chave normaliza acentos, hífens unicode e pontuação.
 *
 * Espelho em `supabase/functions/_shared/title-keys.ts` — manter igual.
 */

const UNICODE_DASHES = /[‐‑‒–—―−﹘﹣－]/g; // U+2010–U+2015, U+2212, U+FE58, U+FE63, U+FF0D (escapes explícitos abaixo)

/** Título normalizado para comparação (minúsculo, sem acento, sem pontuação). */
export function normalizeTitleKey(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // tira acentos
    .replace(UNICODE_DASHES, '-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOPWORDS = new Set([
  'de', 'do', 'da', 'dos', 'das', 'e', 'o', 'a', 'os', 'as', 'em', 'no', 'na',
  'nos', 'nas', 'para', 'por', 'com', 'um', 'uma', 'the', 'of', 'to', 'in',
  'on', 'and', 'for', 'with', 'an',
]);

/** Palavras significativas de um título normalizado (para o dedupe semântico). */
export function titleTokens(key: string): Set<string> {
  return new Set(
    key.split(' ').filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
  );
}

/**
 * Dois títulos falam da mesma tarefa? Verdadeiro quando a chave normalizada
 * é igual, quando as palavras de um estão contidas no outro (ex.:
 * "Joystick na tela" ⊂ "Joystick na tela (controles)") ou quando o
 * Jaccard das palavras é alto (≥ 0,6).
 */
export function titlesSimilar(a: string, b: string): boolean {
  const ka = normalizeTitleKey(a);
  const kb = normalizeTitleKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const ta = titleTokens(ka);
  const tb = titleTokens(kb);
  if (ta.size === 0 || tb.size === 0) return false;
  const [small, big] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  const inter = [...small].filter((w) => big.has(w)).length;
  if (small.size >= 2 && inter === small.size) return true;
  const union = new Set([...ta, ...tb]).size;
  return union > 0 && inter / union >= 0.6;
}
