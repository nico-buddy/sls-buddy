import ALY from "aliyun-sdk";
// aliyun-sdk 的 SLS 定制（host 前缀、x-log-* 头、签名）在 lib/services/sls.js。
// 原加载路径依赖 fs.existsSync(__dirname + '/services/sls.js')：打包成单文件后
// __dirname 指向 bundle 所在目录，检查必然失败，导致退化成通用 REST 服务，
// 请求打到 /logstores 而不是 {project}.endpoint，网关回 405 OLSInvalidMethod。
// 这里显式副作用导入：esbuild 会把该模块内联并按导入顺序执行，覆盖 ALY.SLS。
import "aliyun-sdk/lib/services/sls";
import type { ResolvedProfile } from "./config/config";

export interface SlsClient {
  getLogs(params: GetLogsParams): Promise<unknown>;
  listLogStores(params: ListLogStoresParams): Promise<unknown>;
}

export interface GetLogsParams {
  projectName: string;
  logStoreName: string;
  from: number;
  to: number;
  topic?: string;
  query: string;
  line: number;
  offset: number;
  reverse: boolean;
}

export interface ListLogStoresParams {
  projectName: string;
  logStoreName?: string;
  offset?: number;
  line?: number;
}

export function createSlsClient(profile: ResolvedProfile): SlsClient {
  const opts = {
    accessKeyId: profile.accessKeyId,
    secretAccessKey: profile.accessKeySecret,
    endpoint: profile.endpoint,
    apiVersion: "2015-06-01",
  };
  if (profile.securityToken) {
    (opts as { securityToken?: string }).securityToken = profile.securityToken;
  }
  const client = new ALY.SLS(opts);

  function call(method: "getLogs" | "listLogStores", params: object): Promise<unknown> {
    return new Promise((resolve, reject) => {
      client[method](params, (err, data) => {
        if (err) reject(err);
        else resolve(data);
      });
    });
  }

  return {
    getLogs(params: GetLogsParams) {
      return call("getLogs", params);
    },
    listLogStores(params: ListLogStoresParams) {
      return call("listLogStores", params);
    },
  };
}
