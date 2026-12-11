import { ProjectFile } from '@/lib/types';

/**
 * Critérios de aceitação que pedem um jogo rodando (loop de animação):
 * o veto de 0 frames só vale para tarefas assim — um esqueleto
 * ("Project Skeleton") não tem loop por desenho e não deve ser reprovado
 * por isso. Mesma ideia do veto de input em src/lib/live/harness.ts.
 * Fonte única da regex: o cliente (GamePreviewSandbox, via StudioDashboard)
 * e o servidor (decideHarness, espelho para clientes antigos em cache)
 * usam a mesma.
 */
export const LOOP_CRITERIA_RE =
  /loop|frame|fps|anim|render|move|update|appear|spawn|collid|score|eat|direction|draw|jogável|jogavel|gameplay/i;

/**
 * Empacota os arquivos virtuais do projeto (index.html + ES Modules)
 * em um documento HTML autocontido com Blob URLs + script test-harness.js injetado,
 * permitindo rodar com segurança máxima dentro de <iframe sandbox="allow-scripts">.
 *
 * `expectLoop` (padrão true): quando false, 0 frames não veta — o jogo só
 * precisa carregar sem erros (tarefa de esqueleto/setup). O relatório
 * registra um AVISO em vez do veto.
 *
 * `assetUrls`: mapa caminho lógico → URL assinada dos assets enviados
 * (ex.: {'assets/sprite.png': 'https://...'}). O código do jogo referencia
 * os assets pelo caminho lógico; o preview resolve para a URL real de dois
 * jeitos: (1) o helper global `__assetUrl('assets/sprite.png')` e (2) a
 * reescrita das ocorrências literais `'assets/...'` no código e no HTML.
 * Caminhos fora do mapa ficam como estão (o jogo dá 404 — é o modelo
 * inventando um asset que não existe).
 */
