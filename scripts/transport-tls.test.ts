import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test.skipIf(!Bun.which('openssl'))('TC-T03/T05: verified TLS VPS health/save, encrypted pairing, CCP sync and rescan', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'magpie-transport-tls-'));
  const openssl = (args: string[]) => execFileSync('openssl', args, { cwd: directory, stdio: 'ignore' });
  try {
    writeFileSync(join(directory, 'ca.cnf'), [
      '[req]', 'distinguished_name=subject', 'x509_extensions=ca',
      '[subject]', 'CN=Magpie Transport Test CA',
      '[ca]', 'basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign,cRLSign', '',
    ].join('\n'));
    openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem',
      '-days', '1', '-subj', '/CN=Magpie Transport Test CA', '-config', 'ca.cnf']);
    openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'relay.key', '-out', 'relay.csr',
      '-subj', '/CN=localhost']);
    writeFileSync(join(directory, 'relay.ext'), [
      'subjectAltName=DNS:localhost,IP:127.0.0.1', 'basicConstraints=critical,CA:FALSE',
      'keyUsage=critical,digitalSignature,keyEncipherment', 'extendedKeyUsage=serverAuth', '',
    ].join('\n'));
    openssl(['x509', '-req', '-in', 'relay.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial',
      '-out', 'relay.pem', '-days', '1', '-extfile', 'relay.ext']);
    // Trust only this temporary CA in the fixture process. TLS validation remains enabled.
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_EXTRA_CA_CERTS: join(directory, 'ca.pem') };
    delete env.NODE_TLS_REJECT_UNAUTHORIZED;
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'transport-tls-fixture.ts'), directory], {
      env, stdout: 'pipe', stderr: 'pipe',
    });
    const watchdog = setTimeout(() => child.kill(), 20_000);
    let code: number;
    let stdout: string;
    let stderr: string;
    try {
      [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    } finally { clearTimeout(watchdog); }
    if (code !== 0) throw new Error(`TLS fixture exited ${code}: ${stderr}`);
    const result = JSON.parse(stdout);
    expect(result).toMatchObject({
      tlsAuthorized: true, pairingKind: 'vps', configurationSynced: true, rescanCompleted: true,
      usedOfficialBytesAfterVps: result.usedOfficialBytesBeforeVps,
      keySentToVps: false, plaintextBusinessOnRelay: false,
    });
    expect(result.httpsHealthChecks).toBeGreaterThanOrEqual(2);
    expect(result.encryptedFrames).toBeGreaterThan(0);
    expect(result.usedOfficialBytesBeforeVps).toBeGreaterThan(0);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 30_000);
