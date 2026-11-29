import ALY from "aliyun-sdk";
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
