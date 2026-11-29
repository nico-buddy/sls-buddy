import type { SlsClient, GetLogsParams, ListLogStoresParams } from "../../src/sls-client";

export interface FakeSlsConfig {
  logs?: unknown;
  logstores?: unknown;
  getLogsError?: Error;
  listLogStoresError?: Error;
}

export function createFakeSls(config: FakeSlsConfig = {}): SlsClient & {
  getLogsCalls: GetLogsParams[];
  listLogStoresCalls: ListLogStoresParams[];
} {
  const getLogsCalls: GetLogsParams[] = [];
  const listLogStoresCalls: ListLogStoresParams[] = [];

  return {
    getLogsCalls,
    listLogStoresCalls,
    getLogs(params: GetLogsParams) {
      getLogsCalls.push(params);
      if (config.getLogsError) return Promise.reject(config.getLogsError);
      return Promise.resolve(config.logs ?? { body: [] });
    },
    listLogStores(params: ListLogStoresParams) {
      listLogStoresCalls.push(params);
      if (config.listLogStoresError) return Promise.reject(config.listLogStoresError);
      return Promise.resolve(config.logstores ?? { body: { logstores: [] } });
    },
  };
}
