import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const targets = {
  'win32-x64': {
    file: 'win32-x64/bin/vercel.exe',
    sha256: 'd9195d986ffcf1d056d3d59a3d4a45c792a40be4d4ad6409f0929df3ef62c27f',
  },
  'linux-x64': {
    file: 'linux-x64/bin/vercel',
    sha256: '99d4fa66a857a62e8d9890f892c49dd63a1c7a02c2f6d9ee32385db298a5a876',
  },
}

const target = process.argv[2] ?? `${process.platform}-${process.arch}`
if (!Object.hasOwn(targets, target)) throw new Error(`Unsupported target ${target}`)

function verify(path, expected) {
  const bytes = readFileSync(new URL(path, import.meta.url))
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== expected) throw new Error(`SHA-256 mismatch for ${path}`)
  console.log(`Verified ${path} (${actual})`)
}

verify(
  './node_modules/vercel/dist/vc.js',
  '6743fea5cd02b1c4a66eb30130c8b483aab9350ed7595f008a522cbd099ecf98',
)
const { file, sha256 } = targets[target]
verify(`./node_modules/@vercel/vc-native-${file}`, sha256)
