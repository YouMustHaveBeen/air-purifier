import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { patchTelegram } from '../scripts/patch-telegram.mjs';

const require = createRequire(import.meta.url);

// Telegram's «Community» chats have no id the library understands; the list of chats must skip them, not fail.
test('getDialogs skips Community chats', async () => {
  patchTelegram();
  const { Api, TelegramClient } = require('telegram');
  const { StringSession } = require('telegram/sessions');
  const c = new TelegramClient(new StringSession(''), 1, 'x', {});
  c.setLogLevel('none');
  const np = new Api.PeerNotifySettings({});
  const chat = new Api.Channel({ id: 5n, accessHash: 1n, title: 'the chat', photo: new Api.ChatPhotoEmpty(), date: 0, megagroup: true });
  const com = new Api.Community({ id: 9n, title: 'Com', photo: new Api.ChatPhotoEmpty(), date: 0, accessHash: 1n });
  const msg = new Api.Message({ id: 1, peerId: new Api.PeerChannel({ channelId: 5n }), date: 1, message: 'hi' });
  const dialog = new Api.Dialog({ peer: new Api.PeerChannel({ channelId: 5n }), topMessage: 1, readInboxMaxId: 0, readOutboxMaxId: 0, unreadCount: 0, unreadMentionsCount: 0, unreadReactionsCount: 0, notifySettings: np });
  c.invoke = async () => new Api.messages.Dialogs({ dialogs: [new Api.DialogCommunity({ communityId: 9n, notifySettings: np }), dialog], messages: [msg], chats: [chat, com], users: [] });
  c.getInputEntity = async () => new Api.InputPeerEmpty();
  const list = await c.getDialogs({ limit: 5 });
  assert.deepEqual([...list].map((d) => d.title), ['the chat']);
});
