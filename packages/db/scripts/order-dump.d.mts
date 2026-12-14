// Types for scripts/order-dump.mjs, for the tests.
export declare function splitStatements(sql: string): string[];
export declare function orderDump(sql: string): { sql: string; tables: string[]; cycles: string[] };
