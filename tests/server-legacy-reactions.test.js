'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGameServer } = require('../server');
const { connectRegistered } = require('./helpers/socket-client');

test('legacy sendReaction is ignored without disrupting room traffic', async t => {
  const instance = createGameServer({ logger: null });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    await instance.close();
  });

  const address = await instance.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${address.port}`;
  const host = await connectRegistered(url, 'Alice');
  clients.push(host.client);
  const guest = await connectRegistered(url, 'Bob');
  clients.push(guest.client);

  host.client.emit('createRoom');
  const room = await host.client.waitFor('roomCreated');
  guest.client.emit('joinRoom', { code: room.code });
  await guest.client.waitFor('roomJoined');

  const reactions = [];
  guest.client.socket.on('reactionReceived', payload => reactions.push(payload));
  host.client.emit('sendReaction', '🔥');
  host.client.emit('sendReaction', { emoji: '😂' });
  // This broadcast is ordered after both legacy events on the sender's socket,
  // and confirms that the server and recipient remain operational.
  host.client.emit('readyUp');
  await guest.client.waitFor('playerLobbyReady', data => data.playerId === host.confirmed.playerId);
  assert.deepEqual(reactions, []);
  assert.equal(host.client.connected, true);
  assert.equal(guest.client.connected, true);
});
