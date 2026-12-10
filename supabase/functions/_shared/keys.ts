/**
 * Criptografia das chaves de API cadastradas (AES-256-GCM) — versão Deno.
 *
 * Mesma lógica de `src/lib/crypto/keys.ts`, mas com WebCrypto
 * (`crypto.subtle`) em vez de `node:crypto`, e o segredo lido de
 * `Deno.env` (segredo `KEYS_ENCRYPTION_SECRET` da Edge Function).
 *
 * Formato guardado no banco (idêntico ao da Vercel, para as chaves já
 * cadastradas continuarem funcionando): `v1.` + base64(iv 12 bytes ||
 * tag 16 bytes || texto cifrado).
 *
 * Detalhe do formato: o `node:crypto` guarda a tag separada (iv||tag||ct),
 * enquanto o WebCrypto devolve ct||tag. Na cifragem e na decifragem os
 * bytes são reordenados para manter o formato `v1.` igual nos dois lados.
 * Se o segredo for perdido ou trocado, as chaves cadastradas deixam de
 * funcionar e precisam ser recadastradas.
 */

/** Erro amigável quando o segredo não está configurado na Edge Function. */
export class KeysSecretMissingError extends Error {
  constructor() {
    super(
      'Falta configurar KEYS_ENCRYPTION_SECRET como segredo da Edge Function (segredo de 32 bytes em base64). Sem ele não dá para ler as chaves de API cadastradas.',
    );
    this.name = 'KeysSecretMissingError';
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

async function getKey(): Promise<CryptoKey> {
  const raw = Deno.env.get('KEYS_ENCRYPTION_SECRET');
  if (!raw) throw new KeysSecretMissingError();
  const keyBytes = base64ToBytes(raw.trim());
  if (keyBytes.length !== 32) throw new KeysSecretMissingError();
  return await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}

/** Verdadeiro quando o segredo existe e tem 32 bytes. Não decifra nada. */
export async function isKeysSecretConfigured(): Promise<boolean> {
  try {
    await getKey();
    return true;
  } catch {
    return false;
  }
}

/** Cifra uma chave de API em texto puro. Devolve o formato `v1.…`. */
export async function encryptApiKey(plain: string): Promise<string> {
  const key = await getKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(plain);
  // WebCrypto devolve ct||tag; o formato guardado é iv||tag||ct.
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
  const tag = out.slice(out.length - 16);
  const ciphertext = out.slice(0, out.length - 16);
  const stored = new Uint8Array(12 + 16 + ciphertext.length);
  stored.set(iv, 0);
  stored.set(tag, 12);
  stored.set(ciphertext, 28);
  return 'v1.' + bytesToBase64(stored);
}

/** Decifra um valor no formato `v1.…`. Lança erro se o formato ou o segredo estiver errado. */
export async function decryptApiKey(enc: string): Promise<string> {
  const key = await getKey();
  if (!enc.startsWith('v1.')) {
    throw new Error('Formato de chave cifrada desconhecido.');
  }
  const buf = base64ToBytes(enc.slice(3));
  if (buf.length < 29) {
    throw new Error('Chave cifrada inválida.');
  }
  const iv = buf.slice(0, 12);
  const tag = buf.slice(12, 28);
  const ciphertext = buf.slice(28);
  // WebCrypto espera ct||tag; o formato guardado é iv||tag||ct.
  const input = new Uint8Array(ciphertext.length + 16);
  input.set(ciphertext, 0);
  input.set(tag, ciphertext.length);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, input);
  return new TextDecoder().decode(plain);
}

/** Últimos 4 caracteres da chave, para exibir como `…last4` sem expor a chave. */
export function keyLast4(apiKey: string): string {
  return apiKey.trim().slice(-4);
}