export function buildSandboxedPreviewHtml(
  files: ProjectFile[],
  nonce: string,
  options?: { expectLoop?: boolean; assetUrls?: Record<string, string> }
): string {
  const expectLoop = options?.expectLoop ?? true;
  const assetUrls = options?.assetUrls ?? {};
  const activeFiles = files.filter((f) => !f.isDeleted);
  const indexFile = activeFiles.find((f) => f.path === 'index.html');
  const jsModules = activeFiles.filter((f) => f.path.endsWith('.js'));

  const moduleMap: Record<string, string> = {};
  for (const mod of jsModules) {
    moduleMap[mod.path] = mod.content;
  }

  const baseHtml =
    indexFile?.content ??
    `<!DOCTYPE html><html><body><canvas id="game" width="800" height="500"></canvas></body></html>`;

  const harnessBootstrap = `
<script>
(function() {
  const NONCE = ${JSON.stringify(nonce)};
  const EXPECT_LOOP = ${expectLoop ? 'true' : 'false'};
  // Assets enviados pela usuária: caminho lógico → URL assinada.
  // O jogo usa __assetUrl('assets/sprite.png') para carregar imagens;
  // referências literais 'assets/...' no código e no HTML são reescritas
  // abaixo, antes dos módulos carregarem.
  window.__ASSET_URLS__ = ${JSON.stringify(assetUrls)};
  window.__assetUrl = function(p) { return window.__ASSET_URLS__[p] || p; };
  const runtimeErrors = [];
  let frameCount = 0;
  const startTime = performance.now();

  window.addEventListener('error', function(e) {
    runtimeErrors.push(e.message || 'Unknown runtime error');
  });

  window.addEventListener('unhandledrejection', function(e) {
    runtimeErrors.push(String(e.reason || 'Unhandled promise rejection'));
  });

  const origRAF = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = function(cb) {
    return origRAF(function(ts) {
      frameCount++;
      cb(ts);
    });
  };

  function sendReport(passed, failureSource, logs, extra) {
    const elapsedSec = Math.max(0.1, (performance.now() - startTime) / 1000);
    const fps = Math.round(frameCount / elapsedSec);
    window.parent.postMessage({
      type: 'HARNESS_REPORT',
      nonce: NONCE,
      payload: Object.assign({
        executed: true,
        passed: passed,
        failure_source: failureSource,
        fps_measured: fps,
        logs: logs
      }, extra || {})
    }, '*');
  }

  // Amostra de pixels (grade 8x5) para detectar mudança visual.
  function snapshotPixels() {
    try {
      const canvas = document.querySelector('canvas');
      if (!canvas) return '';
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      let sum = 0;
      const w = canvas.width, h = canvas.height;
      for (let gx = 0; gx < 8; gx++) {
        for (let gy = 0; gy < 5; gy++) {
          const d = ctx.getImageData(Math.floor((gx + 0.5) * w / 8), Math.floor((gy + 0.5) * h / 5), 1, 1).data;
          sum += d[0] + d[1] + d[2];
        }
      }
      return String(sum);
    } catch (err) {
      return '';
    }
  }

  function snapshotDebug() {
    try {
      return JSON.stringify(window.__GAME_DEBUG__ || null).slice(0, 2000);
    } catch (err) {
      return '';
    }
  }

  // Capa: miniatura JPEG 320x180 do canvas (alvo < 60 KB).
  function captureCover() {
    try {
      const canvas = document.querySelector('canvas');
      if (!canvas) return null;
      const off = document.createElement('canvas');
      off.width = 320;
      off.height = 180;
      const octx = off.getContext('2d');
      if (!octx) return null;
      const sRatio = canvas.width / canvas.height;
      const tRatio = 320 / 180;
      let sw = canvas.width, sh = canvas.height, sx = 0, sy = 0;
      if (sRatio > tRatio) { sw = canvas.height * tRatio; sx = (canvas.width - sw) / 2; }
      else { sh = canvas.width / tRatio; sy = (canvas.height - sh) / 2; }
      octx.drawImage(canvas, sx, sy, sw, sh, 0, 0, 320, 180);
      const url = off.toDataURL('image/jpeg', 0.6);
      return url.length <= 200000 ? url : null;
    } catch (err) {
      return null;
    }
  }

  // Carrega os ES Modules virtuais via Blob URLs sem precisar de servidor externo
  const rawModules = ${JSON.stringify(moduleMap)};
  const blobUrls = {};

  function resolveRelativePath(basePath, relPath) {
    if (!relPath.startsWith('.')) return relPath;
    const baseParts = basePath.split('/').slice(0, -1);
    const relParts = relPath.split('/');
    for (const part of relParts) {
      if (part === '.' || part === '') continue;
      if (part === '..') baseParts.pop();
      else baseParts.push(part);
    }
    return baseParts.join('/');
  }

  // Reescrita de referências literais a assets no código dos módulos
  // ('assets/sprite.png' ou "assets/sprite.png") para a URL assinada.
  // Só reescreve caminhos que existem no mapa — o resto fica como está.
  // (JS puro aqui: este trecho roda dentro do srcdoc; sem backreference —
  // escapes octais não são permitidos em template literals.)
  // ATENÇÃO: este bootstrap é um template literal, e o literal "cozinha"
  // os escapes — TODA barra invertida aqui precisa ser dobrada.
  // Com uma só, \\/ vira / e \\s vira s no código gerado: o regex de
  // assets virou /'assets/[^']+/ (SyntaxError — o bootstrap inteiro
  // morria, o jogo nem carregava e o harness nunca devolvia veredito;
  // foi o travamento de 2026-12-10) e o regex de import nunca casava
  // (imports relativos não eram reescritos para blob URLs).
  function rewriteAssetRefs(code) {
    return code.replace(/'assets\\/[^']+'|"assets\\/[^"]+"/g, function(m) {
      var quote = m.charAt(0);
      var path = m.slice(1, -1);
      var url = window.__ASSET_URLS__[path];
      return url ? quote + url + quote : m;
    });
  }

  // Empacota os módulos em ordem topológica pelos imports relativos: um
  // módulo só é empacotado depois dos módulos que ele importa, para a
  // blob URL do importado já existir quando o código dele for reescrito.
  // O desenho antigo (duas passadas + revoke) quebrava aqui: o código
  // reescrito apontava para uma blob revogada e o módulo falhava ao
  // carregar ("Not allowed to load local resource"). As blobs vivem com
  // o documento do iframe — o documento é descartado a cada remontagem,
  // então não há vazamento prático em não revogar.
  function importTargets(code, basePath) {
    const targets = [];
    const re = /(import\\s+[\\s\\S]*?from\\s+['"])(\\.[^'"]+)(['"])/g;
    let m;
    while ((m = re.exec(code)) !== null) {
      const t = resolveRelativePath(basePath, m[2]);
      if (Object.prototype.hasOwnProperty.call(rawModules, t)) targets.push(t);
    }
    return targets;
  }
  const ordered = [];
  const visited = {};
  function visit(path) {
    if (visited[path]) return;
    visited[path] = true;
    const deps = importTargets(rawModules[path], path);
    for (const dep of deps) visit(dep);
    ordered.push(path);
  }
  for (const path of Object.keys(rawModules)) visit(path);

  for (const path of ordered) {
    const code = rewriteAssetRefs(
      rawModules[path].replace(
        /(import\\s+[\\s\\S]*?from\\s+['"])(\\.[^'"]+)(['"])/g,
        function (_, prefix, rel, suffix) {
          const target = resolveRelativePath(path, rel);
          return prefix + (blobUrls[target] || rel) + suffix;
        }
      )
    );
    blobUrls[path] = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
  }

  window.addEventListener('DOMContentLoaded', function() {
    const entryUrl = blobUrls['src/main.js'];
    if (entryUrl) {
      const s = document.createElement('script');
      s.type = 'module';
      s.src = entryUrl;
      s.onerror = function() {
        runtimeErrors.push('Falha ao carregar módulo src/main.js');
      };
      document.body.appendChild(s);
    }

    // Teste de input com verificação de efeito: captura estado + pixels,
    // segura ArrowDown/'s', espera 350ms e compara. Sem mudança, o jogo
    // não respondeu às teclas.
    let inputResponsive = null;
    let inputDetail = '';
    setTimeout(function() {
      try {
        var beforeDebug = snapshotDebug();
        var beforePixels = snapshotPixels();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS' }));
        setTimeout(function() {
          try {
            var afterDebug = snapshotDebug();
            var afterPixels = snapshotPixels();
            window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown', code: 'ArrowDown' }));
            window.dispatchEvent(new KeyboardEvent('keyup', { key: 's', code: 'KeyS' }));
            var debugChanged = beforeDebug !== '' && beforeDebug !== afterDebug;
            var pixelsChanged = beforePixels !== '' && beforePixels !== afterPixels;
            inputResponsive = debugChanged || pixelsChanged;
            inputDetail = debugChanged
              ? 'estado mudou após ArrowDown'
              : pixelsChanged
                ? 'pixels mudaram após ArrowDown'
                : 'sem mudança de estado nem de pixels após as teclas';
          } catch (err) {
            runtimeErrors.push('Erro ao verificar input: ' + err.message);
          }
        }, 350);
      } catch (err) {
        runtimeErrors.push('Erro ao simular input: ' + err.message);
      }
    }, 400);

    // Avaliação final do harness após 1400ms
    setTimeout(function() {
      const logs = [];
      const canvas = document.querySelector('canvas');
      const extra = {
        input_responsive: inputResponsive,
        input_detail: inputDetail,
        cover_data_url: captureCover(),
      };

      if (runtimeErrors.length > 0) {
        logs.push('[HARNESS VETO] Erros de runtime: ' + runtimeErrors.join(' | '));
        sendReport(false, 'game_runtime', logs, extra);
        return;
      }

      if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
        logs.push('[HARNESS VETO] Canvas ausente ou com dimensões inválidas');
        sendReport(false, 'game_assertion', logs, extra);
        return;
      }

      if (frameCount < 15) {
        if (EXPECT_LOOP) {
          logs.push('[HARNESS VETO] Game loop lento ou travado (' + frameCount + ' frames)');
          sendReport(false, 'game_assertion', logs, extra);
          return;
        }
        logs.push('[HARNESS AVISO] Sem loop de animação (' + frameCount + ' frames) — a tarefa não pede jogabilidade');
      }

      logs.push('[HARNESS OK] Boot limpo, zero erros no console');
      logs.push('[HARNESS OK] Canvas ' + canvas.width + 'x' + canvas.height + ' ativo (' + frameCount + ' frames)');
      if (inputResponsive === false) {
        logs.push('[HARNESS AVISO] Input sem resposta: ' + inputDetail);
      } else if (inputResponsive === true) {
        logs.push('[HARNESS OK] Input respondeu: ' + inputDetail);
      }
      sendReport(true, 'none', logs, extra);
    }, 1400);
  });
})();
</script>`;

  // Reescrita de referências a assets no HTML do jogo (img src, link href,
  // url(...) em estilos): só caminhos que existem no mapa de URLs.
  function rewriteHtmlAssetRefs(html: string): string {
    let out = html;
    for (const [assetPath, url] of Object.entries(assetUrls)) {
      out = out
        .split(`"${assetPath}"`)
        .join(`"${url}"`)
        .split(`'${assetPath}'`)
        .join(`'${url}'`)
        .split(`(${assetPath})`)
        .join(`(${url})`);
    }
    return out;
  }

  // O canvas do jogo tem tamanho fixo (800x500) — sem isso, num iframe
  // estreito (celular) ou em tela cheia ele transbordaria ou ficaria
  // pequeno. O estilo só limita a exibição (o buffer de desenho continua
  // 800x500); o snapshot de pixels do harness lê o buffer, não o CSS.
  const canvasScaleStyle = `<style>canvas{max-width:100%;max-height:100vh;height:auto}</style>`;

  // Remove a tag <script type="module" src="./src/main.js"></script> original para não tentar fetch relativo no srcdoc
  const cleanedHtml = rewriteHtmlAssetRefs(
    baseHtml.replace(
      /<script\s+type=["']module["']\s+src=["']\.\/src\/main\.js["']\s*><\/script>/gi,
      ''
    )
  );

  if (cleanedHtml.includes('</head>')) {
    return cleanedHtml.replace('</head>', `${harnessBootstrap}
${canvasScaleStyle}
</head>`);
  }
  return `${harnessBootstrap}
${canvasScaleStyle}
${cleanedHtml}`;
}
