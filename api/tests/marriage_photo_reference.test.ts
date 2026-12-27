import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Regressão estática do upload de foto de referência na geração de foto de casamento
// (feedback #178): o picker vive no modal "Escolher Foto" e a geração com referência
// vai em multipart; sem referência, o JSON atual é preservado.
describe('Foto de referência da foto de casamento (feedback #178)', () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), '../api/public/user.html'), 'utf8');
  const js = fs.readFileSync(path.resolve(process.cwd(), '../api/public/js/user.js'), 'utf8');

  it('modal tem picker opcional de referência, distinto do upload de foto personalizada', () => {
    expect(html).toContain('id="marriage-reference-input"');
    expect(html).toContain('id="btn-marriage-reference"');
    expect(html).toContain('id="marriage-reference-preview"');
    expect(html).toContain('id="btn-marriage-reference-remove"');
    expect(html).toContain('id="upload-marriage-photo-input"');
    expect(html).toContain('/js/user.js?v=20261227-foto-referencia-casamento');
  });

  it('JS envia multipart com referenceImage só quando há arquivo selecionado', () => {
    expect(js).toContain("formData.append('referenceImage', currentMarriageReferenceFile");
    expect(js).toContain("if (currentMarriageReferenceFile) {");
    expect(js).toContain("Api.uploadWithProgress");
    // Caminho sem referência continua JSON com token
    expect(js).toContain('res = await Api.post(url, { token: userSessionToken }');
    // Referência é limpa após geração com sucesso e ao reabrir o modal
    expect(js).toContain('clearMarriageReference();');
    expect(js).toContain('handleMarriageReferenceFileChange');
    expect(js).toContain("if (file.size > 10 * 1024 * 1024)");
  });
});
