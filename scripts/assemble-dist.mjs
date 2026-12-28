import { chmod, cp, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const stagedDist = join(root, '.build', 'unified-dist')
const finalDist = join(root, 'dist')

await rm(stagedDist, { recursive: true, force: true })
await mkdir(stagedDist, { recursive: true })
await cp(join(root, '.build', 'frontend'), join(stagedDist, 'public'), { recursive: true })
// Never include local documents, runtime settings, logs, personal .env files or test fixtures in a release.
const backendSource = join(root, 'backend')
const backendTarget = join(stagedDist, 'backend')
await mkdir(backendTarget, { recursive: true })
for (const entry of await readdir(backendSource, { withFileTypes: true })) {
  if (!entry.isFile()) continue
  const publish = entry.name.endsWith('.mjs') && !entry.name.endsWith('.test.mjs')
  if (publish || entry.name === 'README.md' || entry.name === 'local.env.example') {
    await cp(join(backendSource, entry.name), join(backendTarget, entry.name))
    await chmod(join(backendTarget, entry.name), 0o644)
  }
}
await chmod(backendTarget, 0o755)
const downloads = join(stagedDist, 'public', 'downloads')
await mkdir(downloads, { recursive: true })
for (const entry of await readdir(join(root, 'release'))) {
  if (entry.endsWith('.tgz') || entry === 'SHA256SUMS.txt') {
    await cp(join(root, 'release', entry), join(downloads, entry))
  }
}
await cp(
  join(root, 'docs', 'presentation-player-usage.md'),
  join(downloads, 'presentation-player-usage.md'),
)
await rm(finalDist, { recursive: true, force: true })
try {
  await rename(stagedDist, finalDist)
}
catch (error) {
  // Windows can temporarily deny a directory rename when antivirus/indexing
  // has a handle open. Copying the already assembled tree is an equivalent,
  // reliable fallback and keeps the production build deterministic.
  if (error?.code !== 'EPERM' && error?.code !== 'EXDEV') throw error
  await cp(stagedDist, finalDist, { recursive: true })
  await rm(stagedDist, { recursive: true, force: true })
}
console.log(`统一生产目录已生成：${finalDist}`)
