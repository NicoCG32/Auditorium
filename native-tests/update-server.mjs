import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'

const directory = resolve(
  process.env.AUDITORIUM_QA_DIRECTORY ?? '.vitest/windows-qa/host',
)
const installer = join(directory, 'qa-b-setup.exe')
const signature = (await readFile(`${installer}.sig`, 'utf8')).trim()
const size = (await stat(installer)).size
const server = createServer((request, response) => {
  void (async () => {
    if (request.method !== 'GET') {
      response.writeHead(405).end()
      return
    }
    if (request.url === '/latest.json') {
      let tampered = false
      try {
        tampered =
          JSON.parse(
            await readFile(join(directory, 'update-mode.json'), 'utf8'),
          ).tampered === true
      } catch {
        /* Valid installer is the default. */
      }
      response
        .writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        })
        .end(
          JSON.stringify({
            version: '1.2.0-beta.1',
            notes: 'Prueba de conservación de biblioteca.',
            pub_date: new Date().toISOString(),
            platforms: {
              'windows-x86_64': {
                signature,
                url: `http://127.0.0.1:5352/${tampered ? 'tampered.exe' : 'installer.exe'}`,
              },
            },
          }),
        )
    } else if (['/installer.exe', '/tampered.exe'].includes(request.url)) {
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': size,
      })
      let first = true
      const transform = new Transform({
        transform(chunk, _encoding, callback) {
          if (first && request.url === '/tampered.exe') {
            chunk[0] ^= 1
            first = false
          }
          callback(null, chunk)
        },
      })
      await pipeline(createReadStream(installer), transform, response)
    } else response.writeHead(404).end()
  })().catch(() => {
    if (!response.headersSent) response.writeHead(500)
    response.end()
  })
})
server.listen(5352, '127.0.0.1', () =>
  console.log('Servidor de actualización QA listo en 127.0.0.1:5352.'),
)
process.on('SIGINT', () => server.close())
process.on('SIGTERM', () => server.close())
