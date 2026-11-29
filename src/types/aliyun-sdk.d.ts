declare module "aliyun-sdk" {
  interface SLSClient {
    getLogs(params: object, cb: (err: Error | null, data: unknown) => void): void;
    listLogStores(params: object, cb: (err: Error | null, data: unknown) => void): void;
  }

  interface SLSConstructor {
    new (opts: {
      accessKeyId: string;
      secretAccessKey: string;
      endpoint: string;
      apiVersion?: string;
      securityToken?: string;
    }): SLSClient;
  }

  const ALY: {
    SLS: SLSConstructor;
  };

  export = ALY;
}
