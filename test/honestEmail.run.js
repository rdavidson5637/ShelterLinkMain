'use strict';

// Email on and off, on the real app and a local Postgres.
//   node test/honestEmail.run.js off   no provider set
//   node test/honestEmail.run.js on    a mail catcher on this machine
// Nothing leaves this machine.

const assert = require('node:assert/strict');
const net = require('net');
const bcrypt = require('bcrypt');
const live = require('./helpers/liveDb');

const on = process.argv[2] === 'on';
const PASSWORD = 'Email-test-pass-1';

/** Just enough SMTP to accept a message and keep it. */
function startCatcher() {
  const inbox = [];
  const server = net.createServer((socket) => {
    let data = null;
    socket.on('error', () => {});
    socket.write('220 catcher\r\n');
    socket.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split('\r\n')) {
        if (data != null) {
          if (line === '.') {
            inbox.push(data);
            data = null;
            socket.write('250 ok\r\n');
          } else data += `${line}\n`;
        } else if (/^DATA/i.test(line)) {
          data = '';
          socket.write('354 go\r\n');
        } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else if (line) socket.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ inbox, server, port: server.address().port }));
  });
}

async function main() {
  const catcher = on ? await startCatcher() : null;
  for (const key of ['EMAIL_HOST', 'EMAIL_FROM', 'EMAIL_USER', 'EMAIL_PASS']) process.env[key] = '';
  const env = on ? { EMAIL_HOST: '127.0.0.1', EMAIL_PORT: String(catcher.port), EMAIL_FROM: 'shelter@example.test' } : {};
  await live.runLive({ dbName: `shelterlink_email_${on ? 'on' : 'off'}_test`, pgPort: 54333, env }, async ({ port, admin }) => {
    const hash = bcrypt.hashSync(PASSWORD, 4);
    await admin.query(
      `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id) VALUES
         (1, 'Alma', 'Admin', 'Alma Admin', 'admin@example.test', $1, 'admin', 1),
         (2, 'Vera', 'Volunteer', 'Vera Volunteer', 'vera@example.test', $1, 'volunteer', 1)`,
      [hash]
    );
    const login = await live.request(port, 'POST', '/api/auth/login', { json: { email: 'admin@example.test', password: PASSWORD } });
    const cookie = live.sessionCookie(login.setCookie);
    const forgot = (email) => live.request(port, 'POST', '/api/auth/forgot-password', { json: { email } });
    const askReferee = (name) => live.request(port, 'POST', '/api/vetting/volunteers/2/references', {
      cookie, json: { referee_name: name, referee_email: 'referee@example.test' },
    });
    const references = async () => (await admin.query('SELECT referee_name, status FROM volunteer_references ORDER BY id')).rows;
    const resetToken = async () => (await admin.query('SELECT reset_token FROM users WHERE user_id = 2')).rows[0].reset_token;

    const known = await forgot('vera@example.test');
    const unknown = await forgot('nobody@example.test');
    // Whatever the answer, it must not give away who has an account.
    assert.deepEqual([known.status, known.body], [unknown.status, unknown.body]);

    if (!on) {
      assert.equal(known.status, 503);
      assert.match(known.body.error, /no link was sent/);
      assert.equal(await resetToken(), null, 'no unused reset link left behind');
      const asked = await askReferee('Off Referee');
      assert.equal(asked.status, 503);
      assert.deepEqual(await references(), [], 'nothing saved as requested');
      return;
    }

    assert.equal(known.status, 200);
    assert.equal(catcher.inbox.length, 1, 'one reset email, to the real account only');
    assert.match(catcher.inbox[0], /To: vera@example\.test/i);
    assert.ok(await resetToken());

    const asked = await askReferee('Good Referee');
    assert.equal(asked.status, 201, asked.text);
    assert.equal(asked.body.link_sent, true);
    assert.equal(catcher.inbox.length, 2);

    // The provider goes down: staff are told, and the referee can be asked again.
    await new Promise((resolve) => catcher.server.close(resolve));
    const failed = await askReferee('Unlucky Referee');
    assert.equal(failed.status, 502, failed.text);
    assert.equal(failed.body.link_sent, false);
    assert.deepEqual(await references(), [
      { referee_name: 'Good Referee', status: 'requested' },
      { referee_name: 'Unlucky Referee', status: 'pending' },
    ]);
  });
  console.log(`Email ${on ? 'on' : 'off'} passed.`);
}

main().then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
