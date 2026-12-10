/**
 * Assets de projeto — espelho Deno de src/lib/assets/types.ts +
 * src/lib/assets/store.ts (só a leitura que o turno precisa: o prompt
 * recebe a lista de assets, sem URL — o modelo só precisa do caminho).
 * Bytes no bucket `game-assets`; metadados na tabela `project_assets`.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

export type AssetKind = 'image' | 'pdf' | 'file';

export interface AssetSummary {
  path: string;
  mimeType: string;
  sizeBytes: number;
  kind: AssetKind;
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

/** Lista os assets do projeto (só metadados). */
export async function listProjectAssets(
  supabase: SupabaseClient,
  projectId: string,
): Promise<AssetSummary[]> {
  const { data, error } = await supabase
    .from('project_assets')
    .select('path, mime_type, size_bytes, kind')
    .eq('project_id', projectId)
    .order('path');
  if (error || !data) return [];
  return (
    data as { path: string; mime_type: string; size_bytes: number; kind: string }[]
  ).map((r) => ({
    path: r.path,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    kind: (r.kind as AssetKind) ?? assetKindFor(r.path, r.mime_type),
  }));
}
