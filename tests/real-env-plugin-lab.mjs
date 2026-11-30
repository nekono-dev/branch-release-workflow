// 実機の観察の道具（tests/real-env/plugin-lab.mjs）の純粋な部分を、実際の Claude Code を呼ばずに確かめる。
// 実機の動作は BRW_REAL_ENV=1 で plugin-lab.mjs を実行して確かめる（EVIDENCE に出力を残す）。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { cleanupAllRecords, createLab, isProcessAlive, parseCgiOutput, parseInstallRecord, planCleanup, PLUGIN_LAB_PREFIX, recordFile, removeRecord, writeRecord } from "./real-env/plugin-lab.mjs";

const here = dirname(fileURLToPath(import.meta.url));

export const runRealEnvPluginLabChecks = async (eq) => {
  // 無効時（BRW_REAL_ENV なし）は説明を出して終了コード 0 で何もしない
  const env = { ...process.env };
  delete env.BRW_REAL_ENV;
  const off = spawnSync(process.execPath, [join(here, "real-env/plugin-lab.mjs")], { env, encoding: "utf8", timeout: 10000 });
  eq("plugin-lab 無効時は終了コード 0", off.status, 0);
  eq("plugin-lab 無効時は BRW_REAL_ENV=1 の説明を出す", off.stdout.includes("BRW_REAL_ENV=1"), true);

  // 導入の記録（installed_plugins.json の version 2）の読み取り
  const rec = {
    version: 2,
    plugins: {
      "branch-release-workflow@nekono-dev": [
        { scope: "user", installPath: "/c/plugins/cache/nekono-dev/branch-release-workflow/1.5.0", version: "1.5.0", gitCommitSha: "a".repeat(40) },
        { scope: "project", installPath: "/c/plugins/cache/nekono-dev/branch-release-workflow/1.5.0", version: "1.5.0", gitCommitSha: "b".repeat(40), projectPath: "/p/x" },
      ],
    },
  };
  const got = parseInstallRecord(rec);
  eq("plugin-lab 記録の読み取り: 件数と導入先・版・コミット", got.map((e) => [e.scope, e.version, e.gitCommitSha.length, e.projectPath ?? null]), [["user", "1.5.0", 40, null], ["project", "1.5.0", 40, "/p/x"]]);
  eq("plugin-lab 記録の読み取り: プラグイン名とマーケットプレイスを持つ", got[0].plugin, "branch-release-workflow@nekono-dev");
  eq("plugin-lab version 1 の記録は読まない（null）", parseInstallRecord({ version: 1, plugins: {} }), null);
  eq("plugin-lab コミットの無い記録は読まない（null）", parseInstallRecord({ version: 2, plugins: { "a@b": [{ scope: "user", installPath: "/x", version: "1" }] } }), null);
  eq("plugin-lab 記録が空でも形が正しければ空の一覧", parseInstallRecord({ version: 2, plugins: {} }), []);

  // 後片付けの対象の選び方（記録された一時ディレクトリだけ。道具の接頭辞を持つものだけ）
  const tmp = tmpdir();
  const base = join(tmp, `${PLUGIN_LAB_PREFIX}AAA`);
  eq("plugin-lab 後片付け: 記録された接頭辞付きのディレクトリだけを対象にする", planCleanup({ dirs: [base, "/home/ubuntu/.claude"] }), { remove: [base], refused: ["/home/ubuntu/.claude"] });
  eq("plugin-lab 後片付け: 状態が無ければ何も消さない", planCleanup(null), { remove: [], refused: [] });
  eq("plugin-lab 後片付け: `..` で別の場所へ出るものは拒否する", planCleanup({ dirs: [join(tmp, `${PLUGIN_LAB_PREFIX}x`, "..", "..", "etc")] }), { remove: [], refused: [join(tmp, `${PLUGIN_LAB_PREFIX}x`, "..", "..", "etc")] });
  eq("plugin-lab 後片付け: 接頭辞つきでも別ディレクトリ（任意の場所）のものは拒否する", planCleanup({ dirs: ["/home/x/brw-plugin-lab-important"] }).remove, []);
  eq("plugin-lab 後片付け: tmp の下でも別のディレクトリ配下のものは拒否する", planCleanup({ dirs: [join(tmp, "other", `${PLUGIN_LAB_PREFIX}x`)] }).remove, []);
  eq("plugin-lab 後片付け: tmp 直下でも接頭辞が無いものは拒否する", planCleanup({ dirs: [join(tmp, "other")] }).remove, []);
  // 検査と削除は同じ値（resolve 済みの絶対パス）。`..` を含む生の文字列は解決後に対象でも拒否する
  eq("plugin-lab 後片付け: `/tmp/x/../brw-plugin-lab-y` 形の生の `..` は拒否する", planCleanup({ dirs: [`${tmp}/x/../${PLUGIN_LAB_PREFIX}y`] }), { remove: [], refused: [`${tmp}/x/../${PLUGIN_LAB_PREFIX}y`] });
  eq("plugin-lab 後片付け: remove には resolve 済みの絶対パスを入れる（`.` を含む入力）", planCleanup({ dirs: [`${tmp}/./${PLUGIN_LAB_PREFIX}AAA`] }).remove, [base]);
  // tmp 直下のシンボリックリンクは、先が実在のディレクトリでも対象にしない（先の実体も消さない）
  const realTarget = mkdtempSync(join(tmp, "target-"));
  const link = join(tmp, `${PLUGIN_LAB_PREFIX}link`);
  symlinkSync(realTarget, link);
  eq("plugin-lab 後片付け: tmp 直下のシンボリックリンクは拒否し、先の実体も消さない", [planCleanup({ dirs: [link] }).remove, existsSync(realTarget)], [[], true]);
  rmSync(link, { force: true });
  rmSync(realTarget, { recursive: true, force: true });

  // 状態の記録: 実行ごとに別ファイル。途中で止まった前回の記録を、通常の実行が消したり上書きしたりしない
  // 生存していない pid（起動して終わった子プロセスの pid）を、途中停止した実行の記録に使う
  const deadPid = spawnSync(process.execPath, ["-e", "0"]).pid;
  eq("plugin-lab 生存確認: 終わった pid は生きていないと判定する", isProcessAlive(deadPid), false);
  eq("plugin-lab 生存確認: 自分の pid は生きていると判定する", isProcessAlive(process.pid), true);
  const recDir = mkdtempSync(join(tmp, "rec-"));
  const crashed = mkdtempSync(join(tmp, PLUGIN_LAB_PREFIX));
  writeRecord(recDir, crashed, deadPid);
  const fresh = mkdtempSync(join(tmp, PLUGIN_LAB_PREFIX));
  writeRecord(recDir, fresh);
  eq("plugin-lab 記録: 実行ごとに別ファイルで、前回の途中停止の記録が残る", [existsSync(recordFile(recDir, crashed)), existsSync(recordFile(recDir, fresh))], [true, true]);
  removeRecord(recDir, fresh);
  rmSync(fresh, { recursive: true, force: true });
  eq("plugin-lab 記録: 後片付けは自分の記録だけを外し、前回の記録は残す", [existsSync(recordFile(recDir, crashed)), existsSync(recordFile(recDir, fresh))], [true, false]);
  let overwrote = "refused";
  try { writeRecord(recDir, crashed, deadPid); overwrote = "overwritten"; } catch { /* 既存の記録は上書きしない */ }
  eq("plugin-lab 記録: 既存の記録を上書きしない", overwrote, "refused");

  // --cleanup: 生存していない pid の記録は片付ける。生存している pid の記録（実行中）は触らず残す
  const alive = mkdtempSync(join(tmp, PLUGIN_LAB_PREFIX));
  writeRecord(recDir, alive, process.pid);
  const sumAlive = cleanupAllRecords(recDir);
  eq("plugin-lab --cleanup: 生存 pid の記録は残り、その一時ディレクトリにも触らない（実行中として表示）", [existsSync(alive), existsSync(recordFile(recDir, alive)), sumAlive.active, sumAlive.removed.includes(alive)], [true, true, [recordFile(recDir, alive)], false]);
  eq("plugin-lab --cleanup: 不在の pid の記録は片付け、記録も消す", [existsSync(crashed), existsSync(recordFile(recDir, crashed)), sumAlive.removed.includes(crashed)], [false, false, true]);
  rmSync(alive, { recursive: true, force: true });
  removeRecord(recDir, alive);

  const tampered = join(recDir, "tampered.json");
  writeFileSync(tampered, JSON.stringify({ dirs: ["/home/x/brw-plugin-lab-important"], pid: deadPid }));
  const sum2 = cleanupAllRecords(recDir);
  eq("plugin-lab --cleanup: 拒否される項目がある記録は消さず、拒否として示す", [existsSync(tampered), sum2.refused], [true, ["/home/x/brw-plugin-lab-important"]]);

  // createLab: 記録の書き込みに失敗したら、作ったディレクトリを残さず例外にする（書き込み失敗を注入: 記録先をファイルにする）
  const blocked = join(recDir, "not-a-dir");
  writeFileSync(blocked, "x");
  const before = readdirSync(tmp).filter((n) => n.startsWith(PLUGIN_LAB_PREFIX));
  let rejected = false;
  let lab = null;
  try { lab = await createLab({ stateDir: blocked }); } catch { rejected = true; }
  if (lab) await lab.teardown();
  const after = readdirSync(tmp).filter((n) => n.startsWith(PLUGIN_LAB_PREFIX));
  eq("plugin-lab createLab: 記録の書き込みに失敗したら例外にし、作ったディレクトリを残さない", [rejected, after.length === before.length], [true, true]);
  rmSync(recDir, { recursive: true, force: true });

  // CGI（git http-backend）の出力の解釈: ステータス・ヘッダー・本文
  const raw = Buffer.from("Status: 200 OK\r\nContent-Type: application/x-git-upload-pack-result\r\n\r\nPAYLOAD");
  const cgi = parseCgiOutput(raw);
  eq("plugin-lab CGI: Status 行から状態を読む", cgi.status, 200);
  eq("plugin-lab CGI: ヘッダーと本文を分ける", [cgi.headers["content-type"], cgi.body.toString()], ["application/x-git-upload-pack-result", "PAYLOAD"]);
  eq("plugin-lab CGI: Status が無ければ 200", parseCgiOutput(Buffer.from("Content-Type: text/plain\r\n\r\nx")).status, 200);
};
