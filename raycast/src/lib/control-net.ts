import type { ControlTransport } from './control'

import { createConnection } from 'node:net'

import { CHANNEL_HOST } from './ask'
import { MAX_LINE_BYTES } from './control'
import { ControlError } from './errors'

/** Whether something listens there: a Unix socket, or a port of the loopback address. Nothing is written. */
export function listens(target: { path: string } | { port: number }, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const connection = createConnection('path' in target ? { path: target.path } : { host: CHANNEL_HOST, port: target.port })
    const finish = (found: boolean): void => {
      clearTimeout(timer)
      connection.destroy()
      resolve(found)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    connection.on('connect', () => finish(true))
    connection.on('error', () => finish(false))
  })
}

/** The transport on a Unix socket. It closes the connection after the answer line. */
export function unixSocketTransport(socketPath: string, timeoutMs = 2000): ControlTransport {
  return line => new Promise<string>((resolve, reject) => {
    const connection = createConnection(socketPath)
    let buffer = ''
    let done = false

    function finish(error: ControlError | undefined, reply?: string): void {
      if (done)
        return
      done = true
      clearTimeout(timer)
      connection.destroy()
      if (error)
        reject(error)
      else
        resolve(reply ?? '')
    }

    const timer = setTimeout(() => finish(new ControlError('no-reply')), timeoutMs)
    connection.setEncoding('utf8')
    connection.on('connect', () => connection.write(line))
    connection.on('data', (chunk: string) => {
      buffer += chunk
      const end = buffer.indexOf('\n')
      if (end >= 0)
        finish(undefined, buffer.slice(0, end))
      else if (buffer.length > MAX_LINE_BYTES)
        finish(new ControlError('bad-reply'))
    })
    connection.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED' || error.code === 'ENOTSOCK')
        finish(new ControlError('not-running'))
      else if (error.code === 'EACCES' || error.code === 'EPERM')
        finish(new ControlError('denied'))
      else
        finish(new ControlError('no-reply'))
    })
    connection.on('close', () => finish(new ControlError('no-reply')))
  })
}
