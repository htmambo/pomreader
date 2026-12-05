/**
 * 渲染端可用的 PouchDB op 白名单（单一真相源）。
 *
 * 被两处共同引用，避免两份清单漂移：
 * - `electron/ipc/schema.ts` —— `pom:db-request` 入参 valibot picklist（进 IPC 就拒）
 * - `electron/db/db-renderer.ts` —— 隐藏 DB 窗口真正执行前的二次白名单
 *
 * `destroy` 已于 2026-12-05 移除：它销毁的是**整个数据库**，而渲染端零生产调用方
 * （`DbService.destroy` 同批删除），保留只会让「渲染进程被注入脚本」多一条不可逆清库原语。
 *
 * ⚠️ 本模块被 esbuild 打包进隐藏窗口页面（`--platform=browser`），不得引入任何 node 依赖。
 */
export const DB_OPS = ['allDocs', 'get', 'put', 'bulkDocs'] as const;

export type DbOp = (typeof DB_OPS)[number];
