import assert from 'node:assert/strict'

import { test } from 'vitest'

import { connect } from './remote-lifecycle'

const OWNERSHIP_ID = '0123456789abcdef0123456789abcdef'
const TOKEN_FILE = `/home/alice/.hermes/desktop-ssh/${OWNERSHIP_ID}/fedcba9876543210.token`

// The argparse error each released runtime prints for Desktop's spawn argv
// (usage block shortened). 0.18.2 has `serve` but not the --ssh-* flags;
// 0.17.0 has no `serve` subcommand.
const OLD_RUNTIME_LOGS = {
  '0.18.2': `usage: hermes [-h] [--version] ...\nhermes: error: unrecognized arguments: --ssh-session-token-file ${TOKEN_FILE} --ssh-owner-nonce fedcba9876543210\n`,
  '0.17.0':
    "usage: hermes [-h] [--version] ...\nhermes: error: argument command: invalid choice: 'serve' (choose from 'chat', 'model', 'dashboard')\n"
}

// A POSIX remote whose spawn log reads `log`. It answers `serve --help` the way
// that runtime would, so the double stays faithful whether or not it is asked.
function remote(log: string, servesSshFlags: boolean) {
  const calls: string[] = []

  return {
    calls,
    async exec(cmd: string) {
      calls.push(cmd)

      if (/setsid|nohup/.test(cmd)) {
        return '777\n'
      }

      if (cmd.includes('.hermes-update-in-progress')) {
        return 'CLEAR'
      }

      if (cmd.includes('[ -x')) {
        return 'OK'
      }

      if (cmd.includes('serve --help')) {
        return servesSshFlags ? 'YES\n' : 'NO\n'
      }

      if (cmd.includes('kill -0')) {
        return servesSshFlags ? 'ALIVE' : 'DEAD'
      }

      return /^cat .*\.log/.test(cmd) ? log : ''
    }
  }
}

function connectDeps(ssh) {
  return {
    ssh,
    ownershipId: OWNERSHIP_ID,
    profile: '',
    platform: { os: 'Linux', arch: 'x86_64' },
    forward: async () => {},
    pickLocalPort: async () => 50001,
    waitForHermes: async () => {},
    probeReuseProof: async () => 'authenticated-ok',
    adoptServedToken: async (_baseUrl, token) => token,
    readyTimeoutMs: 5000
  }
}

for (const [version, log] of Object.entries(OLD_RUNTIME_LOGS)) {
  test(`connect() asks for an update when a ${version} runtime rejects the spawn argv`, async () => {
    await assert.rejects(
      () => connect(connectDeps(remote(log, false))),
      (err: any) => {
        assert.equal(err.kind, 'update-required')
        assert.match(err.message, /Update Hermes on the remote host/)

        return true
      }
    )
  })
}

test('connect() spawns a current runtime without running serve --help first', async () => {
  const ssh = remote('HERMES_DASHBOARD_READY port=51999\n', true)

  const result = await connect(connectDeps(ssh))

  assert.equal(result.reused, false)
  assert.equal(result.remotePort, 51999)
  assert.deepEqual(
    ssh.calls.filter(cmd => cmd.includes('serve --help')),
    [],
    'the spawn must not cost a serve --help round trip'
  )
})
