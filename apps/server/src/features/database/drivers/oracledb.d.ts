declare module "oracledb" {
  export interface OracleMetaData {
    name: string;
    dbTypeName?: string;
  }
  export interface OracleExecuteResult<T = Record<string, unknown>> {
    rows?: T[];
    metaData?: OracleMetaData[];
    rowsAffected?: number;
  }
  export interface OracleConnection {
    callTimeout: number;
    oracleServerVersionString?: string;
    execute<T = Record<string, unknown>>(
      sql: string,
      bindParams?: unknown,
      options?: Record<string, unknown>,
    ): Promise<OracleExecuteResult<T>>;
    commit(): Promise<void>;
    rollback(): Promise<void>;
    breakExecution(): Promise<void>;
    close(): Promise<void>;
  }
  export interface OracleDbModule {
    readonly thin: boolean;
    readonly OUT_FORMAT_OBJECT: number;
    readonly STRING: number;
    initOracleClient(options?: { libDir?: string }): void;
    getConnection(config: Record<string, unknown>): Promise<OracleConnection>;
  }
  const oracledb: OracleDbModule;
  export default oracledb;
}
