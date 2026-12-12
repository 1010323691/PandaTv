// 打包服务端版（src/server）为单文件 dist-server/server.mjs；版本号取 package.json，不依赖 shell 变量展开（Windows cmd 也可用）
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
await build({
  entryPoints: ['src/server/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  logLevel: 'warning',
  define: { __PANDA_VERSION__: JSON.stringify(version) },
  outfile: 'dist-server/server.mjs',
})
