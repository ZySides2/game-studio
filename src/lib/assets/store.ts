/**
 * Acesso à tabela `project_assets` e ao bucket `game-assets` com o
 * cliente do usuário logado (as regras de segurança do banco valem).
 * Nunca importar em componentes Client: as funções de escrita/assinatura
 * são chamadas pelas rotas de API; o upload dos bytes é direto do
 * navegador (o cliente do browser carrega o JWT do usuário).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ASSETS_BUCKET,
  ASSET_URL_TTL_SECONDS,
  assetKindFor,
  type AssetRow,
} from '@/lib/assets/types';

type AssetRowDb = {
  id: string;
  project_id: string;
  path: string;
  storage_path: string;
  mime_type: string;
  size_bytes: number;
  kind: string;
  created_at: string;
};

function toAssetRow(r: AssetRowDb): AssetRow {
  return {
    id: r.id,
    projectId: r.project_id,
    path: r.path,
    storagePath: r.storage_path,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    kind: (r.kind as AssetRow['kind']) ?? 'file',
    createdAt: r.created_at,
  };
}

const COLUMNS =
  'id, project_id, path, storage_path, mime_type, size_bytes, kind, created_at';

export async function listProjectAssets(
  supabase: SupabaseClient,
  projectId: string
): Promise<AssetRow[]> {
  const { data, error } = await supabase
    .from('project_assets')
    .select(COLUMNS)
    .eq('project_id', projectId)
    .order('path');
  if (error || !data) return [];
  return (data as unknown as AssetRowDb[]).map(toAssetRow);
}

/** URLs assinadas (1h) por caminho lógico — só o dono consegue gerar. */
export async function createSignedAssetUrls(
  supabase: SupabaseClient,
  assets: AssetRow[]
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const a of assets) {
    const { data, error } = await supabase.storage
      .from(ASSETS_BUCKET)
      .createSignedUrl(a.storagePath, ASSET_URL_TTL_SECONDS);
    if (!error && data?.signedUrl) out[a.path] = data.signedUrl;
  }
  return out;
}

export async function registerAsset(
  supabase: SupabaseClient,
  ownerId: string,
  projectId: string,
  input: { path: string; mimeType: string; sizeBytes: number }
): Promise<AssetRow | null> {
  const storagePath = `${projectId}/${input.path}`;
  const { data, error } = await supabase
    .from('project_assets')
    .upsert(
      {
        owner_id: ownerId,
        project_id: projectId,
        path: input.path,
        storage_path: storagePath,
        mime_type: input.mimeType,
        size_bytes: input.sizeBytes,
        kind: assetKindFor(input.path, input.mimeType),
      },
      { onConflict: 'project_id,path' }
    )
    .select(COLUMNS)
    .single();
  if (error || !data) return null;
  return toAssetRow(data as unknown as AssetRowDb);
}

export async function deleteAsset(
  supabase: SupabaseClient,
  projectId: string,
  assetId: string
): Promise<boolean> {
  const { data } = await supabase
    .from('project_assets')
    .select('id, storage_path')
    .eq('id', assetId)
    .eq('project_id', projectId)
    .maybeSingle();
  if (!data) return false;
  // O objeto some do bucket primeiro; se a linha ficar, ela é órfã
  // (não aparece em lugar nenhum sem o arquivo).
  await supabase.storage
    .from(ASSETS_BUCKET)
    .remove([(data as { storage_path: string }).storage_path]);
  const { error } = await supabase
    .from('project_assets')
    .delete()
    .eq('id', assetId);
  return !error;
}
