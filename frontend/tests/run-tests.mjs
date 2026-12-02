// 测试运行器：用 esbuild 把 TS 测试（含 @ 路径别名）打成临时 ESM，再从独立目录执行。
// 测试读取的是打包后的内存模块，不依赖工作目录，避免任何解释器目录注入风险。
import { build } from 'esbuild'
import { rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(fileURLToPath(import.meta.url))
const outDir = join(root, '.build')
rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
const entry = join(outDir, 'action-reliability.test.mjs')

await build({
  entryPoints: [join(root, 'action-reliability.test.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: entry,
  alias: { '@': join(root, '..', 'src') },
  logLevel: 'warning',
})

writeFileSync(join(outDir, 'package.json'), JSON.stringify({ type: 'module' }))
await import(pathToFileURL(entry).href)
