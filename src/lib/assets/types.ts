/**
 * Assets de projeto (spritesheets, PDFs, zips extraídos).
 *
 * Bytes no bucket `game-assets` do Supabase Storage (privado, 10 MB por
 * arquivo); metadados na tabela `project_assets` (migration 004).
 * O caminho lógico (path) é o que o código do jogo referencia, sempre sob
 * `assets/` — ex.: `assets/sprite.png`. O caminho do objeto no bucket é
 * `<projectId>/<path>`.
 */
export const ASSETS_BUCKET = 'game-assets';
export const MAX_ASSET_BYTES = 10 * 1024 * 1024;
export const ASSET_URL_TTL_SECONDS = 3600;

export type AssetKind = 'image' | 'pdf' | 'file';

export interface AssetRow {
  id: string;
  projectId: string;
  path: string;
  storagePath: string;
  mimeType: string;
  sizeBytes: number;
  kind: AssetKind;
  createdAt: string;
}

/** Resumo que vai para o prompt do turno (sem URL — o modelo só precisa do caminho). */
export interface AssetSummary {
  path: string;
  mimeType: string;
  sizeBytes: number;
  kind: AssetKind;
}

/** Asset como a API devolve (com URL assinada, quando disponível). */
export interface AssetItem {
  id: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  kind: AssetKind;
  createdAt: string;
  url: string | null;
}

export function assetKindFor(path: string, mimeType: string): AssetKind {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType === 'application/pdf' || path.toLowerCase().endsWith('.pdf')) return 'pdf';
  return 'file';
}

export function formatAssetSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Normaliza o caminho lógico do asset: sempre sob `assets/`, sem `..`,
 * sem barra inicial e sem segmentos vazios. Devolve null se inválido.
 */
export function normalizeAssetPath(input: string): string | null {
  const parts = input
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== '.');
  if (parts.length === 0 || parts.some((p) => p === '..')) return null;
  const rel = parts.join('/');
  return rel.startsWith('assets/') ? rel : `assets/${rel}`;
}
