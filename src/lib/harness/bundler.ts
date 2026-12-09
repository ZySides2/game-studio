import { ProjectFile } from '@/lib/types';

/**
 * Empacota os arquivos virtuais do projeto (index.html + ES Modules)
 * em um documento HTML autocontido com Blob URLs + script test-harness.js injetado,
 * permitindo rodar com segurança máxima dentro de <iframe sandbox="allow-scripts">.
 */
export function buildSandboxedPreviewHtml(files: ProjectFile[], nonce: string): string {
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

  function sendReport(passed, failureSource, logs) {
    const elapsedSec = Math.max(0.1, (performance.now() - startTime) / 1000);
    const fps = Math.round(frameCount / elapsedSec);
    window.parent.postMessage({
      type: 'HARNESS_REPORT',
      nonce: NONCE,
      payload: {
        executed: true,
        passed: passed,
        failure_source: failureSource,
        fps_measured: fps,
        logs: logs
      }
    }, '*');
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

  // Cria blobs em duas passadas para resolver imports relativos entre módulos
  for (const [path, code] of Object.entries(rawModules)) {
    const blob = new Blob([code], { type: 'application/javascript' });
    blobUrls[path] = URL.createObjectURL(blob);
  }

  for (const [path, code] of Object.entries(rawModules)) {
    const rewritten = code.replace(
      /(import\s+[\s\S]*?from\s+['"])(\.[^'"]+)(['"])/g,
      function(_, prefix, rel, suffix) {
        const target = resolveRelativePath(path, rel);
        return prefix + (blobUrls[target] || rel) + suffix;
      }
    );
    URL.revokeObjectURL(blobUrls[path]);
    blobUrls[path] = URL.createObjectURL(new Blob([rewritten], { type: 'application/javascript' }));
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

    // Teste de fumaça de teclado após 400ms
    setTimeout(function() {
      try {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS' }));
      } catch (err) {
        runtimeErrors.push('Erro ao simular input: ' + err.message);
      }
    }, 400);

    // Avaliação final do harness após 1400ms
    setTimeout(function() {
      const logs = [];
      const canvas = document.querySelector('canvas');

      if (runtimeErrors.length > 0) {
        logs.push('[HARNESS VETO] Erros de runtime: ' + runtimeErrors.join(' | '));
        sendReport(false, 'game_runtime', logs);
        return;
      }

      if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
        logs.push('[HARNESS VETO] Canvas ausente ou com dimensões inválidas');
        sendReport(false, 'game_assertion', logs);
        return;
      }

      if (frameCount < 15) {
        logs.push('[HARNESS VETO] Game loop lento ou travado (' + frameCount + ' frames)');
        sendReport(false, 'game_assertion', logs);
        return;
      }

      logs.push('[HARNESS OK] Boot limpo, zero erros no console');
      logs.push('[HARNESS OK] Canvas ' + canvas.width + 'x' + canvas.height + ' ativo (' + frameCount + ' frames)');
      sendReport(true, 'none', logs);
    }, 1400);
  });
})();
</script>`;

  // Remove a tag <script type="module" src="./src/main.js"></script> original para não tentar fetch relativo no srcdoc
  const cleanedHtml = baseHtml.replace(
    /<script\s+type=["']module["']\s+src=["']\.\/src\/main\.js["']\s*><\/script>/gi,
    ''
  );

  if (cleanedHtml.includes('</head>')) {
    return cleanedHtml.replace('</head>', `${harnessBootstrap}
</head>`);
  }
  return `${harnessBootstrap}
${cleanedHtml}`;
}
