// Node 22 內建 SQLite 的最小型別（@types/node 20 沒有）
declare module 'node:sqlite' {
  interface StatementSync {
    all(...params: never[]): unknown[];
    get(...params: never[]): unknown;
    run(...params: never[]): { changes: number | bigint };
  }
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
  }
}
