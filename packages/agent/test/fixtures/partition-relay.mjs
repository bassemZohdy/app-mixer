// A TCP relay to a local port that can fail the way a network partition does: connections stay open and nothing passes in either direction.
// When it heals, what was sent in the meantime arrives, as TCP retransmission would deliver it, or the old connections stay silent for
// good, as with a firewall that has forgotten them; new connections work in both cases.
import { createServer, connect } from 'node:net';
import { once } from 'node:events';

export async function partitionRelay(port) {
  const connections = new Set();
  let down = false,
    cut;
  const server = createServer({ allowHalfOpen: true }, client => {
    const upstream = connect({ port, host: '127.0.0.1', allowHalfOpen: true }),
      connection = { sockets: [client, upstream], waiting: [], lost: false },
      seen = {};
    connections.add(connection);
    const pass = (from, to) => {
      const deliver = action => {
        if (connection.lost) return;
        if (down) connection.waiting.push(action);
        else action();
      };
      from.on('data', chunk => {
        deliver(() => to.write(chunk));
        if (from === client && !down && cut?.(chunk.toString('latin1'), seen)) {
          down = true;
          cut = undefined;
        }
      });
      from.on('end', () => deliver(() => to.end()));
      from.on('error', () => {});
    };
    pass(client, upstream);
    pass(upstream, client);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: server.address().port,
    get down() {
      return down;
    },
    /** Fail right after passing on a chunk to the server for which `matches(text, seen)` is true; `seen` is an object kept for each connection. */
    partitionAfter(matches) {
      cut = matches;
    },
    heal({ lost = false } = {}) {
      down = false;
      for (const connection of connections) {
        connection.lost ||= lost;
        for (const action of connection.waiting.splice(0)) if (!connection.lost) action();
      }
    },
    close() {
      for (const { sockets } of connections) for (const socket of sockets) socket.destroy();
      server.close();
    }
  };
}
