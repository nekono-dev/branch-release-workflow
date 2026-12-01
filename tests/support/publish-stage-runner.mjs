// 試験用の実行口（brw-core-slim 5.1）。削除した `brw publish` の入口と同じく、runPublish を直接呼ぶだけの子プロセス。
// 製品の CLI（scripts/brw.mjs）には載せない。公開（push・PR）の段階の試験を、削除前と同じ処理で続けるために使う。
// 利用者向けの入口は `brw pr`（`brw pr --confirmed` が承認の経路）。ここは試験の都合だけに使う。
import { runPublish } from "../../scripts/publish-cli.mjs";

const code = await runPublish(process.argv.slice(2), {});
process.exitCode = code;
