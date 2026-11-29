import { describe, it, expect, vi, afterEach } from 'vitest';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

describe('Card do Telegram editado depois do clique na moderação', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function rejectFromCard(message: Record<string, unknown>) {
    const { TelegramNotificationService } = await import('../src/services/TelegramNotificationService.js');
    const telegram = new TelegramNotificationService();
    (telegram as any).botToken = 'token-de-teste';

    const calls: Array<{ url: string; body: any }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init?: any) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    await telegram.handleCallback(
      {
        id: 'q-escape',
        data: 'sug_rej:sugestao_teste',
        from: { first_name: 'Moderacao' },
        message: { chat: { id: 1 }, message_id: 42, ...message },
      },
      { rejectSuggestion: async () => ({}) }
    );

    return calls.find((c) => c.url.includes('/editMessage'));
  }

  it('escapa o texto do card antes de reenviar com parse_mode HTML', async () => {
    const edit = await rejectFromCard({
      text: 'Personagem: <b>Teste</b> & <a href="https://exemplo.invalid">link</a>',
    });

    expect(edit?.url).toContain('/editMessageText');
    expect(edit?.body.parse_mode).toBe('HTML');
    expect(edit?.body.text).toMatch(
      /^Personagem: &lt;b&gt;Teste&lt;\/b&gt; &amp; &lt;a href=&quot;https:\/\/exemplo\.invalid&quot;&gt;link&lt;\/a&gt;\n\n❌ <b>RECUSADA<\/b> por Moderacao/
    );
  });

  it('escapa a legenda do card com foto', async () => {
    const edit = await rejectFromCard({ photo: [{ file_id: 'foto' }], caption: 'Série: <i>Teste</i> & cia' });

    expect(edit?.url).toContain('/editMessageCaption');
    expect(edit?.body.parse_mode).toBe('HTML');
    expect(edit?.body.caption).toMatch(/^Série: &lt;i&gt;Teste&lt;\/i&gt; &amp; cia\n\n❌ <b>RECUSADA<\/b>/);
  });
});
