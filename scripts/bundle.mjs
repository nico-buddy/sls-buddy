import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

// aliyun-sdk 运行时用 readdirSync(path.join(__dirname, "..", "apis")) 动态发现服务 API。
// esbuild 内联后 __dirname 指向 bundle 所在目录，所以 apis/ 必须放在 bundle 的上一级：
//   - 本地运行 dist/slsb → 需要 <项目根>/apis
//   - plugin 内运行 bin/slsb → 需要 <plugin根>/apis（由 release.mjs 放置）
// 这里复制到项目根（本地运行）和 dist/（供 release.mjs 扫描后放进 plugin 根）。
const apisSrc = path.resolve("node_modules/aliyun-sdk/apis");
for (const dst of [path.resolve("apis"), path.resolve("dist/apis")]) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(apisSrc, dst, { recursive: true });
}

await build({
  entryPoints: ["src/cli.ts"],
  bundle: true,
  platform: "node",
  target: "node20",
  outfile: "dist/slsb",
  external: ["playwright-core"],
  // src/cli.ts 顶部已有 shebang，esbuild 会保留，不要再加 banner
});
