import { open } from 'node:fs/promises'
import { join } from 'node:path'


/**
 * A small reader for Electron `asar` archives.
 *
 * It reads only the header and the files it is asked for, so it can search an
 * archive of hundreds of megabytes. It does not extract the archive and it does
 * not follow links.
 *
 * Layout: an 8 byte size pickle (`4`, then the header size), then the header
 * pickle (its payload size, the JSON length, the JSON), then the file data. The
 * `offset` of a file is relative to the end of the header pickle.
 */

const maxHeaderBytes = 64 * 1024 * 1024
const maxNodes = 500_000

interface AsarNode {
  files?: Record<string, AsarNode>
  size?: number
  offset?: string
  unpacked?: boolean
  link?: string
}

export interface AsarFile {
  /** The path inside the archive, with `/` separators. */
  path: string
  size: number
  unpacked: boolean
  offset: number
}

export interface AsarArchive {
  archivePath: string
  dataStart: number
  files: AsarFile[]
}

function collect(node: AsarNode, prefix: string, out: AsarFile[], budget: { left: number }) {
  for (const [name, child] of Object.entries(node.files ?? {})) {
    budget.left -= 1
    if (budget.left < 0)
      throw new Error('The asar header has too many entries.')
    const path = prefix === '' ? name : `${prefix}/${name}`
    if (child.files) {
      collect(child, path, out, budget)
      continue
    }
    if (child.link !== undefined || typeof child.size !== 'number')
      continue
    const offset = child.unpacked ? 0 : Number(child.offset)
    if (!Number.isSafeInteger(offset) || offset < 0)
      continue
    out.push({ path, size: child.size, unpacked: child.unpacked === true, offset })
  }
}

/** Reads the header of an archive and lists its regular files. */
export async function readAsar(archivePath: string): Promise<AsarArchive> {
  const handle = await open(archivePath, 'r')
  try {
    const head = Buffer.alloc(16)
    const { bytesRead } = await handle.read(head, 0, 16, 0)
    if (bytesRead < 16 || head.readUInt32LE(0) !== 4)
      throw new Error('Not an asar archive.')
    const headerSize = head.readUInt32LE(4)
    const jsonLength = head.readUInt32LE(12)
    if (headerSize > maxHeaderBytes || jsonLength > headerSize)
      throw new Error('The asar header size is not valid.')
    const json = Buffer.alloc(jsonLength)
    const read = await handle.read(json, 0, jsonLength, 16)
    if (read.bytesRead !== jsonLength)
      throw new Error('The asar header is cut short.')
    const root = JSON.parse(json.toString('utf8')) as AsarNode
    const files: AsarFile[] = []
    collect(root, '', files, { left: maxNodes })
    return { archivePath, dataStart: 8 + headerSize, files }
  }
  finally {
    await handle.close()
  }
}

/**
 * Reads one file of an archive. A file that the packer left unpacked is read
 * from the `<archive>.unpacked` directory.
 */
export async function readAsarFile(archive: AsarArchive, file: AsarFile, maxBytes: number): Promise<Buffer> {
  if (file.size > maxBytes)
    throw new Error('The file in the archive is larger than the limit.')
  const buffer = Buffer.alloc(file.size)
  if (file.unpacked) {
    const handle = await open(join(`${archive.archivePath}.unpacked`, ...file.path.split('/')), 'r')
    try {
      const { bytesRead } = await handle.read(buffer, 0, file.size, 0)
      if (bytesRead !== file.size)
        throw new Error('The unpacked file has another size than the header says.')
    }
    finally {
      await handle.close()
    }
    return buffer
  }
  const handle = await open(archive.archivePath, 'r')
  try {
    const { bytesRead } = await handle.read(buffer, 0, file.size, archive.dataStart + file.offset)
    if (bytesRead !== file.size)
      throw new Error('The archive is cut short.')
  }
  finally {
    await handle.close()
  }
  return buffer
}

