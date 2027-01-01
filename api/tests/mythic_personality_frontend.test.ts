import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.cwd());
const src = fs.readFileSync(path.join(root, 'public/js/user.js'), 'utf-8');
const html = fs.readFileSync(path.join(root, 'public/user.html'), 'utf-8');

describe('Mítico — personalidade no modal (issue #322)', () => {
  it('modal tem campo de personalidade após a descrição, com teto de 360', () => {
    const descIdx = html.indexOf('id="mythic-input-desc"');
    const persIdx = html.indexOf('id="mythic-input-personality"');
    expect(descIdx).toBeGreaterThan(-1);
    expect(persIdx).toBeGreaterThan(descIdx);
    const field = html.slice(persIdx, persIdx + 400);
    expect(field).toContain('maxlength="360"');
    expect(field).toContain('rows="3"');
    expect(html).toContain('user.js?v=20261231-wishlist-casadas-outros');
  });

  it('criação limpa, edição preenche e save envia (vazio limpa, ausente mantém)', () => {
    const create = src.slice(src.indexOf('function openCreateMythicModal()'), src.indexOf('function openEditMythicModalById'));
    expect(create).toContain("document.getElementById('mythic-input-personality').value = '';");
    const edit = src.slice(src.indexOf('function openEditMythicModal(char)'), src.indexOf('function renderMythicPhotoThumbnails()'));
    expect(edit).toContain("document.getElementById('mythic-input-personality').value = char.personality || '';");
    const save = src.slice(src.indexOf('async function saveMythicCharacter()'), src.indexOf('async function confirmDeleteMythic'));
    expect(save).toContain("const personality = document.getElementById('mythic-input-personality')?.value?.trim();");
    expect(save).toContain('personality: personality !== undefined ? personality : undefined,');
  });
});
