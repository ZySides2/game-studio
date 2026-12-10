/**
 * Criptografia das chaves de API cadastradas (AES-256-GCM).
 *
 * O segredo vem SOMENTE da variável de ambiente do servidor
 * `KEYS_ENCRYPTION_SECRET` (32 bytes em base64). Nada aqui roda no
 * navegador: este módulo só é importado por rotas de API.
 *
 * Formato guardado no banco: `v1.` + base64(iv 12 bytes || tag 16 bytes || texto cifrado).
 * Se o segredo for perdido ou trocado, as chaves cadastradas deixam de
 * funcionar e precisam ser recadastradas.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Erro amigável quando o segredo não está configurado na Vercel. */
export class KeysSecretMissingError extends Error {
  constructor() {
    super(
      'Falta configurar KEYS_ENCRYPTION_SECRET na Vercel (segredo de 32 bytes em base64). Sem ele não dá para cadastrar nem testar chaves de API.'
    );
    this.name = 'KeysSecretMissingError';
  }
}

function getKey(): Buffer {
  const raw = process.env.KEYS_ENCRYPTION_SECRET;
  if (!raw) throw new KeysSecretMissingError();
  const key = Buffer.from(raw.trim(), 'base64');
  if (key.length !== 32) throw new KeysSecretMissingError();
  return key;
}

/** Verdadeiro quando o segredo existe e tem 32 bytes. Não decifra nada. */
export function isKeysSecretConfigured(): boolean {
  try {
    getKey();
    return true;
  } catch {
    return false;
  }
}

/** Cifra uma chave de API em texto puro. Devolve o formato `v1.…`. */
export function encryptApiKey(plain: string): string {
  const key = getKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'v1.' + Buffer.concat([iv, tag, ciphertext]).toString('base64');
}

/** Decifra um valor no formato `v1.…`. Lança erro se o formato ou o segredo estiver errado. */
export function decryptApiKey(enc: string): string {
  const key = getKey();
  if (!enc.startsWith('v1.')) {
    throw new Error('Formato de chave cifrada desconhecido.');
  }
  const buf = Buffer.from(enc.slice(3), 'base64');
  if (buf.length < 29) {
    throw new Error('Chave cifrada inválida.');
  }
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ciphertext = buf.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Últimos 4 caracteres da chave, para exibir como `…last4` sem expor a chave. */
export function keyLast4(apiKey: string): string {
  return apiKey.trim().slice(-4);
}
