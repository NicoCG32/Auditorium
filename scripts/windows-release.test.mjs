import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyInstaller } from './windows-release.mjs'

test('verifica contenido, clave y versión firmada antes de publicar', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'auditorium-signature-test-')),
    path = join(directory, 'installer.exe'),
    bytes = Buffer.from('instalador ficticio'),
    { privateKey, publicKey } = generateKeyPairSync('ed25519'),
    keyId = Buffer.from('12345678'),
    version = '1.2.0-beta.1'
  const key = Buffer.concat([
    Buffer.from('Ed'),
    keyId,
    publicKey.export({ format: 'der', type: 'spki' }).subarray(-32),
  ])
  const encodedKey = Buffer.from(
    `untrusted comment: test public key\n${key.toString('base64')}\n`,
  ).toString('base64')
  const payloadSignature = sign(
    null,
    createHash('blake2b512').update(bytes).digest(),
    privateKey,
  )
  const trusted = `timestamp:1\tfile:installer.exe\tversion:${version}`
  const signatureText =
    'untrusted comment: test signature\n' +
    Buffer.concat([Buffer.from('ED'), keyId, payloadSignature]).toString(
      'base64',
    ) +
    '\ntrusted comment: ' +
    trusted +
    '\n' +
    sign(
      null,
      Buffer.concat([payloadSignature, Buffer.from(trusted)]),
      privateKey,
    ).toString('base64') +
    '\n'
  const signature = Buffer.from(signatureText).toString('base64')
  try {
    await writeFile(path, bytes)
    assert.deepEqual(
      await verifyInstaller(path, signature, encodedKey, version),
      {
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.length,
      },
    )
    await assert.rejects(
      verifyInstaller(path, signature, encodedKey, '1.2.0-beta.2'),
      /versión firmada/,
    )
    await assert.rejects(
      verifyInstaller(
        path,
        Buffer.from(signatureText.replace(version, '1.2.0-beta.2')).toString(
          'base64',
        ),
        encodedKey,
        '1.2.0-beta.2',
      ),
      /contenido del instalador/,
    )
    await writeFile(path, Buffer.concat([bytes, Buffer.from('alteración')]))
    await assert.rejects(
      verifyInstaller(path, signature, encodedKey, version),
      /contenido del instalador/,
    )
    await assert.rejects(
      verifyInstaller(path, signature, '', version),
      /clave pública/,
    )
  } finally {
    await unlink(path)
    await rmdir(directory)
  }
})
